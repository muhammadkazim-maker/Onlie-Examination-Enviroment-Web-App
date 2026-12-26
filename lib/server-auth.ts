import { randomBytes, scryptSync, timingSafeEqual } from "crypto";
import { cleanEnvString, normalizeSupabaseUrl } from "@/lib/env-sanitize";
import { parseFaceDescriptorVector } from "@/lib/face-vector";
import { sortSchoolClasses } from "@/lib/utils/class-order";
import { resilientFetch } from "@/lib/utils/resilient-fetch";
import { createTtlDedupCache } from "@/lib/utils/ttl-dedup-cache";
import {
  normalizeSubjectList,
  validateDateOfBirth,
} from "@/lib/validation";
import type { ApprovalStatus, UserProfile, UserRole } from "@/types/exam";
import type {
  AuditLogEntry,
  ClassChangeRequest,
  SchoolClass,
} from "@/types/teacher-portal";

const SAFE_ID_RE = /^[a-zA-Z0-9_.:@-]{1,128}$/;

export function cleanEnv(raw?: string): string {
  return cleanEnvString(raw);
}

export function getSupabaseServerCredentials(): {
  url: string;
  key: string;
  isServiceRole: boolean;
} | null {
  const url = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const serviceKey = cleanEnvString(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const anonKey = cleanEnvString(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const key = serviceKey || anonKey;
  if (!url || !key) return null;
  return {
    url,
    key,
    isServiceRole: Boolean(serviceKey),
  };
}

export async function serverSupabaseRest(
  pathAndQuery: string,
  init?: RequestInit
): Promise<Response> {
  const cfg = getSupabaseServerCredentials();
  if (!cfg) {
    throw new Error("Supabase server configuration is missing.");
  }
  const headers = new Headers(init?.headers);
  headers.set("apikey", cfg.key);
  headers.set("Authorization", `Bearer ${cfg.key}`);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const method = (init?.method ?? "GET").toUpperCase();
  const isRead = method === "GET" || method === "HEAD";
  return resilientFetch(`${cfg.url}/rest/v1/${pathAndQuery}`, {
    ...init,
    headers,
    cache: "no-store",
    // Keep total retry budget <= 18s for Cloudflare Workers
    timeoutMs: isRead ? 8_500 : 15_000,
    retries: isRead ? 1 : 0,
    retryDelaysMs: [300],
  });
}

/* -------------------------------------------------------------------------- */
/* Rate Limiting (In-Memory Window Guard)                                     */
/* -------------------------------------------------------------------------- */

const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

export function checkServerRateLimit(
  bucketKey: string,
  maxAttempts = 10,
  windowMs = 15 * 60 * 1000
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const existing = rateLimitBuckets.get(bucketKey);
  if (!existing || now >= existing.resetAt) {
    rateLimitBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (existing.count >= maxAttempts) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function getClientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    return fwd.split(",")[0]?.trim() || "unknown";
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

/* -------------------------------------------------------------------------- */
/* Scrypt Hashing & Constant-Time Verification                                */
/* -------------------------------------------------------------------------- */

export function hashSecretScrypt(secret: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(secret, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifySecretScrypt(secret: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, hexDigest] = parts;
  if (!salt || !hexDigest) return false;
  try {
    const expected = Buffer.from(hexDigest, "hex");
    const actual = scryptSync(secret, salt, 64);
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function safeCompareSecrets(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/* -------------------------------------------------------------------------- */
/* Firebase ID Token Verification & User Creation via Identity Toolkit        */
/* -------------------------------------------------------------------------- */

export interface VerifiedFirebaseIdentity {
  uid: string;
  email: string;
  displayName?: string;
}

export async function verifyFirebaseIdToken(
  idToken: string
): Promise<VerifiedFirebaseIdentity> {
  const apiKey = cleanEnv(process.env.NEXT_PUBLIC_FIREBASE_API_KEY);
  if (!apiKey) {
    throw new Error("Firebase API key is not configured on the server.");
  }
  const trimmed = idToken.trim();
  if (!trimmed) {
    throw Object.assign(new Error("Missing authentication token."), { status: 401 });
  }

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: trimmed }),
      cache: "no-store",
    }
  );

  const json = (await res.json().catch(() => ({}))) as {
    users?: Array<{ localId?: string; email?: string; displayName?: string }>;
    error?: { message?: string };
  };

  if (!res.ok || !Array.isArray(json.users) || json.users.length === 0) {
    throw Object.assign(
      new Error(json.error?.message || "Invalid or expired authentication session."),
      { status: 401 }
    );
  }

  const user = json.users[0];
  if (!user.localId || !SAFE_ID_RE.test(user.localId)) {
    throw Object.assign(new Error("Invalid Firebase user identifier."), { status: 401 });
  }

  return {
    uid: user.localId,
    email: (user.email ?? "").trim().toLowerCase(),
    displayName: user.displayName?.trim(),
  };
}

export async function verifyBearerRequest(
  req: Request
): Promise<VerifiedFirebaseIdentity> {
  const authHeader = req.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match?.[1]) {
    throw Object.assign(new Error("Authorization header with Bearer token is required."), {
      status: 401,
    });
  }
  return verifyFirebaseIdToken(match[1]);
}

export async function createFirebaseAuthUserServer(params: {
  email: string;
  password: string;
  displayName?: string;
}): Promise<{ uid: string; email: string }> {
  const apiKey = cleanEnv(process.env.NEXT_PUBLIC_FIREBASE_API_KEY);
  if (!apiKey) {
    throw new Error("Firebase API key is not configured on the server.");
  }

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: params.email.trim().toLowerCase(),
        password: params.password,
        displayName: params.displayName?.trim() || undefined,
        returnSecureToken: true,
      }),
      cache: "no-store",
    }
  );

  const json = (await res.json().catch(() => ({}))) as {
    localId?: string;
    email?: string;
    error?: { message?: string };
  };

  if (!res.ok || !json.localId) {
    const code = json.error?.message || "FIREBASE_SIGNUP_FAILED";
    if (code.includes("EMAIL_EXISTS")) {
      throw Object.assign(new Error("An account with this email already exists."), {
        status: 409,
      });
    }
    if (code.includes("WEAK_PASSWORD")) {
      throw Object.assign(new Error("Password must be at least 6 characters."), {
        status: 400,
      });
    }
    throw Object.assign(new Error(`Unable to provision Firebase user: ${code}`), {
      status: 400,
    });
  }

  return {
    uid: json.localId,
    email: (json.email ?? params.email).trim().toLowerCase(),
  };
}

