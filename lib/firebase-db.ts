import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type QueryConstraint,
  type Unsubscribe,
} from "firebase/firestore";
import {
  detectWorkingFirestoreDatabaseId,
  getConfiguredDatabaseId,
  getFirebaseDb,
} from "@/lib/firebase";
import {
  restCommitDocumentWrite,
  restDeleteDocument,
  restGetDocument,
  restQueryCollection,
  type RestWhereFilter,
} from "@/lib/firebase-rest";
import { generateId, shuffleArray, toEpochMs } from "@/lib/utils";
import {
  isAttemptTerminated,
  type AttemptStatus,
  type BaselineLocation,
  type ExamAttempt,
  type ExamDoc,
  type ExamQuestion,
  type ProctoringLiveState,
  type UserProfile,
  type ViolationDoc,
  type ViolationLogEntry,
  type ViolationSeverity,
  type ViolationType,
} from "@/types/exam";

const MAX_INLINE_IMAGE_CHARS = 180_000;
const SDK_FAST_RACE_MS = 3_500;
const SNAPSHOT_FALLBACK_DELAY_MS = 1_500;
const SNAPSHOT_POLL_INTERVAL_MS = 5_000;
const PREFER_REST_STORAGE_KEY = "sentelexam_prefer_rest";

/**
 * Once a streaming channel (Write/channel or Listen/channel) stalls inside a
 * restricted proxy/mobile network during the current browser session, persist the
 * hint in sessionStorage so hard reloads (F5) also resolve in <1s via REST v1.
 */
let preferRestTransport = false;

function shouldPreferRest(): boolean {
  if (preferRestTransport) return true;
  if (typeof window !== "undefined") {
    try {
      if (window.sessionStorage.getItem(PREFER_REST_STORAGE_KEY) === "1") {
        preferRestTransport = true;
        return true;
      }
    } catch {
      // Ignore storage access restrictions
    }
  }
  return false;
}

