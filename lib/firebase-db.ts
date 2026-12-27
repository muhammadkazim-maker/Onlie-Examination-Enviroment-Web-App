import { getFirebaseAuth } from "@/lib/firebase";
import { supabase } from "@/lib/supabase";
import {
  getCachedExam,
  invalidateCachedExam,
  isTransientNetworkError,
  readOfflineQueue,
  setCachedExam,
  withExponentialBackoff,
  writeOfflineQueue,
  type QueuedMutation,
} from "@/lib/resilient-network";
import { generateId, toEpochMs } from "@/lib/utils";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";
import { normalizeSharedContextFields } from "@/lib/utils/shared-context";
import { classifyExamComposition } from "@/lib/utils/exam-grading";
import { buildAvatarUrl } from "@/lib/utils/avatar-url";
import { createTtlDedupCache } from "@/lib/utils/ttl-dedup-cache";
import {
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
} from "@/lib/utils/safe-storage";
import {
  evaluateAttempt,
  normalizeQuestionToPortal,
} from "@/lib/exam-grading";
import {
  buildAntiPatternSessionLayout,
  enforceTwoPhaseOnSavedOrder,
} from "@/lib/mcq-randomizer";
import { parseFaceDescriptorVector } from "@/lib/face-vector";
import {
  evaluateExamScheduleWindow,
  isExamOwnedByTeacher,
} from "@/lib/exam-scheduling";
import { normalizeSubjectList } from "@/lib/validation";
import {
  clampResumedQuestionIndex,
  evaluateRetakeEligibility,
  isAttemptTerminatedForRetake,
  resolveExamRetakePolicy,
  resolveResumedRemainingSeconds,
} from "@/lib/utils/retake-policy";
import {
  isAttemptTerminated,
  type ApprovalStatus,
  type AttemptStatus,
  type BaselineLocation,
  type ExamAttempt,
  type ExamDoc,
  type ExamQuestion,
  type ExamStatus,
  type ProctoringLiveState,
  type TeacherWarning,
  type UserProfile,
  type UserRole,
  type ViolationDoc,
  type ViolationLogEntry,
  type ViolationSeverity,
  type ViolationType,
} from "@/types/exam";
import type { AttemptGradingSummary } from "@/types/teacher-portal";

export type Unsubscribe = () => void;
export { parseFaceDescriptorVector };

const MAX_INLINE_IMAGE_CHARS = 180_000;

interface StudentProfileRow {
  uid: string;
  email: string | null;
  email_verified?: boolean | null;
  display_name: string | null;
  face_descriptor?: unknown;
  updated_at: string | null;
  role?: string | null;
  approval_status?: string | null;
  must_change_password?: boolean | null;
  phone?: string | null;
  phone_verified?: boolean | null;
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

interface PackedFaceDescriptorEnvelope {
  __packedProfile?: boolean;
  descriptor?: number[] | null;
  role?: UserRole;
  approvalStatus?: ApprovalStatus;
  mustChangePassword?: boolean;
  emailVerified?: boolean;
  phone?: string | null;
  phoneVerified?: boolean;
  fatherName?: string | null;
  fatherPhone?: string | null;
  fatherPhoneVerified?: boolean;
  dob?: string | null;
  classId?: string | null;
  className?: string | null;
  studentCode?: string | null;
  subjects?: string[];
  authorizedClassIds?: string[];
  photoUrl?: string | null;
  instituteId?: string | null;
  createdAt?: string | number | null;
  lastLoginAt?: string | number | null;
}

interface ExamRow {
  id: string;
  title: string;
  description: string | null;
  duration_minutes: number | null;
  questions?: unknown;
  questions_meta_obj?: unknown;
  questions_meta_arr?: unknown;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

interface ExamMetaPayload {
  status?: ExamStatus;
  passingScorePercent?: number;
  maxStrikes?: number;
  gracePeriodSec?: number;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  createdByName?: string | null;
  ownerTeacherId?: string | null;
  ownerTeacherName?: string | null;
  createdByAdminId?: string | null;
  publishedByAdminId?: string | null;
  publishedOnBehalfOfTeacher?: boolean;
  subject?: string;
  syllabus?: string;
  assignedClassIds?: string[];
  assignedStudentIds?: string[];
  totalMarks?: number;
  resultReleasePolicy?: "mcq_immediate_final_manual" | "auto_when_complete";
  allowRetake?: boolean;
  allowRetakes?: boolean;
  maxAttempts?: number | null;
  completionRetakesAllowed?: number;
  terminationRetakesAllowed?: number;
  resumeFromTerminatedQuestion?: boolean;
  answerReviewPolicy?: "after_final_release" | "scores_only";
  passingScoreVisible?: boolean;
  instructions?: string[];
  securitySettings?: ExamDoc["securitySettings"];
  reminderSettings?: ExamDoc["reminderSettings"];
  publishedAt?: string | null;
  completedAt?: string | null;
  scheduledAt?: string | null;
  scheduledEndAt?: string | null;
  sourcePdfMeta?: ExamDoc["sourcePdfMeta"];
  questionCount?: number;
  mcqCount?: number;
  writtenCount?: number;
  isMcqOnly?: boolean;
}

interface AttemptRow {
  id: string;
  exam_id: string;
  student_uid: string;
  student_name: string | null;
  student_email: string | null;
  status: string | null;
  strikes: number | null;
  identity_strikes: number | null;
  answers?: unknown;
  score: number | string | null;
  termination_reason: string | null;
  teacher_command: string | null;
  started_at: string | null;
  submitted_at: string | null;
  updated_at: string | null;
  // Compact scalar JSON projections from answers->_meta (ZERO answer maps, written essays, or photos)
  meta_exam_title?: string | null;
  meta_attempt_number?: string | number | null;
  meta_correct_count?: string | number | null;
  meta_total_questions?: string | number | null;
  meta_passed?: string | boolean | null;
  meta_mcq_score?: string | number | null;
  meta_mcq_max_marks?: string | number | null;
  meta_mcq_percentage?: string | number | null;
  meta_mcq_correct_count?: string | number | null;
  meta_mcq_incorrect_count?: string | number | null;
  meta_unanswered_mcq_count?: string | number | null;
  meta_written_marks_awarded?: string | number | null;
  meta_written_max_marks?: string | number | null;
  meta_grading_status?: string | null;
  meta_result_release_status?: string | null;
  meta_final_score?: string | number | null;
  meta_final_percentage?: string | number | null;
  meta_final_passed?: string | boolean | null;
  meta_finalized_by?: string | null;
  meta_finalized_by_name?: string | null;
  meta_finalized_at?: string | null;
  meta_retake_reason?: string | null;
  meta_last_question_index?: string | number | null;
  meta_remaining_seconds?: string | number | null;
  meta_resumed_from_attempt_id?: string | null;
  retake_reason?: string | null;
  last_question_index?: number | null;
  remaining_seconds?: number | null;
  resumed_from_attempt_id?: string | null;
}

interface AttemptAnswersMeta {
  examTitle?: string;
  attemptNumber?: number;
  studentPhotoUrl?: string | null;
  correctCount?: number;
  totalQuestions?: number;
  passed?: boolean;
  faceStrikes?: number;
  audioStrikes?: number;
  deviceStrikes?: number;
  locationStrikes?: number;
  baselineLocation?: BaselineLocation | null;
  currentQuestionIndex?: number;
  markedForReview?: string[];
  questionOrder?: string[];
  optionOrders?: Record<string, number[]>;
  optionOrderByQuestionId?: Record<string, string[]>;
  proctoringStatus?: ProctoringLiveState;
  liveFrameDataUrl?: string | null;
  liveFrameUpdatedAt?: number | null;
  violationLog?: ViolationLogEntry[];
  answersByOptionId?: Record<string, string>;
  writtenAnswers?: Record<string, string>;
  writtenGrades?: ExamAttempt["writtenGrades"];
  mcqScore?: number;
  mcqMaxMarks?: number;
  mcqPercentage?: number;
  mcqCorrectCount?: number;
  mcqIncorrectCount?: number;
  unansweredMcqCount?: number;
  writtenMarksAwarded?: number;
  writtenMaxMarks?: number;
  gradingStatus?: ExamAttempt["gradingStatus"];
  resultReleaseStatus?: ExamAttempt["resultReleaseStatus"];
  finalScore?: number | null;
  finalPercentage?: number | null;
  finalPassed?: boolean | null;
  finalizedBy?: string | null;
  finalizedByName?: string | null;
  finalizedAt?: string | null;
  retakeReason?: "completion" | "termination" | null;
  lastQuestionIndex?: number | null;
  remainingSeconds?: number | null;
  resumedFromAttemptId?: string | null;
  resumedFromQuestionNumber?: number | null;
}

const VIOLATION_METADATA_COLUMNS =
  "id, attempt_id, exam_id, student_uid, student_name, type, message, created_at";
// Full single-attempt detail columns (used ONLY when opening/grading/saving an individual attempt)
const ATTEMPT_SELECT_COLUMNS =
  "id, exam_id, student_uid, student_name, student_email, status, strikes, identity_strikes, answers, score, termination_reason, teacher_command, started_at, submitted_at, updated_at";
// Lightweight scalar-only columns for ALL live polling loops (ZERO answers/questions/photo/snapshot blobs!)
const ATTEMPT_POLL_METADATA_COLUMNS =
  "id, exam_id, student_uid, student_name, student_email, status, strikes, identity_strikes, score, termination_reason, teacher_command, started_at, submitted_at, updated_at";
// Compact scalar summary projection for one-shot Student/Teacher attempt list views (ZERO answer maps/written essays/order/photos!)
const ATTEMPT_LIST_SUMMARY_COLUMNS = [
  ATTEMPT_POLL_METADATA_COLUMNS,
  "meta_exam_title:answers->_meta->>examTitle",
  "meta_attempt_number:answers->_meta->>attemptNumber",
  "meta_correct_count:answers->_meta->>correctCount",
  "meta_total_questions:answers->_meta->>totalQuestions",
  "meta_passed:answers->_meta->>passed",
  "meta_mcq_score:answers->_meta->>mcqScore",
  "meta_mcq_max_marks:answers->_meta->>mcqMaxMarks",
  "meta_mcq_percentage:answers->_meta->>mcqPercentage",
  "meta_mcq_correct_count:answers->_meta->>mcqCorrectCount",
  "meta_mcq_incorrect_count:answers->_meta->>mcqIncorrectCount",
  "meta_unanswered_mcq_count:answers->_meta->>unansweredMcqCount",
  "meta_written_marks_awarded:answers->_meta->>writtenMarksAwarded",
  "meta_written_max_marks:answers->_meta->>writtenMaxMarks",
  "meta_grading_status:answers->_meta->>gradingStatus",
  "meta_result_release_status:answers->_meta->>resultReleaseStatus",
  "meta_final_score:answers->_meta->>finalScore",
  "meta_final_percentage:answers->_meta->>finalPercentage",
  "meta_final_passed:answers->_meta->>finalPassed",
  "meta_finalized_by:answers->_meta->>finalizedBy",
  "meta_finalized_by_name:answers->_meta->>finalizedByName",
  "meta_finalized_at:answers->_meta->>finalizedAt",
  "meta_retake_reason:answers->_meta->>retakeReason",
  "meta_last_question_index:answers->_meta->>lastQuestionIndex",
  "meta_remaining_seconds:answers->_meta->>remainingSeconds",
  "meta_resumed_from_attempt_id:answers->_meta->>resumedFromAttemptId",
].join(", ");
// Default profile columns strictly exclude face_descriptor (legacy packed Base64 photos) & photo_url
const STUDENT_PROFILE_FULL_COLUMNS =
  "uid, email, email_verified, display_name, updated_at, role, approval_status, must_change_password, phone, phone_verified, father_name, father_phone, father_phone_verified, dob, class_id, class_name, student_code, subjects, authorized_class_ids, institute_id, created_at, last_login_at";
const STUDENT_PROFILE_LEGACY_COLUMNS =
  "uid, email, display_name, updated_at";

const BIO_CACHE_PREFIX = "hes_bio_vec_";
const bioMemoryCache = new Map<string, number[] | null>();

const clientProfileCache = createTtlDedupCache<UserProfile | null>({
  ttlMs: 60_000,
  maxEntries: 200,
});
const examListDedupCache = createTtlDedupCache<ExamDoc[]>({
  ttlMs: 45_000,
  maxEntries: 50,
});
const examByIdDedupCache = createTtlDedupCache<ExamDoc | null>({
  ttlMs: 120_000,
  maxEntries: 50,
});
const attemptListDedupCache = createTtlDedupCache<ExamAttempt[]>({
  ttlMs: 45_000,
  maxEntries: 100,
});
const violationListDedupCache = createTtlDedupCache<ViolationDoc[]>({
  ttlMs: 30_000,
  maxEntries: 50,
});

function cloneClientProfile(profile: UserProfile | null): UserProfile | null {
  if (!profile) return null;
  return {
    ...profile,
    subjects: Array.isArray(profile.subjects) ? [...profile.subjects] : [],
    authorizedClassIds: Array.isArray(profile.authorizedClassIds)
      ? [...profile.authorizedClassIds]
      : [],
    faceDescriptor: null,
    photoUrl: buildAvatarUrl(profile.uid),
  };
}

export function clearClientProfileCache(uid?: string): void {
  const clean = typeof uid === "string" ? uid.trim() : "";
  if (clean) {
    clientProfileCache.delete(clean);
    clearCachedBioVector(clean);
    return;
  }
  clientProfileCache.clear();
  examListDedupCache.clear();
  examByIdDedupCache.clear();
  attemptListDedupCache.clear();
  violationListDedupCache.clear();
  bioMemoryCache.clear();
}

export function invalidateExamListCache(): void {
  examListDedupCache.clear();
  examByIdDedupCache.clear();
}

function readCachedBioVector(uid: string): { hit: boolean; vector: number[] | null } {
  const key = uid.trim();
  if (!key) return { hit: false, vector: null };
  if (bioMemoryCache.has(key)) {
    return { hit: true, vector: bioMemoryCache.get(key) ?? null };
  }
  const raw = safeStorageGet(`${BIO_CACHE_PREFIX}${key}`, "session");
  if (!raw) return { hit: false, vector: null };
  if (raw === "none") {
    bioMemoryCache.set(key, null);
    return { hit: true, vector: null };
  }
  try {
    const parsed = parseFaceDescriptorVector(JSON.parse(raw));
    if (parsed && parsed.length === 128) {
      bioMemoryCache.set(key, parsed);
      return { hit: true, vector: parsed };
    }
  } catch {
    // Ignore malformed cache entry
  }
  return { hit: false, vector: null };
}

function writeCachedBioVector(uid: string, vector: number[] | null): void {
  const key = uid.trim();
  if (!key) return;
  const clean = vector && vector.length === 128 ? vector : null;
  bioMemoryCache.set(key, clean);
  safeStorageSet(
    `${BIO_CACHE_PREFIX}${key}`,
    clean ? JSON.stringify(clean) : "none",
    "session"
  );
}

function clearCachedBioVector(uid: string): void {
  const key = uid.trim();
  if (!key) return;
  bioMemoryCache.delete(key);
  safeStorageRemove(`${BIO_CACHE_PREFIX}${key}`, "session");
}

async function purgeEdgeResourceBestEffort(path: string): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const { getFirebaseAuth } = await import("@/lib/firebase");
    const token = await getFirebaseAuth().currentUser?.getIdToken().catch(() => null);
    if (!token) return;
    await fetch(path, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    }).catch(() => {});
  } catch {
    // Non-blocking edge cache purge
  }
}

