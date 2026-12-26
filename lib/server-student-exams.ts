import {
  normalizeExamRetakePolicy,
  sanitizeExamForStudentActiveAttempt,
} from "@/lib/academic-analytics";
import { evaluateAttempt, normalizeQuestionToPortal } from "@/lib/exam-grading";
import { isStudentAssignedToExam } from "@/lib/exam-availability";
import { evaluateExamScheduleWindow } from "@/lib/exam-scheduling";
import { buildAntiPatternSessionLayout, enforceTwoPhaseOnSavedOrder } from "@/lib/mcq-randomizer";
import { fetchServerProfile } from "@/lib/server-auth";
import type { AttemptStatus, ExamAttempt, ExamDoc, ExamQuestion } from "@/types/exam";
import { isAttemptTerminated } from "@/types/exam";

import { cleanEnvString, normalizeSupabaseUrl } from "@/lib/env-sanitize";
import {
  buildEdgeCacheJsonResponse,
  buildExamContentCacheRequest,
  getCloudflareEdgeCache,
} from "@/lib/utils/edge-cache";
import { classifyExamComposition, shouldAutoHealMcqAttempt } from "@/lib/utils/exam-grading";
import { resilientFetch } from "@/lib/utils/resilient-fetch";
import {
  clampResumedQuestionIndex,
  evaluateRetakeEligibility,
  isAttemptTerminatedForRetake,
  resolveExamRetakePolicy,
  resolveResumedRemainingSeconds,
  type RetakeEligibilityResult,
} from "@/lib/utils/retake-policy";

const SAFE_ID_RE = /^[a-zA-Z0-9_.-]{1,128}$/;

export function isValidRecordId(id: unknown): id is string {
  return typeof id === "string" && SAFE_ID_RE.test(id.trim());
}

function getSupabaseServerConfig(): { url: string; key: string } | null {
  const url = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const key =
    cleanEnvString(process.env.SUPABASE_SERVICE_ROLE_KEY) ||
    cleanEnvString(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  if (!url || !key) return null;
  return { url, key };
}

export function isSupabaseServerConfigured(): boolean {
  return getSupabaseServerConfig() !== null;
}

async function supabaseRest(
  pathAndQuery: string,
  init?: RequestInit
): Promise<Response> {
  const cfg = getSupabaseServerConfig();
  if (!cfg) {
    throw new Error("Supabase server environment is not configured.");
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
    timeoutMs: isRead ? 8_500 : 15_000,
    retries: isRead ? 1 : 0,
    retryDelaysMs: [300],
  });
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

interface RawExamRow {
  id: string;
  title: string;
  description: string | null;
  duration_minutes: number | null;
  questions: unknown;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
  target_class_ids?: unknown;
  completion_retakes_allowed?: number | null;
  termination_retakes_allowed?: number | null;
  resume_from_terminated_question?: boolean | null;
}

interface RawAttemptRow {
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
  retake_reason?: string | null;
  last_question_index?: number | null;
  remaining_seconds?: number | null;
  resumed_from_attempt_id?: string | null;
  // Compact scalar JSON projections from answers->_meta (ZERO heavy answers JSONB on list queries)
  meta_attempt_number?: string | number | null;
  meta_retake_reason?: string | null;
  meta_last_question_index?: string | number | null;
  meta_remaining_seconds?: string | number | null;
  meta_resumed_from_attempt_id?: string | null;
}

function isMissingColumnPostgrestError(status: number, bodyText: string): boolean {
  if (status !== 400) return false;
  return (
    bodyText.includes("42703") ||
    bodyText.includes("PGRST204") ||
    bodyText.includes("does not exist") ||
    bodyText.includes("schema cache")
  );
}

function parseOptionalInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.floor(value);
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.floor(parsed);
  }
  return null;
}