/* -------------------------------------------------------------------------- */
/* Authoritative Profile Store & Schema-Resilient Mapper                      */
/* -------------------------------------------------------------------------- */

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export interface ServerProfileRow {
  uid: string;
  email: string | null;
  display_name: string | null;
  face_descriptor: unknown;
  updated_at: string | null;
  role?: string | null;
  approval_status?: string | null;
  must_change_password?: boolean | null;
  phone?: string | null;
  phone_verified?: boolean | null;
  email_verified?: boolean | null;
  father_name?: string | null;
  father_phone?: string | null;
  father_phone_verified?: boolean | null;
  dob?: string | null;
  class_id?: string | null;
  class_name?: string | null;
  student_code?: string | null;
  subjects?: unknown;
  authorized_class_ids?: unknown;
  institute_id?: string | null;
  photo_url?: string | null;
  created_at?: string | null;
  last_login_at?: string | null;
}

export function mapServerProfileRow(row: ServerProfileRow): UserProfile {
  const faceDescriptor = parseFaceDescriptorVector(row.face_descriptor);
  const env = isPlainObject(row.face_descriptor) ? row.face_descriptor : {};

  const rawRole =
    row.role ?? (typeof env.role === "string" ? env.role : null) ?? "student";
  const role: UserRole =
    rawRole === "admin" || rawRole === "teacher" || rawRole === "student"
      ? rawRole
      : "student";

  const rawApproval =
    row.approval_status ??
    (typeof env.approvalStatus === "string" ? env.approvalStatus : null) ??
    "approved";
  const approvalStatus: ApprovalStatus =
    rawApproval === "approved" ||
    rawApproval === "pending_approval" ||
    rawApproval === "rejected" ||
    rawApproval === "suspended"
      ? rawApproval
      : "approved";

  const rawSubjects = Array.isArray(row.subjects)
    ? row.subjects
    : Array.isArray(env.subjects)
      ? env.subjects
      : [];
  const subjects = normalizeSubjectList(rawSubjects.map(String));

  const rawAuthorized = Array.isArray(row.authorized_class_ids)
    ? row.authorized_class_ids
    : Array.isArray(env.authorizedClassIds)
      ? env.authorizedClassIds
      : [];
  const authorizedClassIds = Array.from(
    new Set(rawAuthorized.map((x) => String(x ?? "").trim()).filter(Boolean))
  );

  const dobRaw =
    typeof row.dob === "string"
      ? row.dob
      : typeof env.dob === "string"
        ? env.dob
        : null;
  const dobNormalized =
    dobRaw && validateDateOfBirth(dobRaw.slice(0, 10)).valid
      ? dobRaw.slice(0, 10)
      : dobRaw
        ? dobRaw.slice(0, 10)
        : null;

  return {
    uid: row.uid,
    name: row.display_name?.trim() || row.email?.split("@")[0] || "User",
    email: (row.email || "").trim().toLowerCase(),
    role,
    approvalStatus,
    mustChangePassword: Boolean(
      row.must_change_password ?? env.mustChangePassword ?? false
    ),
    phone:
      (typeof row.phone === "string" && row.phone.trim()) ||
      (typeof env.phone === "string" && env.phone.trim()) ||
      null,
    phoneVerified: Boolean(row.phone_verified ?? env.phoneVerified ?? false),
    emailVerified: Boolean(row.email_verified ?? env.emailVerified ?? false),
    fatherName:
      (typeof row.father_name === "string" && row.father_name.trim()) ||
      (typeof env.fatherName === "string" && env.fatherName.trim()) ||
      null,
    fatherPhone:
      (typeof row.father_phone === "string" && row.father_phone.trim()) ||
      (typeof env.fatherPhone === "string" && env.fatherPhone.trim()) ||
      null,
    fatherPhoneVerified: Boolean(
      row.father_phone_verified ?? env.fatherPhoneVerified ?? false
    ),
    dob: dobNormalized,
    classId:
      (typeof row.class_id === "string" && row.class_id.trim()) ||
      (typeof env.classId === "string" && env.classId.trim()) ||
      null,
    className:
      (typeof row.class_name === "string" && row.class_name.trim()) ||
      (typeof env.className === "string" && env.className.trim()) ||
      null,
    studentCode:
      (typeof row.student_code === "string" && row.student_code.trim()) ||
      (typeof env.studentCode === "string" && env.studentCode.trim()) ||
      null,
    subjects,
    authorizedClassIds,
    photoUrl:
      (typeof row.photo_url === "string" && row.photo_url.trim()) ||
      (typeof env.photoUrl === "string" && env.photoUrl.trim()) ||
      null,
    faceDescriptor,
    instituteId:
      (typeof row.institute_id === "string" && row.institute_id.trim()) ||
      (typeof env.instituteId === "string" && env.instituteId.trim()) ||
      null,
    createdAt: row.created_at ?? env.createdAt ?? row.updated_at ?? null,
    updatedAt: row.updated_at ?? null,
    lastLoginAt: row.last_login_at ?? env.lastLoginAt ?? null,
  };
}