interface ViolationRow {
  id: string;
  attempt_id: string;
  exam_id: string | null;
  student_uid: string | null;
  student_name: string | null;
  type: string | null;
  message: string | null;
  snapshot_url?: string | null;
  created_at: string | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively strips `undefined` properties and undefined array entries while
 * leaving `null`, primitives, and `Date` intact.
 */
export function sanitizeForFirestore<T>(data: T): T {
  if (data === undefined) {
    return null as unknown as T;
  }
  if (data === null || typeof data !== "object") {
    return data;
  }
  if (Array.isArray(data)) {
    const cleaned = data
      .filter((item) => item !== undefined)
      .map((item) => sanitizeForFirestore(item));
    return cleaned as unknown as T;
  }
  if (!isPlainObject(data)) {
    return data;
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(data)) {
    if (val === undefined) continue;
    out[key] = sanitizeForFirestore(val);
  }
  return out as T;
}

function clampInlineImageDataUrl(
  dataUrl?: string | null,
  maxChars: number = MAX_INLINE_IMAGE_CHARS
): string | null {
  if (!dataUrl || typeof dataUrl !== "string") return null;
  const trimmed = dataUrl.trim();
  if (!trimmed || trimmed.startsWith("/api/media/")) return null;
  return trimmed.length <= maxChars ? trimmed : null;
}

export function formatAuthError(err: unknown): string {
  const rawCode =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  const rawMsg =
    err instanceof Error ? err.message : String(err ?? "Authentication failed.");
  const matchedCode =
    rawCode || rawMsg.match(/(auth\/[a-z0-9-]+)/i)?.[1]?.toLowerCase() || "";

  switch (matchedCode) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Incorrect email or password. If you haven't registered yet, switch to Create Account.";
    case "auth/email-already-in-use":
      return "This email is already registered. Please switch to Sign In.";
    case "auth/weak-password":
      return "Password must be at least 6 characters.";
    case "auth/invalid-email":
      return "Please enter a valid email address.";
    case "auth/too-many-requests":
      return "Too many failed attempts. Please wait a minute and try again.";
    case "auth/network-request-failed":
      return "Network error reaching Firebase Auth. Check your internet connection.";
    default:
      return rawMsg;
  }
}

export function formatSupabaseError(err: unknown, context: string): Error {
  if (err && typeof err === "object" && "message" in err) {
    const code =
      "code" in err && (err as { code?: unknown }).code
        ? `[${String((err as { code?: unknown }).code)}] `
        : "";
    const msg = String((err as { message?: unknown }).message ?? "Database error");
    console.warn(`[Supabase] ${context}:`, `${code}${msg}`);
    return new Error(`Supabase error while ${context}: ${code}${msg}`);
  }
  const fallback = err instanceof Error ? err.message : String(err ?? "Unknown database error");
  console.warn(`[Supabase] ${context}:`, fallback);
  return new Error(`Supabase error while ${context}: ${fallback}`);
}

export const formatFirestoreError = formatSupabaseError;

/* -------------------------------------------------------------------------- */
/* Row <-> Domain Mappers                                                     */
/* -------------------------------------------------------------------------- */

function mapStudentProfileRowToUserProfile(row: StudentProfileRow): UserProfile {
  const faceDescriptor = parseFaceDescriptorVector(row.face_descriptor);
  const env: PackedFaceDescriptorEnvelope = isPlainObject(row.face_descriptor)
    ? (row.face_descriptor as PackedFaceDescriptorEnvelope)
    : {};

  // Authoritative role resolution strictly from DB row / packed envelope — never from URL or localStorage
  const rawRole = row.role ?? env.role ?? "student";
  const role: UserRole =
    rawRole === "admin" || rawRole === "teacher" || rawRole === "student"
      ? rawRole
      : "student";

  const rawApproval = row.approval_status ?? env.approvalStatus ?? "approved";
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

  const photoUrl =
    (typeof row.photo_url === "string" && row.photo_url.trim()) ||
    (typeof env.photoUrl === "string" && env.photoUrl.trim()) ||
    null;

  const instituteId =
    (typeof row.institute_id === "string" && row.institute_id.trim()) ||
    (typeof env.instituteId === "string" && env.instituteId.trim()) ||
    null;

  const createdAt = row.created_at ?? env.createdAt ?? row.updated_at;

  return {
    uid: row.uid,
    name: row.display_name?.trim() || row.email?.split("@")[0] || "User",
    email: (row.email || "").trim().toLowerCase(),
    emailVerified: Boolean(row.email_verified ?? env.emailVerified ?? false),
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
    dob:
      typeof row.dob === "string" && row.dob.trim()
        ? row.dob.slice(0, 10)
        : typeof env.dob === "string" && env.dob.trim()
          ? env.dob.slice(0, 10)
          : null,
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
    photoUrl,
    faceDescriptor,
    instituteId,
    createdAt,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at ?? env.lastLoginAt ?? null,
  };
}

function packProfileFaceDescriptor(
  profile: Partial<UserProfile> & { role: UserRole }
): PackedFaceDescriptorEnvelope {
  return {
    __packedProfile: true,
    descriptor: profile.faceDescriptor ?? null,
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
    subjects: normalizeSubjectList(profile.subjects ?? []),
    authorizedClassIds: Array.from(new Set(profile.authorizedClassIds ?? [])),
    photoUrl: clampInlineImageDataUrl(profile.photoUrl),
    instituteId: profile.instituteId?.trim() || null,
    createdAt:
      typeof profile.createdAt === "string" || typeof profile.createdAt === "number"
        ? profile.createdAt
        : new Date().toISOString(),
    lastLoginAt:
      typeof profile.lastLoginAt === "string" || typeof profile.lastLoginAt === "number"
        ? profile.lastLoginAt
        : new Date().toISOString(),
  };
}

function normalizeQuestionItem(raw: unknown, idx: number): ExamQuestion {
  const obj = isPlainObject(raw) ? raw : {};
  const type: "mcq" | "written" = obj.type === "written" ? "written" : "mcq";
  const rawOptions = Array.isArray(obj.options) ? obj.options : [];
  const options =
    type === "written" ? [] : rawOptions.map((o) => String(o ?? "").trim());
  const rawCorrect = Number(obj.correctOptionIndex);
  const id =
    typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `q_${idx + 1}`;
  const rawOptionObjects = Array.isArray(obj.optionObjects)
    ? obj.optionObjects
        .filter((o) => isPlainObject(o))
        .map((o, optIdx) => ({
          id:
            typeof o.id === "string" && o.id.trim()
              ? o.id.trim()
              : `${id}_opt_${optIdx}`,
          text: String(o.text ?? "").trim(),
        }))
    : undefined;

  return {
    id,
    text: typeof obj.text === "string" ? obj.text.trim() : "",
    options:
      type === "written" ? [] : options.length > 0 ? options : ["Option A", "Option B"],
    correctOptionIndex:
      type === "written"
        ? -1
        : Number.isInteger(rawCorrect) && rawCorrect >= -1
          ? rawCorrect
          : 0,
    explanation: typeof obj.explanation === "string" ? obj.explanation.trim() : "",
    type,
    order: typeof obj.order === "number" ? obj.order : idx + 1,
    marks: typeof obj.marks === "number" && obj.marks > 0 ? obj.marks : 1,
    optionObjects: type === "written" ? [] : rawOptionObjects,
    correctOptionId:
      typeof obj.correctOptionId === "string" ? obj.correctOptionId : null,
    section: typeof obj.section === "string" ? obj.section : undefined,
    topic: typeof obj.topic === "string" ? obj.topic : undefined,
    markingRubric:
      typeof obj.markingRubric === "string" ? obj.markingRubric : undefined,
    expectedAnswer:
      typeof obj.expectedAnswer === "string" ? obj.expectedAnswer : undefined,
    reviewStatus:
      obj.reviewStatus === "needs_review" ? "needs_review" : "verified",
    reviewNotes:
      typeof obj.reviewNotes === "string" ? obj.reviewNotes : undefined,
    answerSource:
      obj.answerSource === "pdf_key" ||
      obj.answerSource === "ai_solved" ||
      obj.answerSource === "manual"
        ? obj.answerSource
        : undefined,
    needsReview: typeof obj.needsReview === "boolean" ? obj.needsReview : undefined,
    sourcePage:
      typeof obj.sourcePage === "number" ? obj.sourcePage : undefined,
    ...normalizeSharedContextFields({
      sharedContext:
        typeof obj.sharedContext === "string" ? obj.sharedContext : undefined,
      contextTitle:
        typeof obj.contextTitle === "string" ? obj.contextTitle : undefined,
      contextGroupId:
        typeof obj.contextGroupId === "string" ? obj.contextGroupId : undefined,
    }),
  };
}

function mapExamRowToExamDoc(row: ExamRow): ExamDoc {
  let questions: ExamQuestion[] = [];
  let meta: ExamMetaPayload = {};

  const hasFullQuestions =
    Array.isArray(row.questions) || isPlainObject(row.questions);
  if (Array.isArray(row.questions)) {
    if (row.questions.length > 0 && isPlainObject(row.questions[0])) {
      const firstObj = row.questions[0];
      if (isPlainObject(firstObj._examMeta)) {
        meta = firstObj._examMeta as ExamMetaPayload;
      }
    }
    questions = row.questions.map((q, idx) => normalizeQuestionItem(q, idx));
  } else if (isPlainObject(row.questions)) {
    const wrapper = row.questions;
    if (isPlainObject(wrapper._examMeta)) {
      meta = wrapper._examMeta as ExamMetaPayload;
    }
    if (Array.isArray(wrapper.questions)) {
      questions = wrapper.questions.map((q, idx) => normalizeQuestionItem(q, idx));
    }
  } else {
    const projectedMeta = isPlainObject(row.questions_meta_obj)
      ? row.questions_meta_obj
      : isPlainObject(row.questions_meta_arr)
        ? row.questions_meta_arr
        : null;
    if (projectedMeta) {
      meta = projectedMeta as ExamMetaPayload;
    }
  }

  const allowedStatuses: ExamStatus[] = [
    "draft",
    "published",
    "scheduled",
    "in_progress",
    "completed",
    "archived",
  ];
  const status: ExamStatus =
    meta.status && allowedStatuses.includes(meta.status)
      ? meta.status
      : "published";

  const createdBy = row.created_by ?? "";
  const ownerTeacherId =
    typeof meta.ownerTeacherId === "string" && meta.ownerTeacherId.trim()
      ? meta.ownerTeacherId.trim()
      : createdBy;
  const ownerTeacherName =
    typeof meta.ownerTeacherName === "string" && meta.ownerTeacherName.trim()
      ? meta.ownerTeacherName.trim()
      : meta.createdByName ?? null;

  return {
    id: row.id,
    title: row.title || "Untitled Exam",
    description: row.description ?? "",
    subject: meta.subject ?? "",
    syllabus: meta.syllabus ?? "",
    assignedClassIds: Array.isArray(meta.assignedClassIds)
      ? meta.assignedClassIds
      : [],
    assignedStudentIds: Array.isArray(meta.assignedStudentIds)
      ? meta.assignedStudentIds
      : [],
    totalMarks: typeof meta.totalMarks === "number" ? meta.totalMarks : undefined,
    resultReleasePolicy:
      meta.resultReleasePolicy === "auto_when_complete"
        ? "auto_when_complete"
        : "mcq_immediate_final_manual",
    ...(() => {
      const rp = resolveExamRetakePolicy({
        completionRetakesAllowed: meta.completionRetakesAllowed,
        terminationRetakesAllowed: meta.terminationRetakesAllowed,
        resumeFromTerminatedQuestion: meta.resumeFromTerminatedQuestion,
        allowRetake: meta.allowRetake,
        allowRetakes: meta.allowRetakes,
        maxAttempts: meta.maxAttempts,
      });
      return {
        allowRetake: rp.allowRetakes,
        allowRetakes: rp.allowRetakes,
        maxAttempts: rp.maxAttempts,
        completionRetakesAllowed: rp.completionRetakesAllowed,
        terminationRetakesAllowed: rp.terminationRetakesAllowed,
        resumeFromTerminatedQuestion: rp.resumeFromTerminatedQuestion,
      };
    })(),
    answerReviewPolicy: "scores_only",
    passingScoreVisible:
      typeof meta.passingScoreVisible === "boolean" ? meta.passingScoreVisible : true,
    instructions: Array.isArray(meta.instructions) ? meta.instructions : undefined,
    securitySettings: meta.securitySettings,
    reminderSettings: meta.reminderSettings,
    publishedAt: meta.publishedAt ?? null,
    completedAt: meta.completedAt ?? null,
    scheduledAt: meta.scheduledAt ?? null,
    scheduledEndAt: meta.scheduledEndAt ?? null,
    ownerTeacherId,
    ownerTeacherName,
    createdByAdminId: meta.createdByAdminId ?? null,
    publishedByAdminId: meta.publishedByAdminId ?? null,
    publishedOnBehalfOfTeacher: Boolean(meta.publishedOnBehalfOfTeacher),
    sourcePdfMeta: meta.sourcePdfMeta ?? null,
    createdBy,
    createdByName: meta.createdByName ?? ownerTeacherName,
    durationMinutes:
      typeof row.duration_minutes === "number" && row.duration_minutes > 0
        ? row.duration_minutes
        : 30,
    passingScorePercent:
      typeof meta.passingScorePercent === "number" ? meta.passingScorePercent : 50,
    maxStrikes: typeof meta.maxStrikes === "number" ? meta.maxStrikes : 3,
    gracePeriodSec:
      typeof meta.gracePeriodSec === "number" ? meta.gracePeriodSec : 12,
    status,
    shuffleQuestions:
      typeof meta.shuffleQuestions === "boolean" ? meta.shuffleQuestions : true,
    shuffleOptions:
      typeof meta.shuffleOptions === "boolean" ? meta.shuffleOptions : true,
    questions,
    ...(hasFullQuestions
      ? classifyExamComposition(questions)
      : {
          questionCount:
            typeof meta.questionCount === "number" ? meta.questionCount : null,
          mcqCount: typeof meta.mcqCount === "number" ? meta.mcqCount : null,
          writtenCount:
            typeof meta.writtenCount === "number" ? meta.writtenCount : null,
          isMcqOnly:
            typeof meta.isMcqOnly === "boolean"
              ? meta.isMcqOnly
              : typeof meta.mcqCount === "number" &&
                  typeof meta.writtenCount === "number"
                ? meta.mcqCount > 0 && meta.writtenCount === 0
                : null,
        }),
    createdAt: row.created_at ?? Date.now(),
    updatedAt: row.updated_at ?? row.created_at ?? Date.now(),
  };
}