function unpackExamRow(row: RawExamRow): ExamDoc {
  const rawList = Array.isArray(row.questions)
    ? row.questions
    : isPlainObject(row.questions) && Array.isArray(row.questions.questions)
      ? row.questions.questions
      : [];

  let meta: Record<string, unknown> = {};
  if (isPlainObject(row.questions) && isPlainObject(row.questions._examMeta)) {
    meta = row.questions._examMeta;
  } else if (rawList.length > 0 && isPlainObject(rawList[0]) && isPlainObject(rawList[0]._examMeta)) {
    meta = rawList[0]._examMeta;
  }

  const questions: ExamQuestion[] = rawList
    .filter(isPlainObject)
    .map((q, idx) => {
      const cleaned: Record<string, unknown> = { ...q };
      delete cleaned._examMeta;
      return {
        ...cleaned,
        id: typeof cleaned.id === "string" && cleaned.id ? cleaned.id : `q_${idx + 1}`,
        text: typeof cleaned.text === "string" ? cleaned.text : "",
        options: Array.isArray(cleaned.options) ? cleaned.options.map(String) : [],
        correctOptionIndex:
          typeof cleaned.correctOptionIndex === "number" ? cleaned.correctOptionIndex : -1,
      } as ExamQuestion;
    });

  const resolvedRetake = resolveExamRetakePolicy({
    completionRetakesAllowed:
      typeof row.completion_retakes_allowed === "number"
        ? row.completion_retakes_allowed
        : typeof meta.completionRetakesAllowed === "number"
          ? meta.completionRetakesAllowed
          : undefined,
    terminationRetakesAllowed:
      typeof row.termination_retakes_allowed === "number"
        ? row.termination_retakes_allowed
        : typeof meta.terminationRetakesAllowed === "number"
          ? meta.terminationRetakesAllowed
          : undefined,
    resumeFromTerminatedQuestion:
      typeof row.resume_from_terminated_question === "boolean"
        ? row.resume_from_terminated_question
        : typeof meta.resumeFromTerminatedQuestion === "boolean"
          ? meta.resumeFromTerminatedQuestion
          : undefined,
    allowRetakes:
      typeof meta.allowRetakes === "boolean"
        ? meta.allowRetakes
        : typeof meta.allowRetake === "boolean"
          ? meta.allowRetake
          : undefined,
    allowRetake: typeof meta.allowRetake === "boolean" ? meta.allowRetake : undefined,
    maxAttempts:
      meta.maxAttempts === null
        ? null
        : typeof meta.maxAttempts === "number"
          ? meta.maxAttempts
          : undefined,
  });

  const policy = normalizeExamRetakePolicy({
    allowRetakes: resolvedRetake.allowRetakes,
    allowRetake: resolvedRetake.allowRetakes,
    maxAttempts: resolvedRetake.maxAttempts,
    completionRetakesAllowed: resolvedRetake.completionRetakesAllowed,
    terminationRetakesAllowed: resolvedRetake.terminationRetakesAllowed,
    resumeFromTerminatedQuestion: resolvedRetake.resumeFromTerminatedQuestion,
  });

  return {
    id: row.id,
    title: row.title || "Untitled Exam",
    description: row.description ?? "",
    subject: typeof meta.subject === "string" ? meta.subject : "",
    syllabus: typeof meta.syllabus === "string" ? meta.syllabus : "",
    assignedClassIds: Array.isArray(meta.assignedClassIds)
      ? meta.assignedClassIds.map(String)
      : [],
    targetClassIds: Array.isArray(row.target_class_ids)
      ? row.target_class_ids.map(String)
      : Array.isArray(meta.targetClassIds)
        ? meta.targetClassIds.map(String)
        : Array.isArray(meta.assignedClassIds)
          ? meta.assignedClassIds.map(String)
          : [],
    assignedStudentIds: Array.isArray(meta.assignedStudentIds)
      ? meta.assignedStudentIds.map(String)
      : [],
    totalMarks: typeof meta.totalMarks === "number" ? meta.totalMarks : undefined,
    resultReleasePolicy:
      meta.resultReleasePolicy === "auto_when_complete"
        ? "auto_when_complete"
        : "mcq_immediate_final_manual",
    allowRetake: policy.allowRetakes,
    allowRetakes: policy.allowRetakes,
    maxAttempts: policy.maxAttempts,
    completionRetakesAllowed: resolvedRetake.completionRetakesAllowed,
    terminationRetakesAllowed: resolvedRetake.terminationRetakesAllowed,
    resumeFromTerminatedQuestion: resolvedRetake.resumeFromTerminatedQuestion,
    answerReviewPolicy: "scores_only",
    passingScoreVisible:
      typeof meta.passingScoreVisible === "boolean" ? meta.passingScoreVisible : true,
    instructions: Array.isArray(meta.instructions)
      ? meta.instructions.map(String)
      : undefined,
    securitySettings: isPlainObject(meta.securitySettings)
      ? (meta.securitySettings as unknown as ExamDoc["securitySettings"])
      : undefined,
    publishedAt: typeof meta.publishedAt === "string" ? meta.publishedAt : null,
    completedAt: typeof meta.completedAt === "string" ? meta.completedAt : null,
    scheduledAt: typeof meta.scheduledAt === "string" ? meta.scheduledAt : null,
    scheduledEndAt: typeof meta.scheduledEndAt === "string" ? meta.scheduledEndAt : null,
    ownerTeacherId:
      typeof meta.ownerTeacherId === "string" && meta.ownerTeacherId.trim()
        ? meta.ownerTeacherId.trim()
        : (row.created_by ?? ""),
    ownerTeacherName:
      typeof meta.ownerTeacherName === "string" && meta.ownerTeacherName.trim()
        ? meta.ownerTeacherName.trim()
        : typeof meta.createdByName === "string"
          ? meta.createdByName
          : null,
    createdByAdminId:
      typeof meta.createdByAdminId === "string" ? meta.createdByAdminId : null,
    publishedByAdminId:
      typeof meta.publishedByAdminId === "string" ? meta.publishedByAdminId : null,
    publishedOnBehalfOfTeacher: Boolean(meta.publishedOnBehalfOfTeacher),
    sourcePdfMeta: isPlainObject(meta.sourcePdfMeta)
      ? (meta.sourcePdfMeta as unknown as ExamDoc["sourcePdfMeta"])
      : null,
    createdBy: row.created_by ?? "",
    createdByName: typeof meta.createdByName === "string" ? meta.createdByName : null,
    durationMinutes:
      typeof row.duration_minutes === "number" && row.duration_minutes > 0
        ? row.duration_minutes
        : 30,
    passingScorePercent:
      typeof meta.passingScorePercent === "number" ? meta.passingScorePercent : 50,
    maxStrikes: typeof meta.maxStrikes === "number" ? meta.maxStrikes : 3,
    gracePeriodSec: typeof meta.gracePeriodSec === "number" ? meta.gracePeriodSec : 12,
    status: (typeof meta.status === "string" ? meta.status : "published") as ExamDoc["status"],
    shuffleQuestions:
      typeof meta.shuffleQuestions === "boolean" ? meta.shuffleQuestions : true,
    shuffleOptions:
      typeof meta.shuffleOptions === "boolean" ? meta.shuffleOptions : true,
    questions,
    ...classifyExamComposition(questions),
    createdAt: row.created_at ?? Date.now(),
    updatedAt: row.updated_at ?? row.created_at ?? Date.now(),
  };
}