function markPreferRest(): void {
  preferRestTransport = true;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(PREFER_REST_STORAGE_KEY, "1");
    } catch {
      // Ignore storage access restrictions
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively strips `undefined` properties and undefined array entries while
 * leaving `null`, primitives, `Date`, and Firestore `FieldValue` sentinels intact.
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
  if (!trimmed) return null;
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

export function formatFirestoreError(err: unknown, context: string): Error {
  const activeDbId = getConfiguredDatabaseId();
  const rawCode =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  const rawMsg =
    err instanceof Error ? err.message : String(err ?? "Unknown Firestore error");

  console.warn(
    `[Firestore:${activeDbId}] ${context}:`,
    rawCode ? `code=${rawCode}` : "code=unknown",
    rawMsg
  );

  if (rawCode === "permission-denied") {
    return new Error(
      `Firestore permission-denied on database "${activeDbId}" while ${context}. Verify your published Firestore Security Rules allow this operation.`
    );
  }
  if (rawCode === "unavailable" || rawMsg.toLowerCase().includes("offline")) {
    return new Error(
      `Firestore unavailable (${rawCode || "offline"}) on database "${activeDbId}" while ${context}. Verify the Firestore database exists and check your network.`
    );
  }
  if (rawCode === "not-found") {
    return new Error(
      `Firestore not-found on database "${activeDbId}" while ${context}. Verify NEXT_PUBLIC_FIREBASE_DATABASE_ID matches your Firebase Console database ID ("(default)" vs "default").`
    );
  }
  return new Error(rawCode ? `[${rawCode}] ${rawMsg}` : rawMsg);
}

function isNonRetryableFirestoreError(err: unknown): boolean {
  const rawCode =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  return rawCode === "permission-denied" || rawCode === "invalid-argument";
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          if (getConfiguredDatabaseId() === "(default)") {
            void detectWorkingFirestoreDatabaseId().catch(() => null);
          }
          reject(new Error(timeoutMessage));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function raceFast<T>(promise: Promise<T>, fastMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("SDK_FAST_TIMEOUT")), fastMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resilientGetDoc<T>(
  collectionPath: string,
  docId: string,
  timeoutMessage: string,
  explicitIdToken?: string
): Promise<T | null> {
  if (shouldPreferRest()) {
    return restGetDocument<T>(collectionPath, docId, 15_000, explicitIdToken);
  }

  const db = getFirebaseDb();
  try {
    const snap = await raceFast(
      getDoc(doc(db, collectionPath, docId)),
      SDK_FAST_RACE_MS
    );
    if (!snap.exists()) return null;
    return { ...(snap.data() as T), id: snap.id };
  } catch (err) {
    if (isNonRetryableFirestoreError(err)) throw err;
    markPreferRest();
    return withTimeout(
      restGetDocument<T>(collectionPath, docId, 15_000, explicitIdToken),
      15_000,
      timeoutMessage
    );
  }
}

async function resilientQueryDocs<T>(
  collectionId: string,
  filters: RestWhereFilter[],
  timeoutMessage: string
): Promise<T[]> {
  if (shouldPreferRest()) {
    return restQueryCollection<T>(collectionId, filters, 15_000);
  }

  const db = getFirebaseDb();
  const constraints: QueryConstraint[] = filters.map((f) =>
    where(f.field, "==", f.value)
  );
  const q = query(collection(db, collectionId), ...constraints);

  try {
    const snap = await raceFast(getDocs(q), SDK_FAST_RACE_MS);
    return snap.docs.map((d) => ({ ...(d.data() as T), id: d.id }));
  } catch (err) {
    if (isNonRetryableFirestoreError(err)) throw err;
    markPreferRest();
    return withTimeout(
      restQueryCollection<T>(collectionId, filters, 15_000),
      15_000,
      timeoutMessage
    );
  }
}

interface ResilientWriteParams {
  collectionPath: string;
  docId: string;
  mode: "set_replace" | "set_merge" | "update";
  fields: Record<string, unknown>;
  serverTimestampFields?: string[];
  incrementFields?: Record<string, number>;
  timeoutMessage: string;
}

async function resilientWriteDoc(params: ResilientWriteParams): Promise<void> {
  const cleanFields = sanitizeForFirestore(params.fields);
  const serverTsList = params.serverTimestampFields ?? [];
  const incMap = params.incrementFields ?? {};

  const buildRestSpec = () => ({
    fields: cleanFields,
    ...(params.mode === "set_replace"
      ? {}
      : { updateMaskPaths: Object.keys(cleanFields) }),
    serverTimestampFields: serverTsList,
    incrementFields: incMap,
  });

  if (shouldPreferRest()) {
    await withTimeout(
      restCommitDocumentWrite(
        params.collectionPath,
        params.docId,
        buildRestSpec(),
        15_000
      ),
      16_000,
      params.timeoutMessage
    );
    return;
  }

  const sdkPayload: Record<string, unknown> = { ...cleanFields };
  for (const k of serverTsList) {
    sdkPayload[k] = serverTimestamp();
  }
  for (const [k, delta] of Object.entries(incMap)) {
    sdkPayload[k] = increment(delta);
  }

  const db = getFirebaseDb();
  const ref = doc(db, params.collectionPath, params.docId);
  const sdkOp =
    params.mode === "update"
      ? updateDoc(ref, sanitizeForFirestore(sdkPayload))
      : params.mode === "set_merge"
        ? setDoc(ref, sanitizeForFirestore(sdkPayload), { merge: true })
        : setDoc(ref, sanitizeForFirestore(sdkPayload));

  try {
    await raceFast(sdkOp, SDK_FAST_RACE_MS);
  } catch (err) {
    if (isNonRetryableFirestoreError(err)) throw err;
    markPreferRest();
    await withTimeout(
      restCommitDocumentWrite(
        params.collectionPath,
        params.docId,
        buildRestSpec(),
        15_000
      ),
      16_000,
      params.timeoutMessage
    );
  }
}

async function resilientDelete(
  collectionPath: string,
  docId: string,
  timeoutMessage: string
): Promise<void> {
  if (shouldPreferRest()) {
    await withTimeout(
      restDeleteDocument(collectionPath, docId, 15_000),
      16_000,
      timeoutMessage
    );
    return;
  }

  const db = getFirebaseDb();
  try {
    await raceFast(
      deleteDoc(doc(db, collectionPath, docId)),
      SDK_FAST_RACE_MS
    );
  } catch (err) {
    if (isNonRetryableFirestoreError(err)) throw err;
    markPreferRest();
    await withTimeout(
      restDeleteDocument(collectionPath, docId, 15_000),
      16_000,
      timeoutMessage
    );
  }
}

export async function getUserProfile(
  uid: string,
  explicitIdToken?: string
): Promise<UserProfile | null> {
  const activeDbId = getConfiguredDatabaseId();
  try {
    return await resilientGetDoc<UserProfile>(
      "users",
      uid,
      `Loading user profile from Firestore database "${activeDbId}" timed out.`,
      explicitIdToken
    );
  } catch (err) {
    throw formatFirestoreError(err, "loading user profile");
  }
}

export async function saveUserProfile(
  profile: Omit<UserProfile, "createdAt" | "updatedAt">
): Promise<void> {
  const activeDbId = getConfiguredDatabaseId();
  const trimmedInstituteId = profile.instituteId?.trim();
  const safeFields = sanitizeForFirestore({
    uid: profile.uid,
    name: profile.name.trim(),
    email: profile.email.trim().toLowerCase(),
    role: profile.role,
    photoUrl: clampInlineImageDataUrl(profile.photoUrl),
    faceDescriptor: profile.faceDescriptor ?? null,
    instituteId: trimmedInstituteId ? trimmedInstituteId : null,
  });

  try {
    await resilientWriteDoc({
      collectionPath: "users",
      docId: profile.uid,
      mode: "set_merge",
      fields: safeFields,
      serverTimestampFields: ["createdAt", "updatedAt"],
      timeoutMessage: `Saving user profile to Firestore database "${activeDbId}" timed out. Verify database setup and security rules.`,
    });
  } catch (err) {
    throw formatFirestoreError(err, "saving user profile");
  }
}

export async function updateUserFaceProfile(
  uid: string,
  photoDataUrl: string,
  faceDescriptor: number[]
): Promise<string> {
  const inlinePhotoUrl = clampInlineImageDataUrl(photoDataUrl) ?? "";
  try {
    await resilientWriteDoc({
      collectionPath: "users",
      docId: uid,
      mode: "update",
      fields: {
        photoUrl: inlinePhotoUrl || null,
        faceDescriptor,
      },
      serverTimestampFields: ["updatedAt"],
      timeoutMessage: "Updating face profile in Firestore timed out.",
    });
    return inlinePhotoUrl;
  } catch (err) {
    throw formatFirestoreError(err, "updating face enrollment");
  }
}

export async function createOrUpdateExam(
  exam: Omit<ExamDoc, "createdAt" | "updatedAt">,
  isNew: boolean
): Promise<string> {
  const activeDbId = getConfiguredDatabaseId();
  const id = exam.id || generateId("exam");
  const normalized = sanitizeForFirestore({
    ...exam,
    id,
    title: exam.title.trim(),
    description: exam.description?.trim() ?? "",
    createdByName: exam.createdByName?.trim() ?? "",
    questions: exam.questions.map((q) => ({
      id: q.id,
      text: q.text.trim(),
      options: q.options.map((o) => o.trim()),
      correctOptionIndex: Number.isInteger(q.correctOptionIndex)
        ? q.correctOptionIndex
        : 0,
      explanation: q.explanation?.trim() ?? "",
    })),
  });

  try {
    await resilientWriteDoc({
      collectionPath: "exams",
      docId: id,
      mode: "set_merge",
      fields: normalized,
      serverTimestampFields: isNew ? ["createdAt", "updatedAt"] : ["updatedAt"],
      timeoutMessage: `Saving exam to Firestore database "${activeDbId}" timed out. Check database setup and security rules.`,
    });
    return id;
  } catch (err) {
    throw formatFirestoreError(err, "saving exam");
  }
}

export async function deleteExam(examId: string): Promise<void> {
  try {
    await resilientDelete("exams", examId, "Deleting exam timed out.");
  } catch (err) {
    throw formatFirestoreError(err, "deleting exam");
  }
}

export async function getExamById(examId: string): Promise<ExamDoc | null> {
  try {
    return await resilientGetDoc<ExamDoc>(
      "exams",
      examId,
      "Loading exam from Firestore timed out."
    );
  } catch (err) {
    throw formatFirestoreError(err, "loading exam");
  }
}

function subscribeCollectionResilient<T>(params: {
  collectionId: string;
  filters: RestWhereFilter[];
  sortItems: (items: T[]) => T[];
  onData: (items: T[]) => void;
  onError?: (err: Error) => void;
}): Unsubscribe {
  const db = getFirebaseDb();
  const q = query(
    collection(db, params.collectionId),
    ...params.filters.map((f) => where(f.field, "==", f.value))
  );

  let unsubscribed = false;
  let sdkEmitted = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const fetchViaRest = async () => {
    if (unsubscribed || sdkEmitted) return;
    try {
      const items = await restQueryCollection<T>(
        params.collectionId,
        params.filters,
        12_000
      );
      if (unsubscribed || sdkEmitted) return;
      params.onData(params.sortItems(items));
    } catch (err) {
      if (!unsubscribed && !sdkEmitted) {
        params.onError?.(
          err instanceof Error ? err : new Error(String(err))
        );
      }
    }
  };

  const fallbackDelay = shouldPreferRest() ? 50 : SNAPSHOT_FALLBACK_DELAY_MS;
  const seedTimer = setTimeout(() => {
    if (unsubscribed || sdkEmitted) return;
    void fetchViaRest();
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        if (!unsubscribed && !sdkEmitted) {
          void fetchViaRest();
        }
      }, SNAPSHOT_POLL_INTERVAL_MS);
    }
  }, fallbackDelay);

  const sdkUnsub = onSnapshot(
    q,
    (snapshot) => {
      if (snapshot.metadata.fromCache) return;
      sdkEmitted = true;
      clearTimeout(seedTimer);
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      const items = snapshot.docs.map((d) => ({
        ...(d.data() as T),
        id: d.id,
      }));
      params.onData(params.sortItems(items));
    },
    (error) => {
      if (!sdkEmitted) {
        void fetchViaRest();
      } else {
        params.onError?.(error);
      }
    }
  );

  return () => {
    unsubscribed = true;
    clearTimeout(seedTimer);
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    sdkUnsub();
  };
}

