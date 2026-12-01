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
import { getFirebaseAuth, isFirebaseConfigured } from "@/lib/firebase";
import {
  getUserProfile,
  saveUserProfile,
  uploadImageDataUrl,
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
  loading: boolean;
  isConfigured: boolean;
  signIn: (email: string, password: string) => Promise<UserProfile | null>;
  register: (input: RegisterInput) => Promise<UserProfile>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<UserProfile | null>;
  getIdToken: () => Promise<string | null>;
}

const AuthContext = React.createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = React.useState<User | null>(null);
  const [profile, setProfile] = React.useState<UserProfile | null>(null);
  const [loading, setLoading] = React.useState<boolean>(isFirebaseConfigured);

  const loadProfile = React.useCallback(async (user: User | null) => {
    if (!user) {
      setProfile(null);
      return null;
    }
    try {
      const existing = await getUserProfile(user.uid);
      setProfile(existing);
      return existing;
    } catch (err) {
      console.error("Failed to load user profile:", err);
      setProfile(null);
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
    async (email: string, password: string) => {
      const auth = getFirebaseAuth();
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      setFirebaseUser(cred.user);
      return loadProfile(cred.user);
    },
    [loadProfile]
  );

  const register = React.useCallback(async (input: RegisterInput) => {
    const auth = getFirebaseAuth();
    const cred = await createUserWithEmailAndPassword(
      auth,
      input.email.trim(),
      input.password
    );
    await updateProfile(cred.user, { displayName: input.name.trim() });

    let photoUrl: string | null = null;
    if (input.photoDataUrl) {
      try {
        photoUrl = await uploadImageDataUrl(
          `users/${cred.user.uid}/face_${Date.now()}.jpg`,
          input.photoDataUrl
        );
      } catch (err) {
        console.warn("Storage upload unavailable during registration; storing inline:", err);
        photoUrl = input.photoDataUrl;
      }
    }

    const newProfile: UserProfile = {
      uid: cred.user.uid,
      name: input.name.trim(),
      email: input.email.trim().toLowerCase(),
      role: input.role,
      instituteId: input.instituteId?.trim() || undefined,
      photoUrl,
      faceDescriptor: input.faceDescriptor ?? null,
    };

    await saveUserProfile(newProfile);
    setFirebaseUser(cred.user);
    setProfile(newProfile);
    return newProfile;
  }, []);

  const signOut = React.useCallback(async () => {
    if (!isFirebaseConfigured) return;
    await firebaseSignOut(getFirebaseAuth());
    setFirebaseUser(null);
    setProfile(null);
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
        loading,
        isConfigured: isFirebaseConfigured,
        signIn,
        register,
        signOut,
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