function packExamQuestionsJsonb(
  exam: Omit<ExamDoc, "createdAt" | "updatedAt">
): unknown {
  const ownerTeacherId = exam.ownerTeacherId?.trim() || exam.createdBy;
  const ownerTeacherName =
    exam.ownerTeacherName?.trim() || exam.createdByName?.trim() || null;

  const meta: ExamMetaPayload = {
    status: exam.status ?? "published",
    passingScorePercent: exam.passingScorePercent ?? 50,
    maxStrikes: exam.maxStrikes ?? 3,
    gracePeriodSec: exam.gracePeriodSec ?? 12,
    shuffleQuestions: exam.shuffleQuestions ?? false,
    shuffleOptions: exam.shuffleOptions ?? false,
    createdByName: exam.createdByName?.trim() || ownerTeacherName,
    ownerTeacherId,
    ownerTeacherName,
    createdByAdminId: exam.createdByAdminId?.trim() || null,
    publishedByAdminId: exam.publishedByAdminId?.trim() || null,
    publishedOnBehalfOfTeacher: Boolean(exam.publishedOnBehalfOfTeacher),
    subject: exam.subject?.trim() ?? "",
    syllabus: exam.syllabus?.trim() ?? "",
    assignedClassIds: exam.assignedClassIds ?? [],
    assignedStudentIds: exam.assignedStudentIds ?? [],
    totalMarks: exam.totalMarks,
    resultReleasePolicy:
      exam.resultReleasePolicy ?? "mcq_immediate_final_manual",
    ...(() => {
      const rp = resolveExamRetakePolicy({
        completionRetakesAllowed: exam.completionRetakesAllowed,
        terminationRetakesAllowed: exam.terminationRetakesAllowed,
        resumeFromTerminatedQuestion: exam.resumeFromTerminatedQuestion,
        allowRetake: exam.allowRetake,
        allowRetakes: exam.allowRetakes,
        maxAttempts: exam.maxAttempts,
      });
      return {
        allowRetake: rp.allowRetakes,
        allowRetakes: rp.allowRetakes,
        maxAttempts: rp.maxAttempts,
        completionRetakesAllowed: rp.completionRetakesAllowed,
        terminationRetakesAllowed: rp.terminationRetakesAllowed,
        resumeFromTerminatedQuestion: rp.resumeFromTerminatedQuestion,
      };
    })(),
    answerReviewPolicy: exam.answerReviewPolicy ?? "scores_only",
    passingScoreVisible: exam.passingScoreVisible,
    instructions: exam.instructions,
    securitySettings: exam.securitySettings,
    reminderSettings: exam.reminderSettings,
    publishedAt: exam.publishedAt ?? null,
    completedAt: exam.completedAt ?? null,
    scheduledAt: exam.scheduledAt ?? null,
    scheduledEndAt: exam.scheduledEndAt ?? null,
    sourcePdfMeta: exam.sourcePdfMeta ?? null,
    ...classifyExamComposition(exam.questions),
  };

  const cleanedQuestions = exam.questions.map((q, idx) => ({
    id: q.id || `q_${idx + 1}`,
    text: q.text.trim(),
    options:
      q.type === "written" ? [] : q.options.map((o) => o.trim()),
    correctOptionIndex:
      q.type === "written"
        ? -1
        : Number.isInteger(q.correctOptionIndex)
          ? q.correctOptionIndex
          : 0,
    explanation: q.explanation?.trim() ?? "",
    type: q.type === "written" ? "written" : "mcq",
    order: typeof q.order === "number" ? q.order : idx + 1,
    marks: typeof q.marks === "number" && q.marks > 0 ? q.marks : 1,
    ...(q.optionObjects ? { optionObjects: q.optionObjects } : {}),
    ...(q.correctOptionId !== undefined ? { correctOptionId: q.correctOptionId } : {}),
    ...(q.section ? { section: q.section } : {}),
    ...(q.topic ? { topic: q.topic } : {}),
    ...(q.markingRubric ? { markingRubric: q.markingRubric } : {}),
    ...(q.expectedAnswer ? { expectedAnswer: q.expectedAnswer } : {}),
    ...(q.reviewStatus ? { reviewStatus: q.reviewStatus } : {}),
    ...(q.reviewNotes ? { reviewNotes: q.reviewNotes } : {}),
    ...(q.answerSource ? { answerSource: q.answerSource } : {}),
    ...(typeof q.needsReview === "boolean" ? { needsReview: q.needsReview } : {}),
    ...(typeof q.sourcePage === "number" ? { sourcePage: q.sourcePage } : {}),
    ...normalizeSharedContextFields({
      sharedContext: q.sharedContext,
      contextTitle: q.contextTitle,
      contextGroupId: q.contextGroupId,
    }),
    ...(idx === 0 ? { _examMeta: meta } : {}),
  }));

  if (cleanedQuestions.length === 0) {
    return sanitizeForPostgres({
      _examMeta: meta,
      questions: [],
    });
  }
  return sanitizeForPostgres(cleanedQuestions);
}

function unpackAttemptAnswers(rawAnswers: unknown): {
  answers: Record<string, number>;
  meta: AttemptAnswersMeta;
} {
  const answers: Record<string, number> = {};
  let meta: AttemptAnswersMeta = {};

  if (isPlainObject(rawAnswers)) {
    for (const [k, v] of Object.entries(rawAnswers)) {
      if (k === "_meta" && isPlainObject(v)) {
        meta = v as AttemptAnswersMeta;
      } else if (typeof v === "number" && Number.isFinite(v)) {
        answers[k] = v;
      }
    }
  }

  return { answers, meta };
}

function packAttemptAnswers(
  answers: Record<string, number>,
  meta: AttemptAnswersMeta
): Record<string, unknown> {
  const cleanAnswers: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(answers)) {
    if (k !== "_meta" && typeof v === "number" && Number.isFinite(v)) {
      cleanAnswers[k] = v;
    }
  }
  cleanAnswers._meta = sanitizeForFirestore(meta);
  return cleanAnswers;
}

function parseTeacherCommand(
  rawCommand: string | null,
  updatedAt: string | null
): {
  warning: TeacherWarning | null;
  forceSubmitCommand: boolean;
  forceReason: string | null;
} {
  if (!rawCommand || typeof rawCommand !== "string") {
    return { warning: null, forceSubmitCommand: false, forceReason: null };
  }
  const trimmed = rawCommand.trim();
  if (!trimmed) {
    return { warning: null, forceSubmitCommand: false, forceReason: null };
  }

  if (trimmed.toUpperCase().startsWith("FORCE_SUBMIT")) {
    const customReason = trimmed.slice("FORCE_SUBMIT".length).replace(/^[:\s-]+/, "").trim();
    return {
      warning: null,
      forceSubmitCommand: true,
      forceReason: customReason || "Terminated remotely by proctor in War Room.",
    };
  }

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        type?: string;
        message?: string;
        reason?: string;
        sentAt?: number;
      };
      if (parsed.type === "FORCE_SUBMIT") {
        return {
          warning: null,
          forceSubmitCommand: true,
          forceReason:
            parsed.reason ||
            parsed.message ||
            "Terminated remotely by proctor in War Room.",
        };
      }
      if (parsed.message && typeof parsed.message === "string") {
        return {
          warning: {
            message: parsed.message,
            sentAt:
              typeof parsed.sentAt === "number"
                ? parsed.sentAt
                : toEpochMs(updatedAt) || Date.now(),
          },
          forceSubmitCommand: false,
          forceReason: null,
        };
      }
    } catch {
      // Fall back to plain string parsing below
    }
  }

  const cleanedMessage = trimmed.replace(/^WARN\s*:\s*/i, "").trim();
  return {
    warning: {
      message: cleanedMessage || trimmed,
      sentAt: toEpochMs(updatedAt) || Date.now(),
    },
    forceSubmitCommand: false,
    forceReason: null,
  };
}

function parseProjectedNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function parseProjectedBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

function parseProjectedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function mapAttemptRowToExamAttempt(row: AttemptRow): ExamAttempt {
  const { answers, meta } = unpackAttemptAnswers(row.answers);
  const cmd = parseTeacherCommand(row.teacher_command, row.updated_at);

  const rawStatus = (row.status || "in_progress") as AttemptStatus;
  const effectiveStatus: AttemptStatus = cmd.forceSubmitCommand
    ? "terminated"
    : rawStatus;

  const totalStrikes = typeof row.strikes === "number" ? row.strikes : 0;
  const identityStrikes =
    typeof row.identity_strikes === "number" ? row.identity_strikes : 0;
  const numericScore =
    typeof row.score === "number"
      ? row.score
      : typeof row.score === "string" && row.score.trim() !== ""
        ? Number(row.score)
        : 0;

  const terminationReason =
    row.termination_reason || cmd.forceReason || null;

  const defaultProctoringStatus: ProctoringLiveState = isAttemptTerminated(
    effectiveStatus
  )
    ? "violation"
    : cmd.warning
      ? "warning"
      : meta.proctoringStatus ?? "safe";

  const examTitle = meta.examTitle ?? parseProjectedString(row.meta_exam_title);
  const attemptNumberRaw =
    meta.attemptNumber ?? parseProjectedNumber(row.meta_attempt_number);
  const correctCount =
    meta.correctCount ?? parseProjectedNumber(row.meta_correct_count) ?? 0;
  const totalQuestions =
    meta.totalQuestions ?? parseProjectedNumber(row.meta_total_questions) ?? 0;
  const projectedPassed =
    typeof meta.passed === "boolean"
      ? meta.passed
      : parseProjectedBoolean(row.meta_passed);
  const mcqScore = meta.mcqScore ?? parseProjectedNumber(row.meta_mcq_score);
  const mcqMaxMarks =
    meta.mcqMaxMarks ?? parseProjectedNumber(row.meta_mcq_max_marks);
  const mcqPercentage =
    meta.mcqPercentage ?? parseProjectedNumber(row.meta_mcq_percentage);
  const mcqCorrectCount =
    meta.mcqCorrectCount ?? parseProjectedNumber(row.meta_mcq_correct_count);
  const mcqIncorrectCount =
    meta.mcqIncorrectCount ?? parseProjectedNumber(row.meta_mcq_incorrect_count);
  const unansweredMcqCount =
    meta.unansweredMcqCount ?? parseProjectedNumber(row.meta_unanswered_mcq_count);
  const writtenMarksAwarded =
    meta.writtenMarksAwarded ?? parseProjectedNumber(row.meta_written_marks_awarded);
  const writtenMaxMarks =
    meta.writtenMaxMarks ?? parseProjectedNumber(row.meta_written_max_marks);
  const gradingStatus =
    meta.gradingStatus ??
    (parseProjectedString(row.meta_grading_status) as ExamAttempt["gradingStatus"]);
  const resultReleaseStatus =
    meta.resultReleaseStatus ??
    (parseProjectedString(row.meta_result_release_status) as ExamAttempt["resultReleaseStatus"]);
  const finalScore =
    meta.finalScore !== undefined
      ? meta.finalScore
      : parseProjectedNumber(row.meta_final_score);
  const finalPercentage =
    meta.finalPercentage !== undefined
      ? meta.finalPercentage
      : parseProjectedNumber(row.meta_final_percentage);
  const finalPassed =
    meta.finalPassed !== undefined
      ? meta.finalPassed
      : parseProjectedBoolean(row.meta_final_passed);
  const finalizedBy =
    meta.finalizedBy ?? parseProjectedString(row.meta_finalized_by) ?? null;
  const finalizedByName =
    meta.finalizedByName ?? parseProjectedString(row.meta_finalized_by_name) ?? null;
  const finalizedAt =
    meta.finalizedAt ?? parseProjectedString(row.meta_finalized_at) ?? null;

  return {
    id: row.id,
    examId: row.exam_id,
    examTitle,
    attemptNumber:
      typeof attemptNumberRaw === "number" && attemptNumberRaw > 0
        ? Math.floor(attemptNumberRaw)
        : 1,
    studentId: row.student_uid,
    studentName: row.student_name ?? "Student",
    studentEmail: row.student_email ?? "",
    studentPhotoUrl: meta.studentPhotoUrl ?? null,
    status: effectiveStatus,
    answers,
    score: Number.isFinite(numericScore) ? numericScore : 0,
    correctCount,
    totalQuestions,
    passed:
      typeof projectedPassed === "boolean"
        ? projectedPassed
        : row.answers === undefined &&
            Number.isFinite(numericScore) &&
            numericScore >= 50 &&
            effectiveStatus !== "in_progress",
    strikeCount: totalStrikes,
    strikes: totalStrikes,
    faceStrikes: meta.faceStrikes ?? 0,
    audioStrikes: meta.audioStrikes ?? 0,
    deviceStrikes: meta.deviceStrikes ?? 0,
    locationStrikes: meta.locationStrikes ?? 0,
    identityStrikes,
    baselineLocation: meta.baselineLocation ?? null,
    currentQuestionIndex: meta.currentQuestionIndex ?? 0,
    markedForReview: meta.markedForReview ?? [],
    questionOrder: meta.questionOrder,
    optionOrders: meta.optionOrders,
    optionOrderByQuestionId: meta.optionOrderByQuestionId,
    proctoringStatus: defaultProctoringStatus,
    liveFrameDataUrl: meta.liveFrameDataUrl ?? null,
    liveFrameUpdatedAt: meta.liveFrameUpdatedAt ?? null,
    lastHeartbeatAt: row.updated_at ?? row.started_at ?? Date.now(),
    teacherWarning: cmd.warning,
    terminatedReason: terminationReason ?? undefined,
    terminationReason,
    retakeReason: (() => {
      const raw =
        row.retake_reason ?? meta.retakeReason ?? parseProjectedString(row.meta_retake_reason);
      return raw === "termination" || raw === "completion" ? raw : null;
    })(),
    lastQuestionIndex:
      typeof row.last_question_index === "number"
        ? row.last_question_index
        : typeof meta.lastQuestionIndex === "number"
          ? meta.lastQuestionIndex
          : (parseProjectedNumber(row.meta_last_question_index) ?? meta.currentQuestionIndex ?? null),
    remainingSeconds:
      typeof row.remaining_seconds === "number"
        ? row.remaining_seconds
        : typeof meta.remainingSeconds === "number"
          ? meta.remainingSeconds
          : (parseProjectedNumber(row.meta_remaining_seconds) ?? null),
    resumedFromAttemptId:
      row.resumed_from_attempt_id ??
      meta.resumedFromAttemptId ??
      parseProjectedString(row.meta_resumed_from_attempt_id) ??
      null,
    resumedFromQuestionNumber:
      typeof meta.resumedFromQuestionNumber === "number"
        ? meta.resumedFromQuestionNumber
        : null,
    violationLog: meta.violationLog ?? [],
    answersLoaded: row.answers !== undefined,
    answersByOptionId: meta.answersByOptionId,
    writtenAnswers: meta.writtenAnswers,
    writtenGrades: meta.writtenGrades,
    mcqScore,
    mcqMaxMarks,
    mcqPercentage,
    mcqCorrectCount,
    mcqIncorrectCount,
    unansweredMcqCount,
    writtenMarksAwarded,
    writtenMaxMarks,
    gradingStatus,
    resultReleaseStatus,
    finalScore,
    finalPercentage,
    finalPassed,
    finalizedBy,
    finalizedByName,
    finalizedAt,
    startedAt: row.started_at ?? Date.now(),
    submittedAt: row.submitted_at ?? null,
  };
}

