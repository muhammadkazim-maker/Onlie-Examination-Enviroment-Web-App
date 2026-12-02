"use client";

import * as React from "react";
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
  type User,
} from "firebase/auth";
import {
  getFirebaseAuth,
  isFirebaseConfigured,
  resetFirebaseDbInstance,
} from "@/lib/firebase";
import {
  getUserProfile,
  saveUserProfile,
} from "@/lib/firebase-db";
import type { UserProfile, UserRole } from "@/types/exam";

interface RegisterInput {
  name: string;
  email: string;
  password: string;
  role: UserRole;
  instituteId?: string;
  photoDataUrl?: string;
  faceDescriptor?: number[];
}

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  profileError: string | null;
  loading: boolean;
  isConfigured: boolean;
  signIn: (
    email: string,
    password: string,
    fallbackRole?: UserRole
  ) => Promise<UserProfile>;
  register: (input: RegisterInput) => Promise<UserProfile>;
  signOut: () => Promise<void>;
  clearLocalSession: () => Promise<void>;
  refreshProfile: () => Promise<UserProfile | null>;
  getIdToken: () => Promise<string | null>;
}

const AuthContext = React.createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = React.useState<User | null>(null);
  const [profile, setProfile] = React.useState<UserProfile | null>(null);
  const [profileError, setProfileError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState<boolean>(isFirebaseConfigured);

  const loadProfile = React.useCallback(async (user: User | null) => {
    if (!user) {
      setProfile(null);
      setProfileError(null);
      return null;
    }
    try {
      const existing = await getUserProfile(user.uid);
      setProfile(existing);
      setProfileError(null);
      return existing;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to load user profile.";
      console.error("Failed to load user profile:", err);
      setProfile(null);
      setProfileError(message);
      return null;
    }
  }, []);

  React.useEffect(() => {
    if (!isFirebaseConfigured) {
      return;
    }
    const auth = getFirebaseAuth();
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      await loadProfile(user);
      setLoading(false);
    });
    return () => unsub();
  }, [loadProfile]);

  const signIn = React.useCallback(
    async (
      email: string,
      password: string,
      fallbackRole: UserRole = "student"
    ) => {
      const auth = getFirebaseAuth();
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      setFirebaseUser(cred.user);

      const existing = await getUserProfile(cred.user.uid);
      if (existing) {
        setProfile(existing);
        setProfileError(null);
        return existing;
      }

      // Auto-recover missing Firestore profile for existing Firebase Auth users
      const recoveredProfile: UserProfile = {
        uid: cred.user.uid,
        name:
          cred.user.displayName?.trim() ||
          email.trim().split("@")[0] ||
          "User",
        email: (cred.user.email || email).trim().toLowerCase(),
        role: fallbackRole,
        instituteId: null,
        photoUrl: null,
        faceDescriptor: null,
      };
      await saveUserProfile(recoveredProfile);
      setProfile(recoveredProfile);
      setProfileError(null);
      return recoveredProfile;
    },
    []
  );

  const register = React.useCallback(async (input: RegisterInput) => {
    const auth = getFirebaseAuth();
    const cred = await createUserWithEmailAndPassword(
      auth,
      input.email.trim(),
      input.password
    );

    try {
      await updateProfile(cred.user, { displayName: input.name.trim() });

      const trimmedInstituteId = input.instituteId?.trim();
      const newProfile: UserProfile = {
        uid: cred.user.uid,
        name: input.name.trim(),
        email: input.email.trim().toLowerCase(),
        role: input.role,
        instituteId: trimmedInstituteId ? trimmedInstituteId : null,
        photoUrl: input.photoDataUrl ?? null,
        faceDescriptor: input.faceDescriptor ?? null,
      };

      try {
        await saveUserProfile(newProfile);
      } catch (firstErr) {
        console.warn("Initial Firestore profile write failed, retrying once...", firstErr);
        await new Promise((resolve) => setTimeout(resolve, 600));
        await saveUserProfile(newProfile);
      }

      setFirebaseUser(cred.user);
      setProfile(newProfile);
      setProfileError(null);
      return newProfile;
    } catch (err) {
      // Prevent orphaned Auth accounts when Firestore profile write fails
      await cred.user.delete().catch((delErr) => {
        console.warn("Could not delete orphaned Auth user:", delErr);
      });
      setFirebaseUser(null);
      setProfile(null);
      const reason =
        err instanceof Error ? err.message : "Unable to save user profile.";
      throw new Error(
        `Registration was rolled back because saving your profile to Firestore failed: ${reason}`
      );
    }
  }, []);

  const signOut = React.useCallback(async () => {
    if (!isFirebaseConfigured) return;
    await firebaseSignOut(getFirebaseAuth());
    setFirebaseUser(null);
    setProfile(null);
  }, []);

  const clearLocalSession = React.useCallback(async () => {
    if (isFirebaseConfigured) {
      try {
        await Promise.race([
          firebaseSignOut(getFirebaseAuth()),
          new Promise<void>((resolve) => setTimeout(resolve, 800)),
        ]);
      } catch {
        // Continue clearing browser storage even if network/auth signOut fails
      }
      await resetFirebaseDbInstance();
    }
    setFirebaseUser(null);
    setProfile(null);

    if (typeof window !== "undefined") {
      try {
        window.localStorage.clear();
        window.sessionStorage.clear();
      } catch {
        // Ignore storage errors
      }

      const knownDbs = new Set<string>([
        "firebaseLocalStorageDb",
        "firebase-heartbeat-database",
        "firebase-installations-database",
      ]);

      try {
        if (typeof window.indexedDB?.databases === "function") {
          const dbs = await Promise.race([
            window.indexedDB.databases(),
            new Promise<{ name?: string }[]>((resolve) =>
              setTimeout(() => resolve([]), 350)
            ),
          ]);
          for (const db of dbs) {
            if (db.name) knownDbs.add(db.name);
          }
        }
      } catch {
        // Ignore browsers without indexedDB.databases()
      }

      await Promise.all(
        Array.from(knownDbs).map(
          (dbName) =>
            new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 450);
              const done = () => {
                clearTimeout(timer);
                resolve();
              };
              try {
                const req = window.indexedDB.deleteDatabase(dbName);
                req.onsuccess = done;
                req.onerror = done;
                req.onblocked = done;
              } catch {
                done();
              }
            })
        )
      );
    }
  }, []);

  const refreshProfile = React.useCallback(async () => {
    if (!firebaseUser) return null;
    return loadProfile(firebaseUser);
  }, [firebaseUser, loadProfile]);

  const getIdToken = React.useCallback(async () => {
    if (!firebaseUser) return null;
    return firebaseUser.getIdToken();
  }, [firebaseUser]);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        profileError,
        loading,
        isConfigured: isFirebaseConfigured,
        signIn,
        register,
        signOut,
        clearLocalSession,
        refreshProfile,
        getIdToken,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = React.useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