const PROFILE_SUMMARY_COLUMNS =
  "uid,email,display_name,role,approval_status,must_change_password,phone,phone_verified,email_verified,father_name,father_phone,father_phone_verified,dob,class_id,class_name,student_code,subjects,authorized_class_ids,institute_id,created_at,updated_at,last_login_at";
const PROFILE_WITH_PHOTO_COLUMNS = `${PROFILE_SUMMARY_COLUMNS},photo_url`;
const PROFILE_FULL_COLUMNS = `${PROFILE_WITH_PHOTO_COLUMNS},face_descriptor`;
const PROFILE_LEGACY_COLUMNS = "uid,email,display_name,updated_at";

export interface ProfileQueryOptions {
  includeBiometrics?: boolean;
  includePhoto?: boolean;
}

function getProfileSelectColumns(options?: ProfileQueryOptions): string {
  // HARD EGRESS GUARD: Default strictly to lightweight summary columns.
  // Callers must explicitly opt in to `includeBiometrics: true` or `includePhoto: true`
  // ONLY for single-student biometric/merge operations.
  const includeBiometrics = options?.includeBiometrics === true;
  const includePhoto = options?.includePhoto === true;
  if (includeBiometrics && includePhoto) return PROFILE_FULL_COLUMNS;
  if (includeBiometrics) return `${PROFILE_SUMMARY_COLUMNS},face_descriptor`;
  if (includePhoto) return PROFILE_WITH_PHOTO_COLUMNS;
  return PROFILE_SUMMARY_COLUMNS;
}

