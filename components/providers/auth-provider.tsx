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
  getConfiguredDatabaseId,
  getFirebaseAuth,
  isFirebaseConfigured,
  resetFirebaseDbInstance,
} from "@/lib/firebase";
import {
  formatAuthError,
  getUserProfile,
  saveUserProfile,
} from "@/lib/firebase-db";
import { restGetDocument } from "@/lib/firebase-rest";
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

  const authOpInFlightRef = React.useRef(false);
  const authGenRef = React.useRef(0);

  const loadProfile = React.useCallback(async (user: User | null) => {
    const reqGen = ++authGenRef.current;
    if (!user) {
      setProfile(null);
      setProfileError(null);
      return null;
    }
    try {
      const idToken = await user.getIdToken().catch(() => undefined);
      let existing = await getUserProfile(user.uid, idToken);
      if (!existing && idToken && reqGen === authGenRef.current) {
        existing = await restGetDocument<UserProfile>(
          "users",
          user.uid,
          12_000,
          idToken
        ).catch(() => null);
      }
      if (reqGen !== authGenRef.current) return null;
      setProfile(existing);
      setProfileError(null);
      return existing;
    } catch (err) {
      if (reqGen !== authGenRef.current) return null;
      const message =
        err instanceof Error ? err.message : "Failed to load user profile.";
      console.warn(
        `[Auth] Failed to load profile on database "${getConfiguredDatabaseId()}":`,
        message
      );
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
      try {
        setFirebaseUser(user);
        if (authOpInFlightRef.current) {
          return;
        }
        await loadProfile(user);
      } finally {
        setLoading(false);
      }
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
      authOpInFlightRef.current = true;
      authGenRef.current += 1;
      try {
        let cred;
        try {
          cred = await signInWithEmailAndPassword(auth, email.trim(), password);
        } catch (authErr) {
          const message = formatAuthError(authErr);
          console.warn("[Auth] Sign in rejected:", message);
          throw new Error(message);
        }

        setFirebaseUser(cred.user);

        try {
          const existing = await getUserProfile(cred.user.uid);
          if (existing) {
            authGenRef.current += 1;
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
          authGenRef.current += 1;
          setProfile(recoveredProfile);
          setProfileError(null);
          return recoveredProfile;
        } catch (dbErr) {
          const reason =
            dbErr instanceof Error
              ? dbErr.message
              : "Unable to load or sync user profile.";
          setProfileError(reason);
          console.warn("[Auth] Signed in, but Firestore profile sync failed:", reason);
          throw new Error(reason);
        }
      } finally {
        authOpInFlightRef.current = false;
      }
    },
    []
  );

  const register = React.useCallback(async (input: RegisterInput) => {
    const auth = getFirebaseAuth();
    authOpInFlightRef.current = true;
    authGenRef.current += 1;
    try {
      let cred;
      try {
        cred = await createUserWithEmailAndPassword(
          auth,
          input.email.trim(),
          input.password
        );
      } catch (authErr) {
        const message = formatAuthError(authErr);
        console.warn("[Auth] Registration rejected:", message);
        throw new Error(message);
      }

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
          console.warn(
            "[Auth] Initial Firestore profile write failed, retrying once...",
            firstErr instanceof Error ? firstErr.message : firstErr
          );
          await new Promise((resolve) => setTimeout(resolve, 600));
          await saveUserProfile(newProfile);
        }

        authGenRef.current += 1;
        setFirebaseUser(cred.user);
        setProfile(newProfile);
        setProfileError(null);
        return newProfile;
      } catch (err) {
        // Prevent orphaned Auth accounts when Firestore profile write fails
        await cred.user.delete().catch((delErr) => {
          console.warn("[Auth] Could not delete orphaned Auth user:", delErr);
        });
        authGenRef.current += 1;
        setFirebaseUser(null);
        setProfile(null);
        const reason =
          err instanceof Error ? err.message : "Unable to save user profile.";
        console.warn("[Auth] Registration rolled back:", reason);
        throw new Error(
          `Registration was rolled back because saving your profile to Firestore failed: ${reason}`
        );
      }
    } finally {
      authOpInFlightRef.current = false;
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
