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
  type Unsubscribe,
} from "firebase/firestore";
import {
  detectWorkingFirestoreDatabaseId,
  getConfiguredDatabaseId,
  getFirebaseDb,
} from "@/lib/firebase";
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

export async function getUserProfile(uid: string): Promise<UserProfile | null> {
  const db = getFirebaseDb();
  const activeDbId = getConfiguredDatabaseId();
  try {
    const snap = await withTimeout(
      getDoc(doc(db, "users", uid)),
      20_000,
      `Loading user profile from Firestore database "${activeDbId}" timed out after 20 seconds.`
    );
    if (!snap.exists()) return null;
    return snap.data() as UserProfile;
  } catch (err) {
    throw formatFirestoreError(err, "loading user profile");
  }
}

export async function saveUserProfile(
  profile: Omit<UserProfile, "createdAt" | "updatedAt">
): Promise<void> {
  const db = getFirebaseDb();
  const activeDbId = getConfiguredDatabaseId();
  const trimmedInstituteId = profile.instituteId?.trim();
  const safePayload = sanitizeForFirestore({
    uid: profile.uid,
    name: profile.name.trim(),
    email: profile.email.trim().toLowerCase(),
    role: profile.role,
    photoUrl: clampInlineImageDataUrl(profile.photoUrl),
    faceDescriptor: profile.faceDescriptor ?? null,
    instituteId: trimmedInstituteId ? trimmedInstituteId : null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await withTimeout(
      setDoc(doc(db, "users", profile.uid), safePayload, { merge: true }),
      20_000,
      `Saving user profile to Firestore database "${activeDbId}" timed out after 20 seconds. Verify Firestore database ID and security rules.`
    );
  } catch (err) {
    throw formatFirestoreError(err, "saving user profile");
  }
}

export async function updateUserFaceProfile(
  uid: string,
  photoDataUrl: string,
  faceDescriptor: number[]
): Promise<string> {
  const db = getFirebaseDb();
  const inlinePhotoUrl = clampInlineImageDataUrl(photoDataUrl) ?? "";
  try {
    await withTimeout(
      updateDoc(
        doc(db, "users", uid),
        sanitizeForFirestore({
          photoUrl: inlinePhotoUrl || null,
          faceDescriptor,
          updatedAt: serverTimestamp(),
        })
      ),
      20_000,
      "Updating face profile in Firestore timed out after 20 seconds."
    );
    return inlinePhotoUrl;
  } catch (err) {
    throw formatFirestoreError(err, "updating face enrollment");
  }
}

export async function createOrUpdateExam(
  exam: Omit<ExamDoc, "createdAt" | "updatedAt">,
  isNew: boolean
): Promise<string> {
  const db = getFirebaseDb();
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
    updatedAt: serverTimestamp(),
    ...(isNew ? { createdAt: serverTimestamp() } : {}),
  });

  try {
    await withTimeout(
      setDoc(doc(db, "exams", id), normalized, { merge: true }),
      20_000,
      `Saving exam to Firestore database "${activeDbId}" timed out after 20 seconds. Check database setup and security rules.`
    );
    return id;
  } catch (err) {
    throw formatFirestoreError(err, "saving exam");
  }
}

export async function deleteExam(examId: string): Promise<void> {
  const db = getFirebaseDb();
  try {
    await withTimeout(
      deleteDoc(doc(db, "exams", examId)),
      20_000,
      "Deleting exam timed out after 20 seconds."
    );
  } catch (err) {
    throw formatFirestoreError(err, "deleting exam");
  }
}

export async function getExamById(examId: string): Promise<ExamDoc | null> {
  const db = getFirebaseDb();
  try {
    const snap = await withTimeout(
      getDoc(doc(db, "exams", examId)),
      20_000,
      "Loading exam from Firestore timed out after 20 seconds."
    );
    if (!snap.exists()) return null;
    return { ...(snap.data() as ExamDoc), id: snap.id };
  } catch (err) {
    throw formatFirestoreError(err, "loading exam");
  }
}

export function subscribeTeacherExams(
  teacherUid: string,
  onData: (exams: ExamDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  const q = query(collection(db, "exams"), where("createdBy", "==", teacherUid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({
        ...(d.data() as ExamDoc),
        id: d.id,
      }));
      items.sort((a, b) => toEpochMs(b.createdAt) - toEpochMs(a.createdAt));
      onData(items);
    },
    (error) => onError?.(error)
  );
}

