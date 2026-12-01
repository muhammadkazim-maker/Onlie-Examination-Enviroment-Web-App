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
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { getFirebaseDb, getFirebaseStorage } from "@/lib/firebase";
import { generateId, shuffleArray, toEpochMs } from "@/lib/utils";
import type {
  AttemptStatus,
  ExamAttempt,
  ExamDoc,
  ExamQuestion,
  ProctoringLiveState,
  UserProfile,
  ViolationDoc,
  ViolationSeverity,
  ViolationType,
} from "@/types/exam";

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(",");
  const mimeMatch = header?.match(/data:(.*?);base64/);
  const mimeType = mimeMatch?.[1] ?? "image/jpeg";
  const binary = atob(base64 ?? "");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export async function uploadImageDataUrl(
  storagePath: string,
  dataUrl: string
): Promise<string> {
  const storage = getFirebaseStorage();
  const storageRef = ref(storage, storagePath);
  const blob = dataUrlToBlob(dataUrl);
  await uploadBytes(storageRef, blob, { contentType: blob.type || "image/jpeg" });
  return getDownloadURL(storageRef);
}

export async function getUserProfile(uid: string): Promise<UserProfile | null> {
  const db = getFirebaseDb();
  const snap = await getDoc(doc(db, "users", uid));
  if (!snap.exists()) return null;
  return snap.data() as UserProfile;
}

export async function saveUserProfile(
  profile: Omit<UserProfile, "createdAt" | "updatedAt">
): Promise<void> {
  const db = getFirebaseDb();
  await setDoc(
    doc(db, "users", profile.uid),
    {
      ...profile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

export async function updateUserFaceProfile(
  uid: string,
  photoDataUrl: string,
  faceDescriptor: number[]
): Promise<string> {
  const db = getFirebaseDb();
  let photoUrl = photoDataUrl;
  try {
    photoUrl = await uploadImageDataUrl(`users/${uid}/face_${Date.now()}.jpg`, photoDataUrl);
  } catch (err) {
    console.warn("Storage upload unavailable, falling back to compressed thumbnail:", err);
  }
  await updateDoc(doc(db, "users", uid), {
    photoUrl,
    faceDescriptor,
    updatedAt: serverTimestamp(),
  });
  return photoUrl;
}

export async function createOrUpdateExam(
  exam: Omit<ExamDoc, "createdAt" | "updatedAt">,
  isNew: boolean
): Promise<string> {
  const db = getFirebaseDb();
  const id = exam.id || generateId("exam");
  const payload: Record<string, unknown> = {
    ...exam,
    id,
    updatedAt: serverTimestamp(),
  };
  if (isNew) {
    payload.createdAt = serverTimestamp();
  }
  await setDoc(doc(db, "exams", id), payload, { merge: true });
  return id;
}

export async function deleteExam(examId: string): Promise<void> {
  const db = getFirebaseDb();
  await deleteDoc(doc(db, "exams", examId));
}

export async function getExamById(examId: string): Promise<ExamDoc | null> {
  const db = getFirebaseDb();
  const snap = await getDoc(doc(db, "exams", examId));
  if (!snap.exists()) return null;
  return { ...(snap.data() as ExamDoc), id: snap.id };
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
}): Promise<ExamAttempt> {
  const db = getFirebaseDb();
  const { exam, student } = params;

  const existingQ = query(
    collection(db, "attempts"),
    where("studentId", "==", student.uid),
    where("examId", "==", exam.id)
  );
  const existingSnap = await getDocs(existingQ);
  const existingInProgress = existingSnap.docs
    .map((d) => ({ ...(d.data() as ExamAttempt), id: d.id }))
    .find((a) => a.status === "in_progress");

  if (existingInProgress) {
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
    studentPhotoUrl: student.photoUrl,
    status: "in_progress",
    answers: {},
    score: 0,
    correctCount: 0,
    totalQuestions: exam.questions.length,
    passed: false,
    strikeCount: 0,
    currentQuestionIndex: 0,
    markedForReview: [],
    questionOrder,
    optionOrders,
    proctoringStatus: "safe",
    teacherWarning: null,
    startedAt: Date.now(),
    submittedAt: null,
  };

  await setDoc(doc(db, "attempts", attemptId), {
    ...newAttempt,
    startedAt: serverTimestamp(),
    lastHeartbeatAt: serverTimestamp(),
  });

  return newAttempt;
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
  await updateDoc(doc(db, "attempts", attemptId), {
    ...updates,
    lastHeartbeatAt: serverTimestamp(),
  });
}

export async function finalizeAttempt(params: {
  attemptId: string;
  exam: ExamDoc;
  answers: Record<string, number>;
  status: Extract<AttemptStatus, "submitted" | "terminated">;
  terminatedReason?: string;
}): Promise<{ score: number; correctCount: number; totalQuestions: number; passed: boolean }> {
  const db = getFirebaseDb();
  const graded = gradeAttempt(
    params.exam.questions,
    params.answers,
    params.exam.passingScorePercent ?? 50
  );

  await updateDoc(doc(db, "attempts", params.attemptId), {
    answers: params.answers,
    status: params.status,
    score: graded.score,
    correctCount: graded.correctCount,
    totalQuestions: graded.totalQuestions,
    passed: graded.passed,
    proctoringStatus: params.status === "terminated" ? "violation" : "safe",
    terminatedReason: params.terminatedReason ?? null,
    submittedAt: serverTimestamp(),
    lastHeartbeatAt: serverTimestamp(),
  });

  return graded;
}

export async function sendTeacherWarning(
  attemptId: string,
  message: string
): Promise<void> {
  const db = getFirebaseDb();
  await updateDoc(doc(db, "attempts", attemptId), {
    teacherWarning: {
      message,
      sentAt: Date.now(),
    },
    proctoringStatus: "warning",
  });
}

export async function dismissTeacherWarning(attemptId: string): Promise<void> {
  const db = getFirebaseDb();
  await updateDoc(doc(db, "attempts", attemptId), {
    teacherWarning: null,
  });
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

  await updateDoc(doc(db, "attempts", attempt.id), {
    status: "terminated",
    score: graded.score,
    correctCount: graded.correctCount,
    totalQuestions: graded.totalQuestions,
    passed: graded.passed,
    proctoringStatus: "violation",
    terminatedReason: reason,
    submittedAt: serverTimestamp(),
  });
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
}): Promise<{ violationId: string; snapshotUrl: string | null }> {
  const db = getFirebaseDb();
  const violationId = generateId("vio");
  let snapshotUrl: string | null = null;

  if (params.snapshotDataUrl) {
    try {
      snapshotUrl = await uploadImageDataUrl(
        `violations/${params.examId}/${params.attemptId}/${Date.now()}_${violationId}.jpg`,
        params.snapshotDataUrl
      );
    } catch (err) {
      console.warn("Violation snapshot Storage upload failed; storing inline preview:", err);
      snapshotUrl =
        params.snapshotDataUrl.length < 180_000 ? params.snapshotDataUrl : null;
    }
  }

  await setDoc(doc(db, "violations", violationId), {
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
  });

  const attemptUpdate: Record<string, unknown> = {
    proctoringStatus:
      params.severity === "high" || params.severity === "critical"
        ? "violation"
        : "warning",
    lastHeartbeatAt: serverTimestamp(),
  };

  if (params.incrementStrike !== false) {
    attemptUpdate.strikeCount = increment(1);
  }

  await updateDoc(doc(db, "attempts", params.attemptId), attemptUpdate);

  return { violationId, snapshotUrl };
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