function isMissingColumnResponse(status: number, text: string): boolean {
  return (
    status === 400 ||
    text.includes("column") ||
    text.includes("PGRST204")
  );
}

const serverProfileCache = createTtlDedupCache<UserProfile | null>({
  ttlMs: 60_000,
  maxEntries: 500,
});

export function invalidateServerProfileCache(uid: string): void {
  const clean = uid.trim();
  if (!clean) return;
  serverProfileCache.delete(clean);
}

export function clearServerProfileCache(): void {
  serverProfileCache.clear();
}

function cloneSummaryProfile(profile: UserProfile | null): UserProfile | null {
  if (!profile) return null;
  return {
    ...profile,
    subjects: Array.isArray(profile.subjects) ? [...profile.subjects] : [],
    authorizedClassIds: Array.isArray(profile.authorizedClassIds)
      ? [...profile.authorizedClassIds]
      : [],
    faceDescriptor: null,
    photoUrl: null,
  };
}

async function loadServerProfileFromDb(
  uid: string,
  options?: ProfileQueryOptions
): Promise<UserProfile | null> {
  const selectCols = getProfileSelectColumns(options);
  let res = await serverSupabaseRest(
    `student_profiles?uid=eq.${encodeURIComponent(uid)}&select=${selectCols}&limit=1`
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    if (isMissingColumnResponse(res.status, errText)) {
      res = await serverSupabaseRest(
        `student_profiles?uid=eq.${encodeURIComponent(uid)}&select=${PROFILE_LEGACY_COLUMNS}&limit=1`
      );
      if (!res.ok) {
        throw new Error(`Failed to fetch user profile (status ${res.status}).`);
      }
    } else {
      throw new Error(`Failed to fetch user profile (status ${res.status}).`);
    }
  }
  const rows = (await res.json()) as ServerProfileRow[];
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const row = rows[0];
  const mapped = mapServerProfileRow(row);
  if (options?.includeBiometrics !== true) mapped.faceDescriptor = null;
  if (options?.includePhoto !== true) mapped.photoUrl = null;
  return mapped;
}

export async function fetchServerProfile(
  uid: string,
  options?: ProfileQueryOptions
): Promise<UserProfile | null> {
  const cleanUid = uid.trim();
  if (!SAFE_ID_RE.test(cleanUid)) return null;
  const wantsBlob =
    options?.includeBiometrics === true || options?.includePhoto === true;
  if (wantsBlob) {
    return loadServerProfileFromDb(cleanUid, options);
  }
  const cached = await serverProfileCache.getOrLoad(cleanUid, () =>
    loadServerProfileFromDb(cleanUid, {
      includeBiometrics: false,
      includePhoto: false,
    })
  );
  return cloneSummaryProfile(cached);
}

export async function fetchAllServerProfiles(
  roleFilter?: UserRole,
  options?: ProfileQueryOptions
): Promise<UserProfile[]> {
  // NEVER fetch photo_url or face_descriptor blobs in bulk list queries.
  const effectiveOpts: ProfileQueryOptions = {
    includeBiometrics: false,
    includePhoto: false,
  };
  void options;
  const selectCols = getProfileSelectColumns(effectiveOpts);
  const roleClause = roleFilter
    ? `or=(role.eq.${encodeURIComponent(roleFilter)},role.is.null)&`
    : "";
  let res = await serverSupabaseRest(
    `student_profiles?${roleClause}select=${selectCols}&order=updated_at.desc`
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    if (isMissingColumnResponse(res.status, errText)) {
      res = await serverSupabaseRest(
        `student_profiles?select=${PROFILE_LEGACY_COLUMNS}&order=updated_at.desc`
      );
      if (!res.ok) {
        throw new Error(`Failed to list profiles (status ${res.status}).`);
      }
    } else {
      throw new Error(`Failed to list profiles (status ${res.status}).`);
    }
  }
  const rows = (await res.json()) as ServerProfileRow[];
  const mapped = (Array.isArray(rows) ? rows : []).map((row) => {
    const profile = mapServerProfileRow(row);
    if (effectiveOpts.includeBiometrics === false) profile.faceDescriptor = null;
    if (effectiveOpts.includePhoto === false) profile.photoUrl = null;
    return profile;
  });
  return roleFilter ? mapped.filter((p) => p.role === roleFilter) : mapped;
}