function unpackAttemptRow(row: RawAttemptRow): {
  attempt: ExamAttempt;
  meta: Record<string, unknown>;
} {
  const answers: Record<string, number> = {};
  let meta: Record<string, unknown> = {};
  if (isPlainObject(row.answers)) {
    for (const [k, v] of Object.entries(row.answers)) {
      if (k === "_meta" && isPlainObject(v)) {
        meta = v;
      } else if (typeof v === "number" && Number.isFinite(v)) {
        answers[k] = v;
      }
    }
  }

  const resolvedAttemptNumber =
    typeof meta.attemptNumber === "number" && meta.attemptNumber > 0
      ? Math.floor(meta.attemptNumber)
      : (() => {
          const projected = parseOptionalInt(row.meta_attempt_number);
          return projected && projected > 0 ? projected : 1;
        })();

  const rawRetakeReason =
    typeof row.retake_reason === "string" && row.retake_reason
      ? row.retake_reason
      : typeof meta.retakeReason === "string" && meta.retakeReason
        ? meta.retakeReason
        : typeof row.meta_retake_reason === "string" && row.meta_retake_reason
          ? row.meta_retake_reason
          : null;
  const resolvedRetakeReason: ExamAttempt["retakeReason"] =
    rawRetakeReason === "termination" || rawRetakeReason === "completion"
      ? rawRetakeReason
      : null;

  const resolvedLastQuestionIndex =
    parseOptionalInt(row.last_question_index) ??
    parseOptionalInt(meta.lastQuestionIndex) ??
    parseOptionalInt(row.meta_last_question_index) ??
    parseOptionalInt(meta.currentQuestionIndex);

  const resolvedRemainingSeconds =
    parseOptionalInt(row.remaining_seconds) ??
    parseOptionalInt(meta.remainingSeconds) ??
    parseOptionalInt(row.meta_remaining_seconds);

  const resolvedResumedFromAttemptId =
    typeof row.resumed_from_attempt_id === "string" && row.resumed_from_attempt_id
      ? row.resumed_from_attempt_id
      : typeof meta.resumedFromAttemptId === "string" && meta.resumedFromAttemptId
        ? meta.resumedFromAttemptId
        : typeof row.meta_resumed_from_attempt_id === "string" && row.meta_resumed_from_attempt_id
          ? row.meta_resumed_from_attempt_id
          : null;

  const attempt: ExamAttempt = {
    id: row.id,
    examId: row.exam_id,
    examTitle: typeof meta.examTitle === "string" ? meta.examTitle : undefined,
    attemptNumber: resolvedAttemptNumber,
    studentId: row.student_uid,
    studentName: row.student_name ?? "Student",
    studentEmail: row.student_email ?? "",
    studentPhotoUrl:
      typeof meta.studentPhotoUrl === "string" ? meta.studentPhotoUrl : null,
    status: (row.status || "in_progress") as AttemptStatus,
    answers,
    answersLoaded: row.answers !== undefined,
    answersByOptionId: isPlainObject(meta.answersByOptionId)
      ? (meta.answersByOptionId as Record<string, string>)
      : undefined,
    writtenAnswers: isPlainObject(meta.writtenAnswers)
      ? (meta.writtenAnswers as Record<string, string>)
      : undefined,
    writtenGrades: isPlainObject(meta.writtenGrades)
      ? (meta.writtenGrades as ExamAttempt["writtenGrades"])
      : undefined,
    mcqScore: typeof meta.mcqScore === "number" ? meta.mcqScore : undefined,
    mcqMaxMarks: typeof meta.mcqMaxMarks === "number" ? meta.mcqMaxMarks : undefined,
    mcqPercentage: typeof meta.mcqPercentage === "number" ? meta.mcqPercentage : undefined,
    mcqCorrectCount:
      typeof meta.mcqCorrectCount === "number" ? meta.mcqCorrectCount : undefined,
    mcqIncorrectCount:
      typeof meta.mcqIncorrectCount === "number" ? meta.mcqIncorrectCount : undefined,
    unansweredMcqCount:
      typeof meta.unansweredMcqCount === "number" ? meta.unansweredMcqCount : undefined,
    writtenMarksAwarded:
      typeof meta.writtenMarksAwarded === "number" ? meta.writtenMarksAwarded : undefined,
    writtenMaxMarks:
      typeof meta.writtenMaxMarks === "number" ? meta.writtenMaxMarks : undefined,
    gradingStatus: meta.gradingStatus as ExamAttempt["gradingStatus"],
    resultReleaseStatus: meta.resultReleaseStatus as ExamAttempt["resultReleaseStatus"],
    finalScore:
      typeof meta.finalScore === "number" || meta.finalScore === null
        ? (meta.finalScore as number | null)
        : undefined,
    finalPercentage:
      typeof meta.finalPercentage === "number" || meta.finalPercentage === null
        ? (meta.finalPercentage as number | null)
        : undefined,
    finalPassed:
      typeof meta.finalPassed === "boolean" || meta.finalPassed === null
        ? (meta.finalPassed as boolean | null)
        : undefined,
    score:
      typeof row.score === "number"
        ? row.score
        : typeof row.score === "string" && row.score.trim()
          ? Number(row.score) || 0
          : 0,
    correctCount: typeof meta.correctCount === "number" ? meta.correctCount : 0,
    totalQuestions: typeof meta.totalQuestions === "number" ? meta.totalQuestions : 0,
    passed: typeof meta.passed === "boolean" ? meta.passed : false,
    strikeCount: typeof row.strikes === "number" ? row.strikes : 0,
    strikes: typeof row.strikes === "number" ? row.strikes : 0,
    faceStrikes: typeof meta.faceStrikes === "number" ? meta.faceStrikes : 0,
    audioStrikes: typeof meta.audioStrikes === "number" ? meta.audioStrikes : 0,
    deviceStrikes: typeof meta.deviceStrikes === "number" ? meta.deviceStrikes : 0,
    locationStrikes: typeof meta.locationStrikes === "number" ? meta.locationStrikes : 0,
    identityStrikes: typeof row.identity_strikes === "number" ? row.identity_strikes : 0,
    baselineLocation: isPlainObject(meta.baselineLocation)
      ? (meta.baselineLocation as unknown as ExamAttempt["baselineLocation"])
      : null,
    currentQuestionIndex:
      typeof meta.currentQuestionIndex === "number" ? meta.currentQuestionIndex : 0,
    markedForReview: Array.isArray(meta.markedForReview)
      ? meta.markedForReview.map(String)
      : [],
    questionOrder: Array.isArray(meta.questionOrder)
      ? meta.questionOrder.map(String)
      : undefined,
    optionOrders: isPlainObject(meta.optionOrders)
      ? (meta.optionOrders as Record<string, number[]>)
      : undefined,
    optionOrderByQuestionId: isPlainObject(meta.optionOrderByQuestionId)
      ? (meta.optionOrderByQuestionId as Record<string, string[]>)
      : undefined,
    proctoringStatus: (meta.proctoringStatus as ExamAttempt["proctoringStatus"]) ?? "safe",
    violationLog: Array.isArray(meta.violationLog)
      ? (meta.violationLog as ExamAttempt["violationLog"])
      : [],
    terminationReason: row.termination_reason,
    terminatedReason: row.termination_reason ?? undefined,
    retakeReason: resolvedRetakeReason,
    lastQuestionIndex: resolvedLastQuestionIndex,
    remainingSeconds: resolvedRemainingSeconds,
    resumedFromAttemptId: resolvedResumedFromAttemptId,
    resumedFromQuestionNumber:
      typeof meta.resumedFromQuestionNumber === "number"
        ? meta.resumedFromQuestionNumber
        : resolvedResumedFromAttemptId && typeof resolvedLastQuestionIndex === "number"
          ? resolvedLastQuestionIndex + 1
          : null,
    startedAt: row.started_at ?? Date.now(),
    submittedAt: row.submitted_at,
  };

  return { attempt, meta };
}