export function subscribePublishedExams(
  onData: (exams: ExamDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  const q = query(collection(db, "exams"), where("status", "==", "published"));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({
        ...(d.data() as ExamDoc),
        id: d.id,
      }));
      items.sort((a, b) => toEpochMs(b.createdAt) - toEpochMs(a.createdAt));
      onData(items);
    },
    (error) => onError?.(error)
  );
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
}): Promise<ExamAttempt> {
  const db = getFirebaseDb();
  const { exam, student, baselineLocation = null } = params;

  try {
    const existingQ = query(
      collection(db, "attempts"),
      where("studentId", "==", student.uid),
      where("examId", "==", exam.id)
    );
    const existingSnap = await withTimeout(
      getDocs(existingQ),
      20_000,
      "Checking existing exam attempts timed out after 20 seconds."
    );
    const existingInProgress = existingSnap.docs
      .map((d) => ({ ...(d.data() as ExamAttempt), id: d.id }))
      .find((a) => a.status === "in_progress");

    if (existingInProgress) {
      if (baselineLocation && !existingInProgress.baselineLocation) {
        updateDoc(
          doc(db, "attempts", existingInProgress.id),
          sanitizeForFirestore({ baselineLocation })
        ).catch(() => {});
        return { ...existingInProgress, baselineLocation };
      }
      return existingInProgress;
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
    const newAttempt: ExamAttempt = {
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
      baselineLocation,
      currentQuestionIndex: 0,
      markedForReview: [],
      questionOrder,
      optionOrders,
      proctoringStatus: "safe",
      teacherWarning: null,
      startedAt: Date.now(),
      submittedAt: null,
    };

    await withTimeout(
      setDoc(
        doc(db, "attempts", attemptId),
        sanitizeForFirestore({
          ...newAttempt,
          startedAt: serverTimestamp(),
          lastHeartbeatAt: serverTimestamp(),
        })
      ),
      20_000,
      "Starting exam attempt timed out after 20 seconds."
    );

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
  }
): Promise<void> {
  const db = getFirebaseDb();
  try {
    await withTimeout(
      updateDoc(
        doc(db, "attempts", attemptId),
        sanitizeForFirestore({
          ...updates,
          lastHeartbeatAt: serverTimestamp(),
        })
      ),
      15_000,
      "Syncing exam progress timed out."
    );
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
  violationLog?: ViolationLogEntry[];
}): Promise<{ score: number; correctCount: number; totalQuestions: number; passed: boolean }> {
  const db = getFirebaseDb();
  const graded = gradeAttempt(
    params.exam.questions,
    params.answers,
    params.exam.passingScorePercent ?? 50
  );

  try {
    await withTimeout(
      updateDoc(
        doc(db, "attempts", params.attemptId),
        sanitizeForFirestore({
          answers: params.answers,
          status: params.status,
          score: graded.score,
          correctCount: graded.correctCount,
          totalQuestions: graded.totalQuestions,
          passed: graded.passed,
          proctoringStatus: isAttemptTerminated(params.status)
            ? "violation"
            : "safe",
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
          ...(params.violationLog ? { violationLog: params.violationLog } : {}),
          submittedAt: serverTimestamp(),
          lastHeartbeatAt: serverTimestamp(),
        })
      ),
      20_000,
      "Submitting exam attempt timed out after 20 seconds."
    );
    return graded;
  } catch (err) {
    throw formatFirestoreError(err, "submitting exam attempt");
  }
}

export async function sendTeacherWarning(
  attemptId: string,
  message: string
): Promise<void> {
  const db = getFirebaseDb();
  try {
    await withTimeout(
      updateDoc(
        doc(db, "attempts", attemptId),
        sanitizeForFirestore({
          teacherWarning: {
            message,
            sentAt: Date.now(),
          },
          proctoringStatus: "warning",
        })
      ),
      15_000,
      "Sending proctor warning timed out."
    );
  } catch (err) {
    throw formatFirestoreError(err, "sending teacher warning");
  }
}

export async function dismissTeacherWarning(attemptId: string): Promise<void> {
  const db = getFirebaseDb();
  try {
    await withTimeout(
      updateDoc(
        doc(db, "attempts", attemptId),
        sanitizeForFirestore({
          teacherWarning: null,
        })
      ),
      15_000,
      "Dismissing warning timed out."
    );
  } catch (err) {
    throw formatFirestoreError(err, "dismissing warning");
  }
}

export async function forceTerminateAttempt(
  attempt: ExamAttempt,
  exam: ExamDoc | undefined,
  reason: string
): Promise<void> {
  const db = getFirebaseDb();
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
    await withTimeout(
      updateDoc(
        doc(db, "attempts", attempt.id),
        sanitizeForFirestore({
          status: "terminated",
          score: graded.score,
          correctCount: graded.correctCount,
          totalQuestions: graded.totalQuestions,
          passed: graded.passed,
          proctoringStatus: "violation",
          terminatedReason: reason,
          submittedAt: serverTimestamp(),
        })
      ),
      20_000,
      "Force-terminating exam timed out."
    );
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
  const db = getFirebaseDb();
  const violationId = generateId("vio");
  const snapshotUrl = clampInlineImageDataUrl(params.snapshotDataUrl);

  try {
    await withTimeout(
      setDoc(
        doc(db, "violations", violationId),
        sanitizeForFirestore({
          id: violationId,
          attemptId: params.attemptId,
          examId: params.examId,
          studentId: params.studentId,
          studentName: params.studentName ?? "Student",
          type: params.type,
          severity: params.severity,
          description: params.description,
          snapshotUrl,
          timestamp: serverTimestamp(),
        })
      ),
      15_000,
      "Recording violation timed out."
    );

    const attemptUpdate: Record<string, unknown> = {
      ...(params.extraAttemptFields ?? {}),
      proctoringStatus:
        params.severity === "high" || params.severity === "critical"
          ? "violation"
          : "warning",
      lastHeartbeatAt: serverTimestamp(),
    };

    if (params.incrementStrike !== false) {
      attemptUpdate.strikeCount = increment(1);
    }

    await withTimeout(
      updateDoc(
        doc(db, "attempts", params.attemptId),
        sanitizeForFirestore(attemptUpdate)
      ),
      15_000,
      "Updating strike count timed out."
    );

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
  return onSnapshot(
    doc(db, "attempts", attemptId),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData({ ...(snap.data() as ExamAttempt), id: snap.id });
    },
    (err) => onError?.(err)
  );
}

export function subscribeStudentAttempts(
  studentId: string,
  onData: (attempts: ExamAttempt[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  const q = query(collection(db, "attempts"), where("studentId", "==", studentId));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({
        ...(d.data() as ExamAttempt),
        id: d.id,
      }));
      items.sort((a, b) => toEpochMs(b.startedAt) - toEpochMs(a.startedAt));
      onData(items);
    },
    (err) => onError?.(err)
  );
}