function inferSeverityFromType(
  type: ViolationType,
  rawMessage: string | null
): { severity: ViolationSeverity; cleanMessage: string } {
  const msg = (rawMessage ?? "").trim();
  const match = msg.match(/^\[(low|medium|high|critical)\]\s*(.*)$/i);
  if (match) {
    return {
      severity: match[1].toLowerCase() as ViolationSeverity,
      cleanMessage: match[2] || msg,
    };
  }

  if (
    type === "multiple_faces" ||
    type === "identity_mismatch" ||
    type === "face_mismatch" ||
    type === "phone_detected" ||
    type === "mobile_phone_detected" ||
    type === "electronic_device_detected" ||
    type === "device_detected" ||
    type === "tampering_detected"
  ) {
    return { severity: "critical", cleanMessage: msg };
  }
  if (
    type === "no_face" ||
    type === "book_detected" ||
    type === "tab_switch" ||
    type === "fullscreen_exit" ||
    type === "location_changed" ||
    type === "spoken_question_detected" ||
    type === "voice_detected" ||
    type === "screenshot_attempt"
  ) {
    return { severity: "high", cleanMessage: msg };
  }
  return { severity: "medium", cleanMessage: msg };
}

function mapViolationRowToViolationDoc(row: ViolationRow): ViolationDoc {
  const vType = (row.type || "look_away") as ViolationType;
  const { severity, cleanMessage } = inferSeverityFromType(vType, row.message);

  return {
    id: row.id,
    attemptId: row.attempt_id,
    examId: row.exam_id ?? "",
    studentId: row.student_uid ?? "",
    studentName: row.student_name ?? "Student",
    type: vType,
    severity,
    description: cleanMessage,
    snapshotUrl: row.snapshot_url ?? null,
    timestamp: row.created_at ?? Date.now(),
  };
}

/* -------------------------------------------------------------------------- */
/* User Profile Operations (public.student_profiles)                          */
/* -------------------------------------------------------------------------- */

export async function getUserProfile(
  uid: string,
  _explicitIdToken?: string
): Promise<UserProfile | null> {
  void _explicitIdToken;
  const cleanUid = (uid || "").trim();
  if (!cleanUid) return null;
  try {
    const cached = await clientProfileCache.getOrLoad(cleanUid, async () => {
      let { data, error } = await supabase
        .from("student_profiles")
        .select(STUDENT_PROFILE_FULL_COLUMNS)
        .eq("uid", cleanUid)
        .maybeSingle();

      if (error) {
        const msg = String((error as { message?: string }).message ?? "").toLowerCase();
        if (msg.includes("column") || (error as { code?: string }).code === "PGRST204") {
          const legacyRes = await supabase
            .from("student_profiles")
            .select(STUDENT_PROFILE_LEGACY_COLUMNS)
            .eq("uid", cleanUid)
            .maybeSingle();
          data = legacyRes.data as typeof data;
          error = legacyRes.error;
        }
      }

      if (error) {
        throw error;
      }
      if (!data) return null;
      const mapped = mapStudentProfileRowToUserProfile(data as StudentProfileRow);
      return {
        ...mapped,
        faceDescriptor: null,
        photoUrl: buildAvatarUrl(mapped.uid),
      };
    });
    return cloneClientProfile(cached);
  } catch (err) {
    throw formatSupabaseError(err, "loading user profile");
  }
}

/**
 * Explicit opt-in loader for a SINGLE student's 128-D face descriptor.
 * NEVER call during login, dashboard loads, or header renders — call ONLY inside
 * Pre-Exam Face Verification. Caches the compact 128-D array in session memory so
 * retries and subsequent exams never re-download legacy packed blobs from Postgres.
 */
export async function getUserBiometrics(
  uid: string,
  options?: { forceRefresh?: boolean }
): Promise<{ faceDescriptor: number[] | null; photoUrl: string | null }> {
  const cleanUid = (uid || "").trim();
  if (!cleanUid) {
    return { faceDescriptor: null, photoUrl: null };
  }

  if (!options?.forceRefresh) {
    const cached = readCachedBioVector(cleanUid);
    if (cached.hit) {
      return {
        faceDescriptor: cached.vector,
        photoUrl: buildAvatarUrl(cleanUid),
      };
    }
  }

  try {
    const { data, error } = await supabase
      .from("student_profiles")
      .select("uid, face_descriptor")
      .eq("uid", cleanUid)
      .maybeSingle();

    if (error || !data) {
      writeCachedBioVector(cleanUid, null);
      return { faceDescriptor: null, photoUrl: buildAvatarUrl(cleanUid) };
    }

    const row = data as { face_descriptor?: unknown };
    const vector = parseFaceDescriptorVector(row.face_descriptor);
    writeCachedBioVector(cleanUid, vector);
    return {
      faceDescriptor: vector,
      photoUrl: buildAvatarUrl(cleanUid),
    };
  } catch {
    return { faceDescriptor: null, photoUrl: buildAvatarUrl(cleanUid) };
  }
}

export async function saveUserProfile(
  profile: Omit<UserProfile, "createdAt" | "updatedAt">
): Promise<void> {
  const nowIso = new Date().toISOString();
  const existing = await getUserProfile(profile.uid).catch(() => null);
  const parsedDescriptor = parseFaceDescriptorVector(profile.faceDescriptor);
  const clampedPhoto = clampInlineImageDataUrl(profile.photoUrl);

  const fullRow: Record<string, unknown> = {
    uid: profile.uid,
    email: profile.email.trim().toLowerCase(),
    display_name: profile.name.trim(),
    ...(clampedPhoto ? { photo_url: clampedPhoto } : {}),
    updated_at: nowIso,
  };

  // Never allow client profile saves to overwrite existing stored role or wipe face_descriptor
  if (!existing) {
    fullRow.role = profile.role;
    fullRow.institute_id = profile.instituteId ?? null;
  }
  if (parsedDescriptor) {
    fullRow.face_descriptor = parsedDescriptor;
  }

  try {
    let { error } = await supabase
      .from("student_profiles")
      .upsert(fullRow, { onConflict: "uid" });

    if (error && (error.message?.includes("column") || error.code === "PGRST204")) {
      const bio = parsedDescriptor ? null : await getUserBiometrics(profile.uid).catch(() => null);
      const preservedDescriptor = parsedDescriptor ?? bio?.faceDescriptor ?? null;
      const legacyPayload = {
        uid: profile.uid,
        email: profile.email.trim().toLowerCase(),
        display_name: profile.name.trim(),
        face_descriptor: packProfileFaceDescriptor({
          ...(existing ?? {}),
          ...profile,
          role: existing?.role ?? profile.role,
          faceDescriptor: preservedDescriptor,
          createdAt: existing?.createdAt ?? nowIso,
          lastLoginAt: nowIso,
        }),
        updated_at: nowIso,
      };
      const fallback = await supabase
        .from("student_profiles")
        .upsert(legacyPayload, { onConflict: "uid" });
      error = fallback.error;
    }

    if (error) {
      throw error;
    }
    clientProfileCache.delete(profile.uid.trim());
    if (parsedDescriptor) {
      writeCachedBioVector(profile.uid, parsedDescriptor);
    }
    if (clampedPhoto) {
      void purgeEdgeResourceBestEffort(
        `/api/media/avatar/${encodeURIComponent(profile.uid)}?v=1`
      );
    }
  } catch (err) {
    throw formatSupabaseError(err, "saving user profile");
  }
}

export async function updateUserFaceProfile(
  uid: string,
  photoDataUrl: string,
  faceDescriptor: number[]
): Promise<string> {
  const inlinePhotoUrl = clampInlineImageDataUrl(photoDataUrl) ?? "";
  try {
    const existing = await getUserProfile(uid);
    const nowIso = new Date().toISOString();
    const parsedDescriptor = parseFaceDescriptorVector(faceDescriptor);

    const payload: Record<string, unknown> = {
      uid,
      email: existing?.email ?? "",
      display_name: existing?.name ?? "Student",
      ...(inlinePhotoUrl ? { photo_url: inlinePhotoUrl } : {}),
      ...(parsedDescriptor ? { face_descriptor: parsedDescriptor } : {}),
      updated_at: nowIso,
    };

    let { error } = await supabase
      .from("student_profiles")
      .upsert(payload, { onConflict: "uid" });

    if (error && (error.message?.includes("column") || error.code === "PGRST204")) {
      const bio = parsedDescriptor ? null : await getUserBiometrics(uid).catch(() => null);
      const legacyPayload = {
        uid,
        email: existing?.email ?? "",
        display_name: existing?.name ?? "Student",
        face_descriptor: packProfileFaceDescriptor({
          ...(existing ?? {}),
          faceDescriptor: parsedDescriptor ?? bio?.faceDescriptor ?? null,
          role: existing?.role ?? "student",
          photoUrl: inlinePhotoUrl || existing?.photoUrl || null,
          createdAt: existing?.createdAt ?? nowIso,
          lastLoginAt: nowIso,
        }),
        updated_at: nowIso,
      };
      const fallback = await supabase
        .from("student_profiles")
        .upsert(legacyPayload, { onConflict: "uid" });
      error = fallback.error;
    }

    if (error) {
      throw error;
    }

    clientProfileCache.delete(uid.trim());
    if (parsedDescriptor) {
      writeCachedBioVector(uid, parsedDescriptor);
    } else {
      clearCachedBioVector(uid);
    }
    if (inlinePhotoUrl) {
      void purgeEdgeResourceBestEffort(
        `/api/media/avatar/${encodeURIComponent(uid)}?v=1`
      );
    }
    return inlinePhotoUrl;
  } catch (err) {
    throw formatSupabaseError(err, "updating face enrollment");
  }
}

/* -------------------------------------------------------------------------- */
/* Exam Operations (public.exams)                                             */
/* -------------------------------------------------------------------------- */

export async function createOrUpdateExam(
  exam: Omit<ExamDoc, "createdAt" | "updatedAt">,
  isNew: boolean
): Promise<string> {
  const id = exam.id || generateId("exam");
  const nowIso = new Date().toISOString();

  const targetClassIds = Array.isArray(exam.targetClassIds)
    ? Array.from(new Set(exam.targetClassIds.map((x) => String(x).trim()).filter(Boolean)))
    : Array.isArray(exam.assignedClassIds)
      ? Array.from(new Set(exam.assignedClassIds.map((x) => String(x).trim()).filter(Boolean)))
      : [];

  const resolvedRetakePolicy = resolveExamRetakePolicy(exam);
  const baseRowPayload: Record<string, unknown> = {
    id,
    title: exam.title.trim(),
    description: exam.description?.trim() ?? "",
    duration_minutes: Math.max(1, Math.round(exam.durationMinutes || 30)),
    questions: packExamQuestionsJsonb(exam),
    target_class_ids: targetClassIds,
    created_by: exam.createdBy,
    updated_at: nowIso,
    ...(isNew ? { created_at: nowIso } : {}),
  };

  const fullRowPayload: Record<string, unknown> = {
    ...baseRowPayload,
    completion_retakes_allowed: resolvedRetakePolicy.completionRetakesAllowed,
    termination_retakes_allowed: resolvedRetakePolicy.terminationRetakesAllowed,
    resume_from_terminated_question: resolvedRetakePolicy.resumeFromTerminatedQuestion,
  };

  const safeFullRowPayload = sanitizeForPostgres(fullRowPayload);
  const safeBaseRowPayload = sanitizeForPostgres(baseRowPayload);

  try {
    await withExponentialBackoff(async () => {
      const { error } = await supabase
        .from("exams")
        .upsert(safeFullRowPayload, { onConflict: "id" });

      if (error) {
        const msg = String(error.message ?? "");
        if (
          error.code === "42703" ||
          error.code === "PGRST204" ||
          msg.includes("does not exist") ||
          msg.includes("schema cache")
        ) {
          const { error: fallbackErr } = await supabase
            .from("exams")
            .upsert(safeBaseRowPayload, { onConflict: "id" });
          if (fallbackErr) throw fallbackErr;
          return;
        }
        throw error;
      }
    });
    const cachedBefore = getCachedExam(id);
    const wasAlreadyPublished = !isNew && cachedBefore?.status === "published";

    invalidateCachedExam(id);
    invalidateExamListCache();
    void purgeEdgeResourceBestEffort(`/api/exams/${encodeURIComponent(id)}/content`);

    if (exam.status === "published" && (isNew || !wasAlreadyPublished)) {
      void dispatchNotificationEventBestEffort({
        eventType: "exam_published",
        examId: id,
        examTitle: exam.title.trim(),
        durationMinutes: Math.max(1, Math.round(exam.durationMinutes || 30)),
        targetClassIds,
      });
    }
    return id;
  } catch (err) {
    throw formatSupabaseError(err, "saving exam");
  }
}

