import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  terminate,
  type Firestore,
} from "firebase/firestore";
import { getStorage, type FirebaseStorage } from "firebase/storage";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "",
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? "",
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "",
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ?? "",
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID ?? "",
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "",
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.projectId &&
    firebaseConfig.authDomain &&
    firebaseConfig.appId &&
    !firebaseConfig.apiKey.startsWith("your_")
);

const globalForFirebase = globalThis as unknown as {
  __sentinelApp?: FirebaseApp;
  __sentinelAuth?: Auth;
  __sentinelDb?: Firestore;
  __sentinelStorage?: FirebaseStorage;
};

export function getFirebaseApp(): FirebaseApp {
  if (!isFirebaseConfigured) {
    throw new Error(
      "Firebase is not configured. Add NEXT_PUBLIC_FIREBASE_* keys to .env.local."
    );
  }
  if (!globalForFirebase.__sentinelApp) {
    globalForFirebase.__sentinelApp =
      getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  }
  return globalForFirebase.__sentinelApp;
}

export function getFirebaseAuth(): Auth {
  if (!globalForFirebase.__sentinelAuth) {
    globalForFirebase.__sentinelAuth = getAuth(getFirebaseApp());
  }
  return globalForFirebase.__sentinelAuth;
}

export function getFirebaseDb(): Firestore {
  if (!globalForFirebase.__sentinelDb) {
    const app = getFirebaseApp();
    try {
      globalForFirebase.__sentinelDb = initializeFirestore(app, {
        experimentalForceLongPolling: true,
        experimentalLongPollingOptions: { timeoutSeconds: 15 },
        ignoreUndefinedProperties: true,
      });
    } catch {
      globalForFirebase.__sentinelDb = getFirestore(app);
    }
  }
  return globalForFirebase.__sentinelDb;
}

export async function resetFirebaseDbInstance(): Promise<void> {
  const db = globalForFirebase.__sentinelDb;
  globalForFirebase.__sentinelDb = undefined;
  if (!db) return;
  try {
    await Promise.race([
      terminate(db),
      new Promise<void>((resolve) => setTimeout(resolve, 400)),
    ]);
  } catch {
    // Ignore terminate errors
  }
}

export function getFirebaseStorage(): FirebaseStorage {
  if (!globalForFirebase.__sentinelStorage) {
    globalForFirebase.__sentinelStorage = getStorage(getFirebaseApp());
  }
  return globalForFirebase.__sentinelStorage;
}