export async function fetchAuthoritativeExamById(
  examId: string,
  options?: { skipEdgeCache?: boolean }
): Promise<ExamDoc | null> {
  if (!isValidRecordId(examId)) return null;

  const edgeCache = !options?.skipEdgeCache ? getCloudflareEdgeCache() : null;
  const cacheReq = edgeCache ? buildExamContentCacheRequest(examId, "staff") : null;

  if (edgeCache && cacheReq) {
    try {
      const hit = await edgeCache.match(cacheReq);
      if (hit) {
        const parsed = (await hit.json()) as ExamDoc | { exam?: ExamDoc };
        const cachedExam =
          parsed && typeof parsed === "object" && "exam" in parsed && parsed.exam
            ? parsed.exam
            : (parsed as ExamDoc);
        if (cachedExam && cachedExam.id === examId) {
          return cachedExam;
        }
      }
    } catch {
      // Safe no-op in local Node/dev or cache errors
    }
  }

  const res = await supabaseRest(
    `exams?id=eq.${encodeURIComponent(examId)}&select=id,title,description,duration_minutes,questions,created_by,created_at,updated_at,target_class_ids&limit=1`
  );
  if (!res.ok) {
    throw new Error(`Database returned status ${res.status} while loading exam.`);
  }
  const rows = (await res.json()) as RawExamRow[];
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const exam = unpackExamRow(rows[0]);

  if (edgeCache && cacheReq) {
    try {
      await edgeCache.put(cacheReq, buildEdgeCacheJsonResponse(exam, 120));
    } catch {
      // Non-blocking edge cache store
    }
  }

  return exam;
}

export async function fetchSanitizedExamForStudent(
  examId: string,
  studentUid?: string
): Promise<ExamDoc | null> {
  const exam = await fetchAuthoritativeExamById(examId);
  if (!exam) return null;
  if (
    exam.status !== "published" &&
    exam.status !== "scheduled" &&
    exam.status !== "in_progress" &&
    exam.status !== "completed"
  ) {
    return null;
  }

  if (studentUid) {
    const studentProfile = await fetchServerProfile(studentUid).catch(() => null);
    if (studentProfile) {
      if (
        studentProfile.approvalStatus === "suspended" ||
        studentProfile.approvalStatus === "rejected"
      ) {
        throw Object.assign(
          new Error("Your account access has been suspended or disabled by an administrator."),
          { status: 403 }
        );
      }
      if (
        studentProfile.role === "student" &&
        !isStudentAssignedToExam(exam, {
          uid: studentProfile.uid,
          classId: studentProfile.classId,
        })
      ) {
        throw Object.assign(new Error("You are not assigned to this examination."), {
          status: 403,
        });
      }
    }
  }

  return sanitizeExamForStudentActiveAttempt(exam);
}