async function dispatchNotificationEventBestEffort(
  payload: Record<string, unknown>
): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const auth = getFirebaseAuth();
    const user = auth?.currentUser;
    if (!user) return;
    const token = await user.getIdToken();
    if (!token) return;
    void fetch("/api/notifications/dispatch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }).catch(() => {});
  } catch {
    // Non-blocking best-effort notification trigger
  }
}

export async function getExamAttemptIds(examId: string): Promise<string[]> {
  try {
    const { data, error } = await supabase
      .from("attempts")
      .select("id")
      .eq("exam_id", examId);
    if (error || !Array.isArray(data)) return [];
    return data
      .map((row) => (row as { id?: unknown }).id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
  } catch {
    return [];
  }
}

export async function getExamAttemptCount(examId: string): Promise<number> {
  const { count, error } = await supabase
    .from("attempts")
    .select("id", { count: "exact", head: true })
    .eq("exam_id", examId);
  if (error) {
    throw formatSupabaseError(error, "counting exam attempts");
  }
  return typeof count === "number" ? count : 0;
}

export async function deleteExam(examId: string): Promise<void> {
  try {
    await withExponentialBackoff(async () => {
      // Child-first foreign-key-safe cleanup: violations -> attempts -> exams
      const { error: vioErr } = await supabase
        .from("violations")
        .delete()
        .eq("exam_id", examId);
      if (vioErr) {
        throw vioErr;
      }

      const { error: attErr } = await supabase
        .from("attempts")
        .delete()
        .eq("exam_id", examId);
      if (attErr) {
        throw attErr;
      }

      const { error: examErr } = await supabase
        .from("exams")
        .delete()
        .eq("id", examId);
      if (examErr) {
        throw examErr;
      }
    });
    invalidateCachedExam(examId);
    invalidateExamListCache();
    void purgeEdgeResourceBestEffort(`/api/exams/${encodeURIComponent(examId)}/content`);
  } catch (err) {
    throw formatSupabaseError(err, "deleting exam");
  }
}

export async function getExamById(
  examId: string,
  options?: { skipCache?: boolean }
): Promise<ExamDoc | null> {
  const cleanId = (examId || "").trim();
  if (!cleanId) return null;

  if (!options?.skipCache) {
    const cached = getCachedExam(cleanId);
    if (cached) {
      return cached;
    }
  }

  try {
    return await examByIdDedupCache.getOrLoad(
      cleanId,
      async () => {
        // Prefer Cloudflare Edge-cached exam content route in browser when signed in
        // so 100 concurrent students hit edge cache instead of Postgres!
        if (typeof window !== "undefined") {
          try {
            const { getFirebaseAuth } = await import("@/lib/firebase");
            const token = await getFirebaseAuth().currentUser?.getIdToken().catch(() => null);
            if (token) {
              const refreshParam = options?.skipCache ? "?refresh=1" : "";
              const res = await fetch(
                `/api/exams/${encodeURIComponent(cleanId)}/content${refreshParam}`,
                {
                  method: "GET",
                  headers: { Authorization: `Bearer ${token}` },
                  cache: "no-store",
                }
              );
              if (res.ok) {
                const payload = (await res.json().catch(() => ({}))) as {
                  exam?: ExamDoc;
                };
                if (payload.exam && payload.exam.id === cleanId) {
                  setCachedExam(payload.exam);
                  return payload.exam;
                }
              } else if (res.status === 404) {
                return null;
              }
            }
          } catch {
            // Fall through safely to direct Supabase query
          }
        }

        const data = await withExponentialBackoff(async () => {
          const { data: row, error } = await supabase
            .from("exams")
            .select(
              "id, title, description, duration_minutes, questions, created_by, created_at, updated_at"
            )
            .eq("id", cleanId)
            .maybeSingle();

          if (error) {
            throw error;
          }
          return row;
        });

        if (!data) return null;
        const mapped = mapExamRowToExamDoc(data as ExamRow);
        setCachedExam(mapped);
        return mapped;
      },
      { force: options?.skipCache === true }
    );
  } catch (err) {
    throw formatSupabaseError(err, "loading exam");
  }
}

async function loadAllExamMetadataList(force = false): Promise<ExamDoc[]> {
  return examListDedupCache.getOrLoad(
    "all_exams_meta",
    async () => {
      let { data, error } = await supabase
        .from("exams")
        .select(
          "id, title, description, duration_minutes, created_by, created_at, updated_at, questions_meta_obj:questions->_examMeta, questions_meta_arr:questions->0->_examMeta"
        )
        .order("created_at", { ascending: false });

      if (error && (String(error.message ?? "").toLowerCase().includes("column") || error.code === "PGRST204")) {
        const fallbackRes = await supabase
          .from("exams")
          .select("id, title, description, duration_minutes, created_by, created_at, updated_at")
          .order("created_at", { ascending: false });
        data = fallbackRes.data as typeof data;
        error = fallbackRes.error;
      }

      if (error) {
        throw error;
      }
      return ((data ?? []) as ExamRow[])
        .map(mapExamRowToExamDoc)
        .sort((a, b) => toEpochMs(b.createdAt) - toEpochMs(a.createdAt));
    },
    { force }
  );
}

export interface ListSubscriptionOptions {
  force?: boolean;
  pollIntervalMs?: number;
}

export function subscribeTeacherExams(
  teacherUid: string,
  onData: (exams: ExamDoc[]) => void,
  onError?: (err: Error) => void,
  options?: Pick<ListSubscriptionOptions, "force">
): Unsubscribe {
  let active = true;

  // Fetch once with shared 30s dedup cache; manual Refresh passes { force: true }.
  void (async () => {
    try {
      const allExams = await loadAllExamMetadataList(options?.force === true);
      if (!active) return;
      // Strictly show ONLY exams owned by this teacher (`ownerTeacherId` or legacy `createdBy`)
      const mapped = allExams.filter((exam) => isExamOwnedByTeacher(exam, teacherUid));
      onData(mapped);
    } catch (err) {
      if (!active) return;
      onError?.(formatSupabaseError(err, "loading teacher exams"));
    }
  })();

  return () => {
    active = false;
  };
}

export function subscribePublishedExams(
  onData: (exams: ExamDoc[]) => void,
  onError?: (err: Error) => void,
  options?: Pick<ListSubscriptionOptions, "force">
): Unsubscribe {
  let active = true;

  // Fetch once with shared 30s dedup cache; manual Refresh passes { force: true }.
  void (async () => {
    try {
      const allExams = await loadAllExamMetadataList(options?.force === true);
      if (!active) return;
      const mapped = allExams.filter(
        (exam) =>
          exam.status === "published" ||
          exam.status === "scheduled" ||
          exam.status === "in_progress" ||
          exam.status === "completed"
      );
      onData(mapped);
    } catch (err) {
      if (!active) return;
      onError?.(formatSupabaseError(err, "loading published exams"));
    }
  })();

  return () => {
    active = false;
  };
}

/* -------------------------------------------------------------------------- */
/* Attempt & Grading Operations (public.attempts)                             */
/* -------------------------------------------------------------------------- */

export function gradeAttempt(
  questions: ExamQuestion[],
  answers: Record<string, number>,
  passingScorePercent: number
): {
  score: number;
  correctCount: number;
  totalQuestions: number;
  passed: boolean;
} {
  const totalQuestions = questions.length;
  if (totalQuestions === 0) {
    return { score: 0, correctCount: 0, totalQuestions: 0, passed: false };
  }
  let correctCount = 0;
  for (const q of questions) {
    if (answers[q.id] === q.correctOptionIndex) {
      correctCount += 1;
    }
  }
  const score = Math.round((correctCount / totalQuestions) * 100);
  return {
    score,
    correctCount,
    totalQuestions,
    passed: score >= passingScorePercent,
  };
}

async function getAttemptRowById(attemptId: string): Promise<AttemptRow | null> {
  const { data, error } = await supabase
    .from("attempts")
    .select(ATTEMPT_SELECT_COLUMNS)
    .eq("id", attemptId)
    .maybeSingle();

  if (error) {
    throw error;
  }
  return (data as AttemptRow | null) ?? null;
}

/**
 * Loads a SINGLE individual attempt WITH its full `answers` JSONB.
 * Call ONLY when opening a student/teacher detailed review or grading screen.
 */
export async function getAttemptById(
  attemptId: string
): Promise<ExamAttempt | null> {
  const row = await getAttemptRowById(attemptId);
  return row ? mapAttemptRowToExamAttempt(row) : null;
}

export async function startOrResumeAttempt(params: {
  exam: ExamDoc;
  student: UserProfile;
  baselineLocation?: BaselineLocation | null;
  forceNew?: boolean;
}): Promise<ExamAttempt> {
  const { exam, student, baselineLocation = null, forceNew = false } = params;

  try {
    const { data: existingRows, error: queryErr } = await supabase
      .from("attempts")
      .select(ATTEMPT_SELECT_COLUMNS)
      .eq("student_uid", student.uid)
      .eq("exam_id", exam.id)
      .order("started_at", { ascending: false });

    if (queryErr) {
      throw queryErr;
    }

    const existingList = ((existingRows ?? []) as AttemptRow[]).map(
      mapAttemptRowToExamAttempt
    );
    const existingInProgressList = existingList.filter(
      (a) => a.status === "in_progress"
    );

    const completedList = existingList.filter((a) => a.status !== "in_progress");
    const usedAttempts = completedList.length;

    // Always resume an existing active attempt first without burning a new attempt
    if (existingInProgressList.length > 0) {
      const existingInProgress = existingInProgressList.sort(
        (a, b) => toEpochMs(b.startedAt) - toEpochMs(a.startedAt)
      )[0];
      if (existingInProgress) {
        const rawOrder = existingInProgress.questionOrder;
        const enforcedOrder = enforceTwoPhaseOnSavedOrder(exam.questions, rawOrder);
        let mappedIndex = existingInProgress.currentQuestionIndex ?? 0;
        if (
          Array.isArray(rawOrder) &&
          rawOrder.length > 0 &&
          rawOrder.some((id, idx) => id !== enforcedOrder[idx])
        ) {
          const prevQid = rawOrder[mappedIndex];
          if (prevQid) {
            const newIdx = enforcedOrder.indexOf(prevQid);
            if (newIdx >= 0) mappedIndex = newIdx;
          }
        }
        const normalizedExisting: ExamAttempt = {
          ...existingInProgress,
          attemptNumber:
            typeof existingInProgress.attemptNumber === "number" &&
            existingInProgress.attemptNumber > 0
              ? existingInProgress.attemptNumber
              : usedAttempts + 1,
          questionOrder: enforcedOrder,
          currentQuestionIndex: mappedIndex,
        };
        if (baselineLocation && !existingInProgress.baselineLocation) {
          void saveAttemptBaselineLocation(
            existingInProgress.id,
            baselineLocation
          ).catch(() => {});
          return { ...normalizedExisting, baselineLocation };
        }
        return normalizedExisting;
      }
    }

    // Dual retake policy guard (fallback path matching server-student-exams.ts)
    const retakePolicy = resolveExamRetakePolicy(exam);
    const eligibility = evaluateRetakeEligibility(completedList, retakePolicy);
    if (!eligibility.isFirstAttempt && !eligibility.canRetake) {
      throw new Error(
        eligibility.blockedReason || "No retakes remaining for this examination."
      );
    }

    const scheduleEval = evaluateExamScheduleWindow(exam, Date.now());
    if (!scheduleEval.isOpen) {
      if (scheduleEval.isScheduledFuture) {
        throw new Error("This examination is scheduled for a future time and is not open yet.");
      }
      throw new Error("This examination window has expired and is closed.");
    }

    const attemptNumber = usedAttempts + 1;
    void forceNew;

    let layout = buildAntiPatternSessionLayout(exam.questions, {
      shuffleQuestions: Boolean(exam.shuffleQuestions),
      shuffleOptions: Boolean(exam.shuffleOptions),
    });

    let initialAnswers: Record<string, number> = {};
    let initialAnswersByOptionId: Record<string, string> | undefined;
    let initialWrittenAnswers: Record<string, string> | undefined;
    let initialMarkedForReview: string[] = [];
    let initialQuestionIndex = 0;
    let initialRemainingSeconds: number | null = null;
    let resumedFromAttemptId: string | null = null;
    let resumedFromQuestionNumber: number | null = null;

    if (eligibility.shouldResumeFromTerminated && eligibility.resumeSourceAttemptId) {
      const sourceAttempt = completedList.find(
        (a) =>
          a.id === eligibility.resumeSourceAttemptId &&
          a.studentId === student.uid &&
          a.examId === exam.id &&
          isAttemptTerminatedForRetake(a)
      );
      if (sourceAttempt) {
        const rawOrder = sourceAttempt.questionOrder;
        const enforcedOrder = enforceTwoPhaseOnSavedOrder(exam.questions, rawOrder);
        let mappedIndex =
          typeof sourceAttempt.lastQuestionIndex === "number"
            ? sourceAttempt.lastQuestionIndex
            : (sourceAttempt.currentQuestionIndex ?? 0);
        if (
          Array.isArray(rawOrder) &&
          rawOrder.length > 0 &&
          rawOrder.some((id, idx) => id !== enforcedOrder[idx])
        ) {
          const prevQid = rawOrder[mappedIndex];
          if (prevQid) {
            const newIdx = enforcedOrder.indexOf(prevQid);
            if (newIdx >= 0) mappedIndex = newIdx;
          }
        }
        initialQuestionIndex = clampResumedQuestionIndex(mappedIndex, enforcedOrder.length);
        initialAnswers = { ...(sourceAttempt.answers ?? {}) };
        initialAnswersByOptionId = sourceAttempt.answersByOptionId
          ? { ...sourceAttempt.answersByOptionId }
          : undefined;
        initialWrittenAnswers = sourceAttempt.writtenAnswers
          ? { ...sourceAttempt.writtenAnswers }
          : undefined;
        initialMarkedForReview = Array.isArray(sourceAttempt.markedForReview)
          ? [...sourceAttempt.markedForReview]
          : [];
        layout = {
          questionOrder: enforcedOrder,
          optionOrders: sourceAttempt.optionOrders ?? layout.optionOrders,
          optionOrderByQuestionId:
            sourceAttempt.optionOrderByQuestionId ?? layout.optionOrderByQuestionId,
        };
        initialRemainingSeconds = resolveResumedRemainingSeconds(
          sourceAttempt.remainingSeconds,
          exam.durationMinutes
        );
        resumedFromAttemptId = sourceAttempt.id;
        resumedFromQuestionNumber = initialQuestionIndex + 1;
      }
    }

    const { questionOrder, optionOrders, optionOrderByQuestionId } = layout;

    const attemptId = generateId("att");
    const nowIso = new Date().toISOString();
    const studentPhotoUrl = clampInlineImageDataUrl(student.photoUrl);
    const retakeReason = eligibility.isFirstAttempt ? null : eligibility.retakeType;

    const meta: AttemptAnswersMeta = {
      examTitle: exam.title,
      attemptNumber,
      studentPhotoUrl,
      correctCount: 0,
      totalQuestions: exam.questions.length,
      passed: false,
      faceStrikes: 0,
      audioStrikes: 0,
      deviceStrikes: 0,
      locationStrikes: 0,
      baselineLocation,
      currentQuestionIndex: initialQuestionIndex,
      lastQuestionIndex: initialQuestionIndex,
      remainingSeconds: initialRemainingSeconds,
      retakeReason,
      resumedFromAttemptId,
      resumedFromQuestionNumber,
      markedForReview: initialMarkedForReview,
      questionOrder,
      optionOrders,
      optionOrderByQuestionId,
      ...(initialAnswersByOptionId ? { answersByOptionId: initialAnswersByOptionId } : {}),
      ...(initialWrittenAnswers ? { writtenAnswers: initialWrittenAnswers } : {}),
      proctoringStatus: "safe",
      liveFrameDataUrl: null,
      liveFrameUpdatedAt: null,
      violationLog: [],
    };

    const baseInsertRow = {
      id: attemptId,
      exam_id: exam.id,
      student_uid: student.uid,
      student_name: student.name,
      student_email: student.email,
      status: "in_progress",
      strikes: 0,
      identity_strikes: 0,
      answers: packAttemptAnswers(initialAnswers, meta),
      score: 0,
      termination_reason: null,
      teacher_command: null,
      started_at: nowIso,
      submitted_at: null,
      updated_at: nowIso,
    };

    const fullInsertRow = {
      ...baseInsertRow,
      retake_reason: retakeReason,
      last_question_index: initialQuestionIndex,
      remaining_seconds: initialRemainingSeconds,
      resumed_from_attempt_id: resumedFromAttemptId,
    };

    const { error: insertErr } = await supabase
      .from("attempts")
      .insert(fullInsertRow);

    if (insertErr) {
      const msg = String(insertErr.message ?? "");
      if (
        insertErr.code === "42703" ||
        insertErr.code === "PGRST204" ||
        msg.includes("does not exist") ||
        msg.includes("schema cache")
      ) {
        const { error: fallbackInsertErr } = await supabase
          .from("attempts")
          .insert(baseInsertRow);
        if (fallbackInsertErr) throw fallbackInsertErr;
      } else {
        throw insertErr;
      }
    }

    void dispatchNotificationEventBestEffort({
      eventType: "exam_started",
      examId: exam.id,
      attemptId,
    });

    return mapAttemptRowToExamAttempt(fullInsertRow as AttemptRow);
  } catch (err) {
    throw formatSupabaseError(err, "starting exam attempt");
  }
}

export async function syncAttemptProgress(
  attemptId: string,
  updates: {
    answers?: Record<string, number>;
    answersByOptionId?: Record<string, string>;
    writtenAnswers?: Record<string, string>;
    currentQuestionIndex?: number;
    markedForReview?: string[];
    proctoringStatus?: ProctoringLiveState;
    liveFrameDataUrl?: string | null;
    liveFrameUpdatedAt?: number | null;
  }
): Promise<void> {
  try {
    await withExponentialBackoff(async () => {
      const existingRow = await getAttemptRowById(attemptId);
      if (!existingRow) return;

      const { answers: existingAnswers, meta: existingMeta } =
        unpackAttemptAnswers(existingRow.answers);

      const mergedAnswers = updates.answers ?? existingAnswers;
      const mergedMeta: AttemptAnswersMeta = {
        ...existingMeta,
        ...(updates.answersByOptionId !== undefined
          ? { answersByOptionId: updates.answersByOptionId }
          : {}),
        ...(updates.writtenAnswers !== undefined
          ? { writtenAnswers: updates.writtenAnswers }
          : {}),
        ...(typeof updates.currentQuestionIndex === "number"
          ? { currentQuestionIndex: updates.currentQuestionIndex }
          : {}),
        ...(updates.markedForReview !== undefined
          ? { markedForReview: updates.markedForReview }
          : {}),
        ...(updates.proctoringStatus !== undefined
          ? { proctoringStatus: updates.proctoringStatus }
          : {}),
        ...(updates.liveFrameDataUrl !== undefined
          ? {
              liveFrameDataUrl: clampInlineImageDataUrl(
                updates.liveFrameDataUrl
              ),
            }
          : {}),
        ...(updates.liveFrameUpdatedAt !== undefined
          ? { liveFrameUpdatedAt: updates.liveFrameUpdatedAt }
          : {}),
      };

      const { error } = await supabase
        .from("attempts")
        .update({
          answers: packAttemptAnswers(mergedAnswers, mergedMeta),
          updated_at: new Date().toISOString(),
        })
        .eq("id", attemptId);

      if (error) {
        throw error;
      }
    });
  } catch (err) {
    throw formatSupabaseError(err, "syncing attempt progress");
  }
}

export async function finalizeAttempt(params: {
  attemptId: string;
  exam: ExamDoc;
  answers: Record<string, number>;
  answersByOptionId?: Record<string, string>;
  writtenAnswers?: Record<string, string>;
  status: Extract<
    AttemptStatus,
    "submitted" | "terminated" | "terminated_violation" | "auto_submitted" | "forced_submit"
  >;
  terminatedReason?: string;
  strikes?: number;
  faceStrikes?: number;
  audioStrikes?: number;
  deviceStrikes?: number;
  locationStrikes?: number;
  identityStrikes?: number;
  violationLog?: ViolationLogEntry[];
  lastQuestionIndex?: number | null;
  remainingSeconds?: number | null;
}): Promise<{
  score: number;
  correctCount: number;
  totalQuestions: number;
  passed: boolean;
  mcqCount?: number;
  writtenCount?: number;
  mcqScore?: number;
  mcqMaxMarks?: number;
  mcqPercentage?: number;
  mcqCorrectCount?: number;
  mcqIncorrectCount?: number;
  unansweredMcqCount?: number;
  writtenMaxMarks?: number;
  hasWrittenQuestions?: boolean;
  gradingStatus?: AttemptGradingSummary["gradingStatus"];
  resultReleaseStatus?: AttemptGradingSummary["resultReleaseStatus"];
}> {
  const portalQuestions = params.exam.questions.map((q, idx) =>
    normalizeQuestionToPortal(q, idx)
  );
  const evalSummary = evaluateAttempt({
    questions: portalQuestions,
    answersByOptionId: params.answersByOptionId,
    answersByIndex: params.answers,
    writtenAnswers: params.writtenAnswers,
    writtenGrades: {},
    passingScorePercent: params.exam.passingScorePercent ?? 50,
    isExplicitlyFinalized: false,
    releasePolicy: params.exam.resultReleasePolicy ?? "mcq_immediate_final_manual",
  });

  // Legacy return shape + full aggregate summary (never returns answer keys)
  const graded = {
    score: evalSummary.mcqPercentage,
    correctCount: evalSummary.mcqCorrectCount,
    totalQuestions: evalSummary.hasWrittenQuestions
      ? evalSummary.mcqCount
      : evalSummary.mcqCount || params.exam.questions.length,
    passed: evalSummary.hasWrittenQuestions ? false : Boolean(evalSummary.passed),
    mcqCount: evalSummary.mcqCount,
    writtenCount: evalSummary.writtenCount,
    mcqScore: evalSummary.mcqScore,
    mcqMaxMarks: evalSummary.mcqMaxMarks,
    mcqPercentage: evalSummary.mcqPercentage,
    mcqCorrectCount: evalSummary.mcqCorrectCount,
    mcqIncorrectCount: evalSummary.mcqIncorrectCount,
    unansweredMcqCount: evalSummary.unansweredMcqCount ?? 0,
    writtenMaxMarks: evalSummary.writtenMaxMarks,
    hasWrittenQuestions: evalSummary.hasWrittenQuestions,
    gradingStatus: evalSummary.gradingStatus,
    resultReleaseStatus: evalSummary.resultReleaseStatus,
  };

  try {
    await withExponentialBackoff(async () => {
      const existingRow = await getAttemptRowById(params.attemptId);
      const { meta: existingMeta } = unpackAttemptAnswers(existingRow?.answers);
      const nowIso = new Date().toISOString();

      const updatedMeta: AttemptAnswersMeta = {
        ...existingMeta,
        examTitle: params.exam.title,
        correctCount: graded.correctCount,
        totalQuestions: graded.totalQuestions,
        passed: evalSummary.hasWrittenQuestions ? false : Boolean(evalSummary.passed),
        mcqScore: evalSummary.mcqScore,
        mcqMaxMarks: evalSummary.mcqMaxMarks,
        mcqPercentage: evalSummary.mcqPercentage,
        mcqCorrectCount: evalSummary.mcqCorrectCount,
        mcqIncorrectCount: evalSummary.mcqIncorrectCount,
        unansweredMcqCount: evalSummary.unansweredMcqCount ?? 0,
        writtenMarksAwarded: 0,
        writtenMaxMarks: evalSummary.writtenMaxMarks,
        gradingStatus: evalSummary.gradingStatus,
        resultReleaseStatus: evalSummary.resultReleaseStatus,
        finalScore: evalSummary.finalScore,
        finalPercentage: evalSummary.finalPercentage,
        finalPassed: evalSummary.passed,
        proctoringStatus: isAttemptTerminated(params.status)
          ? "violation"
          : "safe",
        liveFrameDataUrl: null,
        ...(params.answersByOptionId !== undefined
          ? { answersByOptionId: params.answersByOptionId }
          : {}),
        ...(params.writtenAnswers !== undefined
          ? { writtenAnswers: params.writtenAnswers }
          : {}),
        ...(typeof params.faceStrikes === "number"
          ? { faceStrikes: params.faceStrikes }
          : {}),
        ...(typeof params.audioStrikes === "number"
          ? { audioStrikes: params.audioStrikes }
          : {}),
        ...(typeof params.deviceStrikes === "number"
          ? { deviceStrikes: params.deviceStrikes }
          : {}),
        ...(typeof params.locationStrikes === "number"
          ? { locationStrikes: params.locationStrikes }
          : {}),
        ...(params.violationLog ? { violationLog: params.violationLog } : {}),
        ...(typeof params.lastQuestionIndex === "number" && Number.isFinite(params.lastQuestionIndex)
          ? {
              currentQuestionIndex: Math.max(0, Math.floor(params.lastQuestionIndex)),
              lastQuestionIndex: Math.max(0, Math.floor(params.lastQuestionIndex)),
            }
          : {}),
        ...(typeof params.remainingSeconds === "number" && Number.isFinite(params.remainingSeconds)
          ? { remainingSeconds: Math.max(0, Math.floor(params.remainingSeconds)) }
          : {}),
      };

      const baseUpdatePayload: Record<string, unknown> = {
        answers: packAttemptAnswers(params.answers, updatedMeta),
        status: params.status,
        score: evalSummary.hasWrittenQuestions
          ? (evalSummary.finalPercentage ?? evalSummary.mcqPercentage)
          : evalSummary.mcqPercentage,
        termination_reason: params.terminatedReason ?? null,
        submitted_at: nowIso,
        updated_at: nowIso,
        ...(typeof params.strikes === "number"
          ? { strikes: params.strikes }
          : {}),
        ...(typeof params.identityStrikes === "number"
          ? { identity_strikes: params.identityStrikes }
          : {}),
      };

      const fullUpdatePayload: Record<string, unknown> = {
        ...baseUpdatePayload,
        ...(typeof params.lastQuestionIndex === "number" && Number.isFinite(params.lastQuestionIndex)
          ? { last_question_index: Math.max(0, Math.floor(params.lastQuestionIndex)) }
          : {}),
        ...(typeof params.remainingSeconds === "number" && Number.isFinite(params.remainingSeconds)
          ? { remaining_seconds: Math.max(0, Math.floor(params.remainingSeconds)) }
          : {}),
      };

      const { error } = await supabase
        .from("attempts")
        .update(fullUpdatePayload)
        .eq("id", params.attemptId);

      if (error) {
        const msg = String(error.message ?? "");
        if (
          error.code === "42703" ||
          error.code === "PGRST204" ||
          msg.includes("does not exist") ||
          msg.includes("schema cache")
        ) {
          const { error: fallbackErr } = await supabase
            .from("attempts")
            .update(baseUpdatePayload)
            .eq("id", params.attemptId);
          if (fallbackErr) throw fallbackErr;
          return;
        }
        throw error;
      }
    });

    void dispatchNotificationEventBestEffort({
      eventType: "exam_completed",
      examId: params.exam.id,
      attemptId: params.attemptId,
      obtainedMarks: graded.mcqScore,
      totalMarks:
        (typeof graded.mcqMaxMarks === "number" ? graded.mcqMaxMarks : 0) +
        (typeof graded.writtenMaxMarks === "number"
          ? graded.writtenMaxMarks
          : 0),
      percentage: graded.score,
      awaitingGrading: Boolean(graded.hasWrittenQuestions),
    });

    return graded;
  } catch (err) {
    throw formatSupabaseError(err, "submitting exam attempt");
  }
}

export async function persistAttemptGradingUpdate(
  attemptId: string,
  updates: {
    writtenGrades?: ExamAttempt["writtenGrades"];
    mcqScore?: number;
    mcqMaxMarks?: number;
    mcqPercentage?: number;
    writtenMarksAwarded?: number;
    writtenMaxMarks?: number;
    gradingStatus: ExamAttempt["gradingStatus"];
    resultReleaseStatus: ExamAttempt["resultReleaseStatus"];
    finalScore: number | null;
    finalPercentage: number | null;
    finalPassed: boolean | null;
    finalizedBy?: string | null;
    finalizedByName?: string | null;
    finalizedAt?: string | null;
  }
): Promise<void> {
  try {
    await withExponentialBackoff(async () => {
      const existingRow = await getAttemptRowById(attemptId);
      if (!existingRow) return;

      const { answers: existingAnswers, meta: existingMeta } =
        unpackAttemptAnswers(existingRow.answers);

      const mergedMeta: AttemptAnswersMeta = {
        ...existingMeta,
        ...(updates.writtenGrades !== undefined
          ? { writtenGrades: updates.writtenGrades }
          : {}),
        ...(updates.mcqScore !== undefined ? { mcqScore: updates.mcqScore } : {}),
        ...(updates.mcqMaxMarks !== undefined
          ? { mcqMaxMarks: updates.mcqMaxMarks }
          : {}),
        ...(updates.mcqPercentage !== undefined
          ? { mcqPercentage: updates.mcqPercentage }
          : {}),
        ...(updates.writtenMarksAwarded !== undefined
          ? { writtenMarksAwarded: updates.writtenMarksAwarded }
          : {}),
        ...(updates.writtenMaxMarks !== undefined
          ? { writtenMaxMarks: updates.writtenMaxMarks }
          : {}),
        gradingStatus: updates.gradingStatus,
        resultReleaseStatus: updates.resultReleaseStatus,
        finalScore: updates.finalScore,
        finalPercentage: updates.finalPercentage,
        finalPassed: updates.finalPassed,
        passed: updates.finalPassed ?? existingMeta.passed,
        finalizedBy: updates.finalizedBy ?? existingMeta.finalizedBy ?? null,
        finalizedByName:
          updates.finalizedByName ?? existingMeta.finalizedByName ?? null,
        finalizedAt: updates.finalizedAt ?? existingMeta.finalizedAt ?? null,
      };

      const updateRow: Record<string, unknown> = {
        answers: packAttemptAnswers(existingAnswers, mergedMeta),
        updated_at: new Date().toISOString(),
      };
      if (
        updates.gradingStatus === "finalized" &&
        typeof updates.finalPercentage === "number"
      ) {
        updateRow.score = updates.finalPercentage;
      }

      const { error } = await supabase
        .from("attempts")
        .update(updateRow)
        .eq("id", attemptId);

      if (error) {
        throw error;
      }
    });
  } catch (err) {
    throw formatSupabaseError(err, "saving attempt grading update");
  }
}

export async function sendTeacherWarning(
  attemptId: string,
  message: string
): Promise<void> {
  try {
    const commandPayload = JSON.stringify({
      type: "WARN",
      message: message.trim(),
      sentAt: Date.now(),
    });

    const { error } = await supabase
      .from("attempts")
      .update({
        teacher_command: commandPayload,
        updated_at: new Date().toISOString(),
      })
      .eq("id", attemptId);

    if (error) {
      throw error;
    }
  } catch (err) {
    throw formatSupabaseError(err, "sending teacher warning");
  }
}

export async function dismissTeacherWarning(attemptId: string): Promise<void> {
  try {
    const { error } = await supabase
      .from("attempts")
      .update({
        teacher_command: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", attemptId);

    if (error) {
      throw error;
    }
  } catch (err) {
    throw formatSupabaseError(err, "dismissing warning");
  }
}

export async function forceTerminateAttempt(
  attempt: ExamAttempt,
  exam: ExamDoc | undefined,
  reason: string
): Promise<void> {
  const graded = exam
    ? gradeAttempt(
        exam.questions,
        attempt.answers ?? {},
        exam.passingScorePercent ?? 50
      )
    : {
        score: attempt.score ?? 0,
        correctCount: attempt.correctCount ?? 0,
        totalQuestions: attempt.totalQuestions ?? 0,
        passed: false,
      };

  try {
    const existingRow = await getAttemptRowById(attempt.id);
    const { answers: existingAnswers, meta: existingMeta } =
      unpackAttemptAnswers(existingRow?.answers);
    const nowIso = new Date().toISOString();

    const updatedMeta: AttemptAnswersMeta = {
      ...existingMeta,
      correctCount: graded.correctCount,
      totalQuestions: graded.totalQuestions,
      passed: graded.passed,
      proctoringStatus: "violation",
      liveFrameDataUrl: null,
    };

    const { error } = await supabase
      .from("attempts")
      .update({
        status: "terminated",
        score: graded.score,
        termination_reason: reason,
        teacher_command: "FORCE_SUBMIT",
        answers: packAttemptAnswers(
          Object.keys(existingAnswers).length > 0
            ? existingAnswers
            : (attempt.answers ?? {}),
          updatedMeta
        ),
        submitted_at: nowIso,
        updated_at: nowIso,
      })
      .eq("id", attempt.id);

    if (error) {
      throw error;
    }
  } catch (err) {
    throw formatSupabaseError(err, "terminating attempt");
  }
}

/* -------------------------------------------------------------------------- */
/* Proctoring Violations (public.violations + public.attempts strike update)  */
/* -------------------------------------------------------------------------- */

export async function recordViolation(params: {
  attemptId: string;
  examId: string;
  studentId: string;
  studentName?: string;
  type: ViolationType;
  severity: ViolationSeverity;
  description: string;
  snapshotDataUrl?: string | null;
  incrementStrike?: boolean;
  extraAttemptFields?: Record<string, unknown>;
}): Promise<{ violationId: string; snapshotUrl: string | null }> {
  const violationId = generateId("vio");
  const snapshotUrl = clampInlineImageDataUrl(params.snapshotDataUrl);
  const nowIso = new Date().toISOString();

  try {
    await withExponentialBackoff(async () => {
      const { error: vioErr } = await supabase.from("violations").upsert(
        {
          id: violationId,
          attempt_id: params.attemptId,
          exam_id: params.examId,
          student_uid: params.studentId,
          student_name: params.studentName ?? "Student",
          type: params.type,
          message: params.description,
          snapshot_url: snapshotUrl,
          created_at: nowIso,
        },
        { onConflict: "id" }
      );

      if (vioErr) {
        throw vioErr;
      }

      const existingRow = await getAttemptRowById(params.attemptId);
      const currentStrikes =
        typeof existingRow?.strikes === "number" ? existingRow.strikes : 0;
      const currentIdentityStrikes =
        typeof existingRow?.identity_strikes === "number"
          ? existingRow.identity_strikes
          : 0;

      const extra = params.extraAttemptFields ?? {};
      const isIdentityType =
        params.type === "identity_mismatch" ||
        params.type === "face_mismatch" ||
        params.type === "multiple_faces";

      const nextIdentityStrikes =
        typeof extra.identityStrikes === "number"
          ? Math.max(
              extra.identityStrikes,
              currentIdentityStrikes + (isIdentityType ? 1 : 0)
            )
          : isIdentityType
            ? currentIdentityStrikes + 1
            : currentIdentityStrikes;

      const nextStrikes =
        typeof extra.strikes === "number"
          ? Math.max(
              extra.strikes,
              currentStrikes + (params.incrementStrike !== false ? 1 : 0)
            )
          : typeof extra.strikeCount === "number"
            ? Math.max(
                extra.strikeCount,
                currentStrikes + (params.incrementStrike !== false ? 1 : 0)
              )
            : params.incrementStrike !== false
              ? Math.max(currentStrikes + 1, nextIdentityStrikes)
              : currentStrikes;

      const { answers: existingAnswers, meta: existingMeta } =
        unpackAttemptAnswers(existingRow?.answers);

      const updatedMeta: AttemptAnswersMeta = {
        ...existingMeta,
        proctoringStatus:
          params.severity === "high" || params.severity === "critical"
            ? "violation"
            : "warning",
        ...(typeof extra.faceStrikes === "number"
          ? { faceStrikes: extra.faceStrikes }
          : {}),
        ...(typeof extra.audioStrikes === "number"
          ? { audioStrikes: extra.audioStrikes }
          : {}),
        ...(typeof extra.deviceStrikes === "number"
          ? { deviceStrikes: extra.deviceStrikes }
          : {}),
        ...(typeof extra.locationStrikes === "number"
          ? { locationStrikes: extra.locationStrikes }
          : {}),
        ...(Array.isArray(extra.violationLog)
          ? { violationLog: extra.violationLog as ViolationLogEntry[] }
          : {}),
      };

      const { error: attErr } = await supabase
        .from("attempts")
        .update({
          strikes: nextStrikes,
          identity_strikes: nextIdentityStrikes,
          answers: packAttemptAnswers(existingAnswers, updatedMeta),
          updated_at: nowIso,
        })
        .eq("id", params.attemptId);

      if (attErr) {
        throw attErr;
      }
    });

    if (params.incrementStrike !== false) {
      const extraStrikes =
        typeof params.extraAttemptFields?.strikes === "number"
          ? params.extraAttemptFields.strikes
          : undefined;
      void dispatchNotificationEventBestEffort({
        eventType: "violation_detected",
        examId: params.examId,
        attemptId: params.attemptId,
        violationId,
        violationType: params.type,
        strikeNumber: extraStrikes,
        description: params.description,
      });
    }

    return { violationId, snapshotUrl };
  } catch (err) {
    throw formatSupabaseError(err, "recording proctoring violation");
  }
}

export async function flushExamOfflineQueue(
  examId: string,
  userId: string,
  exam: ExamDoc
): Promise<{
  flushedCount: number;
  remainingCount: number;
  finalizedResult?: {
    status: AttemptStatus;
    score: number;
    correctCount: number;
    totalQuestions: number;
    passed: boolean;
    reason?: string;
    strikes?: number;
    faceStrikes?: number;
    audioStrikes?: number;
    deviceStrikes?: number;
    locationStrikes?: number;
    identityStrikes?: number;
    violationLog?: ViolationLogEntry[];
  };
}> {
  const queue = readOfflineQueue(examId, userId);
  if (queue.length === 0) {
    return { flushedCount: 0, remainingCount: 0 };
  }

  const remaining: QueuedMutation[] = [];
  let flushedCount = 0;
  let finalizedResult:
    | {
        status: AttemptStatus;
        score: number;
        correctCount: number;
        totalQuestions: number;
        passed: boolean;
        reason?: string;
        strikes?: number;
        faceStrikes?: number;
        audioStrikes?: number;
        deviceStrikes?: number;
        locationStrikes?: number;
        identityStrikes?: number;
        violationLog?: ViolationLogEntry[];
      }
    | undefined;

  for (let i = 0; i < queue.length; i += 1) {
    const item = queue[i];
    try {
      if (item.kind === "sync_progress") {
        await syncAttemptProgress(item.attemptId, item.updates);
      } else if (item.kind === "record_violation") {
        await recordViolation(item.payload);
      } else if (item.kind === "finalize_attempt") {
        const finalStatus =
          item.payload.status === "terminated" ||
          item.payload.status === "terminated_violation"
            ? item.payload.status
            : "submitted";
        const graded = await finalizeAttempt({
          attemptId: item.payload.attemptId,
          exam: {
            ...exam,
            questions: item.payload.questions,
            passingScorePercent: item.payload.passingScorePercent,
          },
          answers: item.payload.answers,
          answersByOptionId: item.payload.answersByOptionId,
          writtenAnswers: item.payload.writtenAnswers,
          status: finalStatus,
          terminatedReason: item.payload.terminatedReason,
          strikes: item.payload.strikes,
          faceStrikes: item.payload.faceStrikes,
          audioStrikes: item.payload.audioStrikes,
          deviceStrikes: item.payload.deviceStrikes,
          locationStrikes: item.payload.locationStrikes,
          identityStrikes: item.payload.identityStrikes,
          violationLog: item.payload.violationLog,
        });
        finalizedResult = {
          status: finalStatus,
          ...graded,
          reason: item.payload.terminatedReason,
          strikes: item.payload.strikes,
          faceStrikes: item.payload.faceStrikes,
          audioStrikes: item.payload.audioStrikes,
          deviceStrikes: item.payload.deviceStrikes,
          locationStrikes: item.payload.locationStrikes,
          identityStrikes: item.payload.identityStrikes,
          violationLog: item.payload.violationLog,
        };
      }
      flushedCount += 1;
    } catch {
      // Preserve this item and any subsequent items to maintain ordering
      remaining.push(...queue.slice(i));
      break;
    }
  }

  writeOfflineQueue(examId, userId, remaining);
  return {
    flushedCount,
    remainingCount: remaining.length,
    finalizedResult,
  };
}

export async function saveAttemptBaselineLocation(
  attemptId: string,
  baselineLocation: BaselineLocation
): Promise<void> {
  try {
    const existingRow = await getAttemptRowById(attemptId);
    if (!existingRow) return;

    const { answers, meta } = unpackAttemptAnswers(existingRow.answers);
    const updatedMeta: AttemptAnswersMeta = {
      ...meta,
      baselineLocation,
    };

    const { error } = await supabase
      .from("attempts")
      .update({
        answers: packAttemptAnswers(answers, updatedMeta),
        updated_at: new Date().toISOString(),
      })
      .eq("id", attemptId);

    if (error) {
      throw error;
    }
  } catch (err) {
    throw formatSupabaseError(err, "saving baseline location");
  }
}

export async function getViolationSnapshot(
  violationId: string,
  idToken?: string | null
): Promise<string | null> {
  if (!violationId) return null;

  // Prefer the authenticated private-cached media endpoint (binary + ETag + 7-day browser cache)
  if (idToken && typeof window !== "undefined") {
    try {
      const res = await fetch(
        `/api/media/violation/${encodeURIComponent(violationId)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${idToken}` },
        }
      );
      if (res.status === 404) return null;
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size > 0) {
          return URL.createObjectURL(blob);
        }
        return null;
      }
    } catch {
      // Fall through to single-row lookup only if media route request fails
    }
  }

  try {
    const rawUrl = await withExponentialBackoff(async () => {
      const { data, error } = await supabase
        .from("violations")
        .select("snapshot_url")
        .eq("id", violationId)
        .maybeSingle();

      if (error) {
        throw error;
      }
      return (data as { snapshot_url?: string | null } | null)?.snapshot_url ?? null;
    });

    if (!rawUrl || typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (
      trimmed.startsWith("data:image/") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("http://")
    ) {
      return trimmed;
    }
    return null;
  } catch (err) {
    throw formatSupabaseError(err, "loading violation evidence snapshot");
  }
}

