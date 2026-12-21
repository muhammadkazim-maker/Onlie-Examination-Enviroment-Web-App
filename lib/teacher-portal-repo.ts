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
import { generateId } from "@/lib/utils";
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
  SchoolClass,
  SecurityEventView,
  StudentRecord,
  WrittenResponseGrade,
} from "@/types/teacher-portal";

const LOCAL_STORE_KEY = "sentinelexam_teacher_portal_local_v1";
const STORE_CHANGE_EVENT = "sentinelexam:teacher-portal-store-changed";

function createEmptyStore(): LocalDevStoreData {
  return {
    classes: [],
    students: [],
    demoExams: [],
    demoAttempts: [],
    demoViolations: [],
    writtenGradesByAttempt: {},
    attemptFinalizations: {},
    notifications: [],
    demoLoaded: false,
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
      demoExams: Array.isArray(parsed.demoExams) ? parsed.demoExams : [],
      demoAttempts: Array.isArray(parsed.demoAttempts) ? parsed.demoAttempts : [],
      demoViolations: Array.isArray(parsed.demoViolations) ? parsed.demoViolations : [],
      writtenGradesByAttempt:
        parsed.writtenGradesByAttempt && typeof parsed.writtenGradesByAttempt === "object"
          ? parsed.writtenGradesByAttempt
          : {},
      attemptFinalizations:
        parsed.attemptFinalizations && typeof parsed.attemptFinalizations === "object"
          ? parsed.attemptFinalizations
          : {},
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
      demoLoaded: Boolean(parsed.demoLoaded),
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

  return {
    ...doc,
    status: doc.status ?? "published",
    subject: doc.subject?.trim() || "General",
    syllabus: doc.syllabus?.trim() || "",
    assignedClassIds: Array.isArray(doc.assignedClassIds) ? doc.assignedClassIds : [],
    assignedStudentIds: Array.isArray(doc.assignedStudentIds) ? doc.assignedStudentIds : [],
    totalMarks: totals.totalMarks,
    mcqCount: totals.mcqCount,
    writtenCount: totals.writtenCount,
    needsReviewCount: totals.needsReviewCount,
    shuffleQuestions: Boolean(doc.shuffleQuestions),
    shuffleOptions: Boolean(doc.shuffleOptions),
    securitySettings: getSecuritySettingsFromExam(doc),
    resultReleasePolicy: doc.resultReleasePolicy ?? "mcq_immediate_final_manual",
    allowRetake:
      typeof doc.allowRetakes === "boolean"
        ? doc.allowRetakes
        : typeof doc.allowRetake === "boolean"
          ? doc.allowRetake
          : false,
    allowRetakes:
      typeof doc.allowRetakes === "boolean"
        ? doc.allowRetakes
        : typeof doc.allowRetake === "boolean"
          ? doc.allowRetake
          : false,
    maxAttempts:
      doc.maxAttempts === null
        ? null
        : typeof doc.maxAttempts === "number" && Number.isFinite(doc.maxAttempts)
          ? Math.min(21, Math.max(1, Math.floor(doc.maxAttempts)))
          : doc.allowRetakes === true || doc.allowRetake === true
            ? null
            : 1,
    answerReviewPolicy: "scores_only",
    passingScoreVisible:
      typeof doc.passingScoreVisible === "boolean" ? doc.passingScoreVisible : true,
    instructions: doc.instructions,
    publishedAt: doc.publishedAt ?? (doc.status === "published" ? new Date(toEpochTimestamp(doc.createdAt)).toISOString() : null),
    completedAt: doc.completedAt ?? null,
    scheduledAt: doc.scheduledAt ?? null,
    scheduledEndAt: doc.scheduledEndAt ?? null,
    sourcePdfMeta: doc.sourcePdfMeta ?? null,
    questions,
    isDemo: false,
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
          severity: entry.strikeNumber >= 3 ? "critical" : entry.strikeNumber === 2 ? "high" : "medium",
          snapshotUrl: null,
          reviewStatus: entry.strikeNumber >= 2 ? "confirmed" : "needs_review",
        }));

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
    isDemo: (attempt as PortalAttempt).isDemo ?? false,
  };
}

