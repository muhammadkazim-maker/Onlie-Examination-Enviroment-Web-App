"use client";

import * as React from "react";
import {
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  inMemoryPersistence,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateEmail,
  updatePassword,
  updateProfile,
  type User,
} from "firebase/auth";
import {
  getFirebaseAuth,
  isFirebaseConfigured,
  resetFirebaseDbInstance,
} from "@/lib/firebase";
import { getPostAuthDestination } from "@/lib/auth-routing";
import { clearSwrCache } from "@/lib/client-swr-cache";
import {
  clearClientProfileCache,
  formatAuthError,
  getUserProfile,
} from "@/lib/firebase-db";
import { safeStorageClear } from "@/lib/utils/safe-storage";
import type { UserProfile, UserRole } from "@/types/exam";

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
  role: "teacher"| "student";
  phone: string;
  phoneCountry?: string;
  subjects?: string[];
  fatherName?: string;
  fatherPhone?: string;
  fatherPhoneCountry?: string;
  dob?: string;
  classId?: string;
  className?: string;
  instituteId?: string;
  photoDataUrl?: string;
  faceDescriptor?: number[];
}

export interface ProfileUpdateInput {
  name?: string;
  email?: string;
  currentPassword?: string;
  phone?: string;
  phoneCountry?: string;
  fatherName?: string;
  fatherPhone?: string;
  fatherPhoneCountry?: string;
  dob?: string;
  photoUrl?: string | null;
  faceDescriptor?: number[] | null;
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
    expectedRole?: UserRole
  ) => Promise<UserProfile>;
  register: (input: RegisterInput) => Promise<UserProfile>;
  resetPassword: (email: string) => Promise<void>;
  completeForcedPasswordChange: (newPassword: string) => Promise<UserProfile>;
  updateMyProfile: (input: ProfileUpdateInput) => Promise<UserProfile>;
  signOut: () => Promise<void>;
  clearLocalSession: () => Promise<void>;
  refreshProfile: () => Promise<UserProfile | null>;
  getIdToken: () => Promise<string | null>;
}

const AuthContext = React.createContext<AuthContextValue | undefined>(undefined);

async function fetchAuthoritativeProfile(user: User): Promise<UserProfile | null> {
  const token = await user.getIdToken();
  const res = await fetch("/api/profile", {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    cache: "no-store",
  });
  if (res.ok) {
    const json = (await res.json()) as { profile?: UserProfile };
    if (json.profile) return json.profile;
    return null;
  }
  if (res.status === 404) {
    return null;
  }

  const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
  if (res.status === 401 || res.status === 403 || res.status >= 500) {
    throw new Error(
      errPayload.error ||
        `Unable to verify your account profile from the server (HTTP ${res.status}).`
    );
  }

  return getUserProfile(user.uid);
}

