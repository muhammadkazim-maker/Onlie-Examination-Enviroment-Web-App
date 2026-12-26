import { NextResponse } from "next/server";
import { sanitizeExamForStudentActiveAttempt } from "@/lib/academic-analytics";
import {
  fetchAllServerProfiles,
  fetchServerClasses,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";
import {
  classifyExamComposition,
  gradeMcqAttempt,
  isExamProvenMcqOnly,
  shouldAutoHealMcqAttempt,
} from "@/lib/utils/exam-grading";
import type { AttemptStatus, ExamAttempt, ExamDoc, ExamQuestion } from "@/types/exam";
import type { StudentRecord } from "@/types/teacher-portal";

export const dynamic = "force-dynamic";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

interface RawExamRow {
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
  started_at: string | null;
  submitted_at: string | null;
  updated_at?: string | null;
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
}

const GRAND_RECORDS_ATTEMPT_SUMMARY_SELECT = [
  "id",
  "exam_id",
  "student_uid",
  "student_name",
  "student_email",
  "status",
  "strikes",
  "identity_strikes",
  "score",
  "termination_reason",
  "started_at",
  "submitted_at",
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
].join(",");

const GRAND_RECORDS_ATTEMPT_SCALAR_FALLBACK_SELECT =
  "id,exam_id,student_uid,student_name,student_email,status,strikes,identity_strikes,score,termination_reason,started_at,submitted_at";

function toOptionalNum(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function toOptionalBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return undefined;
}

function toOptionalStr(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
}

function mapExamRowBasic(
  row: RawExamRow,
  includeQuestions = false
): ExamDoc & { questionCount?: number | null } {
  const rawList = Array.isArray(row.questions)
    ? row.questions
    : isPlainObject(row.questions) && Array.isArray(row.questions.questions)
      ? row.questions.questions
      : [];
  let meta: Record<string, unknown> = {};
  if (isPlainObject(row.questions) && isPlainObject(row.questions._examMeta)) {
    meta = row.questions._examMeta;
  } else if (
    rawList.length > 0 &&
    isPlainObject(rawList[0]) &&
    isPlainObject(rawList[0]._examMeta)
  ) {
    meta = rawList[0]._examMeta;
  } else if (isPlainObject(row.questions_meta_obj)) {
    meta = row.questions_meta_obj;
  } else if (isPlainObject(row.questions_meta_arr)) {
    meta = row.questions_meta_arr;
  }

  const questions: ExamQuestion[] = includeQuestions
    ? rawList.filter(isPlainObject).map((q, idx) => {
        const cleaned = { ...q };
        delete cleaned._examMeta;
        return {
          ...cleaned,
          id: typeof cleaned.id === "string" && cleaned.id ? cleaned.id : `q_${idx + 1}`,
          text: typeof cleaned.text === "string" ? cleaned.text : "",
          options: Array.isArray(cleaned.options) ? cleaned.options.map(String) : [],
          correctOptionIndex:
            typeof cleaned.correctOptionIndex === "number" ? cleaned.correctOptionIndex : 0,
        } as ExamQuestion;
      })
    : [];

  const composition = includeQuestions
    ? classifyExamComposition(questions)
    : {
        questionCount:
          typeof meta.questionCount === "number"
            ? meta.questionCount
            : rawList.length > 0
              ? rawList.length
              : 0,
        mcqCount: typeof meta.mcqCount === "number" ? meta.mcqCount : -1,
        writtenCount: typeof meta.writtenCount === "number" ? meta.writtenCount : -1,
        isMcqOnly: typeof meta.isMcqOnly === "boolean" ? meta.isMcqOnly : false,
      };
  const questionCount = includeQuestions
    ? questions.length
    : composition.questionCount > 0
      ? composition.questionCount
      : null;

  const createdBy = row.created_by ?? "";
  return {
    id: row.id,
    title: row.title || "Untitled Exam",
    description: row.description ?? "",
    subject: typeof meta.subject === "string" ? meta.subject : "",
    syllabus: typeof meta.syllabus === "string" ? meta.syllabus : "",
    assignedClassIds: Array.isArray(meta.assignedClassIds)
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
    ownerTeacherId:
      typeof meta.ownerTeacherId === "string" && meta.ownerTeacherId.trim()
        ? meta.ownerTeacherId.trim()
        : createdBy,
    ownerTeacherName:
      typeof meta.ownerTeacherName === "string" && meta.ownerTeacherName.trim()
        ? meta.ownerTeacherName.trim()
        : typeof meta.createdByName === "string"
          ? meta.createdByName
          : null,
    scheduledAt: typeof meta.scheduledAt === "string" ? meta.scheduledAt : null,
    scheduledEndAt: typeof meta.scheduledEndAt === "string" ? meta.scheduledEndAt : null,
    createdBy,
    createdByName:
      typeof meta.createdByName === "string" ? meta.createdByName : null,
    durationMinutes:
      typeof row.duration_minutes === "number" && row.duration_minutes > 0
        ? row.duration_minutes
        : 30,
    passingScorePercent:
      typeof meta.passingScorePercent === "number" ? meta.passingScorePercent : 50,
    maxStrikes: typeof meta.maxStrikes === "number" ? meta.maxStrikes : 3,
    gracePeriodSec: typeof meta.gracePeriodSec === "number" ? meta.gracePeriodSec : 12,
    status: (typeof meta.status === "string" ? meta.status : "published") as ExamDoc["status"],
    questions,
    questionCount,
    mcqCount: composition.mcqCount >= 0 ? composition.mcqCount : null,
    writtenCount: composition.writtenCount >= 0 ? composition.writtenCount : null,
    isMcqOnly:
      includeQuestions || typeof meta.isMcqOnly === "boolean"
        ? composition.isMcqOnly
        : composition.mcqCount > 0 && composition.writtenCount === 0
          ? true
          : composition.writtenCount > 0
            ? false
            : null,
    createdAt: row.created_at ?? Date.now(),
    updatedAt: row.updated_at ?? row.created_at ?? Date.now(),
  };
}

function mapAttemptRowBasic(row: RawAttemptRow): ExamAttempt {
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
  const examTitle = toOptionalStr(meta.examTitle) ?? toOptionalStr(row.meta_exam_title);
  const attemptNumber =
    toOptionalNum(meta.attemptNumber) ?? toOptionalNum(row.meta_attempt_number) ?? 1;
  const correctCount =
    toOptionalNum(meta.correctCount) ?? toOptionalNum(row.meta_correct_count) ?? 0;
  const totalQuestions =
    toOptionalNum(meta.totalQuestions) ?? toOptionalNum(row.meta_total_questions) ?? 0;
  const passed =
    toOptionalBool(meta.passed) ?? toOptionalBool(row.meta_passed) ?? false;
  const mcqScore = toOptionalNum(meta.mcqScore) ?? toOptionalNum(row.meta_mcq_score);
  const mcqMaxMarks =
    toOptionalNum(meta.mcqMaxMarks) ?? toOptionalNum(row.meta_mcq_max_marks);
  const mcqPercentage =
    toOptionalNum(meta.mcqPercentage) ?? toOptionalNum(row.meta_mcq_percentage);
  const mcqCorrectCount =
    toOptionalNum(meta.mcqCorrectCount) ??
    toOptionalNum(row.meta_mcq_correct_count) ??
    toOptionalNum(meta.correctCount) ??
    toOptionalNum(row.meta_correct_count);
  const mcqIncorrectCount =
    toOptionalNum(meta.mcqIncorrectCount) ?? toOptionalNum(row.meta_mcq_incorrect_count);
  const unansweredMcqCount =
    toOptionalNum(meta.unansweredMcqCount) ?? toOptionalNum(row.meta_unanswered_mcq_count);
  const writtenMarksAwarded =
    toOptionalNum(meta.writtenMarksAwarded) ?? toOptionalNum(row.meta_written_marks_awarded);
  const writtenMaxMarks =
    toOptionalNum(meta.writtenMaxMarks) ?? toOptionalNum(row.meta_written_max_marks);
  const gradingStatus = (toOptionalStr(meta.gradingStatus) ??
    toOptionalStr(row.meta_grading_status)) as ExamAttempt["gradingStatus"];
  const resultReleaseStatus = (toOptionalStr(meta.resultReleaseStatus) ??
    toOptionalStr(row.meta_result_release_status)) as ExamAttempt["resultReleaseStatus"];
  const finalScore =
    toOptionalNum(meta.finalScore) ??
    toOptionalNum(row.meta_final_score) ??
    (meta.finalScore === null ? null : undefined);
  const finalPercentage =
    toOptionalNum(meta.finalPercentage) ??
    toOptionalNum(row.meta_final_percentage) ??
    (meta.finalPercentage === null ? null : undefined);
  const finalPassed =
    toOptionalBool(meta.finalPassed) ??
    toOptionalBool(row.meta_final_passed) ??
    (meta.finalPassed === null ? null : undefined);
  const finalizedBy =
    toOptionalStr(meta.finalizedBy) ?? toOptionalStr(row.meta_finalized_by) ?? null;
  const finalizedByName =
    toOptionalStr(meta.finalizedByName) ?? toOptionalStr(row.meta_finalized_by_name) ?? null;
  const finalizedAt =
    toOptionalStr(meta.finalizedAt) ?? toOptionalStr(row.meta_finalized_at) ?? null;

  return {
    id: row.id,
    examId: row.exam_id,
    examTitle,
    attemptNumber: attemptNumber > 0 ? Math.floor(attemptNumber) : 1,
    studentId: row.student_uid,
    studentName: row.student_name ?? "Student",
    studentEmail: row.student_email ?? "",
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
    score:
      typeof row.score === "number"
        ? row.score
        : typeof row.score === "string" && row.score.trim()
          ? Number(row.score) || 0
          : 0,
    correctCount,
    totalQuestions,
    passed,
    strikeCount: typeof row.strikes === "number" ? row.strikes : 0,
    strikes: typeof row.strikes === "number" ? row.strikes : 0,
    identityStrikes: typeof row.identity_strikes === "number" ? row.identity_strikes : 0,
    violationLog: [],
    terminationReason: row.termination_reason,
    startedAt: row.started_at ?? Date.now(),
    submittedAt: row.submitted_at,
  };
}

export async function GET(req: Request) {
  try {
    const { profile } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin", "teacher"],
    });
    const url = new URL(req.url);
    const includeQuestions = url.searchParams.get("includeQuestions") === "1";

    const examQuery = includeQuestions
      ? "exams?select=id,title,description,duration_minutes,questions,created_by,created_at,updated_at&order=created_at.desc"
      : "exams?select=id,title,description,duration_minutes,created_by,created_at,updated_at,questions_meta_obj:questions->_examMeta,questions_meta_arr:questions->0->_examMeta&order=created_at.desc";

    const [{ classes }, allUsers, initialExamsRes, initialAttemptsRes] = await Promise.all([
      fetchServerClasses(),
      fetchAllServerProfiles("student", {
        includeBiometrics: false,
        includePhoto: false,
      }),
      serverSupabaseRest(examQuery, { signal: AbortSignal.timeout(12_000) }),
      serverSupabaseRest(
        `attempts?select=${GRAND_RECORDS_ATTEMPT_SUMMARY_SELECT}&order=started_at.desc`,
        { signal: AbortSignal.timeout(12_000) }
      ),
    ]);

    let examsRes = initialExamsRes;
    if (!includeQuestions && !examsRes.ok && examsRes.status === 400) {
      examsRes = await serverSupabaseRest(
        "exams?select=id,title,description,duration_minutes,created_by,created_at,updated_at&order=created_at.desc",
        { signal: AbortSignal.timeout(12_000) }
      );
    }

    let attemptsRes = initialAttemptsRes;
    if (!attemptsRes.ok && attemptsRes.status === 400) {
      attemptsRes = await serverSupabaseRest(
        `attempts?select=${GRAND_RECORDS_ATTEMPT_SCALAR_FALLBACK_SELECT}&order=started_at.desc`,
        { signal: AbortSignal.timeout(12_000) }
      );
    }

    const scopedClasses = classes;

    const scopedStudents: StudentRecord[] = allUsers.map((u) => {
      const cls =
        classes.find((c) => c.id === u.classId) ||
        classes.find((c) => c.studentIds.includes(u.uid));
      return {
        id: u.uid,
        studentCode: u.studentCode || `HES-${u.uid.slice(-5).toUpperCase()}`,
        name: u.name,
        email: u.email,
        phone: u.phone ?? null,
        phoneVerified: Boolean(u.phoneVerified),
        fatherName: u.fatherName ?? null,
        fatherPhone: u.fatherPhone ?? null,
        fatherPhoneVerified: Boolean(u.fatherPhoneVerified),
        dob: u.dob ?? null,
        classId: cls?.id ?? u.classId ?? "",
        className: cls?.name ?? u.className ?? "Unassigned",
        photoUrl: null,
        createdAt: String(u.createdAt ?? new Date().toISOString()),
      };
    });

    const allowedStudentSet = new Set(scopedStudents.map((s) => s.id));
    const rawExams = examsRes.ok ? ((await examsRes.json()) as RawExamRow[]) : [];
    const allExams = (Array.isArray(rawExams) ? rawExams : []).map((row) =>
      mapExamRowBasic(row, includeQuestions)
    );

    const rawAttempts = attemptsRes.ok ? ((await attemptsRes.json()) as RawAttemptRow[]) : [];
    const rawAttemptById = new Map<string, RawAttemptRow>();
    for (const r of Array.isArray(rawAttempts) ? rawAttempts : []) {
      rawAttemptById.set(r.id, r);
    }

    const scopedAttempts = (Array.isArray(rawAttempts) ? rawAttempts : [])
      .map(mapAttemptRowBasic)
      .filter((a) => profile.role === "admin" || allowedStudentSet.has(a.studentId));

    // For legacy exams missing compact composition metadata (mcqCount/writtenCount),
    // fetch `id,questions` ONLY if that exam actually has at least 1 ungraded/stuck
    // attempt (awaiting_grading/pending/submitted/terminated or missing final score/release)
    // with no written responses/grades. Otherwise skip fetching `questions` completely
    // to eliminate hidden Supabase JSONB egress.
    const examsById = new Map(allExams.map((e) => [e.id, e]));
    const fullQuestionsByExamId = new Map<string, ExamQuestion[]>();
    if (includeQuestions) {
      for (const ex of allExams) {
        if (ex.questions.length > 0) fullQuestionsByExamId.set(ex.id, ex.questions);
      }
    } else {
      const examIdsWithPendingAutoHeal = new Set<string>();
      for (const att of scopedAttempts) {
        if (!att.status || att.status === "in_progress") continue;
        const hasWrittenGradesObj =
          att.writtenGrades !== null &&
          att.writtenGrades !== undefined &&
          typeof att.writtenGrades === "object" &&
          Object.keys(att.writtenGrades).length > 0;
        const hasWrittenMarks =
          typeof att.writtenMarksAwarded === "number" && att.writtenMarksAwarded > 0;
        const hasWrittenAnswers =
          att.writtenAnswers !== null &&
          att.writtenAnswers !== undefined &&
          typeof att.writtenAnswers === "object" &&
          Object.values(att.writtenAnswers).some((val) =>
            typeof val === "string" ? val.trim().length > 0 : Boolean(val)
          );
        if (hasWrittenGradesObj || hasWrittenMarks || hasWrittenAnswers) continue;
        const statusStr = String(att.status);
        const isStuckStatus =
          statusStr === "awaiting_grading" ||
          statusStr === "pending" ||
          statusStr === "submitted" ||
          statusStr === "terminated" ||
          statusStr === "terminated_violation" ||
          statusStr === "auto_submitted" ||
          statusStr === "forced_submit";
        const isMissingFinal =
          typeof att.mcqScore !== "number" ||
          att.gradingStatus !== "finalized" ||
          att.resultReleaseStatus !== "released" ||
          typeof att.finalScore !== "number" ||
          typeof att.finalPercentage !== "number";
        if (isStuckStatus || isMissingFinal) {
          examIdsWithPendingAutoHeal.add(att.examId);
        }
      }

      const idsMissingMeta = allExams
        .filter(
          (ex) =>
            examIdsWithPendingAutoHeal.has(ex.id) &&
            (typeof ex.mcqCount !== "number" || typeof ex.writtenCount !== "number")
        )
        .map((ex) => ex.id)
        .filter((id) => /^[a-zA-Z0-9_.:@-]{1,128}$/.test(id));
      if (idsMissingMeta.length > 0) {
        try {
          const inList = idsMissingMeta.map((id) => `"${id}"`).join(",");
          const metaBackfillRes = await serverSupabaseRest(
            `exams?id=in.(${encodeURIComponent(inList)})&select=id,questions`
          );
          if (metaBackfillRes.ok) {
            const backfillRows = (await metaBackfillRes.json()) as Array<{
              id: string;
              questions: unknown;
            }>;
            for (const bRow of Array.isArray(backfillRows) ? backfillRows : []) {
              const rawList = Array.isArray(bRow.questions)
                ? bRow.questions
                : isPlainObject(bRow.questions) && Array.isArray(bRow.questions.questions)
                  ? bRow.questions.questions
                  : [];
              const parsedQs = rawList
                .filter(isPlainObject)
                .map((q, idx) => {
                  const cleaned = { ...q };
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
              fullQuestionsByExamId.set(bRow.id, parsedQs);
              const comp = classifyExamComposition(parsedQs);
              const ex = examsById.get(bRow.id);
              if (ex) {
                ex.questionCount = comp.questionCount;
                ex.mcqCount = comp.mcqCount;
                ex.writtenCount = comp.writtenCount;
                ex.isMcqOnly = comp.isMcqOnly;
              }
            }
          }
        } catch {
          // Non-fatal: continue with available metadata
        }
      }
    }

    // Safely auto-heal existing stuck MCQ-only attempts in DB (bounded batch <= 15 per load).
    // Strictly skips any attempt with written/subjective questions or manually edited written grades.
    const stuckAttempts = scopedAttempts.filter((att) => {
      const ex = examsById.get(att.examId);
      return Boolean(ex && shouldAutoHealMcqAttempt(att, ex));
    });

    if (stuckAttempts.length > 0) {
      const batch = stuckAttempts.slice(0, 15);
      // Fetch full answers JSONB ONLY for this tiny bounded auto-heal batch (never on normal reads!)
      const batchIds = batch
        .map((a) => a.id)
        .filter((id) => /^[a-zA-Z0-9_.:@-]{1,128}$/.test(id));
      const fullAnswersByAttemptId = new Map<string, Record<string, unknown>>();
      if (batchIds.length > 0) {
        try {
          const inAttemptList = batchIds.map((id) => `"${id}"`).join(",");
          const ansRes = await serverSupabaseRest(
            `attempts?id=in.(${encodeURIComponent(inAttemptList)})&select=id,answers`,
            { signal: AbortSignal.timeout(12_000) }
          );
          if (ansRes.ok) {
            const ansRows = (await ansRes.json()) as Array<{ id: string; answers?: unknown }>;
            for (const aRow of Array.isArray(ansRows) ? ansRows : []) {
              if (aRow && typeof aRow.id === "string" && isPlainObject(aRow.answers)) {
                fullAnswersByAttemptId.set(aRow.id, aRow.answers);
              }
            }
          }
        } catch {
          // Non-fatal: skip auto-heal if full answers cannot be fetched safely
        }
      }

      // Fetch authoritative questions for any stuck MCQ exam not yet loaded (needed to verify exact MCQ score)
      const neededExamIds = Array.from(
        new Set(
          batch
            .map((a) => a.examId)
            .filter((eid) => !fullQuestionsByExamId.has(eid) && /^[a-zA-Z0-9_.:@-]{1,128}$/.test(eid))
        )
      );
      if (neededExamIds.length > 0) {
        try {
          const inList = neededExamIds.map((id) => `"${id}"`).join(",");
          const qRes = await serverSupabaseRest(
            `exams?id=in.(${encodeURIComponent(inList)})&select=id,questions`
          );
          if (qRes.ok) {
            const qRows = (await qRes.json()) as Array<{ id: string; questions: unknown }>;
            for (const qRow of Array.isArray(qRows) ? qRows : []) {
              const rawList = Array.isArray(qRow.questions)
                ? qRow.questions
                : isPlainObject(qRow.questions) && Array.isArray(qRow.questions.questions)
                  ? qRow.questions.questions
                  : [];
              const parsedQs = rawList
                .filter(isPlainObject)
                .map((q, idx) => {
                  const cleaned = { ...q };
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
              fullQuestionsByExamId.set(qRow.id, parsedQs);
            }
          }
        } catch {
          // Non-fatal
        }
      }

      const nowIso = new Date().toISOString();
      await Promise.allSettled(
        batch.map(async (att) => {
          const ex = examsById.get(att.examId);
          if (!ex || !isExamProvenMcqOnly(ex)) return;
          const rawRow = rawAttemptById.get(att.id);
          if (!rawRow) return;
          const fullAnswersObj = fullAnswersByAttemptId.get(att.id);
          // Safety lock: NEVER patch answers JSONB unless we loaded the authoritative row first
          if (!fullAnswersObj) return;

          const existingMeta = isPlainObject(fullAnswersObj._meta)
            ? { ...fullAnswersObj._meta }
            : {};

          // Double-check against full answers._meta so written attempts/grades are NEVER touched
          if (
            (isPlainObject(existingMeta.writtenGrades) &&
              Object.keys(existingMeta.writtenGrades).length > 0) ||
            (isPlainObject(existingMeta.writtenAnswers) &&
              Object.values(existingMeta.writtenAnswers).some((val) =>
                typeof val === "string" ? val.trim().length > 0 : Boolean(val)
              ))
          ) {
            return;
          }

          const numericAnswers: Record<string, number> = {};
          for (const [k, v] of Object.entries(fullAnswersObj)) {
            if (k !== "_meta" && typeof v === "number" && Number.isFinite(v)) {
              numericAnswers[k] = v;
            }
          }
          const answersByOptionId = isPlainObject(existingMeta.answersByOptionId)
            ? (existingMeta.answersByOptionId as Record<string, string>)
            : undefined;

          const qs = fullQuestionsByExamId.get(att.examId);

          // Recompute deterministically when full questions are available; otherwise trust existing MCQ numbers
          let nextMcqScore = att.mcqScore ?? 0;
          let nextMcqMax = att.mcqMaxMarks ?? ex.mcqCount ?? att.totalQuestions ?? 0;
          let nextMcqPct = att.mcqPercentage ?? att.score ?? 0;
          let nextCorrect = att.mcqCorrectCount ?? att.correctCount ?? 0;
          let nextIncorrect = att.mcqIncorrectCount ?? 0;
          let nextUnanswered = att.unansweredMcqCount ?? 0;
          let nextPassed = nextMcqPct >= (ex.passingScorePercent ?? 50);

          if (Array.isArray(qs) && qs.length > 0) {
            const graded = gradeMcqAttempt({
              questions: qs,
              answersByOptionId,
              answersByIndex: numericAnswers,
              passingScorePercent: ex.passingScorePercent ?? 50,
            });
            if (!graded.isMcqOnly) return;
            nextMcqScore = graded.mcqScore;
            nextMcqMax = graded.mcqMaxMarks;
            nextMcqPct = graded.mcqPercentage;
            nextCorrect = graded.mcqCorrectCount;
            nextIncorrect = graded.mcqIncorrectCount;
            nextUnanswered = graded.unansweredMcqCount;
            nextPassed = graded.finalPassed;
          } else if (nextMcqMax <= 0) {
            // Do not guess a score if neither full questions nor persisted max marks exist
            return;
          }

          // Mutate in-memory response immediately so this load returns healed state
          att.mcqScore = nextMcqScore;
          att.mcqMaxMarks = nextMcqMax;
          att.mcqPercentage = nextMcqPct;
          att.mcqCorrectCount = nextCorrect;
          att.mcqIncorrectCount = nextIncorrect;
          att.unansweredMcqCount = nextUnanswered;
          att.correctCount = nextCorrect;
          att.score = nextMcqPct;
          att.passed = nextPassed;
          att.gradingStatus = "finalized";
          att.resultReleaseStatus = "released";
          att.finalScore = nextMcqScore;
          att.finalPercentage = nextMcqPct;
          att.finalPassed = nextPassed;

          // Patch ONLY grading metadata inside answers._meta — never overwrite student answers or photos
          const existingAnswersObj = { ...fullAnswersObj };
          existingAnswersObj._meta = {
            ...existingMeta,
            correctCount: nextCorrect,
            mcqScore: nextMcqScore,
            mcqMaxMarks: nextMcqMax,
            mcqPercentage: nextMcqPct,
            mcqCorrectCount: nextCorrect,
            mcqIncorrectCount: nextIncorrect,
            unansweredMcqCount: nextUnanswered,
            passed: nextPassed,
            gradingStatus: "finalized",
            resultReleaseStatus: "released",
            finalScore: nextMcqScore,
            finalPercentage: nextMcqPct,
            finalPassed: nextPassed,
          };

          await serverSupabaseRest(`attempts?id=eq.${encodeURIComponent(att.id)}`, {
            method: "PATCH",
            body: JSON.stringify({
              answers: existingAnswersObj,
              score: nextMcqPct,
              updated_at: nowIso,
            }),
          });
        })
      );
    }

    const referencedExamIds = new Set(scopedAttempts.map((a) => a.examId));
    const reportExams = allExams
      .filter((ex) => {
        if (profile.role === "admin") return true;
        const ownerId = ex.ownerTeacherId || ex.createdBy;
        if (ownerId === profile.uid) return true;
        return referencedExamIds.has(ex.id);
      })
      .map((ex) => {
        const ownerId = ex.ownerTeacherId || ex.createdBy;
        if (profile.role === "admin" || ownerId === profile.uid) {
          return ex;
        }
        // Strip answer keys on cross-subject exams owned by other teachers
        return sanitizeExamForStudentActiveAttempt(ex);
      });

    return NextResponse.json(
      {
        classes: scopedClasses,
        students: scopedStudents,
        exams: reportExams,
        attempts: scopedAttempts,
      },
      { status: 200, headers: { "Cache-Control": "no-store, private" } }
    );
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load grand records." },
      { status }
    );
  }
}
