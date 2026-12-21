import type {
  EnrolledNeutralBaseline,
  EnrolledPosesMap,
  RegisteredPoseKey,
} from "@/lib/fast-face-engine";

export type RegistrationPhase =
  | "intro"
  | "capturing"
  | "saving"
  | "completed"
  | "error";

export type RegistrationPhaseEvent =
  | "start_camera"
  | "camera_started"
  | "cancel_camera"
  | "step5_completed"
  | "save_succeeded"
  | "save_failed"
  | "stream_stopped"
  | "detection_tick"
  | "redo_setup"
  | "retry";

export const FRESH_REGISTRATION_WINDOW_MS = 120_000;
export const FACE_PROFILE_STORAGE_PREFIX = "sentinel_enrolled_face_v1_";
export const FACE_PROFILE_SCHEMA_VERSION = 5;

export interface StudentFaceProfileBundle {
  userId: string;
  referenceFacePhoto: string;
  photoDataUrl: string;
  faceDescriptor: number[] | null;
  confidence: number;
  poses: EnrolledPosesMap;
  descriptors: Partial<Record<RegisteredPoseKey, number[]>>;
  neutralBaseline?: EnrolledNeutralBaseline;
  registeredAt: number;
  updatedAt: string;
  version: number;
  schemaVersion: number;
}

export interface RemoteFaceProfileLike {
  uid?: string | null;
  photoUrl?: string | null;
  faceDescriptor?: number[] | null;
}

/**
 * Pure state-machine transition helper for 5-step Face Registration.
 * Once `hasCompletedLocked` is true (Step 5 reached 100%), stopping camera tracks,
 * stray detection ticks, or cancel events NEVER revert `phase` to `"intro"`.
 * Only explicit `"redo_setup"` can reset back to `"intro"`.
 */
export function transitionRegistrationPhase(
  current: RegistrationPhase,
  event: RegistrationPhaseEvent,
  hasCompletedLocked: boolean
): RegistrationPhase {
  if (event === "redo_setup") {
    return "intro";
  }

  if (hasCompletedLocked) {
    if (event === "save_succeeded") return "completed";
    if (event === "save_failed") return "error";
    if (event === "retry") return "intro";
    // Ignore stream_stopped, cancel_camera, detection_tick, etc. once completed
    if (current === "saving" || current === "completed") {
      return current;
    }
  }

  switch (event) {
    case "start_camera":
    case "camera_started":
      return current === "completed" || current === "saving"
        ? current
        : "capturing";
    case "cancel_camera":
      return current === "capturing" ? "intro" : current;
    case "step5_completed":
      return "saving";
    case "save_succeeded":
      return "completed";
    case "save_failed":
      return "error";
    case "stream_stopped":
    case "detection_tick":
      // Stopping camera tracks must NEVER force saving/completed back to intro
      return current;
    case "retry":
      return "intro";
    default:
      return current;
  }
}

export function normalizeFaceProfileKey(
  userId: string | null | undefined
): string {
  return typeof userId === "string" ? userId.trim() : "";
}

function getStorageKey(userId: string): string {
  return `${FACE_PROFILE_STORAGE_PREFIX}${normalizeFaceProfileKey(userId)}`;
}

function isValidDescriptor128(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === 128 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

function isSchemaColumnError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const msg =
    err instanceof Error
      ? err.message
      : "message" in err
        ? String((err as { message?: unknown }).message ?? "")
        : "";
  const code =
    "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  const lower = msg.toLowerCase();
  return (
    code === "PGRST204" ||
    code === "42703" ||
    lower.includes("column") ||
    lower.includes("schema cache") ||
    lower.includes("face_poses") ||
    lower.includes("face_descriptors")
  );
}

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function getDefaultStorages(): StorageLike[] {
  if (typeof window === "undefined") return [];
  const list: StorageLike[] = [];
  if (typeof window.localStorage !== "undefined") list.push(window.localStorage);
  if (typeof window.sessionStorage !== "undefined")
    list.push(window.sessionStorage);
  return list;
}

