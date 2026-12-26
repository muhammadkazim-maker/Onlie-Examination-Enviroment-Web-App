"use client";

import {
  createOrUpdateExam,
  deleteExam as deleteRemoteExam,
  getAttemptViolations,
  getExamAttemptCount,
  getExamAttemptIds,
  getExamById,
  persistAttemptGradingUpdate,
  subscribeExamAttempts,
  subscribeTeacherExams,
} from "@/lib/firebase-db";
import {
  calculateExamTotals,
  evaluateAttempt,
  getSecuritySettingsFromExam,
  normalizeQuestionToPortal,
} from "@/lib/exam-grading";
import {
  isExamOwnedByTeacher,
  resolveExamOwnerTeacherId,
  resolveExamOwnerTeacherName,
} from "@/lib/exam-scheduling";
import { generateId } from "@/lib/utils";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";
import { isExamProvenMcqOnly } from "@/lib/utils/exam-grading";
import { resolveExamRetakePolicy } from "@/lib/utils/retake-policy";
import {
  VIOLATION_LABELS,
  type ExamAttempt,
  type ExamDoc,
  type ViolationDoc,
  type ViolationType,
} from "@/types/exam";
import type {
  LocalDevStoreData,
  PortalAttempt,
  PortalExam,
  PortalQuestion,
  SecurityEventView,
  WrittenResponseGrade,
} from "@/types/teacher-portal";

const LOCAL_STORE_KEY = "sentinelexam_teacher_portal_local_v1";
const STORE_CHANGE_EVENT = "sentinelexam:teacher-portal-store-changed";

function createEmptyStore(): LocalDevStoreData {
  return {
    classes: [],
    students: [],
    writtenGradesByAttempt: {},
    attemptFinalizations: {},
    notifications: [],
    updatedAt: new Date().toISOString(),
  };
}