export async function getAttemptViolations(
  attemptId: string
): Promise<ViolationDoc[]> {
  try {
    const rows = await withExponentialBackoff(async () => {
      const { data, error } = await supabase
        .from("violations")
        .select(VIOLATION_METADATA_COLUMNS)
        .eq("attempt_id", attemptId)
        .order("created_at", { ascending: false })
        .limit(100);

      if (error) {
        throw error;
      }
      return (data ?? []) as ViolationRow[];
    });

    return rows
      .map(mapViolationRowToViolationDoc)
      .sort((a, b) => toEpochMs(b.timestamp) - toEpochMs(a.timestamp));
  } catch (err) {
    throw formatSupabaseError(err, "loading exam violations");
  }
}

/* -------------------------------------------------------------------------- */
/* Real-Time Subscriptions via supabase.channel(...) (`postgres_changes`)     */
/* -------------------------------------------------------------------------- */

const WAR_ROOM_POLL_INTERVAL_MS = 45_000; // Strictly >= 45s War Room poll (paused when document.hidden === true)
const ACTIVE_EXAM_COMMAND_POLL_MS = 30_000; // 30s scalar-only active-exam teacher command poll (paused when hidden)

function createVisibilityAwareFallbackPoller(
  pollFn: () => void,
  isRealtimeSubscribed: () => boolean,
  intervalMs = WAR_ROOM_POLL_INTERVAL_MS
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  // Never fire an immediate burst refetch on visibilitychange — only tick while visible.
  const timer = window.setInterval(() => {
    if (isRealtimeSubscribed()) return;
    if (typeof document !== "undefined" && document.hidden) return;
    pollFn();
  }, intervalMs);

  return () => {
    window.clearInterval(timer);
  };
}