export function subscribeExamAttempts(
  examId: string,
  onData: (attempts: ExamAttempt[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  const q = query(collection(db, "attempts"), where("examId", "==", examId));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({
        ...(d.data() as ExamAttempt),
        id: d.id,
      }));
      items.sort((a, b) => toEpochMs(b.startedAt) - toEpochMs(a.startedAt));
      onData(items);
    },
    (err) => onError?.(err)
  );
}

export function subscribeExamViolations(
  examId: string,
  onData: (violations: ViolationDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  const q = query(collection(db, "violations"), where("examId", "==", examId));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({
        ...(d.data() as ViolationDoc),
        id: d.id,
      }));
      items.sort((a, b) => toEpochMs(b.timestamp) - toEpochMs(a.timestamp));
      onData(items);
    },
    (err) => onError?.(err)
  );
}

export async function getAttemptViolations(
  attemptId: string
): Promise<ViolationDoc[]> {
  const db = getFirebaseDb();
  const q = query(
    collection(db, "violations"),
    where("attemptId", "==", attemptId)
  );
  const snapshot = await getDocs(q);
  const items = snapshot.docs.map((d) => ({
    ...(d.data() as ViolationDoc),
    id: d.id,
  }));
  items.sort((a, b) => toEpochMs(b.timestamp) - toEpochMs(a.timestamp));
  return items;
}