export { getPostAuthDestination };

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = React.useState<User | null>(null);
  const [profile, setProfile] = React.useState<UserProfile | null>(null);
  const [profileError, setProfileError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState<boolean>(isFirebaseConfigured);

  const authOpInFlightRef = React.useRef(false);
  const authGenRef = React.useRef(0);
  const prevUidRef = React.useRef<string | null>(null);

  const loadProfile = React.useCallback(async (user: User | null) => {
    const reqGen = ++authGenRef.current;
    if (!user) {
      setProfile(null);
      setProfileError(null);
      return null;
    }

    try {
      const authoritative = await fetchAuthoritativeProfile(user);
      if (reqGen !== authGenRef.current) return null;

      if (!authoritative) {
        setProfile(null);
        setProfileError("Account profile is missing or still being provisioned.");
        return null;
      }

      setProfile(authoritative);
      setProfileError(null);
      return authoritative;
    } catch (err) {
      if (reqGen !== authGenRef.current) return null;
      const message =
        err instanceof Error ? err.message : "Failed to load user profile.";
      console.warn("[Auth] Failed to resolve authoritative profile:", message);
      setProfile(null);
      setProfileError(message);
      return null;
    }
  }, []);

  React.useEffect(() => {
    if (!isFirebaseConfigured) {
      return;
    }

    let settled = false;
    const markSettled = () => {
      if (!settled) {
        settled = true;
        setLoading(false);
      }
    };

    // Never leave the Sign In portal stuck on "Restoring your session..." in Safari Private Mode
    const safetyTimer = window.setTimeout(() => {
      markSettled();
    }, 4_000);

    let unsub: (() => void) | null = null;
    try {
      const auth = getFirebaseAuth();
      // Graceful persistence fallback chain for restricted browsers / Safari Private Mode
      void setPersistence(auth, browserLocalPersistence)
        .catch(() => setPersistence(auth, browserSessionPersistence))
        .catch(() => setPersistence(auth, inMemoryPersistence))
        .catch(() => {});

      unsub = onAuthStateChanged(
        auth,
        async (user) => {
          try {
            const nextUid = user?.uid ?? null;
            if (prevUidRef.current !== nextUid) {
              clearSwrCache(true);
              prevUidRef.current = nextUid;
            }
            setFirebaseUser(user);
            if (authOpInFlightRef.current) {
              return;
            }
            await loadProfile(user);
          } finally {
            window.clearTimeout(safetyTimer);
            markSettled();
          }
        },
        () => {
          window.clearTimeout(safetyTimer);
          markSettled();
        }
      );
    } catch {
      window.clearTimeout(safetyTimer);
      markSettled();
    }

    return () => {
      window.clearTimeout(safetyTimer);
      if (unsub) unsub();
    };
  }, [loadProfile]);

  const signIn = React.useCallback(
    async (email: string, password: string, expectedRole?: UserRole) => {
      const auth = getFirebaseAuth();
      authOpInFlightRef.current = true;
      authGenRef.current += 1;
      try {
        let cred;
        try {
          cred = await signInWithEmailAndPassword(auth, email.trim(), password);
        } catch (authErr) {
          const message = formatAuthError(authErr);
          throw new Error(message);
        }

        const resolved = await fetchAuthoritativeProfile(cred.user);
        if (!resolved) {
          await firebaseSignOut(auth).catch(() => {});
          setFirebaseUser(null);
          setProfile(null);
          throw new Error(
          "No registered profile was found for this account. Please create an account or contact your administrator.");
        }

        if (expectedRole && resolved.role !== expectedRole) {
          await firebaseSignOut(auth).catch(() => {});
          setFirebaseUser(null);
          setProfile(null);
          const roleLabel =
            resolved.role.charAt(0).toUpperCase() + resolved.role.slice(1);
          throw new Error(
            `This account is registered as ${roleLabel} and cannot sign in from that portal.`
          );
        }

        if (resolved.approvalStatus === "suspended") {
          await firebaseSignOut(auth).catch(() => {});
          setFirebaseUser(null);
          setProfile(null);
          throw new Error(
          "Your account has been suspended by an administrator.");
        }

        authGenRef.current += 1;
        setFirebaseUser(cred.user);
        setProfile(resolved);
        setProfileError(null);
        return resolved;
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
        throw new Error(message);
      }

      try {
        await updateProfile(cred.user, { displayName: input.name.trim() });
        const idToken = await cred.user.getIdToken();

        const res = await fetch("/api/auth/register-profile", {
          method: "POST",
          headers: {
          "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            role: input.role,
            name: input.name.trim(),
            phone: input.phone,
            phoneCountry: input.phoneCountry ?? "PK",
            subjects: input.subjects ?? [],
            fatherName: input.fatherName,
            fatherPhone: input.fatherPhone,
            fatherPhoneCountry: input.fatherPhoneCountry ?? input.phoneCountry ?? "PK",
            dob: input.dob,
            classId: input.classId,
            className: input.className,
            photoUrl: input.photoDataUrl ?? null,
            faceDescriptor: input.faceDescriptor ?? null,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          profile?: UserProfile;
          error?: string;
        };

        if (!res.ok || !payload.profile) {
          throw new Error(payload.error || "Unable to save your registration profile.");
        }

        authGenRef.current += 1;
        setFirebaseUser(cred.user);
        setProfile(payload.profile);
        setProfileError(null);
        return payload.profile;
      } catch (err) {
        await cred.user.delete().catch((delErr) => {
          console.warn("[Auth] Could not delete orphaned Auth user:", delErr);
        });
        await firebaseSignOut(auth).catch(() => {});
        authGenRef.current += 1;
        setFirebaseUser(null);
        setProfile(null);
        const reason =
          err instanceof Error ? err.message : "Unable to save user profile.";
        throw new Error(reason);
      }
    } finally {
      authOpInFlightRef.current = false;
    }
  }, []);

  const resetPassword = React.useCallback(async (email: string) => {
    const normalized = email.trim().toLowerCase();
    if (!normalized) {
      throw new Error("Please enter your email address first.");
    }
    const auth = getFirebaseAuth();
    try {
      const continueUrl =
        typeof window !== "undefined" && window.location?.origin
          ? window.location.origin
          : undefined;
      if (continueUrl) {
        await sendPasswordResetEmail(auth, normalized, {
          url: continueUrl,
          handleCodeInApp: false,
        });
      } else {
        await sendPasswordResetEmail(auth, normalized);
      }
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  }, []);

  const completeForcedPasswordChange = React.useCallback(
    async (newPassword: string) => {
      const auth = getFirebaseAuth();
      const current = auth.currentUser;
      if (!current) {
        throw new Error("No active session found. Please sign in again.");
      }
      if (!newPassword || newPassword.length < 8) {
        throw new Error("Your new personal password must be at least 8 characters.");
      }
      try {
        await updatePassword(current, newPassword);
      } catch (err) {
        throw new Error(formatAuthError(err));
      }

      const token = await current.getIdToken(true);
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: {
        "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ clearMustChangePassword: true }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        profile?: UserProfile;
        error?: string;
      };
      if (!res.ok || !payload.profile) {
        throw new Error(payload.error || "Unable to complete password activation.");
      }
      setProfile(payload.profile);
      return payload.profile;
    },
    []
  );

  const updateMyProfile = React.useCallback(
    async (input: ProfileUpdateInput) => {
      const auth = getFirebaseAuth();
      const current = auth.currentUser;
      if (!current) {
        throw new Error("Please sign in again to update your profile.");
      }

      const { currentPassword, ...patchPayload } = input;
      let forceFreshToken = false;

      if (typeof patchPayload.name === "string" && patchPayload.name.trim()) {
        await updateProfile(current, {
          displayName: patchPayload.name.trim(),
        }).catch(() => {});
      }

      if (typeof patchPayload.email === "string") {
        const nextEmail = patchPayload.email.trim().toLowerCase();
        const prevEmail = (current.email ?? "").trim().toLowerCase();
        if (nextEmail && nextEmail !== prevEmail) {
          if (!currentPassword || !currentPassword.trim()) {
            throw new Error(
            "Please enter your current password to confirm changing your email address.");
          }
          try {
            if (current.email) {
              const credential = EmailAuthProvider.credential(
                current.email,
                currentPassword
              );
              await reauthenticateWithCredential(current, credential);
            }
            await updateEmail(current, nextEmail);
            await sendEmailVerification(current).catch(() => {});
            forceFreshToken = true;
          } catch (err) {
            const code =
              err && typeof err === "object" && "code" in err
                ? String((err as { code?: unknown }).code ?? "")
                : "";
            if (
              code === "auth/wrong-password" ||
              code === "auth/invalid-credential") {
              throw new Error(
              "Incorrect current password. Please verify your password and try again.");
            }
            if (code === "auth/email-already-in-use") {
              throw new Error(
              "That email address is already linked to another account.");
            }
            throw new Error(
              formatAuthError(err) ||
              "Unable to re-authenticate and update your email address.");
          }
        }
      }

      const token = await current.getIdToken(forceFreshToken);
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: {
        "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(patchPayload),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        profile?: UserProfile;
        error?: string;
      };
      if (!res.ok || !payload.profile) {
        throw new Error(payload.error || "Failed to update profile.");
      }

      setProfile(payload.profile);
      return payload.profile;
    },
    []
  );

  const signOut = React.useCallback(async () => {
    authGenRef.current += 1;
    prevUidRef.current = null;
    clearSwrCache(true);
    clearClientProfileCache();
    try {
      if (isFirebaseConfigured) {
        await Promise.race([
          firebaseSignOut(getFirebaseAuth()),
          new Promise<void>((resolve) => setTimeout(resolve, 2500)),
        ]);
      }
    } catch (err) {
      console.warn(
      "[Auth] Remote signOut failed; completing local sign-out:",
        err instanceof Error ? err.message : err
      );
    } finally {
      setFirebaseUser(null);
      setProfile(null);
      setProfileError(null);
    }
  }, []);

  const clearLocalSession = React.useCallback(async () => {
    prevUidRef.current = null;
    clearSwrCache(false);
    clearClientProfileCache();
    if (isFirebaseConfigured) {
      try {
        await Promise.race([
          firebaseSignOut(getFirebaseAuth()),
          new Promise<void>((resolve) => setTimeout(resolve, 800)),
        ]);
      } catch {
        // Continue clearing browser storage
      }
      await resetFirebaseDbInstance();
    }
    setFirebaseUser(null);
    setProfile(null);
    setProfileError(null);

    if (typeof window !== "undefined") {
      safeStorageClear("local");
      safeStorageClear("session");
    }
  }, []);

  const refreshProfile = React.useCallback(async () => {
    const activeUser =
      (isFirebaseConfigured ? getFirebaseAuth().currentUser : null) ??
      firebaseUser;
    if (!activeUser) return null;
    return loadProfile(activeUser);
  }, [firebaseUser, loadProfile]);

  const getIdToken = React.useCallback(async () => {
    const user = getFirebaseAuth().currentUser ?? firebaseUser;
    if (!user) return null;
    return user.getIdToken();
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
        resetPassword,
        completeForcedPasswordChange,
        updateMyProfile,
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