export async function upsertServerProfile(
  profile: Omit<UserProfile, "updatedAt">,
  options?: { updateBiometrics?: boolean; updatePhoto?: boolean }
): Promise<UserProfile> {
  const nowIso = new Date().toISOString();
  const rawPhoto = typeof profile.photoUrl === "string" ? profile.photoUrl.trim() : "";
  // Never overwrite a real stored photo_url with our own proxy URL (/api/media/avatar/...)
  const isProxyAvatarUrl = rawPhoto.startsWith("/api/media/avatar/");
  const clampedPhoto =
    rawPhoto && !isProxyAvatarUrl && rawPhoto.length <= 180_000
      ? rawPhoto
      : null;

  const normalizedSubjects = normalizeSubjectList(profile.subjects ?? []);
  const normalizedAuthClasses = Array.from(new Set(profile.authorizedClassIds ?? []));
  const parsedDescriptor = parseFaceDescriptorVector(profile.faceDescriptor);

  // Full institutional row writes dedicated columns and keeps face_descriptor & photo_url
  // untouched when routine non-biometric/non-photo profile fields are edited.
  const fullRow: Record<string, unknown> = {
    uid: profile.uid,
    email: profile.email.trim().toLowerCase(),
    display_name: profile.name.trim(),
    role: profile.role,
    approval_status: profile.approvalStatus ?? "approved",
    must_change_password: Boolean(profile.mustChangePassword),
    phone: profile.phone ?? null,
    phone_verified: Boolean(profile.phoneVerified),
    email_verified: Boolean(profile.emailVerified),
    father_name: profile.fatherName ?? null,
    father_phone: profile.fatherPhone ?? null,
    father_phone_verified: Boolean(profile.fatherPhoneVerified),
    dob: profile.dob ?? null,
    class_id: profile.classId ?? null,
    class_name: profile.className ?? null,
    student_code: profile.studentCode ?? null,
    subjects: normalizedSubjects,
    authorized_class_ids: normalizedAuthClasses,
    institute_id: profile.instituteId ?? null,
    updated_at: nowIso,
    last_login_at: nowIso,
  };

  // ZERO DATA LOSS: only write photo_url when explicitly updating the photo or providing a non-null real photo
  if (options?.updatePhoto === true) {
    if (!isProxyAvatarUrl) {
      fullRow.photo_url = clampedPhoto;
    }
  } else if (options?.updatePhoto !== false && clampedPhoto) {
    fullRow.photo_url = clampedPhoto;
  }

  if (options?.updateBiometrics !== false && parsedDescriptor) {
    fullRow.face_descriptor = parsedDescriptor;
  }

  let res = await serverSupabaseRest("student_profiles?on_conflict=uid", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(fullRow),
  });

  // Fallback for pre-migration databases where extended columns don't exist yet
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 400 || text.includes("column") || text.includes("PGRST204")) {
      const existing =
        parsedDescriptor && options?.updatePhoto === true
          ? null
          : await fetchServerProfile(profile.uid, {
              includeBiometrics: !parsedDescriptor,
              includePhoto: options?.updatePhoto !== true,
            }).catch(() => null);
      const preservedDescriptor = parsedDescriptor ?? existing?.faceDescriptor ?? null;
      const preservedPhoto =
        options?.updatePhoto === true
          ? isProxyAvatarUrl
            ? existing?.photoUrl ?? null
            : clampedPhoto
          : clampedPhoto ?? existing?.photoUrl ?? null;
      const packedEnvelope = {
        __packedProfile: true,
        descriptor: preservedDescriptor,
        role: profile.role,
        approvalStatus: profile.approvalStatus ?? "approved",
        mustChangePassword: Boolean(profile.mustChangePassword),
        phone: profile.phone ?? null,
        phoneVerified: Boolean(profile.phoneVerified),
        fatherName: profile.fatherName ?? null,
        fatherPhone: profile.fatherPhone ?? null,
        fatherPhoneVerified: Boolean(profile.fatherPhoneVerified),
        dob: profile.dob ?? null,
        classId: profile.classId ?? null,
        className: profile.className ?? null,
        studentCode: profile.studentCode ?? null,
        subjects: normalizedSubjects,
        authorizedClassIds: normalizedAuthClasses,
        photoUrl: preservedPhoto,
        instituteId: profile.instituteId ?? null,
        createdAt:
          typeof profile.createdAt === "string" || typeof profile.createdAt === "number"
            ? profile.createdAt
            : nowIso,
        lastLoginAt: profile.lastLoginAt ?? nowIso,
      };
      const legacyRow = {
        uid: profile.uid,
        email: profile.email.trim().toLowerCase(),
        display_name: profile.name.trim(),
        face_descriptor: packedEnvelope,
        updated_at: nowIso,
      };
      res = await serverSupabaseRest("student_profiles?on_conflict=uid", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify(legacyRow),
      });
    } else {
      throw new Error(`Unable to save user profile (status ${res.status}): ${text}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Unable to save user profile (status ${res.status}): ${errText}`);
  }

  invalidateServerProfileCache(profile.uid);

  const rows = (await res.json()) as ServerProfileRow[];
  if (Array.isArray(rows) && rows.length > 0) {
    return mapServerProfileRow(rows[0]);
  }
  return { ...profile, updatedAt: nowIso };
}