/* -------------------------------------------------------------------------- */
/* Exam CRUD (Live Backend + Local Dev Demo Mode)                             */
/* -------------------------------------------------------------------------- */

export async function savePortalExam(
  exam: Omit<PortalExam, "createdAt" | "updatedAt">,
  isNew: boolean,
  options?: { preferLocalDemo?: boolean }
): Promise<{ id: string; storedIn: "backend" | "local_dev" }> {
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

  if (options?.preferLocalDemo || exam.isDemo) {
    const store = readLocalDevStore();
    const record: PortalExam = {
      ...payload,
      createdAt: nowIso,
      updatedAt: nowIso,
      isDemo: true,
    };
    const existingIdx = store.demoExams.findIndex((e) => e.id === id);
    if (existingIdx >= 0) {
      store.demoExams[existingIdx] = {
        ...record,
        createdAt: store.demoExams[existingIdx].createdAt,
      };
    } else {
      store.demoExams.unshift(record);
    }
    writeLocalDevStore(store);
    return { id, storedIn: "local_dev" };
  }

  // Persist to live Supabase proxy backend via existing lib/firebase-db.ts
  const examDocPayload: Omit<ExamDoc, "createdAt" | "updatedAt"> = {
    id: payload.id,
    title: payload.title,
    description: payload.description ?? payload.syllabus ?? "",
    subject: payload.subject,
    syllabus: payload.syllabus,
    assignedClassIds: payload.assignedClassIds,
    assignedStudentIds: payload.assignedStudentIds,
    totalMarks: payload.totalMarks,
    resultReleasePolicy: payload.resultReleasePolicy,
    allowRetake:
      typeof payload.allowRetakes === "boolean"
        ? payload.allowRetakes
        : typeof payload.allowRetake === "boolean"
          ? payload.allowRetake
          : false,
    allowRetakes:
      typeof payload.allowRetakes === "boolean"
        ? payload.allowRetakes
        : typeof payload.allowRetake === "boolean"
          ? payload.allowRetake
          : false,
    maxAttempts:
      payload.maxAttempts === null
        ? null
        : typeof payload.maxAttempts === "number" && Number.isFinite(payload.maxAttempts)
          ? Math.min(21, Math.max(1, Math.floor(payload.maxAttempts)))
          : payload.allowRetakes === true || payload.allowRetake === true
            ? null
            : 1,
    answerReviewPolicy: payload.answerReviewPolicy ?? "scores_only",
    passingScoreVisible: payload.passingScoreVisible,
    instructions: payload.instructions,
    securitySettings: payload.securitySettings,
    publishedAt: payload.publishedAt,
    completedAt: payload.completedAt,
    scheduledAt: payload.scheduledAt,
    scheduledEndAt: payload.scheduledEndAt,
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

  const savedId = await createOrUpdateExam(examDocPayload, isNew);
  return { id: savedId, storedIn: "backend" };
}

export async function loadPortalExamById(
  examId: string
): Promise<PortalExam | null> {
  const store = readLocalDevStore();
  const demoMatch = store.demoExams.find((e) => e.id === examId);
  if (demoMatch) return demoMatch;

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
  const removedAttemptIds = new Set<string>(extraAttemptIds);
  for (const att of store.demoAttempts) {
    if (att.examId === examId) {
      removedAttemptIds.add(att.id);
    }
  }

  const nextWrittenGrades = { ...store.writtenGradesByAttempt };
  const nextFinalizations = { ...store.attemptFinalizations };
  for (const attId of removedAttemptIds) {
    delete nextWrittenGrades[attId];
    delete nextFinalizations[attId];
  }

  const teacherExamPath = `/teacher/exams/${examId}`;
  const studentExamPath = `/student/exam/${examId}`;

  return {
    ...store,
    demoExams: store.demoExams.filter((e) => e.id !== examId),
    demoAttempts: store.demoAttempts.filter((a) => a.examId !== examId),
    demoViolations: store.demoViolations.filter((v) => v.examId !== examId),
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
  const store = readLocalDevStore();
  const localCount = store.demoAttempts.filter((a) => a.examId === exam.id).length;
  if (exam.isDemo) return localCount;
  const remoteCount = await getExamAttemptCount(exam.id);
  return remoteCount;
}

export async function deletePortalExam(
  exam: PortalExam,
  knownAttemptIds: string[] = []
): Promise<void> {
  let attemptIdsToPurge = [...knownAttemptIds];

  if (!exam.isDemo) {
    // Capture remote attempt IDs first so cached local grades/finalizations are purged cleanly
    const remoteAttemptIds = await getExamAttemptIds(exam.id);
    attemptIdsToPurge = Array.from(
      new Set([...attemptIdsToPurge, ...remoteAttemptIds])
    );
    // Remote child-first deletion MUST succeed before local state is removed (no false optimistic delete)
    await deleteRemoteExam(exam.id);
  }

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
  onError?: (err: Error) => void
): () => void {
  let remoteExams: PortalExam[] = [];

  const emitCombined = () => {
    const store = readLocalDevStore();
    const combined = [...remoteExams, ...store.demoExams];
    combined.sort(
      (a, b) => toEpochTimestamp(b.createdAt) - toEpochTimestamp(a.createdAt)
    );
    onData(combined);
  };

  const unsubLocal = subscribeLocalDevStore(emitCombined);
  let unsubRemote = () => {};

  if (teacherUid && isBackendConfigured) {
    unsubRemote = subscribeTeacherExams(
      teacherUid,
      (docs) => {
        remoteExams = docs.map(mapExamDocToPortalExam);
        emitCombined();
      },
      (err) => {
        onError?.(err);
        emitCombined();
      }
    );
  } else {
    emitCombined();
  }

  return () => {
    unsubLocal();
    unsubRemote();
  };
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
    const base = exam.isDemo
      ? store.demoAttempts.filter((a) => a.examId === exam.id)
      : rawAttempts;
    const hydrated = base.map((att) =>
      hydratePortalAttempt(att, exam, store.demoViolations, store)
    );
    onData(hydrated);
  };

  const unsubLocal = subscribeLocalDevStore(emit);
  let unsubRemote = () => {};

  if (!exam.isDemo && isBackendConfigured) {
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
  const remoteExams = exams.filter((e) => !e.isDemo);

  const emit = () => {
    const store = readLocalDevStore();
    const out: PortalAttempt[] = [];
    for (const exam of exams) {
      const base = exam.isDemo
        ? store.demoAttempts.filter((a) => a.examId === exam.id)
        : remoteByExam[exam.id] ?? [];
      for (const att of base) {
        out.push(hydratePortalAttempt(att, exam, store.demoViolations, store));
      }
    }
    onData(out);
  };

  const unsubLocal = subscribeLocalDevStore(emit);
  const unsubRemotes: Array<() => void> = [];

  if (isBackendConfigured) {
    for (const exam of remoteExams) {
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
  attemptId: string,
  isDemo: boolean
): Promise<SecurityEventView[]> {
  if (isDemo) {
    const store = readLocalDevStore();
    return store.demoViolations
      .filter((v) => v.attemptId === attemptId)
      .map(mapViolationToEventView)
      .sort((a, b) => a.timestamp - b.timestamp);
  }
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

  // Update demo attempt record in-place if demo
  const demoIdx = store.demoAttempts.findIndex((a) => a.id === attemptId);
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

  if (demoIdx >= 0) {
    store.demoAttempts[demoIdx] = {
      ...store.demoAttempts[demoIdx],
      writtenGrades: store.writtenGradesByAttempt[attemptId],
      gradingStatus: nextSummary.gradingStatus,
      resultReleaseStatus: nextSummary.resultReleaseStatus,
      writtenMarksAwarded: nextSummary.writtenMarksAwarded,
      finalScore: nextSummary.finalScore,
      finalPercentage: nextSummary.finalPercentage,
      finalPassed: nextSummary.passed,
    };
  }

  // If teacher edited a grade on a previously finalized attempt, revert to ready_for_finalization
  if (store.attemptFinalizations[attemptId]) {
    delete store.attemptFinalizations[attemptId];
  }

  writeLocalDevStore(store);

  if (!params.attempt.isDemo) {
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
  }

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

  const demoIdx = store.demoAttempts.findIndex((a) => a.id === params.attempt.id);
  if (demoIdx >= 0) {
    store.demoAttempts[demoIdx] = {
      ...store.demoAttempts[demoIdx],
      gradingStatus: "finalized",
      resultReleaseStatus: "released",
      finalScore: finalized.finalScore,
      finalPercentage: finalized.finalPercentage,
      finalPassed: finalized.passed,
      finalizedBy: params.teacherUid,
      finalizedByName: params.teacherName,
      finalizedAt: nowIso,
    };
  }

  store.notifications.unshift({
    id: generateId("notif"),
    title: "Final Result Released",
    message: `${params.attempt.studentName || "Student"} — ${params.exam.title}: ${finalized.finalScore}/${finalized.totalMaxMarks} (${finalized.finalPercentage}%)`,
    type: "result_released",
    href: `/teacher/exams/${params.exam.id}/attempts/${params.attempt.id}`,
    createdAt: nowIso,
    read: false,
    isDemo: params.attempt.isDemo,
  });

  writeLocalDevStore(store);

  if (!params.attempt.isDemo) {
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
  }

  return {
    ok: true,
    updatedAttempt: hydratePortalAttempt(params.attempt, params.exam, [], store),
  };
}

/* -------------------------------------------------------------------------- */
/* Classes, Students & Notifications (Local Dev Store CRUD)                   */
/* -------------------------------------------------------------------------- */

export function createSchoolClass(params: {
  name: string;
  section?: string;
  academicYear?: string;
  colorTone?: SchoolClass["colorTone"];
  teacherId?: string;
}): SchoolClass {
  const store = readLocalDevStore();
  const created: SchoolClass = {
    id: generateId("cls"),
    name: params.name.trim(),
    section: params.section?.trim() || undefined,
    academicYear: params.academicYear?.trim() || "2026–2027",
    studentIds: [],
    teacherId: params.teacherId,
    colorTone: params.colorTone ?? "indigo",
    createdAt: new Date().toISOString(),
    isDemo: false,
  };
  store.classes.unshift(created);
  writeLocalDevStore(store);
  return created;
}

export function addStudentToClass(params: {
  name: string;
  studentCode: string;
  email: string;
  classId: string;
}): StudentRecord | null {
  const store = readLocalDevStore();
  const cls = store.classes.find((c) => c.id === params.classId);
  if (!cls) return null;

  const student: StudentRecord = {
    id: generateId("stu"),
    name: params.name.trim(),
    studentCode: params.studentCode.trim(),
    email: params.email.trim().toLowerCase(),
    classId: cls.id,
    className: cls.name,
    createdAt: new Date().toISOString(),
    isDemo: false,
  };
  store.students.unshift(student);
  cls.studentIds = Array.from(new Set([...cls.studentIds, student.id]));
  writeLocalDevStore(store);
  return student;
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

/* -------------------------------------------------------------------------- */
/* Explicitly Badged Local Dev Mode Demo Dataset (User-Triggered Only)        */
/* -------------------------------------------------------------------------- */

export function loadLocalDevDemoData(teacherUid: string, teacherName: string): void {
  const store = readLocalDevStore();
  if (store.demoLoaded) return;

  const now = Date.now();
  const day = 86_400_000;

  const cls1: SchoolClass = {
    id: "demo_cls_10a",
    name: "Grade 10 — Section A",
    section: "Sciences",
    academicYear: "2026–2027",
    studentIds: ["demo_stu_1", "demo_stu_2", "demo_stu_3"],
    teacherId: teacherUid,
    colorTone: "indigo",
    createdAt: new Date(now - 30 * day).toISOString(),
    isDemo: true,
  };
  const cls2: SchoolClass = {
    id: "demo_cls_11b",
    name: "Grade 11 — Section B",
    section: "Computing & Math",
    academicYear: "2026–2027",
    studentIds: ["demo_stu_4", "demo_stu_5"],
    teacherId: teacherUid,
    colorTone: "teal",
    createdAt: new Date(now - 28 * day).toISOString(),
    isDemo: true,
  };

  const students: StudentRecord[] = [
    { id: "demo_stu_1", studentCode: "SE-1001", name: "Amina Al-Mansoor", email: "amina.m@school.demo", classId: cls1.id, className: cls1.name, createdAt: new Date(now - 30 * day).toISOString(), isDemo: true },
    { id: "demo_stu_2", studentCode: "SE-1002", name: "Daniel Okafor", email: "daniel.o@school.demo", classId: cls1.id, className: cls1.name, createdAt: new Date(now - 30 * day).toISOString(), isDemo: true },
    { id: "demo_stu_3", studentCode: "SE-1003", name: "Priya Nair", email: "priya.n@school.demo", classId: cls1.id, className: cls1.name, createdAt: new Date(now - 30 * day).toISOString(), isDemo: true },
    { id: "demo_stu_4", studentCode: "SE-1101", name: "Lucas Lindqvist", email: "lucas.l@school.demo", classId: cls2.id, className: cls2.name, createdAt: new Date(now - 28 * day).toISOString(), isDemo: true },
    { id: "demo_stu_5", studentCode: "SE-1102", name: "Mei-Ling Chen", email: "meiling.c@school.demo", classId: cls2.id, className: cls2.name, createdAt: new Date(now - 28 * day).toISOString(), isDemo: true },
  ];

  const exam1Questions: PortalQuestion[] = [
    normalizeQuestionToPortal({
      id: "demo_e1_q1",
      type: "mcq",
      order: 1,
      marks: 2,
      text: "Which SI unit measures electric potential difference between two points?",
      options: ["Volt (V)", "Ampere (A)", "Ohm (Ω)", "Watt (W)"],
      optionObjects: [
        { id: "demo_e1_q1_opt_0", text: "Volt (V)" },
        { id: "demo_e1_q1_opt_1", text: "Ampere (A)" },
        { id: "demo_e1_q1_opt_2", text: "Ohm (Ω)" },
        { id: "demo_e1_q1_opt_3", text: "Watt (W)" },
      ],
      correctOptionId: "demo_e1_q1_opt_0",
      correctOptionIndex: 0,
      reviewStatus: "verified",
    }, 0),
    normalizeQuestionToPortal({
      id: "demo_e1_q2",
      type: "mcq",
      order: 2,
      marks: 2,
      text: "According to Newton's Second Law, net force equals mass multiplied by:",
      options: ["Velocity", "Acceleration", "Momentum", "Impulse"],
      optionObjects: [
        { id: "demo_e1_q2_opt_0", text: "Velocity" },
        { id: "demo_e1_q2_opt_1", text: "Acceleration" },
        { id: "demo_e1_q2_opt_2", text: "Momentum" },
        { id: "demo_e1_q2_opt_3", text: "Impulse" },
      ],
      correctOptionId: "demo_e1_q2_opt_1",
      correctOptionIndex: 1,
      reviewStatus: "verified",
    }, 1),
    normalizeQuestionToPortal({
      id: "demo_e1_q3",
      type: "written",
      order: 3,
      marks: 6,
      text: "Explain why resistors wired in parallel produce a lower equivalent resistance than the smallest individual resistor. Include an equation or numerical example.",
      options: [],
      correctOptionIndex: -1,
      markingRubric: "2 pts for stating multiple current paths; 2 pts for inverse-sum formula; 2 pts for valid numerical example.",
      expectedAnswer: "Adding parallel branches creates additional pathways for current, increasing total conductance. 1/R_eq = 1/R1 + 1/R2.",
      reviewStatus: "verified",
    }, 2),
  ];

  const exam2Questions: PortalQuestion[] = [
    normalizeQuestionToPortal({
      id: "demo_e2_q1",
      type: "mcq",
      order: 1,
      marks: 5,
      text: "What is the time complexity of binary search on a sorted array of n elements?",
      options: ["O(n)", "O(log n)", "O(n log n)", "O(1)"],
      optionObjects: [
        { id: "demo_e2_q1_opt_0", text: "O(n)" },
        { id: "demo_e2_q1_opt_1", text: "O(log n)" },
        { id: "demo_e2_q1_opt_2", text: "O(n log n)" },
        { id: "demo_e2_q1_opt_3", text: "O(1)" },
      ],
      correctOptionId: "demo_e2_q1_opt_1",
      correctOptionIndex: 1,
      reviewStatus: "verified",
    }, 0),
    normalizeQuestionToPortal({
      id: "demo_e2_q2",
      type: "mcq",
      order: 2,
      marks: 5,
      text: "Which data structure operates on a Last-In, First-Out (LIFO) principle?",
      options: ["Queue", "Hash Table", "Stack", "Min Heap"],
      optionObjects: [
        { id: "demo_e2_q2_opt_0", text: "Queue" },
        { id: "demo_e2_q2_opt_1", text: "Hash Table" },
        { id: "demo_e2_q2_opt_2", text: "Stack" },
        { id: "demo_e2_q2_opt_3", text: "Min Heap" },
      ],
      correctOptionId: "demo_e2_q2_opt_2",
      correctOptionIndex: 2,
      reviewStatus: "verified",
    }, 1),
  ];

  const exam1: PortalExam = {
    id: "demo_exam_physics_mid",
    title: "Physics Midterm Assessment",
    subject: "Physics",
    syllabus: "Unit 1: Kinematics & Newton's Laws · Unit 2: Electric Circuits & Ohm's Law",
    description: "Demo mixed MCQ and written-response physics assessment.",
    createdBy: teacherUid,
    createdByName: teacherName,
    assignedClassIds: [cls1.id],
    assignedStudentIds: cls1.studentIds,
    durationMinutes: 60,
    passingScorePercent: 60,
    maxStrikes: 3,
    gracePeriodSec: 12,
    status: "published",
    shuffleQuestions: true,
    shuffleOptions: true,
    securitySettings: {
      enableVoiceDetection: true,
      enableInFrameFace: true,
      enableFaceTurn: true,
      enableMultiplePeople: true,
      enableUnauthorizedAccess: true,
    },
    resultReleasePolicy: "mcq_immediate_final_manual",
    totalMarks: 10,
    mcqCount: 2,
    writtenCount: 1,
    needsReviewCount: 0,
    publishedAt: new Date(now - 6 * day).toISOString(),
    createdAt: new Date(now - 7 * day).toISOString(),
    questions: exam1Questions,
    isDemo: true,
  };

  const exam2: PortalExam = {
    id: "demo_exam_cs_quiz",
    title: "Algorithms & Data Structures Quiz",
    subject: "Computer Science",
    syllabus: "Complexity Notation · Linear Data Structures · Binary Search",
    description: "Demo MCQ-only assessment with instant scoring.",
    createdBy: teacherUid,
    createdByName: teacherName,
    assignedClassIds: [cls1.id, cls2.id],
    assignedStudentIds: [...cls1.studentIds, ...cls2.studentIds],
    durationMinutes: 30,
    passingScorePercent: 50,
    maxStrikes: 3,
    gracePeriodSec: 12,
    status: "completed",
    shuffleQuestions: false,
    shuffleOptions: true,
    securitySettings: {
      enableVoiceDetection: false,
      enableInFrameFace: true,
      enableFaceTurn: true,
      enableMultiplePeople: true,
      enableUnauthorizedAccess: true,
    },
    resultReleasePolicy: "mcq_immediate_final_manual",
    totalMarks: 10,
    mcqCount: 2,
    writtenCount: 0,
    needsReviewCount: 0,
    publishedAt: new Date(now - 14 * day).toISOString(),
    completedAt: new Date(now - 10 * day).toISOString(),
    createdAt: new Date(now - 15 * day).toISOString(),
    questions: exam2Questions,
    isDemo: true,
  };

  const att1Grades: Record<string, WrittenResponseGrade> = {
    demo_e1_q3: {
      attemptId: "demo_att_1",
      questionId: "demo_e1_q3",
      submittedResponse:
        "Parallel branches offer multiple paths for electric current so total conductance adds up. Using 1/R_eq = 1/R1 + 1/R2, two 10 Ω resistors in parallel yield 5 Ω.",
      maxMarks: 6,
      marksAwarded: 5.5,
      feedback: "Clear formula and accurate numerical example. Mention voltage remaining constant across branches for full marks.",
      gradedBy: teacherUid,
      gradedByName: teacherName,
      gradedAt: new Date(now - 2 * day).toISOString(),
      status: "graded",
    },
  };

  const att1: PortalAttempt = {
    id: "demo_att_1",
    examId: exam1.id,
    examTitle: exam1.title,
    studentId: "demo_stu_1",
    studentCode: "SE-1001",
    studentName: "Amina Al-Mansoor",
    studentEmail: "amina.m@school.demo",
    classId: cls1.id,
    className: cls1.name,
    status: "submitted",
    answers: { demo_e1_q1: 0, demo_e1_q2: 1 },
    answersByOptionId: { demo_e1_q1: "demo_e1_q1_opt_0", demo_e1_q2: "demo_e1_q2_opt_1" },
    writtenAnswers: {
      demo_e1_q3: att1Grades.demo_e1_q3.submittedResponse,
    },
    writtenGrades: att1Grades,
    score: 95,
    mcqScore: 4,
    mcqMaxMarks: 4,
    mcqPercentage: 100,
    writtenMarksAwarded: 5.5,
    writtenMaxMarks: 6,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalScore: 9.5,
    finalPercentage: 95,
    finalPassed: true,
    finalizedBy: teacherUid,
    finalizedByName: teacherName,
    finalizedAt: new Date(now - 2 * day).toISOString(),
    strikeCount: 0,
    startedAt: new Date(now - 4 * day).toISOString(),
    submittedAt: new Date(now - 4 * day + 42 * 60_000).toISOString(),
    securityEvents: [],
    isDemo: true,
  };

  const att2: PortalAttempt = {
    id: "demo_att_2",
    examId: exam1.id,
    examTitle: exam1.title,
    studentId: "demo_stu_2",
    studentCode: "SE-1002",
    studentName: "Daniel Okafor",
    studentEmail: "daniel.o@school.demo",
    classId: cls1.id,
    className: cls1.name,
    status: "submitted",
    answers: { demo_e1_q1: 0, demo_e1_q2: 2 },
    answersByOptionId: { demo_e1_q1: "demo_e1_q1_opt_0", demo_e1_q2: "demo_e1_q2_opt_2" },
    writtenAnswers: {
      demo_e1_q3:
        "Because current splits across branches, total current grows while voltage stays equal, so effective resistance drops. For example, two 6 ohm resistors in parallel become 3 ohm.",
    },
    writtenGrades: {},
    score: 50,
    mcqScore: 2,
    mcqMaxMarks: 4,
    mcqPercentage: 50,
    writtenMarksAwarded: 0,
    writtenMaxMarks: 6,
    gradingStatus: "awaiting_manual_grading",
    resultReleaseStatus: "pending",
    finalScore: null,
    finalPercentage: null,
    finalPassed: null,
    strikeCount: 1,
    startedAt: new Date(now - 3 * day).toISOString(),
    submittedAt: new Date(now - 3 * day + 51 * 60_000).toISOString(),
    securityEvents: [],
    isDemo: true,
  };

  const att3: PortalAttempt = {
    id: "demo_att_3",
    examId: exam2.id,
    examTitle: exam2.title,
    studentId: "demo_stu_1",
    studentCode: "SE-1001",
    studentName: "Amina Al-Mansoor",
    studentEmail: "amina.m@school.demo",
    classId: cls1.id,
    className: cls1.name,
    status: "submitted",
    answers: { demo_e2_q1: 1, demo_e2_q2: 2 },
    answersByOptionId: { demo_e2_q1: "demo_e2_q1_opt_1", demo_e2_q2: "demo_e2_q2_opt_2" },
    writtenAnswers: {},
    writtenGrades: {},
    score: 100,
    mcqScore: 10,
    mcqMaxMarks: 10,
    mcqPercentage: 100,
    writtenMarksAwarded: 0,
    writtenMaxMarks: 0,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalScore: 10,
    finalPercentage: 100,
    finalPassed: true,
    strikeCount: 0,
    startedAt: new Date(now - 12 * day).toISOString(),
    submittedAt: new Date(now - 12 * day + 18 * 60_000).toISOString(),
    securityEvents: [],
    isDemo: true,
  };

  const att4: PortalAttempt = {
    id: "demo_att_4",
    examId: exam2.id,
    examTitle: exam2.title,
    studentId: "demo_stu_4",
    studentCode: "SE-1101",
    studentName: "Lucas Lindqvist",
    studentEmail: "lucas.l@school.demo",
    classId: cls2.id,
    className: cls2.name,
    status: "submitted",
    answers: { demo_e2_q1: 0, demo_e2_q2: 2 },
    answersByOptionId: { demo_e2_q1: "demo_e2_q1_opt_0", demo_e2_q2: "demo_e2_q2_opt_2" },
    writtenAnswers: {},
    writtenGrades: {},
    score: 50,
    mcqScore: 5,
    mcqMaxMarks: 10,
    mcqPercentage: 50,
    writtenMarksAwarded: 0,
    writtenMaxMarks: 0,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalScore: 5,
    finalPercentage: 50,
    finalPassed: true,
    strikeCount: 0,
    startedAt: new Date(now - 11 * day).toISOString(),
    submittedAt: new Date(now - 11 * day + 22 * 60_000).toISOString(),
    securityEvents: [],
    isDemo: true,
  };

  const demoViolations: ViolationDoc[] = [
    {
      id: "demo_vio_1",
      attemptId: att2.id,
      examId: exam1.id,
      studentId: att2.studentId,
      studentName: att2.studentName,
      type: "gaze_away",
      severity: "medium",
      description: "Head turned away from screen for 4.2 seconds during question 3.",
      snapshotUrl: null,
      timestamp: new Date(now - 3 * day + 29 * 60_000).toISOString(),
    },
  ];

  store.classes = [...store.classes.filter((c) => !c.isDemo), cls1, cls2];
  store.students = [...store.students.filter((s) => !s.isDemo), ...students];
  store.demoExams = [exam1, exam2];
  store.demoAttempts = [att1, att2, att3, att4];
  store.demoViolations = demoViolations;
  store.writtenGradesByAttempt = {
    ...store.writtenGradesByAttempt,
    [att1.id]: att1Grades,
  };
  store.attemptFinalizations = {
    ...store.attemptFinalizations,
    [att1.id]: {
      gradingStatus: "finalized",
      resultReleaseStatus: "released",
      finalScore: 9.5,
      finalPercentage: 95,
      finalPassed: true,
      finalizedBy: teacherUid,
      finalizedByName: teacherName,
      finalizedAt: new Date(now - 2 * day).toISOString(),
      mcqScore: 4,
      mcqMaxMarks: 4,
      mcqPercentage: 100,
      writtenMarksAwarded: 5.5,
      writtenMaxMarks: 6,
    },
  };
  store.notifications = [
    {
      id: "demo_notif_1",
      title: "Written Response Awaiting Grading",
      message: "Daniel Okafor submitted Physics Midterm Assessment (1 written question pending).",
      type: "pending_grading",
      href: `/teacher/exams/${exam1.id}/attempts/${att2.id}`,
      createdAt: new Date(now - 3 * day + 51 * 60_000).toISOString(),
      read: false,
      isDemo: true,
    },
    ...store.notifications.filter((n) => !n.isDemo),
  ];
  store.demoLoaded = true;
  writeLocalDevStore(store);
}

export function clearLocalDevDemoData(): void {
  const store = readLocalDevStore();
  store.classes = store.classes.filter((c) => !c.isDemo);
  store.students = store.students.filter((s) => !s.isDemo);
  store.demoExams = [];
  store.demoAttempts = [];
  store.demoViolations = [];
  store.notifications = store.notifications.filter((n) => !n.isDemo);
  for (const key of Object.keys(store.writtenGradesByAttempt)) {
    if (key.startsWith("demo_")) {
      delete store.writtenGradesByAttempt[key];
    }
  }
  for (const key of Object.keys(store.attemptFinalizations)) {
    if (key.startsWith("demo_")) {
      delete store.attemptFinalizations[key];
    }
  }
  store.demoLoaded = false;
  writeLocalDevStore(store);
}