export async function startOrResumeStudentAttemptServer(params: {
  examId: string;
  studentUid: string;
  studentName?: string;
  studentEmail?: string;
  studentPhotoUrl?: string | null;
  baselineLocation?: ExamAttempt["baselineLocation"];
}): Promise<{
  attempt: ExamAttempt;
  isResumed: boolean;
  attemptNumber: number;
  resumedFromTerminated?: boolean;
  resumedFromQuestionNumber?: number | null;
  retakeEligibility?: RetakeEligibilityResult;
}> {
  const exam = await fetchAuthoritativeExamById(params.examId);
  if (!exam) {
    throw Object.assign(new Error("Examination not found."), { status: 404 });
  }

  const studentProfile = await fetchServerProfile(params.studentUid).catch(() => null);
  if (studentProfile) {
    if (
      studentProfile.approvalStatus === "suspended" ||
      studentProfile.approvalStatus === "rejected"
    ) {
      throw Object.assign(
        new Error("Your account access has been suspended or disabled by an administrator."),
        { status: 403 }
      );
    }
    if (studentProfile.role !== "student") {
      throw Object.assign(new Error("Only student accounts may start exam attempts."), {
        status: 403,
      });
    }
    if (
      !isStudentAssignedToExam(exam, {
        uid: studentProfile.uid,
        classId: studentProfile.classId,
      })
    ) {
      throw Object.assign(new Error("You are not assigned to this examination."), {
        status: 403,
      });
    }
  }

  const scheduleEval = evaluateExamScheduleWindow(exam, Date.now());
  if (
    exam.status !== "published" &&
    exam.status !== "scheduled" &&
    exam.status !== "in_progress"
  ) {
    throw Object.assign(new Error("This examination is not currently open."), {
      status: 403,
    });
  }

  // EGRESS LOCK: Fetch ONLY lightweight scalar history columns (ZERO heavy answers JSONB on list!)
  const ATTEMPT_HISTORY_LIGHTWEIGHT_COLUMNS = [
    "id,exam_id,student_uid,student_name,student_email,status,strikes,identity_strikes,score,termination_reason,teacher_command,started_at,submitted_at,updated_at",
    "meta_attempt_number:answers->_meta->>attemptNumber",
    "meta_retake_reason:answers->_meta->>retakeReason",
    "meta_last_question_index:answers->_meta->>lastQuestionIndex",
    "meta_remaining_seconds:answers->_meta->>remainingSeconds",
    "meta_resumed_from_attempt_id:answers->_meta->>resumedFromAttemptId",
  ].join(",");
  const ATTEMPT_HISTORY_CORE_COLUMNS =
    "id,exam_id,student_uid,student_name,student_email,status,strikes,identity_strikes,score,termination_reason,teacher_command,started_at,submitted_at,updated_at";
  const SINGLE_ATTEMPT_FULL_COLUMNS =
    "id,exam_id,student_uid,student_name,student_email,status,strikes,identity_strikes,answers,score,termination_reason,teacher_command,started_at,submitted_at,updated_at";

  let attemptsRes = await supabaseRest(
    `attempts?student_uid=eq.${encodeURIComponent(params.studentUid)}&exam_id=eq.${encodeURIComponent(params.examId)}&select=${ATTEMPT_HISTORY_LIGHTWEIGHT_COLUMNS}&order=started_at.desc`
  );
  if (!attemptsRes.ok && attemptsRes.status === 400) {
    attemptsRes = await supabaseRest(
      `attempts?student_uid=eq.${encodeURIComponent(params.studentUid)}&exam_id=eq.${encodeURIComponent(params.examId)}&select=${ATTEMPT_HISTORY_CORE_COLUMNS}&order=started_at.desc`
    );
  }
  if (!attemptsRes.ok) {
    throw new Error(`Unable to verify attempt history (status ${attemptsRes.status}).`);
  }
  const rows = (await attemptsRes.json()) as RawAttemptRow[];
  const existing = (Array.isArray(rows) ? rows : []).map((r) => unpackAttemptRow(r).attempt);

  const inProgressLight = existing.find((a) => a.status === "in_progress");
  const finishedAttempts = existing.filter((a) => a.status !== "in_progress");
  const completedCount = finishedAttempts.length;

  const fetchSingleAttemptWithAnswers = async (attemptIdToLoad: string): Promise<ExamAttempt | null> => {
    const singleRes = await supabaseRest(
      `attempts?id=eq.${encodeURIComponent(attemptIdToLoad)}&student_uid=eq.${encodeURIComponent(params.studentUid)}&exam_id=eq.${encodeURIComponent(params.examId)}&select=${SINGLE_ATTEMPT_FULL_COLUMNS}&limit=1`
    );
    if (!singleRes.ok) return null;
    const singleRows = (await singleRes.json()) as RawAttemptRow[];
    if (!Array.isArray(singleRows) || !singleRows[0]) return null;
    return unpackAttemptRow(singleRows[0]).attempt;
  };

  // If an active attempt exists AFTER the exam expiry timestamp, fetch its answers and auto-submit immediately
  if (inProgressLight && scheduleEval.isExpired) {
    const fullInProgress = (await fetchSingleAttemptWithAnswers(inProgressLight.id)) ?? inProgressLight;
    await gradeAndSubmitStudentAttemptServer({
      attemptId: fullInProgress.id,
      examId: exam.id,
      studentUid: params.studentUid,
      answers: fullInProgress.answers ?? {},
      answersByOptionId: fullInProgress.answersByOptionId,
      writtenAnswers: fullInProgress.writtenAnswers,
      status: "auto_submitted",
      terminatedReason:
        "Exam expiry window reached — automatically submitted with saved answers.",
      lastQuestionIndex: fullInProgress.currentQuestionIndex ?? 0,
      remainingSeconds: 0,
    });
    throw Object.assign(
      new Error(
        "This examination window has expired. Your in-progress answers have been automatically submitted."
      ),
      { status: 403 }
    );
  }

  if (!scheduleEval.isOpen) {
    const message = scheduleEval.isScheduledFuture
      ? "This examination is scheduled for a future time and has not opened yet."
      : "This examination window has expired and is closed to new attempts.";
    throw Object.assign(new Error(message), { status: 403 });
  }

  // Always resume an existing active attempt while window is open without consuming a new attempt
  if (inProgressLight) {
    const inProgress = (await fetchSingleAttemptWithAnswers(inProgressLight.id)) ?? inProgressLight;
    const enforcedOrder = enforceTwoPhaseOnSavedOrder(exam.questions, inProgress.questionOrder);
    const attemptNumber =
      typeof inProgress.attemptNumber === "number" && inProgress.attemptNumber > 0
        ? inProgress.attemptNumber
        : completedCount + 1;
    return {
      attempt: {
        ...inProgress,
        attemptNumber,
        questionOrder: enforcedOrder,
      },
      isResumed: true,
      attemptNumber,
      resumedFromTerminated: Boolean(inProgress.resumedFromAttemptId),
      resumedFromQuestionNumber: inProgress.resumedFromQuestionNumber ?? null,
    };
  }

  // Authoritative server-side shared-budget dual retake enforcement
  const retakePolicy = resolveExamRetakePolicy(exam);
  const eligibility = evaluateRetakeEligibility(finishedAttempts, retakePolicy);

  if (!eligibility.isFirstAttempt && !eligibility.canRetake) {
    const err = new Error(
      eligibility.blockedReason || "No retakes remaining for this examination."
    ) as Error & { status?: number };
    err.status = 403;
    throw err;
  }

  const attemptNumber = completedCount + 1;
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
  let resumedFromTerminated = false;

  // Server-verified hydration when resuming from a terminated attempt
  if (eligibility.shouldResumeFromTerminated && eligibility.resumeSourceAttemptId) {
    const sourceAttempt = await fetchSingleAttemptWithAnswers(eligibility.resumeSourceAttemptId);
    if (
      sourceAttempt &&
      sourceAttempt.studentId === params.studentUid &&
      sourceAttempt.examId === exam.id &&
      isAttemptTerminatedForRetake(sourceAttempt)
    ) {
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
      resumedFromTerminated = true;
    }
  }

  const attemptId = `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const nowIso = new Date().toISOString();
  const safePhoto =
    typeof params.studentPhotoUrl === "string" && params.studentPhotoUrl.length <= 200_000
      ? params.studentPhotoUrl
      : null;

  const retakeReason = eligibility.isFirstAttempt ? null : eligibility.retakeType;
  const resumedFromQuestionNumber = resumedFromTerminated ? initialQuestionIndex + 1 : null;

  const meta: Record<string, unknown> = {
    examTitle: exam.title,
    attemptNumber,
    studentPhotoUrl: safePhoto,
    correctCount: 0,
    totalQuestions: exam.questions.length,
    passed: false,
    faceStrikes: 0,
    audioStrikes: 0,
    deviceStrikes: 0,
    locationStrikes: 0,
    baselineLocation: params.baselineLocation ?? null,
    currentQuestionIndex: initialQuestionIndex,
    lastQuestionIndex: initialQuestionIndex,
    remainingSeconds: initialRemainingSeconds,
    retakeReason,
    resumedFromAttemptId,
    resumedFromQuestionNumber,
    markedForReview: initialMarkedForReview,
    questionOrder: layout.questionOrder,
    optionOrders: layout.optionOrders,
    optionOrderByQuestionId: layout.optionOrderByQuestionId,
    ...(initialAnswersByOptionId ? { answersByOptionId: initialAnswersByOptionId } : {}),
    ...(initialWrittenAnswers ? { writtenAnswers: initialWrittenAnswers } : {}),
    proctoringStatus: "safe",
    liveFrameDataUrl: null,
    liveFrameUpdatedAt: null,
    violationLog: [],
  };

  const packedAnswers: Record<string, unknown> = { _meta: meta };
  for (const [k, v] of Object.entries(initialAnswers)) {
    if (k !== "_meta" && typeof v === "number" && Number.isFinite(v)) {
      packedAnswers[k] = v;
    }
  }

  const baseInsertRow = {
    id: attemptId,
    exam_id: exam.id,
    student_uid: params.studentUid,
    student_name: (params.studentName || "Student").slice(0, 120),
    student_email: (params.studentEmail || "").slice(0, 180),
    status: "in_progress",
    strikes: 0,
    identity_strikes: 0,
    answers: packedAnswers,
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

  let insertRes = await supabaseRest("attempts", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(fullInsertRow),
  });
  if (!insertRes.ok) {
    const errText = await insertRes.clone().text().catch(() => "");
    if (isMissingColumnPostgrestError(insertRes.status, errText)) {
      insertRes = await supabaseRest("attempts", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(baseInsertRow),
      });
    }
  }
  if (!insertRes.ok) {
    throw new Error(`Unable to create attempt (status ${insertRes.status}).`);
  }

  return {
    attempt: unpackAttemptRow(fullInsertRow as unknown as RawAttemptRow).attempt,
    isResumed: false,
    attemptNumber,
    resumedFromTerminated,
    resumedFromQuestionNumber,
    retakeEligibility: eligibility,
  };
}

export async function gradeAndSubmitStudentAttemptServer(params: {
  attemptId: string;
  examId: string;
  studentUid: string;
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
  violationLog?: ExamAttempt["violationLog"];
  lastQuestionIndex?: number | null;
  remainingSeconds?: number | null;
}) {
  const attemptRes = await supabaseRest(
    `attempts?id=eq.${encodeURIComponent(params.attemptId)}&select=id,exam_id,student_uid,student_name,student_email,status,strikes,identity_strikes,answers,score,termination_reason,teacher_command,started_at,submitted_at,updated_at&limit=1`
  );
  if (!attemptRes.ok) {
    throw new Error(`Unable to load attempt for grading (status ${attemptRes.status}).`);
  }
  const attemptRows = (await attemptRes.json()) as RawAttemptRow[];
  if (!Array.isArray(attemptRows) || attemptRows.length === 0) {
    const err = new Error("Attempt not found.") as Error & { status?: number };
    err.status = 404;
    throw err;
  }
  const row = attemptRows[0];
  if (row.student_uid !== params.studentUid) {
    const err = new Error("Forbidden: attempt belongs to another student.") as Error & {
      status?: number;
    };
    err.status = 403;
    throw err;
  }
  if (row.exam_id !== params.examId) {
    const err = new Error("Exam ID does not match this attempt.") as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  const exam = await fetchAuthoritativeExamById(params.examId);
  if (!exam) {
    throw new Error("Authoritative exam record not found.");
  }

  // Idempotent protection: if already submitted/auto_submitted/terminated, return existing result safely
  // AND auto-heal if this completed attempt belongs to an MCQ-only exam that got stuck outside finalized.
  if (row.status && row.status !== "in_progress") {
    const { attempt: existingAttempt, meta: existingMeta } = unpackAttemptRow(row);
    const composition = classifyExamComposition(exam.questions);
    const mcqCount = composition.mcqCount;
    const writtenCount = composition.writtenCount;

    if (shouldAutoHealMcqAttempt(existingAttempt, exam)) {
      const portalQuestions = exam.questions.map((q, idx) =>
        normalizeQuestionToPortal(q, idx)
      );
      const healedSummary = evaluateAttempt({
        questions: portalQuestions,
        answersByOptionId: existingAttempt.answersByOptionId,
        answersByIndex: existingAttempt.answers,
        writtenAnswers: existingAttempt.writtenAnswers,
        writtenGrades: {},
        passingScorePercent: exam.passingScorePercent ?? 50,
        isExplicitlyFinalized: true,
        releasePolicy: "auto_when_complete",
      });
      const nowIso = new Date().toISOString();
      const healedMeta: Record<string, unknown> = {
        ...existingMeta,
        correctCount: healedSummary.mcqCorrectCount,
        totalQuestions: healedSummary.mcqCount || exam.questions.length,
        passed: Boolean(healedSummary.passed),
        mcqScore: healedSummary.mcqScore,
        mcqMaxMarks: healedSummary.mcqMaxMarks,
        mcqPercentage: healedSummary.mcqPercentage,
        mcqCorrectCount: healedSummary.mcqCorrectCount,
        mcqIncorrectCount: healedSummary.mcqIncorrectCount,
        unansweredMcqCount: healedSummary.unansweredMcqCount ?? 0,
        writtenMarksAwarded: 0,
        writtenMaxMarks: 0,
        gradingStatus: "finalized",
        resultReleaseStatus: "released",
        finalScore: healedSummary.mcqScore,
        finalPercentage: healedSummary.mcqPercentage,
        finalPassed: Boolean(healedSummary.passed),
      };
      const packedAnswers: Record<string, unknown> = { _meta: healedMeta };
      for (const [k, v] of Object.entries(existingAttempt.answers ?? {})) {
        if (typeof v === "number" && Number.isFinite(v)) {
          packedAnswers[k] = v;
        }
      }
      // Best-effort idempotent patch — never deletes or overwrites student answers
      void supabaseRest(`attempts?id=eq.${encodeURIComponent(params.attemptId)}`, {
        method: "PATCH",
        body: JSON.stringify({
          answers: packedAnswers,
          score: healedSummary.mcqPercentage,
          updated_at: nowIso,
        }),
      }).catch(() => {});

      return {
        score: healedSummary.mcqPercentage,
        correctCount: healedSummary.mcqCorrectCount,
        totalQuestions: healedSummary.mcqCount || exam.questions.length,
        passed: Boolean(healedSummary.passed),
        mcqScore: healedSummary.mcqScore,
        mcqMaxMarks: healedSummary.mcqMaxMarks,
        mcqPercentage: healedSummary.mcqPercentage,
        mcqCorrectCount: healedSummary.mcqCorrectCount,
        mcqIncorrectCount: healedSummary.mcqIncorrectCount,
        unansweredMcqCount: healedSummary.unansweredMcqCount ?? 0,
        writtenMaxMarks: 0,
        hasWrittenQuestions: false,
        gradingStatus: "finalized" as const,
        resultReleaseStatus: "released" as const,
        finalScore: healedSummary.mcqScore,
        finalPercentage: healedSummary.mcqPercentage,
        finalPassed: Boolean(healedSummary.passed),
        alreadyFinalized: true,
      };
    }

    return {
      score: existingAttempt.mcqPercentage ?? existingAttempt.score ?? 0,
      correctCount: existingAttempt.correctCount ?? 0,
      totalQuestions: existingAttempt.totalQuestions || mcqCount || exam.questions.length,
      passed: Boolean(existingAttempt.passed),
      mcqScore: existingAttempt.mcqScore ?? 0,
      mcqMaxMarks: existingAttempt.mcqMaxMarks ?? mcqCount,
      mcqPercentage: existingAttempt.mcqPercentage ?? existingAttempt.score ?? 0,
      mcqCorrectCount: existingAttempt.mcqCorrectCount ?? existingAttempt.correctCount ?? 0,
      mcqIncorrectCount: existingAttempt.mcqIncorrectCount ?? 0,
      unansweredMcqCount: existingAttempt.unansweredMcqCount ?? 0,
      writtenMaxMarks: existingAttempt.writtenMaxMarks ?? writtenCount,
      hasWrittenQuestions: writtenCount > 0,
      gradingStatus:
        existingAttempt.gradingStatus ??
        (composition.isMcqOnly ? "finalized" : "awaiting_manual_grading"),
      resultReleaseStatus:
        existingAttempt.resultReleaseStatus ??
        (composition.isMcqOnly ? "released" : "pending"),
      finalScore:
        existingAttempt.finalScore ??
        (composition.isMcqOnly ? (existingAttempt.mcqScore ?? existingAttempt.score ?? 0) : null),
      finalPercentage:
        existingAttempt.finalPercentage ??
        (composition.isMcqOnly ? (existingAttempt.mcqPercentage ?? existingAttempt.score ?? 0) : null),
      finalPassed: existingAttempt.finalPassed ?? Boolean(existingAttempt.passed),
      alreadyFinalized: true,
    };
  }

  const scheduleEval = evaluateExamScheduleWindow(exam, Date.now());
  const effectiveStatus: AttemptStatus =
    scheduleEval.isExpired && params.status === "submitted"
      ? "auto_submitted"
      : params.status;
  const effectiveTerminatedReason =
    params.terminatedReason ??
    (scheduleEval.isExpired && params.status === "submitted"
      ? "Exam expiry window reached — automatically submitted with saved answers."
      : undefined);

  const portalQuestions = exam.questions.map((q, idx) =>
    normalizeQuestionToPortal(q, idx)
  );
  const evalSummary = evaluateAttempt({
    questions: portalQuestions,
    answersByOptionId: params.answersByOptionId,
    answersByIndex: params.answers,
    writtenAnswers: params.writtenAnswers,
    writtenGrades: {},
    passingScorePercent: exam.passingScorePercent ?? 50,
    isExplicitlyFinalized: false,
    releasePolicy: exam.resultReleasePolicy ?? "mcq_immediate_final_manual",
  });

  const { meta: existingMeta } = unpackAttemptRow(row);
  const nowIso = new Date().toISOString();

  const updatedMeta: Record<string, unknown> = {
    ...existingMeta,
    examTitle: exam.title,
    correctCount: evalSummary.mcqCorrectCount,
    totalQuestions: evalSummary.hasWrittenQuestions
      ? evalSummary.mcqCount
      : evalSummary.mcqCount || exam.questions.length,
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
    proctoringStatus: isAttemptTerminated(effectiveStatus) ? "violation" : "safe",
    liveFrameDataUrl: null,
    ...(params.answersByOptionId ? { answersByOptionId: params.answersByOptionId } : {}),
    ...(params.writtenAnswers ? { writtenAnswers: params.writtenAnswers } : {}),
    ...(typeof params.faceStrikes === "number" ? { faceStrikes: params.faceStrikes } : {}),
    ...(typeof params.audioStrikes === "number" ? { audioStrikes: params.audioStrikes } : {}),
    ...(typeof params.deviceStrikes === "number" ? { deviceStrikes: params.deviceStrikes } : {}),
    ...(typeof params.locationStrikes === "number"
      ? { locationStrikes: params.locationStrikes }
      : {}),
    ...(Array.isArray(params.violationLog) ? { violationLog: params.violationLog } : {}),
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

  const packedAnswers: Record<string, unknown> = { _meta: updatedMeta };
  for (const [k, v] of Object.entries(params.answers ?? {})) {
    if (typeof v === "number" && Number.isFinite(v)) {
      packedAnswers[k] = v;
    }
  }

  const baseUpdatePayload: Record<string, unknown> = {
    answers: packedAnswers,
    status: effectiveStatus,
    score: evalSummary.hasWrittenQuestions
      ? (evalSummary.finalPercentage ?? evalSummary.mcqPercentage)
      : evalSummary.mcqPercentage,
    termination_reason: effectiveTerminatedReason ?? null,
    submitted_at: nowIso,
    updated_at: nowIso,
    ...(typeof params.strikes === "number" ? { strikes: params.strikes } : {}),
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

  let patchRes = await supabaseRest(
    `attempts?id=eq.${encodeURIComponent(params.attemptId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(fullUpdatePayload),
    }
  );
  if (!patchRes.ok) {
    const errText = await patchRes.clone().text().catch(() => "");
    if (isMissingColumnPostgrestError(patchRes.status, errText)) {
      patchRes = await supabaseRest(
        `attempts?id=eq.${encodeURIComponent(params.attemptId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(baseUpdatePayload),
        }
      );
    }
  }
  if (!patchRes.ok) {
    throw new Error(`Unable to save graded attempt (status ${patchRes.status}).`);
  }

  // Compute exact post-submission/post-termination retake eligibility using lightweight history (~200 bytes, ZERO answers JSONB)
  let retakeEligibility: RetakeEligibilityResult | undefined;
  try {
    const histCols =
      "id,exam_id,student_uid,status,termination_reason,started_at,submitted_at,meta_attempt_number:answers->_meta->>attemptNumber,meta_retake_reason:answers->_meta->>retakeReason";
    let histRes = await supabaseRest(
      `attempts?student_uid=eq.${encodeURIComponent(params.studentUid)}&exam_id=eq.${encodeURIComponent(params.examId)}&select=${histCols}&order=started_at.asc`
    );
    if (!histRes.ok && histRes.status === 400) {
      histRes = await supabaseRest(
        `attempts?student_uid=eq.${encodeURIComponent(params.studentUid)}&exam_id=eq.${encodeURIComponent(params.examId)}&select=id,exam_id,student_uid,status,termination_reason,started_at,submitted_at&order=started_at.asc`
      );
    }
    if (histRes.ok) {
      const histRows = (await histRes.json()) as RawAttemptRow[];
      const finishedList = (Array.isArray(histRows) ? histRows : [])
        .map((r) => unpackAttemptRow(r).attempt)
        .filter((a) => a.status !== "in_progress");
      retakeEligibility = evaluateRetakeEligibility(
        finishedList,
        resolveExamRetakePolicy(exam)
      );
    }
  } catch {
    // Non-blocking: UI falls back gracefully if omitted
  }

  // Strictly return ONLY aggregate score summary + retake eligibility — ZERO answer keys!
  return {
    score: evalSummary.mcqPercentage,
    correctCount: evalSummary.mcqCorrectCount,
    totalQuestions: evalSummary.hasWrittenQuestions
      ? evalSummary.mcqCount
      : evalSummary.mcqCount || exam.questions.length,
    passed: evalSummary.hasWrittenQuestions ? false : Boolean(evalSummary.passed),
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
    finalScore: evalSummary.finalScore,
    finalPercentage: evalSummary.finalPercentage,
    finalPassed: evalSummary.passed,
    retakeEligibility,
  };
}