interface SharedPollerChannel<T> {
  listeners: Set<{ onData: (value: T) => void; onError?: (err: Error) => void }>;
  lastValue?: T;
  hasValue: boolean;
  inFlight: boolean;
  stopTimer: () => void;
  fetchNow: (force?: boolean) => Promise<void>;
}

const activeAttemptPollers = new Map<string, SharedPollerChannel<ExamAttempt | null>>();
const activeWarRoomAttemptPollers = new Map<string, SharedPollerChannel<ExamAttempt[]>>();
const activeWarRoomViolationPollers = new Map<string, SharedPollerChannel<ViolationDoc[]>>();

export function subscribeAttempt(
  attemptId: string,
  onData: (attempt: ExamAttempt | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const cleanId = (attemptId || "").trim();
  if (!cleanId) return () => {};

  const listener = { onData, onError };
  let channel = activeAttemptPollers.get(cleanId);

  if (!channel) {
    const newChannel: SharedPollerChannel<ExamAttempt | null> = {
      listeners: new Set(),
      hasValue: false,
      inFlight: false,
      stopTimer: () => {},
      fetchNow: async () => {
        if (newChannel.inFlight || newChannel.listeners.size === 0) return;
        newChannel.inFlight = true;
        try {
          const { data, error } = await supabase
            .from("attempts")
            .select(ATTEMPT_POLL_METADATA_COLUMNS)
            .eq("id", cleanId)
            .maybeSingle();

          if (newChannel.listeners.size === 0) return;
          if (error) {
            const formatted = formatSupabaseError(error, "subscribing to exam attempt");
            for (const sub of newChannel.listeners) sub.onError?.(formatted);
            return;
          }
          const mapped = data ? mapAttemptRowToExamAttempt(data as AttemptRow) : null;
          newChannel.lastValue = mapped;
          newChannel.hasValue = true;
          for (const sub of newChannel.listeners) sub.onData(mapped);
        } catch (err) {
          if (newChannel.listeners.size === 0) return;
          const formatted = formatSupabaseError(err, "subscribing to exam attempt");
          for (const sub of newChannel.listeners) sub.onError?.(formatted);
        } finally {
          newChannel.inFlight = false;
        }
      },
    };
    newChannel.stopTimer = createVisibilityAwareFallbackPoller(
      () => {
        void newChannel.fetchNow();
      },
      () => false,
      ACTIVE_EXAM_COMMAND_POLL_MS
    );
    activeAttemptPollers.set(cleanId, newChannel);
    channel = newChannel;
  }

  channel.listeners.add(listener);
  if (channel.hasValue) {
    onData(channel.lastValue ?? null);
  } else {
    void channel.fetchNow();
  }

  return () => {
    const ch = activeAttemptPollers.get(cleanId);
    if (!ch) return;
    ch.listeners.delete(listener);
    if (ch.listeners.size === 0) {
      ch.stopTimer();
      activeAttemptPollers.delete(cleanId);
    }
  };
}

async function queryAttemptRowsWithSummaryFallback(
  filterCol: "student_uid" | "exam_id",
  filterVal: string,
  includeSummaryProjections: boolean
): Promise<AttemptRow[]> {
  const selectCols = includeSummaryProjections
    ? ATTEMPT_LIST_SUMMARY_COLUMNS
    : ATTEMPT_POLL_METADATA_COLUMNS;

  let { data, error } = await supabase
    .from("attempts")
    .select(selectCols)
    .eq(filterCol, filterVal)
    .order("started_at", { ascending: false });

  if (
    error &&
    includeSummaryProjections &&
    (String(error.message ?? "").toLowerCase().includes("column") ||
      String(error.message ?? "").toLowerCase().includes("parse") ||
      error.code === "PGRST204" ||
      error.code === "PGRST100")
  ) {
    const fallback = await supabase
      .from("attempts")
      .select(ATTEMPT_POLL_METADATA_COLUMNS)
      .eq(filterCol, filterVal)
      .order("started_at", { ascending: false });
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error) {
    throw error;
  }
  return (data ?? []) as unknown as AttemptRow[];
}

export function subscribeStudentAttempts(
  studentId: string,
  onData: (attempts: ExamAttempt[]) => void,
  onError?: (err: Error) => void,
  options?: Pick<ListSubscriptionOptions, "force">
): Unsubscribe {
  let active = true;

  // Fetch once with shared 45s dedup cache; manual Refresh passes { force: true }.
  void (async () => {
    try {
      const items = await attemptListDedupCache.getOrLoad(
        `student:${studentId}`,
        async () => {
          const rows = await queryAttemptRowsWithSummaryFallback(
            "student_uid",
            studentId,
            true
          );
          return rows
            .map(mapAttemptRowToExamAttempt)
            .sort((a, b) => toEpochMs(b.startedAt) - toEpochMs(a.startedAt));
        },
        { force: options?.force === true }
      );
      if (!active) return;
      onData(items);
    } catch (err) {
      if (!active) return;
      onError?.(formatSupabaseError(err, "loading student attempts"));
    }
  })();

  return () => {
    active = false;
  };
}

export function subscribeExamAttempts(
  examId: string,
  onData: (attempts: ExamAttempt[]) => void,
  onError?: (err: Error) => void,
  options?: ListSubscriptionOptions
): Unsubscribe {
  const cleanExamId = (examId || "").trim();
  if (!cleanExamId) return () => {};

  const requestedPollMs =
    typeof options?.pollIntervalMs === "number" && options.pollIntervalMs > 0
      ? Math.max(WAR_ROOM_POLL_INTERVAL_MS, options.pollIntervalMs)
      : 0;

  // One-shot non-polling views (Analytics, Exam Detail, Records): fetch once with compact summary scalars + 45s dedup cache
  if (requestedPollMs === 0) {
    let active = true;
    void (async () => {
      try {
        const items = await attemptListDedupCache.getOrLoad(
          `exam:${cleanExamId}`,
          async () => {
            const rows = await withExponentialBackoff(
              () => queryAttemptRowsWithSummaryFallback("exam_id", cleanExamId, true),
              { shouldRetry: (err) => active && isTransientNetworkError(err) }
            );
            return rows
              .map(mapAttemptRowToExamAttempt)
              .sort((a, b) => toEpochMs(b.startedAt) - toEpochMs(a.startedAt));
          },
          { force: options?.force === true }
        );
        if (!active) return;
        onData(items);
      } catch (err) {
        if (!active) return;
        onError?.(formatSupabaseError(err, "loading exam attempts"));
      }
    })();

    return () => {
      active = false;
    };
  }

  // Active Live War Room polling: strictly >= 45s, visibility-aware, scalar-only, and deduplicated across components
  const listener = { onData, onError };
  let channel = activeWarRoomAttemptPollers.get(cleanExamId);

  if (!channel) {
    const newChannel: SharedPollerChannel<ExamAttempt[]> = {
      listeners: new Set(),
      hasValue: false,
      inFlight: false,
      stopTimer: () => {},
      fetchNow: async (force = false) => {
        if (newChannel.inFlight || newChannel.listeners.size === 0) return;
        newChannel.inFlight = true;
        try {
          const items = await attemptListDedupCache.getOrLoad(
            `warroom_exam:${cleanExamId}`,
            async () => {
              const rows = await withExponentialBackoff(
                () => queryAttemptRowsWithSummaryFallback("exam_id", cleanExamId, false),
                {
                  shouldRetry: (err) =>
                    newChannel.listeners.size > 0 && isTransientNetworkError(err),
                }
              );
              return rows
                .map(mapAttemptRowToExamAttempt)
                .sort((a, b) => toEpochMs(b.startedAt) - toEpochMs(a.startedAt));
            },
            { force }
          );
          if (newChannel.listeners.size === 0) return;
          newChannel.lastValue = items;
          newChannel.hasValue = true;
          for (const sub of newChannel.listeners) sub.onData(items);
        } catch (err) {
          if (newChannel.listeners.size === 0) return;
          const formatted = formatSupabaseError(err, "loading exam attempts");
          for (const sub of newChannel.listeners) sub.onError?.(formatted);
        } finally {
          newChannel.inFlight = false;
        }
      },
    };
    newChannel.stopTimer = createVisibilityAwareFallbackPoller(
      () => {
        void newChannel.fetchNow(true);
      },
      () => false,
      requestedPollMs
    );
    activeWarRoomAttemptPollers.set(cleanExamId, newChannel);
    channel = newChannel;
  }

  channel.listeners.add(listener);
  if (channel.hasValue && !options?.force) {
    onData(channel.lastValue ?? []);
  } else {
    void channel.fetchNow(options?.force === true);
  }

  return () => {
    const ch = activeWarRoomAttemptPollers.get(cleanExamId);
    if (!ch) return;
    ch.listeners.delete(listener);
    if (ch.listeners.size === 0) {
      ch.stopTimer();
      activeWarRoomAttemptPollers.delete(cleanExamId);
    }
  };
}

export function subscribeExamViolations(
  examId: string,
  onData: (violations: ViolationDoc[]) => void,
  onError?: (err: Error) => void,
  options?: ListSubscriptionOptions
): Unsubscribe {
  const cleanExamId = (examId || "").trim();
  if (!cleanExamId) return () => {};

  const requestedPollMs =
    typeof options?.pollIntervalMs === "number" && options.pollIntervalMs > 0
      ? Math.max(WAR_ROOM_POLL_INTERVAL_MS, options.pollIntervalMs)
      : 0;

  const loadViolations = async (force: boolean, isStillActive: () => boolean) =>
    violationListDedupCache.getOrLoad(
      `violations:${cleanExamId}`,
      async () => {
        const rows = await withExponentialBackoff(
          async () => {
            const { data, error } = await supabase
              .from("violations")
              .select(VIOLATION_METADATA_COLUMNS)
              .eq("exam_id", cleanExamId)
              .order("created_at", { ascending: false })
              .limit(25);

            if (error) {
              throw error;
            }
            return (data ?? []) as ViolationRow[];
          },
          {
            shouldRetry: (err) => isStillActive() && isTransientNetworkError(err),
          }
        );

        return rows
          .map(mapViolationRowToViolationDoc)
          .sort((a, b) => toEpochMs(b.timestamp) - toEpochMs(a.timestamp));
      },
      { force }
    );

  if (requestedPollMs === 0) {
    let active = true;
    void (async () => {
      try {
        const items = await loadViolations(options?.force === true, () => active);
        if (!active) return;
        onData(items);
      } catch (err) {
        if (!active) return;
        onError?.(formatSupabaseError(err, "loading War Room violations"));
      }
    })();

    return () => {
      active = false;
    };
  }

  // Active Live War Room polling: strictly >= 45s, visibility-aware, deduplicated per examId
  const listener = { onData, onError };
  let channel = activeWarRoomViolationPollers.get(cleanExamId);

  if (!channel) {
    const newChannel: SharedPollerChannel<ViolationDoc[]> = {
      listeners: new Set(),
      hasValue: false,
      inFlight: false,
      stopTimer: () => {},
      fetchNow: async (force = false) => {
        if (newChannel.inFlight || newChannel.listeners.size === 0) return;
        newChannel.inFlight = true;
        try {
          const items = await loadViolations(force, () => newChannel.listeners.size > 0);
          if (newChannel.listeners.size === 0) return;
          newChannel.lastValue = items;
          newChannel.hasValue = true;
          for (const sub of newChannel.listeners) sub.onData(items);
        } catch (err) {
          if (newChannel.listeners.size === 0) return;
          const formatted = formatSupabaseError(err, "loading War Room violations");
          for (const sub of newChannel.listeners) sub.onError?.(formatted);
        } finally {
          newChannel.inFlight = false;
        }
      },
    };
    newChannel.stopTimer = createVisibilityAwareFallbackPoller(
      () => {
        void newChannel.fetchNow(true);
      },
      () => false,
      requestedPollMs
    );
    activeWarRoomViolationPollers.set(cleanExamId, newChannel);
    channel = newChannel;
  }

  channel.listeners.add(listener);
  if (channel.hasValue && !options?.force) {
    onData(channel.lastValue ?? []);
  } else {
    void channel.fetchNow(options?.force === true);
  }

  return () => {
    const ch = activeWarRoomViolationPollers.get(cleanExamId);
    if (!ch) return;
    ch.listeners.delete(listener);
    if (ch.listeners.size === 0) {
      ch.stopTimer();
      activeWarRoomViolationPollers.delete(cleanExamId);
    }
  };
}