export function subscribeTeacherExams(
  teacherUid: string,
  onData: (exams: ExamDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  return subscribeCollectionResilient<ExamDoc>({
    collectionId: "exams",
    filters: [{ field: "createdBy", value: teacherUid }],
    sortItems: (items) =>
      items.sort((a, b) => toEpochMs(b.createdAt) - toEpochMs(a.createdAt)),
    onData,
    onError,
  });
}

export function subscribePublishedExams(
  onData: (exams: ExamDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  return subscribeCollectionResilient<ExamDoc>({
    collectionId: "exams",
    filters: [{ field: "status", value: "published" }],
    sortItems: (items) =>
      items.sort((a, b) => toEpochMs(b.createdAt) - toEpochMs(a.createdAt)),
    onData,
    onError,
  });
}

export function gradeAttempt(
  questions: ExamQuestion[],
  answers: Record<string, number>,
  passingScorePercent: number
): { score: number; correctCount: number; totalQuestions: number; passed: boolean } {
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

export async function startOrResumeAttempt(params: {
  exam: ExamDoc;
  student: UserProfile;
  baselineLocation?: BaselineLocation | null;
  forceNew?: boolean;
}): Promise<ExamAttempt> {
  const { exam, student, baselineLocation = null, forceNew = false } = params;

  try {
    const existingList = await resilientQueryDocs<ExamAttempt>(
      "attempts",
      [
        { field: "studentId", value: student.uid },
        { field: "examId", value: exam.id },
      ],
      "Checking existing exam attempts timed out."
    );
    const existingInProgressList = existingList.filter(
      (a) => a.status === "in_progress"
    );

    if (forceNew && existingInProgressList.length > 0) {
      // Close any lingering in_progress attempt before starting a fresh retake attempt
      await Promise.all(
        existingInProgressList.map((oldAttempt) =>
          resilientWriteDoc({
            collectionPath: "attempts",
            docId: oldAttempt.id,
            mode: "update",
            fields: sanitizeForFirestore({
              status: "terminated",
              proctoringStatus: "violation",
              terminatedReason: "Superseded by a new Retake Exam session.",
              terminationReason: "Superseded by a new Retake Exam session.",
            }),
            serverTimestampFields: ["submittedAt"],
            timeoutMessage: "Closing previous attempt timed out.",
          }).catch(() => {})
        )
      );
    } else if (!forceNew && existingInProgressList.length > 0) {
      const existingInProgress = existingInProgressList.sort(
        (a, b) => toEpochMs(b.startedAt) - toEpochMs(a.startedAt)
      )[0];
      if (existingInProgress) {
        if (baselineLocation && !existingInProgress.baselineLocation) {
          void resilientWriteDoc({
            collectionPath: "attempts",
            docId: existingInProgress.id,
            mode: "update",
            fields: { baselineLocation },
            timeoutMessage: "Updating baseline location timed out.",
          }).catch(() => {});
          return { ...existingInProgress, baselineLocation };
        }
        return existingInProgress;
      }
    }

    const questionIds = exam.questions.map((q) => q.id);
    const questionOrder =
      exam.shuffleQuestions !== false ? shuffleArray(questionIds) : questionIds;

    const optionOrders: Record<string, number[]> = {};
    for (const q of exam.questions) {
      const indices = q.options.map((_, idx) => idx);
      optionOrders[q.id] =
        exam.shuffleOptions !== false ? shuffleArray(indices) : indices;
    }

    const attemptId = generateId("att");
    const newAttempt: ExamAttempt = sanitizeForFirestore({
      id: attemptId,
      examId: exam.id,
      examTitle: exam.title,
      studentId: student.uid,
      studentName: student.name,
      studentEmail: student.email,
      studentPhotoUrl: clampInlineImageDataUrl(student.photoUrl),
      status: "in_progress",
      answers: {},
      score: 0,
      correctCount: 0,
      totalQuestions: exam.questions.length,
      passed: false,
      strikeCount: 0,
      strikes: 0,
      faceStrikes: 0,
      audioStrikes: 0,
      deviceStrikes: 0,
      locationStrikes: 0,
      identityStrikes: 0,
      violationLog: [],
      terminatedReason: undefined,
      terminationReason: null,
      baselineLocation,
      currentQuestionIndex: 0,
      markedForReview: [],
      questionOrder,
      optionOrders,
      proctoringStatus: "safe",
      teacherWarning: null,
      startedAt: Date.now(),
      submittedAt: null,
    });

    await resilientWriteDoc({
      collectionPath: "attempts",
      docId: attemptId,
      mode: "set_replace",
      fields: newAttempt as unknown as Record<string, unknown>,
      serverTimestampFields: ["startedAt", "lastHeartbeatAt"],
      timeoutMessage: "Starting exam attempt timed out.",
    });

    return newAttempt;
  } catch (err) {
    throw formatFirestoreError(err, "starting exam attempt");
  }
}

export async function syncAttemptProgress(
  attemptId: string,
  updates: {
    answers?: Record<string, number>;
    currentQuestionIndex?: number;
    markedForReview?: string[];
    proctoringStatus?: ProctoringLiveState;
    liveFrameDataUrl?: string | null;
    liveFrameUpdatedAt?: number | null;
  }
): Promise<void> {
  try {
    await resilientWriteDoc({
      collectionPath: "attempts",
      docId: attemptId,
      mode: "update",
      fields: updates as Record<string, unknown>,
      serverTimestampFields: ["lastHeartbeatAt"],
      timeoutMessage: "Syncing exam progress timed out.",
    });
  } catch (err) {
    throw formatFirestoreError(err, "syncing attempt progress");
  }
}

export async function finalizeAttempt(params: {
  attemptId: string;
  exam: ExamDoc;
  answers: Record<string, number>;
  status: Extract<
    AttemptStatus,
    "submitted" | "terminated" | "terminated_violation"
  >;
  terminatedReason?: string;
  strikes?: number;
  faceStrikes?: number;
  audioStrikes?: number;
  deviceStrikes?: number;
  locationStrikes?: number;
  identityStrikes?: number;
  violationLog?: ViolationLogEntry[];
}): Promise<{ score: number; correctCount: number; totalQuestions: number; passed: boolean }> {
  const graded = gradeAttempt(
    params.exam.questions,
    params.answers,
    params.exam.passingScorePercent ?? 50
  );

  try {
    await resilientWriteDoc({
      collectionPath: "attempts",
      docId: params.attemptId,
      mode: "update",
      fields: {
        answers: params.answers,
        status: params.status,
        score: graded.score,
        correctCount: graded.correctCount,
        totalQuestions: graded.totalQuestions,
        passed: graded.passed,
        proctoringStatus: isAttemptTerminated(params.status)
          ? "violation"
          : "safe",
        liveFrameDataUrl: null,
        terminatedReason: params.terminatedReason ?? null,
        terminationReason: params.terminatedReason ?? null,
        ...(typeof params.strikes === "number"
          ? {
              strikeCount: params.strikes,
              strikes: params.strikes,
            }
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
        ...(typeof params.identityStrikes === "number"
          ? { identityStrikes: params.identityStrikes }
          : {}),
        ...(params.violationLog ? { violationLog: params.violationLog } : {}),
      },
      serverTimestampFields: ["submittedAt", "lastHeartbeatAt"],
      timeoutMessage: "Submitting exam attempt timed out.",
    });
    return graded;
  } catch (err) {
    throw formatFirestoreError(err, "submitting exam attempt");
  }
}

export async function sendTeacherWarning(
  attemptId: string,
  message: string
): Promise<void> {
  try {
    await resilientWriteDoc({
      collectionPath: "attempts",
      docId: attemptId,
      mode: "update",
      fields: {
        teacherWarning: {
          message,
          sentAt: Date.now(),
        },
        proctoringStatus: "warning",
      },
      timeoutMessage: "Sending proctor warning timed out.",
    });
  } catch (err) {
    throw formatFirestoreError(err, "sending teacher warning");
  }
}

export async function dismissTeacherWarning(attemptId: string): Promise<void> {
  try {
    await resilientWriteDoc({
      collectionPath: "attempts",
      docId: attemptId,
      mode: "update",
      fields: { teacherWarning: null },
      timeoutMessage: "Dismissing warning timed out.",
    });
  } catch (err) {
    throw formatFirestoreError(err, "dismissing warning");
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
    await resilientWriteDoc({
      collectionPath: "attempts",
      docId: attempt.id,
      mode: "update",
      fields: {
        status: "terminated",
        score: graded.score,
        correctCount: graded.correctCount,
        totalQuestions: graded.totalQuestions,
        passed: graded.passed,
        proctoringStatus: "violation",
        terminatedReason: reason,
      },
      serverTimestampFields: ["submittedAt"],
      timeoutMessage: "Force-terminating exam timed out.",
    });
  } catch (err) {
    throw formatFirestoreError(err, "terminating attempt");
  }
}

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

  try {
    await resilientWriteDoc({
      collectionPath: "violations",
      docId: violationId,
      mode: "set_replace",
      fields: {
        id: violationId,
        attemptId: params.attemptId,
        examId: params.examId,
        studentId: params.studentId,
        studentName: params.studentName ?? "Student",
        type: params.type,
        severity: params.severity,
        description: params.description,
        snapshotUrl,
      },
      serverTimestampFields: ["timestamp"],
      timeoutMessage: "Recording violation timed out.",
    });

    await resilientWriteDoc({
      collectionPath: "attempts",
      docId: params.attemptId,
      mode: "update",
      fields: {
        ...(params.extraAttemptFields ?? {}),
        proctoringStatus:
          params.severity === "high" || params.severity === "critical"
            ? "violation"
            : "warning",
      },
      serverTimestampFields: ["lastHeartbeatAt"],
      incrementFields: params.incrementStrike !== false ? { strikeCount: 1 } : {},
      timeoutMessage: "Updating strike count timed out.",
    });

    return { violationId, snapshotUrl };
  } catch (err) {
    throw formatFirestoreError(err, "recording proctoring violation");
  }
}

export function subscribeAttempt(
  attemptId: string,
  onData: (attempt: ExamAttempt | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  let unsubscribed = false;
  let sdkEmitted = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const fetchViaRest = async () => {
    if (unsubscribed || sdkEmitted) return;
    try {
      const item = await restGetDocument<ExamAttempt>(
        "attempts",
        attemptId,
        12_000
      );
      if (unsubscribed || sdkEmitted) return;
      onData(item);
    } catch (err) {
      if (!unsubscribed && !sdkEmitted) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    }
  };

  const fallbackDelay = shouldPreferRest() ? 50 : SNAPSHOT_FALLBACK_DELAY_MS;
  const seedTimer = setTimeout(() => {
    if (unsubscribed || sdkEmitted) return;
    void fetchViaRest();
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        if (!unsubscribed && !sdkEmitted) void fetchViaRest();
      }, SNAPSHOT_POLL_INTERVAL_MS);
    }
  }, fallbackDelay);

  const sdkUnsub = onSnapshot(
    doc(db, "attempts", attemptId),
    (snap) => {
      if (snap.metadata.fromCache) return;
      sdkEmitted = true;
      clearTimeout(seedTimer);
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData({ ...(snap.data() as ExamAttempt), id: snap.id });
    },
    (err) => {
      if (!sdkEmitted) void fetchViaRest();
      else onError?.(err);
    }
  );

  return () => {
    unsubscribed = true;
    clearTimeout(seedTimer);
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    sdkUnsub();
  };
}

export function subscribeStudentAttempts(
  studentId: string,
  onData: (attempts: ExamAttempt[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  return subscribeCollectionResilient<ExamAttempt>({
    collectionId: "attempts",
    filters: [{ field: "studentId", value: studentId }],
    sortItems: (items) =>
      items.sort((a, b) => toEpochMs(b.startedAt) - toEpochMs(a.startedAt)),
    onData,
    onError,
  });
}

export function subscribeExamAttempts(
  examId: string,
  onData: (attempts: ExamAttempt[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  return subscribeCollectionResilient<ExamAttempt>({
    collectionId: "attempts",
    filters: [{ field: "examId", value: examId }],
    sortItems: (items) =>
      items.sort((a, b) => toEpochMs(b.startedAt) - toEpochMs(a.startedAt)),
    onData,
    onError,
  });
}

export function subscribeExamViolations(
  examId: string,
  onData: (violations: ViolationDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  return subscribeCollectionResilient<ViolationDoc>({
    collectionId: "violations",
    filters: [{ field: "examId", value: examId }],
    sortItems: (items) =>
      items.sort((a, b) => toEpochMs(b.timestamp) - toEpochMs(a.timestamp)),
    onData,
    onError,
  });
}

export async function saveAttemptBaselineLocation(
  attemptId: string,
  baselineLocation: BaselineLocation
): Promise<void> {
  try {
    await resilientWriteDoc({
      collectionPath: "attempts",
      docId: attemptId,
      mode: "update",
      fields: { baselineLocation },
      timeoutMessage: "Saving baseline location timed out.",
    });
  } catch (err) {
    throw formatFirestoreError(err, "saving baseline location");
  }
}

export async function getAttemptViolations(
  attemptId: string
): Promise<ViolationDoc[]> {
  try {
    const items = await resilientQueryDocs<ViolationDoc>(
      "violations",
      [{ field: "attemptId", value: attemptId }],
      "Loading exam violations timed out."
    );
    items.sort((a, b) => toEpochMs(b.timestamp) - toEpochMs(a.timestamp));
    return items;
  } catch (err) {
    throw formatFirestoreError(err, "loading exam violations");
  }
}