export async function requireAuthorizedProfile(
  req: Request,
  options?: {
    allowedRoles?: UserRole[];
    allowPendingTeacher?: boolean;
  }
): Promise<{ identity: VerifiedFirebaseIdentity; profile: UserProfile }> {
  const identity = await verifyBearerRequest(req);
  const profile = await fetchServerProfile(identity.uid, {
    includeBiometrics: false,
    includePhoto: false,
  });
  if (!profile) {
    throw Object.assign(new Error("User profile record not found."), { status: 403 });
  }
  if (profile.approvalStatus === "suspended" || profile.approvalStatus === "rejected") {
    throw Object.assign(
      new Error("Your account access has been suspended or rejected by an administrator."),
      { status: 403 }
    );
  }
  if (
    profile.role === "teacher" &&
    profile.approvalStatus === "pending_approval" &&
    !options?.allowPendingTeacher
  ) {
    throw Object.assign(
      new Error("Teacher account is awaiting administrator approval."),
      { status: 403 }
    );
  }
  if (options?.allowedRoles && !options.allowedRoles.includes(profile.role)) {
    throw Object.assign(
      new Error(`Access denied. Required role: ${options.allowedRoles.join(" or ")}.`),
      { status: 403 }
    );
  }
  return { identity, profile };
}

/* -------------------------------------------------------------------------- */
/* Server Classes, Class Requests & Audit Log Helpers                         */
/* -------------------------------------------------------------------------- */

export async function fetchServerClasses(): Promise<{
  classes: SchoolClass[];
  schemaMissing: boolean;
}> {
  if (!getSupabaseServerCredentials()) {
    return { classes: [], schemaMissing: true };
  }
  try {
    const res = await serverSupabaseRest(
      "school_classes?select=id,name,section,academic_year,color_tone,teacher_ids,subject_ids,student_ids,is_active,created_by,created_at,updated_at&is_active=eq.true&order=name.asc"
    );
    if (!res.ok) {
      if (res.status === 404 || res.status === 400) {
        return { classes: [], schemaMissing: true };
      }
      const txt = await res.text().catch(() => "");
      if (txt.includes("PGRST205") || txt.includes("does not exist")) {
        return { classes: [], schemaMissing: true };
      }
      throw new Error(`Unable to fetch school classes (status ${res.status}).`);
    }
  const rows = (await res.json()) as Array<{
    id: string;
    name: string;
    section?: string | null;
    academic_year?: string | null;
    color_tone?: SchoolClass["colorTone"];
    teacher_ids?: unknown;
    subject_ids?: unknown;
    student_ids?: unknown;
    is_active?: boolean;
    created_by?: string | null;
    created_at?: string | null;
    updated_at?: string | null;
  }>;

  const classes: SchoolClass[] = (Array.isArray(rows) ? rows : []).map((r) => {
    const teacherIds = Array.isArray(r.teacher_ids) ? r.teacher_ids.map(String) : [];
    return {
      id: r.id,
      name: r.name,
      section: r.section ?? undefined,
      academicYear: r.academic_year ?? undefined,
      colorTone: r.color_tone ?? "indigo",
      teacherId: teacherIds[0] ?? r.created_by ?? undefined,
      teacherIds,
      subjectIds: Array.isArray(r.subject_ids) ? r.subject_ids.map(String) : [],
      studentIds: Array.isArray(r.student_ids) ? r.student_ids.map(String) : [],
      isActive: r.is_active !== false,
      createdAt: r.created_at ?? new Date().toISOString(),
      updatedAt: r.updated_at ?? undefined,
    };
  });

    return { classes: sortSchoolClasses(classes), schemaMissing: false };
  } catch (err) {
    console.warn(
      "[fetchServerClasses] Degraded class fetch:",
      err instanceof Error ? err.message : err
    );
    return { classes: [], schemaMissing: true };
  }
}