export function sanitizeFaceProfileBundle(
  userId: string,
  input: {
    photoDataUrl?: string;
    referenceFacePhoto?: string;
    faceDescriptor?: number[] | null;
    confidence?: number;
    poses?: EnrolledPosesMap;
    neutralBaseline?: EnrolledNeutralBaseline;
    registeredAt?: number;
  }
): StudentFaceProfileBundle | null {
  const normalizedUid = normalizeFaceProfileKey(userId);
  const photo = (input.referenceFacePhoto || input.photoDataUrl || "").trim();
  if (!photo) return null;

  const keys: RegisteredPoseKey[] = ["straight", "left", "right", "up", "down"];
  const poses: EnrolledPosesMap = {};
  const descriptors: Partial<Record<RegisteredPoseKey, number[]>> = {};

  if (input.poses && typeof input.poses === "object") {
    for (const key of keys) {
      const entry = input.poses[key];
      if (!entry || typeof entry !== "object") continue;
      if (typeof entry.photoDataUrl === "string" && entry.photoDataUrl.trim()) {
        const cleanDesc = isValidDescriptor128(entry.descriptor)
          ? entry.descriptor
          : null;
        poses[key] = {
          photoDataUrl: entry.photoDataUrl,
          descriptor: cleanDesc,
        };
        if (cleanDesc) {
          descriptors[key] = cleanDesc;
        }
      }
    }
  }

  const primaryDesc = isValidDescriptor128(input.faceDescriptor)
    ? input.faceDescriptor
    : descriptors.straight ?? null;

  if (!poses.straight) {
    poses.straight = {
      photoDataUrl: photo,
      descriptor: primaryDesc,
    };
  }
  if (primaryDesc && !descriptors.straight) {
    descriptors.straight = primaryDesc;
  }

  const nowMs =
    typeof input.registeredAt === "number" && Number.isFinite(input.registeredAt)
      ? input.registeredAt
      : Date.now();

  return {
    userId: normalizedUid,
    referenceFacePhoto: photo,
    photoDataUrl: photo,
    faceDescriptor: primaryDesc,
    confidence:
      typeof input.confidence === "number" && Number.isFinite(input.confidence)
        ? Number(input.confidence.toFixed(3))
        : 0.9,
    poses,
    descriptors,
    ...(input.neutralBaseline ? { neutralBaseline: input.neutralBaseline } : {}),
    registeredAt: nowMs,
    updatedAt: new Date(nowMs).toISOString(),
    version: FACE_PROFILE_SCHEMA_VERSION,
    schemaVersion: FACE_PROFILE_SCHEMA_VERSION,
  };
}

/**
 * Persists the complete 5-pose bundle locally FIRST (both localStorage & sessionStorage),
 * using the exact normalized `userId` key. When `persistRemote` is supplied, any missing
 * 5-pose column/schema error gracefully falls back to `persistRemoteFallback`.
 */
