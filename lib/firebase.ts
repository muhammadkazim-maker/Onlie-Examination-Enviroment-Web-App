import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  terminate,
  type Firestore,
  type FirestoreSettings,
} from "firebase/firestore";

export const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim() ?? "",
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim() ?? "",
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() ?? "",
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET?.trim() ?? "",
  messagingSenderId:
    process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID?.trim() ?? "",
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim() ?? "",
};

export function getConfiguredDatabaseId(): string {
  const globalOverride = globalForFirebase.__sentinelDetectedDbId?.trim();
  if (globalOverride) return globalOverride;
  const envId = process.env.NEXT_PUBLIC_FIREBASE_DATABASE_ID?.trim().replace(
    /^["']|["']$/g,
    ""
  );
  return envId && envId.length > 0 ? envId : "default";
}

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
  __sentinelDbId?: string;
  __sentinelDetectedDbId?: string;
  __sentinelProbePromise?: Promise<FirestoreDatabaseProbeResult> | null;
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
  const databaseId = getConfiguredDatabaseId() || "default";
  if (
    !globalForFirebase.__sentinelDb ||
    globalForFirebase.__sentinelDbId !== databaseId
  ) {
    const app = getFirebaseApp();
    const settings: FirestoreSettings & { useFetchStreams?: boolean } = {
      experimentalForceLongPolling: true,
      experimentalLongPollingOptions: { timeoutSeconds: 15 },
      useFetchStreams: false,
      ignoreUndefinedProperties: true,
    };

    try {
      globalForFirebase.__sentinelDb = initializeFirestore(
        app,
        settings as FirestoreSettings,
        databaseId
      );
    } catch {
      globalForFirebase.__sentinelDb = getFirestore(app, databaseId);
    }
    globalForFirebase.__sentinelDbId = databaseId;
  }
  return globalForFirebase.__sentinelDb;
}

export async function resetFirebaseDbInstance(nextDatabaseId?: string): Promise<void> {
  const prevId = globalForFirebase.__sentinelDbId;
  if (nextDatabaseId && nextDatabaseId !== prevId) {
    globalForFirebase.__sentinelDetectedDbId = nextDatabaseId;
    const db = globalForFirebase.__sentinelDb;
    globalForFirebase.__sentinelDb = undefined;
    globalForFirebase.__sentinelDbId = undefined;
    if (db) {
      try {
        await Promise.race([
          terminate(db),
          new Promise<void>((resolve) => setTimeout(resolve, 400)),
        ]);
      } catch {
        // Ignore terminate errors
      }
    }
  }
}

export interface FirestoreDatabaseProbeResult {
  activeDatabaseId: string;
  suggestedDatabaseId: string | null;
  defaultParenStatus: number | null;
  literalDefaultStatus: number | null;
  diagnosticMessage: string;
}

async function pingDatabaseEndpoint(databaseId: string): Promise<number | null> {
  if (!isFirebaseConfigured) return null;
  const encodedDb = encodeURIComponent(databaseId);
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    firebaseConfig.projectId
  )}/databases/${encodedDb}/documents/health_check?key=${encodeURIComponent(
    firebaseConfig.apiKey
  )}`;
  try {
    const res = await fetch(url, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    return res.status;
  } catch {
    return null;
  }
}

function statusIndicatesExistingDb(status: number | null): boolean {
  return status === 200 || status === 403;
}

export async function detectWorkingFirestoreDatabaseId(): Promise<FirestoreDatabaseProbeResult> {
  if (globalForFirebase.__sentinelProbePromise) {
    return globalForFirebase.__sentinelProbePromise;
  }

  const run = async (): Promise<FirestoreDatabaseProbeResult> => {
    const activeDatabaseId = getConfiguredDatabaseId();
    const [defaultParenStatus, literalDefaultStatus] = await Promise.all([
      pingDatabaseEndpoint("(default)"),
      pingDatabaseEndpoint("default"),
    ]);

    let suggestedDatabaseId: string | null = null;
    let diagnosticMessage = `Firestore database "${activeDatabaseId}" check complete.`;

    const parenExists = statusIndicatesExistingDb(defaultParenStatus);
    const literalExists = statusIndicatesExistingDb(literalDefaultStatus);

    if (activeDatabaseId === "(default)" && !parenExists && literalExists) {
      suggestedDatabaseId = "default";
      diagnosticMessage = `[Firebase Diagnostic] Database "(default)" returned HTTP ${
        defaultParenStatus ?? "timeout"
      }, whereas literal Database ID "default" (without parentheses) EXISTS (HTTP ${literalDefaultStatus}). Set NEXT_PUBLIC_FIREBASE_DATABASE_ID=default in .env.local.`;
      console.warn(diagnosticMessage);
    } else if (activeDatabaseId === "default" && !literalExists && parenExists) {
      suggestedDatabaseId = "(default)";
      diagnosticMessage = `[Firebase Diagnostic] Database "default" returned HTTP ${
        literalDefaultStatus ?? "timeout"
      }, whereas "(default)" EXISTS (HTTP ${defaultParenStatus}).`;
      console.warn(diagnosticMessage);
    } else if (!parenExists && !literalExists) {
      diagnosticMessage = `[Firebase Diagnostic] Neither "(default)" (HTTP ${
        defaultParenStatus ?? "network-error"
      }) nor "default" (HTTP ${
        literalDefaultStatus ?? "network-error"
      }) responded as an existing Firestore database in project "${firebaseConfig.projectId}".`;
      console.warn(diagnosticMessage);
    } else if (statusIndicatesExistingDb(activeDatabaseId === "default" ? literalDefaultStatus : defaultParenStatus)) {
      const activeStatus =
        activeDatabaseId === "default" ? literalDefaultStatus : defaultParenStatus;
      diagnosticMessage = `Confirmed Firestore Database ID "${activeDatabaseId}" exists in project "${firebaseConfig.projectId}" (HTTP ${activeStatus}).`;
    }

    return {
      activeDatabaseId,
      suggestedDatabaseId,
      defaultParenStatus,
      literalDefaultStatus,
      diagnosticMessage,
    };
  };

  globalForFirebase.__sentinelProbePromise = run().finally(() => {
    globalForFirebase.__sentinelProbePromise = null;
  });

  return globalForFirebase.__sentinelProbePromise;
}