export function readLocalDevStore(): LocalDevStoreData {
  if (typeof window === "undefined") return createEmptyStore();
  try {
    const raw = window.localStorage.getItem(LOCAL_STORE_KEY);
    if (!raw) return createEmptyStore();
    const parsed = JSON.parse(raw) as Partial<LocalDevStoreData>;
    return {
      classes: Array.isArray(parsed.classes) ? parsed.classes : [],
      students: Array.isArray(parsed.students) ? parsed.students : [],
      writtenGradesByAttempt:
        parsed.writtenGradesByAttempt && typeof parsed.writtenGradesByAttempt === "object"
          ? parsed.writtenGradesByAttempt
          : {},
      attemptFinalizations:
        parsed.attemptFinalizations && typeof parsed.attemptFinalizations === "object"
          ? parsed.attemptFinalizations
          : {},
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return createEmptyStore();
  }
}

export function writeLocalDevStore(next: LocalDevStoreData): void {
  if (typeof window === "undefined") return;
  try {
    const payload: LocalDevStoreData = {
      ...next,
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(LOCAL_STORE_KEY, JSON.stringify(payload));
    window.dispatchEvent(new CustomEvent(STORE_CHANGE_EVENT));
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}

export function subscribeLocalDevStore(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => callback();
  const storageHandler = (e: StorageEvent) => {
    if (e.key === LOCAL_STORE_KEY) callback();
  };
  window.addEventListener(STORE_CHANGE_EVENT, handler);
  window.addEventListener("storage", storageHandler);
  return () => {
    window.removeEventListener(STORE_CHANGE_EVENT, handler);
    window.removeEventListener("storage", storageHandler);
  };
}

export function toEpochTimestamp(val: unknown): number {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (val && typeof val === "object" && "toMillis" in val) {
    try {
      return Number((val as { toMillis: () => number }).toMillis());
    } catch {
      return Date.now();
    }
  }
  return Date.now();
}

export function mapExamDocToPortalExam(doc: ExamDoc): PortalExam {
  const questions: PortalQuestion[] = (doc.questions ?? []).map((q, idx) =>
    normalizeQuestionToPortal(q, idx)
  );
  const totals = calculateExamTotals(questions);
  const hasLoadedQuestions = questions.length > 0;
  const resolvedMcqCount = hasLoadedQuestions
    ? totals.mcqCount
    : typeof doc.mcqCount === "number"
      ? doc.mcqCount
      : 0;
  const resolvedWrittenCount = hasLoadedQuestions
    ? totals.writtenCount
    : typeof doc.writtenCount === "number"
      ? doc.writtenCount
      : 0;
  const resolvedTotalMarks = hasLoadedQuestions
    ? totals.totalMarks
    : typeof doc.totalMarks === "number"
      ? doc.totalMarks
      : totals.totalMarks;
  const ownerTeacherId = resolveExamOwnerTeacherId(doc) || null;
  const ownerTeacherName = resolveExamOwnerTeacherName(doc);

  return {
    ...doc,
    status: doc.status ?? "published",
    subject: doc.subject?.trim() || "General",
    syllabus: doc.syllabus?.trim() || "",
    assignedClassIds: Array.isArray(doc.assignedClassIds) ? doc.assignedClassIds : [],
    targetClassIds: Array.isArray(doc.targetClassIds)
      ? doc.targetClassIds
      : Array.isArray(doc.assignedClassIds)
        ? doc.assignedClassIds
        : [],
    assignedStudentIds: Array.isArray(doc.assignedStudentIds) ? doc.assignedStudentIds : [],
    totalMarks: resolvedTotalMarks,
    mcqCount: resolvedMcqCount,
    writtenCount: resolvedWrittenCount,
    isMcqOnly:
      hasLoadedQuestions
        ? totals.mcqCount > 0 && totals.writtenCount === 0
        : typeof doc.isMcqOnly === "boolean"
          ? doc.isMcqOnly
          : resolvedMcqCount > 0 && resolvedWrittenCount === 0,
    needsReviewCount: totals.needsReviewCount,
    shuffleQuestions: Boolean(doc.shuffleQuestions),
    shuffleOptions: Boolean(doc.shuffleOptions),
    securitySettings: getSecuritySettingsFromExam(doc),
    resultReleasePolicy: doc.resultReleasePolicy ?? "mcq_immediate_final_manual",
    ...(() => {
      const rp = resolveExamRetakePolicy({
        completionRetakesAllowed: doc.completionRetakesAllowed,
        terminationRetakesAllowed: doc.terminationRetakesAllowed,
        resumeFromTerminatedQuestion: doc.resumeFromTerminatedQuestion,
        allowRetake: doc.allowRetake,
        allowRetakes: doc.allowRetakes,
        maxAttempts: doc.maxAttempts,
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
      typeof doc.passingScoreVisible === "boolean" ? doc.passingScoreVisible : true,
    instructions: doc.instructions,
    publishedAt:
      doc.publishedAt ??
      (doc.status === "published" ? new Date(toEpochTimestamp(doc.createdAt)).toISOString() : null),
    completedAt: doc.completedAt ?? null,
    scheduledAt: doc.scheduledAt ?? null,
    scheduledEndAt: doc.scheduledEndAt ?? null,
    ownerTeacherId,
    ownerTeacherName,
    createdByAdminId: doc.createdByAdminId ?? null,
    publishedByAdminId: doc.publishedByAdminId ?? null,
    publishedOnBehalfOfTeacher: Boolean(doc.publishedOnBehalfOfTeacher),
    sourcePdfMeta: doc.sourcePdfMeta ?? null,
    questions,
  };
}

function mapViolationToEventView(v: ViolationDoc): SecurityEventView {
  const typeKey = v.type as ViolationType;
  const label = VIOLATION_LABELS[typeKey] || v.type.replace(/_/g, " ");
  const reviewStatus: SecurityEventView["reviewStatus"] =
    v.severity === "critical" || v.severity === "high"
      ? "confirmed"
      : v.severity === "medium"
        ? "needs_review"
        : "unverified";

  return {
    id: v.id,
    examId: v.examId,
    attemptId: v.attemptId,
    studentId: v.studentId,
    category: v.type,
    label,
    timestamp: toEpochTimestamp(v.timestamp),
    description: v.description || label,
    severity: v.severity,
    snapshotUrl: v.snapshotUrl ?? null,
    reviewStatus,
  };
}

export function hydratePortalAttempt(
  attempt: ExamAttempt,
  exam: PortalExam,
  violations: ViolationDoc[] = [],
  storeOverride?: LocalDevStoreData
): PortalAttempt {
  const store = storeOverride ?? readLocalDevStore();
  const remoteGrades = (attempt.writtenGrades ?? {}) as Record<string, WrittenResponseGrade>;
  const localGrades = store.writtenGradesByAttempt[attempt.id] ?? {};
  const savedGrades: Record<string, WrittenResponseGrade> = {
    ...remoteGrades,
    ...localGrades,
  };
  const savedFin = store.attemptFinalizations[attempt.id];

  const isExplicitlyFinalized =
    Boolean(savedFin && savedFin.gradingStatus === "finalized") ||
    attempt.gradingStatus === "finalized";

  const summary = evaluateAttempt({
    questions: exam.questions,
    answersByOptionId: attempt.answersByOptionId,
    answersByIndex: attempt.answers,
    writtenAnswers: attempt.writtenAnswers,
    writtenGrades: savedGrades,
    passingScorePercent: exam.passingScorePercent,
    isExplicitlyFinalized,
    releasePolicy: exam.resultReleasePolicy,
  });

  const matchedStudent = store.students.find((s) => s.id === attempt.studentId);
  const events: SecurityEventView[] =
    violations.length > 0
      ? violations
          .filter((v) => v.attemptId === attempt.id)
          .map(mapViolationToEventView)
          .sort((a, b) => a.timestamp - b.timestamp)
      : (attempt.violationLog ?? []).map((entry, idx) => ({
          id: `${attempt.id}_log_${idx}`,
          examId: attempt.examId,
          attemptId: attempt.id,
          studentId: attempt.studentId,
          category: entry.type,
          label:
            VIOLATION_LABELS[entry.type as ViolationType] ||
            entry.type.replace(/_/g, " "),
          timestamp: entry.timestamp,
          description: entry.reason,
          severity:
            entry.strikeNumber >= 3 ? "critical" : entry.strikeNumber === 2 ? "high" : "medium",
          snapshotUrl: null,
          reviewStatus: entry.strikeNumber >= 2 ? "confirmed" : "needs_review",
        }));

  // When full exam questions are omitted (egress-optimized list responses) OR answer keys
  // are stripped (student sanitized views), preserve authoritative server scores & status
  // instead of downgrading finalized attempts to mcq_available/pending.
  const examHasNoLoadedQuestions = exam.questions.length === 0;
  const mcqQuestions = exam.questions.filter((q) => q.type !== "written");
  const keysStrippedForViewer =
    mcqQuestions.length > 0 &&
    mcqQuestions.every((q) => !q.correctOptionId && (q.correctOptionIndex ?? -1) < 0);
  const preserveServerScores = examHasNoLoadedQuestions || keysStrippedForViewer;

  if (preserveServerScores) {
    const isCompleted = Boolean(attempt.status && attempt.status !== "in_progress");
    const provenMcqOnly = isExamProvenMcqOnly(exam);
    const hasManualWrittenGrades = Object.keys(savedGrades).length > 0;
    const serverMcqScore = savedFin?.mcqScore ?? attempt.mcqScore ?? attempt.score ?? 0;
    const serverMcqMax =
      savedFin?.mcqMaxMarks ??
      attempt.mcqMaxMarks ??
      (exam.mcqCount > 0 ? exam.mcqCount : attempt.totalQuestions ?? 0);
    const serverMcqPct =
      savedFin?.mcqPercentage ?? attempt.mcqPercentage ?? attempt.score ?? 0;
    const serverWrittenAwarded =
      savedFin?.writtenMarksAwarded ?? attempt.writtenMarksAwarded ?? 0;
    const serverWrittenMax =
      savedFin?.writtenMaxMarks ?? attempt.writtenMaxMarks ?? exam.writtenCount ?? 0;
    const shouldSurfaceFinalizedMcq =
      isCompleted && provenMcqOnly && !hasManualWrittenGrades;

    const resolvedGradingStatus =
      savedFin?.gradingStatus ??
      (attempt.gradingStatus === "finalized"
        ? "finalized"
        : shouldSurfaceFinalizedMcq
          ? "finalized"
          : attempt.gradingStatus ?? "mcq_available");
    const resolvedReleaseStatus =
      savedFin?.resultReleaseStatus ??
      (resolvedGradingStatus === "finalized"
        ? "released"
        : attempt.resultReleaseStatus ?? "pending");
    const resolvedFinalScore =
      savedFin?.finalScore ??
      attempt.finalScore ??
      (resolvedGradingStatus === "finalized" ? serverMcqScore : null);
    const resolvedFinalPercentage =
      savedFin?.finalPercentage ??
      attempt.finalPercentage ??
      (resolvedGradingStatus === "finalized" ? serverMcqPct : null);
    const resolvedFinalPassed =
      savedFin?.finalPassed ??
      attempt.finalPassed ??
      (resolvedGradingStatus === "finalized"
        ? serverMcqPct >= (exam.passingScorePercent ?? 50)
        : null);

    return {
      ...attempt,
      studentCode: matchedStudent?.studentCode ?? attempt.studentId.slice(0, 8).toUpperCase(),
      classId: matchedStudent?.classId,
      className: matchedStudent?.className ?? "Unassigned",
      answersByOptionId: attempt.answersByOptionId ?? {},
      writtenAnswers: attempt.writtenAnswers ?? {},
      writtenGrades: savedGrades,
      mcqScore: serverMcqScore,
      mcqMaxMarks: serverMcqMax,
      mcqPercentage: serverMcqPct,
      mcqCorrectCount: attempt.mcqCorrectCount ?? attempt.correctCount ?? 0,
      mcqIncorrectCount: attempt.mcqIncorrectCount ?? 0,
      unansweredMcqCount: attempt.unansweredMcqCount ?? 0,
      writtenMarksAwarded: serverWrittenAwarded,
      writtenMaxMarks: serverWrittenMax,
      gradingStatus: resolvedGradingStatus,
      resultReleaseStatus: resolvedReleaseStatus,
      finalScore: resolvedFinalScore,
      finalPercentage: resolvedFinalPercentage,
      finalPassed: resolvedFinalPassed,
      finalizedBy: savedFin?.finalizedBy ?? attempt.finalizedBy ?? null,
      finalizedByName: savedFin?.finalizedByName ?? attempt.finalizedByName ?? null,
      finalizedAt: savedFin?.finalizedAt ?? attempt.finalizedAt ?? null,
      securityEvents: events,
    };
  }

  return {
    ...attempt,
    studentCode: matchedStudent?.studentCode ?? attempt.studentId.slice(0, 8).toUpperCase(),
    classId: matchedStudent?.classId,
    className: matchedStudent?.className ?? "Unassigned",
    answersByOptionId: attempt.answersByOptionId ?? {},
    writtenAnswers: attempt.writtenAnswers ?? {},
    writtenGrades: savedGrades,
    mcqScore: summary.mcqScore,
    mcqMaxMarks: summary.mcqMaxMarks,
    mcqPercentage: summary.mcqPercentage,
    mcqCorrectCount: summary.mcqCorrectCount,
    mcqIncorrectCount: summary.mcqIncorrectCount,
    unansweredMcqCount: summary.unansweredMcqCount ?? 0,
    writtenMarksAwarded: summary.writtenMarksAwarded,
    writtenMaxMarks: summary.writtenMaxMarks,
    gradingStatus: summary.gradingStatus,
    resultReleaseStatus: summary.resultReleaseStatus,
    finalScore: summary.finalScore,
    finalPercentage: summary.finalPercentage,
    finalPassed: summary.passed,
    finalizedBy: savedFin?.finalizedBy ?? attempt.finalizedBy ?? null,
    finalizedByName: savedFin?.finalizedByName ?? attempt.finalizedByName ?? null,
    finalizedAt: savedFin?.finalizedAt ?? attempt.finalizedAt ?? null,
    securityEvents: events,
  };
}

/* -------------------------------------------------------------------------- */
/* Exam CRUD (Live Backend)                                                   */
/* -------------------------------------------------------------------------- */

export async function savePortalExam(
  exam: Omit<PortalExam, "createdAt" | "updatedAt">,
  isNew: boolean
): Promise<{ id: string; storedIn: "backend" }> {
  const id = exam.id || generateId("exam");
  const normalizedQuestions = exam.questions.map((q, idx) =>
    normalizeQuestionToPortal(q, idx)
  );
  const totals = calculateExamTotals(normalizedQuestions);
  const nowIso = new Date().toISOString();

  const payload: Omit<PortalExam, "createdAt" | "updatedAt"> = {
    ...exam,
    id,
    questions: normalizedQuestions,
    totalMarks: totals.totalMarks,
    mcqCount: totals.mcqCount,
    writtenCount: totals.writtenCount,
    needsReviewCount: totals.needsReviewCount,
    publishedAt:
      exam.status === "published" && !exam.publishedAt ? nowIso : exam.publishedAt,
  };

  const ownerTeacherId = resolveExamOwnerTeacherId(payload) || payload.createdBy;
  const ownerTeacherName = resolveExamOwnerTeacherName(payload);

  const examDocPayload: Omit<ExamDoc, "createdAt" | "updatedAt"> = {
    id: payload.id,
    title: payload.title,
    description: payload.description ?? payload.syllabus ?? "",
    subject: payload.subject,
    syllabus: payload.syllabus,
    assignedClassIds: payload.assignedClassIds,
    targetClassIds: Array.isArray(payload.targetClassIds)
      ? payload.targetClassIds
      : payload.assignedClassIds,
    assignedStudentIds: payload.assignedStudentIds,
    totalMarks: payload.totalMarks,
    resultReleasePolicy: payload.resultReleasePolicy,
    ...(() => {
      const rp = resolveExamRetakePolicy({
        completionRetakesAllowed: payload.completionRetakesAllowed,
        terminationRetakesAllowed: payload.terminationRetakesAllowed,
        resumeFromTerminatedQuestion: payload.resumeFromTerminatedQuestion,
        allowRetake: payload.allowRetake,
        allowRetakes: payload.allowRetakes,
        maxAttempts: payload.maxAttempts,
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
    answerReviewPolicy: payload.answerReviewPolicy ?? "scores_only",
    passingScoreVisible: payload.passingScoreVisible,
    instructions: payload.instructions,
    securitySettings: payload.securitySettings,
    publishedAt: payload.publishedAt,
    completedAt: payload.completedAt,
    scheduledAt: payload.scheduledAt,
    scheduledEndAt: payload.scheduledEndAt,
    ownerTeacherId,
    ownerTeacherName,
    createdByAdminId: payload.createdByAdminId ?? null,
    publishedByAdminId: payload.publishedByAdminId ?? null,
    publishedOnBehalfOfTeacher: Boolean(payload.publishedOnBehalfOfTeacher),
    sourcePdfMeta: payload.sourcePdfMeta,
    createdBy: payload.createdBy,
    createdByName: payload.createdByName,
    durationMinutes: payload.durationMinutes,
    passingScorePercent: payload.passingScorePercent,
    maxStrikes: payload.maxStrikes,
    gracePeriodSec: payload.gracePeriodSec,
    status: payload.status,
    shuffleQuestions: payload.shuffleQuestions,
    shuffleOptions: payload.shuffleOptions,
    questions: payload.questions,
  };

  const savedId = await createOrUpdateExam(sanitizeForPostgres(examDocPayload), isNew);
  return { id: savedId, storedIn: "backend" };
}

export async function loadPortalExamById(
  examId: string
): Promise<PortalExam | null> {
  try {
    const doc = await getExamById(examId, { skipCache: true });
    if (!doc) return null;
    return mapExamDocToPortalExam(doc);
  } catch {
    return null;
  }
}

export function purgeExamFromLocalStore(
  store: LocalDevStoreData,
  examId: string,
  extraAttemptIds: string[] = []
): LocalDevStoreData {
  const nextWrittenGrades = { ...store.writtenGradesByAttempt };
  const nextFinalizations = { ...store.attemptFinalizations };
  for (const attId of extraAttemptIds) {
    delete nextWrittenGrades[attId];
    delete nextFinalizations[attId];
  }

  const teacherExamPath = `/teacher/exams/${examId}`;
  const studentExamPath = `/student/exam/${examId}`;

  return {
    ...store,
    writtenGradesByAttempt: nextWrittenGrades,
    attemptFinalizations: nextFinalizations,
    notifications: store.notifications.filter((n) => {
      if (!n.href) return true;
      return (
        !n.href.includes(teacherExamPath) &&
        !n.href.includes(studentExamPath)
      );
    }),
  };
}

export async function fetchPortalExamAttemptCount(
  exam: PortalExam
): Promise<number> {
  return getExamAttemptCount(exam.id);
}

export async function deletePortalExam(
  exam: PortalExam,
  knownAttemptIds: string[] = []
): Promise<void> {
  const remoteAttemptIds = await getExamAttemptIds(exam.id);
  const attemptIdsToPurge = Array.from(
    new Set([...knownAttemptIds, ...remoteAttemptIds])
  );
  await deleteRemoteExam(exam.id);

  const currentStore = readLocalDevStore();
  const nextStore = purgeExamFromLocalStore(
    currentStore,
    exam.id,
    attemptIdsToPurge
  );
  writeLocalDevStore(nextStore);
}

export function subscribeAllPortalExams(
  teacherUid: string | null,
  isBackendConfigured: boolean,
  onData: (exams: PortalExam[]) => void,
  onError?: (err: Error) => void,
  options?: { force?: boolean }
): () => void {
  if (!teacherUid || !isBackendConfigured) {
    onData([]);
    return () => {};
  }

  return subscribeTeacherExams(
    teacherUid,
    (docs) => {
      const owned = docs
        .map(mapExamDocToPortalExam)
        .filter((ex) => isExamOwnedByTeacher(ex, teacherUid))
        .sort((a, b) => toEpochTimestamp(b.createdAt) - toEpochTimestamp(a.createdAt));
      onData(owned);
    },
    (err) => {
      onError?.(err);
    },
    options
  );
}

export function subscribePortalExamAttempts(
  exam: PortalExam,
  isBackendConfigured: boolean,
  onData: (attempts: PortalAttempt[]) => void,
  onError?: (err: Error) => void
): () => void {
  let rawAttempts: ExamAttempt[] = [];

  const emit = () => {
    const store = readLocalDevStore();
    const hydrated = rawAttempts.map((att) =>
      hydratePortalAttempt(att, exam, [], store)
    );
    onData(hydrated);
  };

  const unsubLocal = subscribeLocalDevStore(emit);
  let unsubRemote = () => {};

  if (isBackendConfigured) {
    unsubRemote = subscribeExamAttempts(
      exam.id,
      (list) => {
        rawAttempts = list;
        emit();
      },
      (err) => {
        onError?.(err);
        emit();
      }
    );
  } else {
    emit();
  }

  return () => {
    unsubLocal();
    unsubRemote();
  };
}

export function subscribePortalAttemptsForExams(
  exams: PortalExam[],
  isBackendConfigured: boolean,
  onData: (attempts: PortalAttempt[]) => void
): () => void {
  const remoteByExam: Record<string, ExamAttempt[]> = {};

  const emit = () => {
    const store = readLocalDevStore();
    const out: PortalAttempt[] = [];
    for (const exam of exams) {
      const base = remoteByExam[exam.id] ?? [];
      for (const att of base) {
        out.push(hydratePortalAttempt(att, exam, [], store));
      }
    }
    onData(out);
  };

  const unsubLocal = subscribeLocalDevStore(emit);
  const unsubRemotes: Array<() => void> = [];

  if (isBackendConfigured) {
    for (const exam of exams) {
      unsubRemotes.push(
        subscribeExamAttempts(
          exam.id,
          (list) => {
            remoteByExam[exam.id] = list;
            emit();
          },
          () => {
            emit();
          }
        )
      );
    }
  }

  emit();

  return () => {
    unsubLocal();
    for (const u of unsubRemotes) u();
  };
}

export async function loadPortalAttemptViolations(
  attemptId: string
): Promise<SecurityEventView[]> {
  try {
    const list = await getAttemptViolations(attemptId);
    return list
      .map(mapViolationToEventView)
      .sort((a, b) => a.timestamp - b.timestamp);
  } catch {
    return [];
  }
}

/* -------------------------------------------------------------------------- */
/* Stage 2 Written Grading & Finalization Persistence                         */
/* -------------------------------------------------------------------------- */

export function saveWrittenResponseGradeLocal(params: {
  attempt: PortalAttempt;
  exam: PortalExam;
  question: PortalQuestion;
  marksAwarded: number;
  feedback: string;
  teacherUid: string;
  teacherName: string;
}): PortalAttempt {
  const store = readLocalDevStore();
  const attemptId = params.attempt.id;
  const nowIso = new Date().toISOString();

  const grade: WrittenResponseGrade = {
    attemptId,
    questionId: params.question.id,
    submittedResponse: params.attempt.writtenAnswers[params.question.id] ?? "",
    maxMarks: params.question.marks,
    marksAwarded: params.marksAwarded,
    feedback: params.feedback.trim(),
    gradedBy: params.teacherUid,
    gradedByName: params.teacherName,
    gradedAt: nowIso,
    status: "graded",
  };

  store.writtenGradesByAttempt[attemptId] = {
    ...(store.writtenGradesByAttempt[attemptId] ?? {}),
    [params.question.id]: grade,
  };

  const nextSummary = evaluateAttempt({
    questions: params.exam.questions,
    answersByOptionId: params.attempt.answersByOptionId,
    answersByIndex: params.attempt.answers,
    writtenAnswers: params.attempt.writtenAnswers,
    writtenGrades: store.writtenGradesByAttempt[attemptId],
    passingScorePercent: params.exam.passingScorePercent,
    isExplicitlyFinalized: false,
    releasePolicy: params.exam.resultReleasePolicy,
  });

  if (store.attemptFinalizations[attemptId]) {
    delete store.attemptFinalizations[attemptId];
  }

  writeLocalDevStore(store);

  void persistAttemptGradingUpdate(attemptId, {
    writtenGrades: store.writtenGradesByAttempt[attemptId],
    mcqScore: nextSummary.mcqScore,
    mcqMaxMarks: nextSummary.mcqMaxMarks,
    mcqPercentage: nextSummary.mcqPercentage,
    writtenMarksAwarded: nextSummary.writtenMarksAwarded,
    writtenMaxMarks: nextSummary.writtenMaxMarks,
    gradingStatus: nextSummary.gradingStatus,
    resultReleaseStatus: nextSummary.resultReleaseStatus,
    finalScore: nextSummary.finalScore,
    finalPercentage: nextSummary.finalPercentage,
    finalPassed: nextSummary.passed,
  }).catch((err) => {
    console.warn("Could not sync written grade to backend:", err);
  });

  return hydratePortalAttempt(params.attempt, params.exam, [], store);
}

export function finalizeAttemptResultLocal(params: {
  attempt: PortalAttempt;
  exam: PortalExam;
  teacherUid: string;
  teacherName: string;
}): { ok: boolean; error?: string; updatedAttempt?: PortalAttempt } {
  const store = readLocalDevStore();
  const savedGrades = store.writtenGradesByAttempt[params.attempt.id] ?? {};

  const preCheck = evaluateAttempt({
    questions: params.exam.questions,
    answersByOptionId: params.attempt.answersByOptionId,
    answersByIndex: params.attempt.answers,
    writtenAnswers: params.attempt.writtenAnswers,
    writtenGrades: savedGrades,
    passingScorePercent: params.exam.passingScorePercent,
    isExplicitlyFinalized: false,
    releasePolicy: "mcq_immediate_final_manual",
  });

  if (preCheck.writtenPendingCount > 0) {
    return {
      ok: false,
      error: `Cannot finalize yet: ${preCheck.writtenPendingCount} written response(s) remain ungraded.`,
    };
  }

  const finalized = evaluateAttempt({
    questions: params.exam.questions,
    answersByOptionId: params.attempt.answersByOptionId,
    answersByIndex: params.attempt.answers,
    writtenAnswers: params.attempt.writtenAnswers,
    writtenGrades: savedGrades,
    passingScorePercent: params.exam.passingScorePercent,
    isExplicitlyFinalized: true,
    releasePolicy: params.exam.resultReleasePolicy,
  });

  const nowIso = new Date().toISOString();
  store.attemptFinalizations[params.attempt.id] = {
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalScore: finalized.finalScore,
    finalPercentage: finalized.finalPercentage,
    finalPassed: finalized.passed,
    finalizedBy: params.teacherUid,
    finalizedByName: params.teacherName,
    finalizedAt: nowIso,
    mcqScore: finalized.mcqScore,
    mcqMaxMarks: finalized.mcqMaxMarks,
    mcqPercentage: finalized.mcqPercentage,
    writtenMarksAwarded: finalized.writtenMarksAwarded,
    writtenMaxMarks: finalized.writtenMaxMarks,
  };

  store.notifications.unshift({
    id: generateId("notif"),
    title: "Final Result Released",
    message: `${params.attempt.studentName || "Student"} — ${params.exam.title}: ${finalized.finalScore}/${finalized.totalMaxMarks} (${finalized.finalPercentage}%)`,
    type: "result_released",
    href: `/teacher/exams/${params.exam.id}/attempts/${params.attempt.id}`,
    createdAt: nowIso,
    read: false,
  });

  writeLocalDevStore(store);

  void persistAttemptGradingUpdate(params.attempt.id, {
    writtenGrades: savedGrades,
    mcqScore: finalized.mcqScore,
    mcqMaxMarks: finalized.mcqMaxMarks,
    mcqPercentage: finalized.mcqPercentage,
    writtenMarksAwarded: finalized.writtenMarksAwarded,
    writtenMaxMarks: finalized.writtenMaxMarks,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalScore: finalized.finalScore,
    finalPercentage: finalized.finalPercentage,
    finalPassed: finalized.passed,
    finalizedBy: params.teacherUid,
    finalizedByName: params.teacherName,
    finalizedAt: nowIso,
  }).catch((err) => {
    console.warn("Could not sync finalized result to backend:", err);
  });

  return {
    ok: true,
    updatedAttempt: hydratePortalAttempt(params.attempt, params.exam, [], store),
  };
}

export function markNotificationRead(id: string): void {
  const store = readLocalDevStore();
  store.notifications = store.notifications.map((n) =>
    n.id === id ? { ...n, read: true } : n
  );
  writeLocalDevStore(store);
}

export function markAllNotificationsRead(): void {
  const store = readLocalDevStore();
  store.notifications = store.notifications.map((n) => ({ ...n, read: true }));
  writeLocalDevStore(store);
}