export async function saveStudentFaceProfile(
  userId: string | null | undefined,
  input: {
    photoDataUrl?: string;
    referenceFacePhoto?: string;
    faceDescriptor?: number[] | null;
    confidence?: number;
    poses?: EnrolledPosesMap;
    neutralBaseline?: EnrolledNeutralBaseline;
    registeredAt?: number;
  },
  options?: {
    storages?: StorageLike[];
    persistRemote?: (bundle: StudentFaceProfileBundle) => Promise<void>;
    persistRemoteFallback?: (bundle: StudentFaceProfileBundle) => Promise<void>;
  }
): Promise<{
  bundle: StudentFaceProfileBundle | null;
  savedLocal: boolean;
  savedRemote: boolean;
  usedRemoteFallback: boolean;
  remoteError: string | null;
}> {
  const normalizedUid = normalizeFaceProfileKey(userId);
  if (!normalizedUid) {
    return {
      bundle: null,
      savedLocal: false,
      savedRemote: false,
      usedRemoteFallback: false,
      remoteError: "Missing authenticated user ID.",
    };
  }

  const bundle = sanitizeFaceProfileBundle(normalizedUid, input);
  if (!bundle) {
    return {
      bundle: null,
      savedLocal: false,
      savedRemote: false,
      usedRemoteFallback: false,
      remoteError: "Missing reference face photo.",
    };
  }

  const key = getStorageKey(normalizedUid);
  const serialized = JSON.stringify(bundle);
  const compactSerialized = JSON.stringify({
    userId: bundle.userId,
    referenceFacePhoto: bundle.referenceFacePhoto,
    photoDataUrl: bundle.photoDataUrl,
    faceDescriptor: bundle.faceDescriptor,
    confidence: bundle.confidence,
    registeredAt: bundle.registeredAt,
    updatedAt: bundle.updatedAt,
    version: bundle.version,
    schemaVersion: 1,
  });

  const storages = options?.storages ?? getDefaultStorages();
  let savedLocal = false;
  for (const storage of storages) {
    try {
      storage.setItem(key, serialized);
      savedLocal = true;
    } catch {
      try {
        storage.setItem(key, compactSerialized);
        savedLocal = true;
      } catch {
        // Ignore quota errors on individual storage backend
      }
    }
  }

  let savedRemote = false;
  let usedRemoteFallback = false;
  let remoteError: string | null = null;

  if (options?.persistRemote) {
    try {
      await options.persistRemote(bundle);
      savedRemote = true;
    } catch (err) {
      if (isSchemaColumnError(err) && options.persistRemoteFallback) {
        try {
          await options.persistRemoteFallback(bundle);
          savedRemote = true;
          usedRemoteFallback = true;
        } catch (fallbackErr) {
          remoteError =
            fallbackErr instanceof Error
              ? fallbackErr.message
              : String(fallbackErr);
        }
      } else {
        remoteError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  return {
    bundle,
    savedLocal,
    savedRemote,
    usedRemoteFallback,
    remoteError,
  };
}

/**
 * Synchronous local-first save helper for optimistic UI updates (writes both
 * localStorage & sessionStorage immediately under the normalized `userId` key).
 */
export function saveStudentFaceProfileSync(
  userId: string | null | undefined,
  input: {
    photoDataUrl?: string;
    referenceFacePhoto?: string;
    faceDescriptor?: number[] | null;
    confidence?: number;
    poses?: EnrolledPosesMap;
    neutralBaseline?: EnrolledNeutralBaseline;
    registeredAt?: number;
  },
  storages?: StorageLike[]
): StudentFaceProfileBundle | null {
  const normalizedUid = normalizeFaceProfileKey(userId);
  if (!normalizedUid) return null;
  const bundle = sanitizeFaceProfileBundle(normalizedUid, input);
  if (!bundle) return null;

  const key = getStorageKey(normalizedUid);
  const serialized = JSON.stringify(bundle);
  const compactSerialized = JSON.stringify({
    userId: bundle.userId,
    referenceFacePhoto: bundle.referenceFacePhoto,
    photoDataUrl: bundle.photoDataUrl,
    faceDescriptor: bundle.faceDescriptor,
    confidence: bundle.confidence,
    registeredAt: bundle.registeredAt,
    updatedAt: bundle.updatedAt,
    version: bundle.version,
    schemaVersion: 1,
  });

  const targets = storages ?? getDefaultStorages();
  for (const storage of targets) {
    try {
      storage.setItem(key, serialized);
    } catch {
      try {
        storage.setItem(key, compactSerialized);
      } catch {
        // Ignore storage quota errors
      }
    }
  }
  return bundle;
}

export function getStudentFaceProfile(
  userId: string | null | undefined,
  remoteProfile?: RemoteFaceProfileLike | null,
  storages?: StorageLike[]
): StudentFaceProfileBundle | null {
  const normalizedUid = normalizeFaceProfileKey(userId);
  if (!normalizedUid) return null;

  const key = getStorageKey(normalizedUid);
  const targets = storages ?? getDefaultStorages();
  for (const storage of targets) {
    try {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<StudentFaceProfileBundle>;
      if (!parsed || typeof parsed !== "object") continue;
      const photo = (parsed.referenceFacePhoto || parsed.photoDataUrl || "").trim();
      if (!photo) continue;
      const registeredAt =
        typeof parsed.registeredAt === "number" && Number.isFinite(parsed.registeredAt)
          ? parsed.registeredAt
          : parsed.updatedAt
            ? Date.parse(parsed.updatedAt) || 0
            : 0;
      const bundle = sanitizeFaceProfileBundle(normalizedUid, {
        photoDataUrl: photo,
        referenceFacePhoto: photo,
        faceDescriptor: isValidDescriptor128(parsed.faceDescriptor)
          ? parsed.faceDescriptor
          : null,
        confidence: parsed.confidence,
        poses: parsed.poses,
        neutralBaseline: parsed.neutralBaseline,
        registeredAt: registeredAt > 0 ? registeredAt : Date.now(),
      });
      if (bundle) {
        return bundle;
      }
    } catch {
      // Ignore malformed entry and check next storage
    }
  }

  if (remoteProfile) {
    const remotePhoto = (remoteProfile.photoUrl ?? "").trim();
    const remoteDesc = isValidDescriptor128(remoteProfile.faceDescriptor)
      ? remoteProfile.faceDescriptor
      : null;
    if (remotePhoto || remoteDesc) {
      return sanitizeFaceProfileBundle(normalizedUid, {
        photoDataUrl: remotePhoto || "remote_descriptor_only",
        faceDescriptor: remoteDesc,
        registeredAt: 0,
      });
    }
  }

  return null;
}

/**
 * Returns `true` immediately when EITHER the backend profile OR the persisted
 * local/session storage profile marks this student as face-registered.
 */
export function hasStudentFaceProfile(
  userId: string | null | undefined,
  remoteProfile?: RemoteFaceProfileLike | null,
  storages?: StorageLike[]
): boolean {
  const normalizedUid = normalizeFaceProfileKey(userId);
  if (remoteProfile) {
    if (
      Array.isArray(remoteProfile.faceDescriptor) &&
      remoteProfile.faceDescriptor.length > 0
    ) {
      return true;
    }
    if (
      typeof remoteProfile.photoUrl === "string" &&
      remoteProfile.photoUrl.trim().length > 0
    ) {
      return true;
    }
  }
  if (!normalizedUid) return false;
  return getStudentFaceProfile(normalizedUid, null, storages) !== null;
}

export function isFreshFaceRegistration(
  registeredAt: number | null | undefined,
  nowMs: number = Date.now(),
  windowMs: number = FRESH_REGISTRATION_WINDOW_MS
): boolean {
  if (typeof registeredAt !== "number" || !Number.isFinite(registeredAt) || registeredAt <= 0) {
    return false;
  }
  const ageMs = nowMs - registeredAt;
  return ageMs >= 0 && ageMs < windowMs;
}