export async function recordAuditLogServer(params: {
  actorUid: string;
  actorRole: string;
  actorName?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  // Never persist secrets, tokens, or passwords in audit logs
  const scrubbedMeta: Record<string, unknown> = {};
  if (params.metadata) {
    for (const [k, v] of Object.entries(params.metadata)) {
      const lower = k.toLowerCase();
      if (
        lower.includes("password") ||
        lower.includes("secret") ||
        lower.includes("token") ||
        lower.includes("key")
      ) {
        continue;
      }
      scrubbedMeta[k] = v;
    }
  }

  const row: Record<string, unknown> = {
    id: `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    actor_uid: params.actorUid,
    actor_role: params.actorRole,
    actor_name: params.actorName ?? null,
    action: params.action,
    target_type: params.targetType,
    target_id: params.targetId ?? null,
    summary: params.summary,
    metadata: scrubbedMeta,
    created_at: new Date().toISOString(),
  };

  try {
    await serverSupabaseRest("audit_logs", {
      method: "POST",
      body: JSON.stringify(row),
    });
  } catch {
    // Non-fatal if audit_logs table is pending SQL migration
  }
}

export async function fetchAuditLogsServer(limit = 100): Promise<AuditLogEntry[]> {
  const res = await serverSupabaseRest(
    `audit_logs?select=id,actor_uid,actor_role,actor_name,action,target_type,target_id,summary,metadata,created_at&order=created_at.desc&limit=${Math.min(500, Math.max(1, limit))}`
  );
  if (!res.ok) return [];
  const rows = (await res.json()) as Array<{
    id: string;
    actor_uid: string;
    actor_role: string;
    actor_name?: string | null;
    action: string;
    target_type: string;
    target_id?: string | null;
    summary: string;
    metadata?: Record<string, unknown>;
    created_at: string;
  }>;
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => ({
    id: r.id,
    actorUid: r.actor_uid,
    actorRole: r.actor_role,
    actorName: r.actor_name ?? null,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id ?? null,
    summary: r.summary,
    metadata: r.metadata ?? {},
    createdAt: r.created_at,
  }));
}

export async function fetchClassChangeRequestsServer(
  studentUid?: string
): Promise<ClassChangeRequest[]> {
  const filter = studentUid
    ? `student_uid=eq.${encodeURIComponent(studentUid)}&`
    : "";
  const res = await serverSupabaseRest(
    `class_change_requests?${filter}select=id,student_uid,student_name,from_class_id,from_class_name,to_class_id,to_class_name,reason,status,reviewed_by,reviewed_by_name,reviewed_at,review_notes,created_at&order=created_at.desc&limit=200`
  );
  if (!res.ok) return [];
  const rows = (await res.json()) as Array<{
    id: string;
    student_uid: string;
    student_name?: string | null;
    from_class_id?: string | null;
    from_class_name?: string | null;
    to_class_id: string;
    to_class_name?: string | null;
    reason?: string | null;
    status: "pending" | "approved" | "rejected";
    reviewed_by?: string | null;
    reviewed_by_name?: string | null;
    reviewed_at?: string | null;
    review_notes?: string | null;
    created_at: string;
  }>;
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => ({
    id: r.id,
    studentUid: r.student_uid,
    studentName: r.student_name ?? "Student",
    fromClassId: r.from_class_id ?? null,
    fromClassName: r.from_class_name ?? null,
    toClassId: r.to_class_id,
    toClassName: r.to_class_name ?? null,
    reason: r.reason ?? null,
    status: r.status,
    reviewedBy: r.reviewed_by ?? null,
    reviewedByName: r.reviewed_by_name ?? null,
    reviewedAt: r.reviewed_at ?? null,
    reviewNotes: r.review_notes ?? null,
    createdAt: r.created_at,
  }));
}
