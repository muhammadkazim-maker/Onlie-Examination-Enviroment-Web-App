import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  inMemoryPersistence,
  type Auth,
} from "firebase/auth";
import { cleanEnvString } from "@/lib/env-sanitize";

export const firebaseConfig = {
  apiKey: cleanEnvString(process.env.NEXT_PUBLIC_FIREBASE_API_KEY),
  authDomain: cleanEnvString(process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN),
  projectId: cleanEnvString(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID),
  storageBucket: cleanEnvString(process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET),
  messagingSenderId: cleanEnvString(
    process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID
  ),
  appId: cleanEnvString(process.env.NEXT_PUBLIC_FIREBASE_APP_ID),
};

export function getConfiguredDatabaseId(): string {
  return "supabase-postgres";
}

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.projectId &&
    firebaseConfig.authDomain &&
    !firebaseConfig.apiKey.toLowerCase().startsWith("your_")
);

const globalForFirebase = globalThis as unknown as {
  __sentinelApp?: FirebaseApp;
  __sentinelAuth?: Auth;
};

export function getFirebaseApp(): FirebaseApp {
  if (!isFirebaseConfigured) {
    throw new Error(
      "Firebase Auth is not configured. Add NEXT_PUBLIC_FIREBASE_* keys to .env.local."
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
    const app = getFirebaseApp();
    if (typeof window !== "undefined") {
      try {
        globalForFirebase.__sentinelAuth = initializeAuth(app, {
          persistence: [
            indexedDBLocalPersistence,
            browserLocalPersistence,
            browserSessionPersistence,
            inMemoryPersistence,
          ],
        });
      } catch {
        // Already initialized (HMR / fast refresh) or restricted storage environment
        globalForFirebase.__sentinelAuth = getAuth(app);
      }
    } else {
      globalForFirebase.__sentinelAuth = getAuth(app);
    }
  }
  return globalForFirebase.__sentinelAuth;
}

export async function resetFirebaseDbInstance(): Promise<void> {
  // No-op: database layer has been migrated to Supabase
}
