import { NextResponse } from "next/server";
import { evaluateAttempt, normalizeQuestionToPortal } from "@/lib/exam-grading";
import {
  fetchAllServerProfiles,
  fetchServerClasses,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";
import {
  canUserViewExamAttempts,
  needsServerScoreRecomputation,
} from "@/lib/utils/attempt-score-hydration";
import { classifyExamComposition, isExamProvenMcqOnly } from "@/lib/utils/exam-grading";
import {
  computeServerQuestionAnalytics,
  isFinishedAttemptStatus,
  type ServerAttemptAnswersInput,
  type ServerQuestionAnalyticsItem,
} from "@/lib/utils/question-analytics";
import type { AttemptStatus, ExamAttempt, ExamDoc, ExamQuestion } from "@/types/exam";
import type { StudentRecord, WrittenResponseGrade } from "@/types/teacher-portal";

export const dynamic = "force-dynamic";

const SAFE_ID_RE = /^[a-zA-Z0-9_.:@-]{1,128}$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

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

interface RawExamRow {
  id: string;
  title: string;
  description: string | null;
  duration_minutes: number | null;
  questions?: unknown;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

interface RawAttemptSummaryRow {
  id: string;
  exam_id: string;
  student_uid: string;
  student_name: string | null;
  student_email: string | null;
  status: string | null;
  strikes: number | null;
  identity_strikes: number | null;
  score: number | string | null;
  termination_reason: string | null;
  started_at: string | null;
  submitted_at: string | null;
  updated_at?: string | null;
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

const EXAM_ATTEMPTS_SUMMARY_SELECT = [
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
  "updated_at",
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

const EXAM_ATTEMPTS_SCALAR_FALLBACK_SELECT =
  "id,exam_id,student_uid,student_name,student_email,status,strikes,identity_strikes,score,termination_reason,started_at,submitted_at,updated_at";

function unpackExamRow(row: RawExamRow): ExamDoc {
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
  }

  const questions: ExamQuestion[] = rawList.filter(isPlainObject).map((q, idx) => {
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

  const comp = classifyExamComposition(questions);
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
    questions,
    ...comp,
    createdAt: row.created_at ?? Date.now(),
    updatedAt: row.updated_at ?? row.created_at ?? Date.now(),
  };
}

function mapSummaryRow(
  row: RawAttemptSummaryRow,
  violationCount: number
): ExamAttempt {
  const attemptNumber = toOptionalNum(row.meta_attempt_number) ?? 1;
  const score =
    typeof row.score === "number"
      ? row.score
      : typeof row.score === "string" && row.score.trim()
        ? Number(row.score) || 0
        : 0;
  const strikes = typeof row.strikes === "number" ? row.strikes : 0;

  return {
    id: row.id,
    examId: row.exam_id,
    examTitle: toOptionalStr(row.meta_exam_title),
    attemptNumber: attemptNumber > 0 ? Math.floor(attemptNumber) : 1,
    studentId: row.student_uid,
    studentName: row.student_name ?? "Student",
    studentEmail: row.student_email ?? "",
    status: (row.status || "in_progress") as AttemptStatus,
    answers: {},
    answersLoaded: false,
    mcqScore: toOptionalNum(row.meta_mcq_score),
    mcqMaxMarks: toOptionalNum(row.meta_mcq_max_marks),
    mcqPercentage: toOptionalNum(row.meta_mcq_percentage),
    mcqCorrectCount:
      toOptionalNum(row.meta_mcq_correct_count) ??
      toOptionalNum(row.meta_correct_count),
    mcqIncorrectCount: toOptionalNum(row.meta_mcq_incorrect_count),
    unansweredMcqCount: toOptionalNum(row.meta_unanswered_mcq_count),
    writtenMarksAwarded: toOptionalNum(row.meta_written_marks_awarded),
    writtenMaxMarks: toOptionalNum(row.meta_written_max_marks),
    gradingStatus: toOptionalStr(row.meta_grading_status) as ExamAttempt["gradingStatus"],
    resultReleaseStatus: toOptionalStr(
      row.meta_result_release_status
    ) as ExamAttempt["resultReleaseStatus"],
    finalScore: toOptionalNum(row.meta_final_score),
    finalPercentage: toOptionalNum(row.meta_final_percentage),
    finalPassed: toOptionalBool(row.meta_final_passed),
    finalizedBy: toOptionalStr(row.meta_finalized_by) ?? null,
    finalizedByName: toOptionalStr(row.meta_finalized_by_name) ?? null,
    finalizedAt: toOptionalStr(row.meta_finalized_at) ?? null,
    score,
    correctCount: toOptionalNum(row.meta_correct_count) ?? 0,
    totalQuestions: toOptionalNum(row.meta_total_questions) ?? 0,
    passed: toOptionalBool(row.meta_passed) ?? false,
    strikeCount: strikes,
    strikes,
    identityStrikes:
      typeof row.identity_strikes === "number" ? row.identity_strikes : 0,
    violationCount,
    violationLog: [],
    terminationReason: row.termination_reason,
    startedAt: row.started_at ?? Date.now(),
    submittedAt: row.submitted_at,
  };
}

/**
 * Egress-locked authoritative exam attempts summary route for Teacher & Admin Exam Details.
 * - Admin: authorized for ALL active & expired exams.
 * - Teacher: authorized ONLY for exams they own (403 on other teachers' exams).
 * - Returns ONLY compact scalar summary rows (ZERO raw `answers` JSONB, `photo_url`, `face_descriptor`, or `snapshot_url`).
 * - If any finished attempt is missing persisted scalar scores (e.g. legacy rows or PostgREST fallback),
 *   fetches `answers` ONLY for those rows server-side, computes exact scores with the exam answer key,
 *   and returns compact summaries without exposing raw JSONB over the wire.
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ examId: string }> }
) {
  try {
    const { examId } = await context.params;
    const { profile } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin", "teacher"],
    });

    if (!examId || !SAFE_ID_RE.test(examId)) {
      return NextResponse.json(
        { error: "Invalid examination identifier." },
        { status: 400 }
      );
    }

    const encodedExamId = encodeURIComponent(examId);

    const [examRes, initialAttemptsRes, vioCountRes, { classes }, allStudents] =
      await Promise.all([
        serverSupabaseRest(
          `exams?id=eq.${encodedExamId}&select=id,title,description,duration_minutes,questions,created_by,created_at,updated_at&limit=1`,
          { signal: AbortSignal.timeout(12_000) }
        ),
        serverSupabaseRest(
          `attempts?exam_id=eq.${encodedExamId}&select=${EXAM_ATTEMPTS_SUMMARY_SELECT}&order=started_at.desc`,
          { signal: AbortSignal.timeout(12_000) }
        ),
        serverSupabaseRest(
          `violations?exam_id=eq.${encodedExamId}&select=id,attempt_id&limit=1000`,
          { signal: AbortSignal.timeout(12_000) }
        ),
        fetchServerClasses(),
        fetchAllServerProfiles("student", {
          includeBiometrics: false,
          includePhoto: false,
        }),
      ]);

    const examRows = examRes.ok ? ((await examRes.json()) as RawExamRow[]) : [];
    const examRow = examRows[0];
    if (!examRow) {
      return NextResponse.json(
        { error: "Examination not found." },
        { status: 404 }
      );
    }

    const exam = unpackExamRow(examRow);

    if (!canUserViewExamAttempts({ role: profile.role, uid: profile.uid, exam })) {
      return NextResponse.json(
        { error: "You do not have permission to view attempts for another teacher's examination." },
        { status: 403 }
      );
    }

    let attemptsRes = initialAttemptsRes;
    if (!attemptsRes.ok && attemptsRes.status === 400) {
      attemptsRes = await serverSupabaseRest(
        `attempts?exam_id=eq.${encodedExamId}&select=${EXAM_ATTEMPTS_SCALAR_FALLBACK_SELECT}&order=started_at.desc`,
        { signal: AbortSignal.timeout(12_000) }
      );
    }

    const rawAttemptRows = attemptsRes.ok
      ? ((await attemptsRes.json()) as RawAttemptSummaryRow[])
      : [];

    const violationCountByAttempt = new Map<string, number>();
    if (vioCountRes.ok) {
      const vioRows = (await vioCountRes.json()) as Array<{
        id?: string;
        attempt_id?: string | null;
      }>;
      for (const v of Array.isArray(vioRows) ? vioRows : []) {
        if (v && typeof v.attempt_id === "string" && v.attempt_id) {
          violationCountByAttempt.set(
            v.attempt_id,
            (violationCountByAttempt.get(v.attempt_id) ?? 0) + 1
          );
        }
      }
    }

    const attempts: ExamAttempt[] = (
      Array.isArray(rawAttemptRows) ? rawAttemptRows : []
    ).map((row) => mapSummaryRow(row, violationCountByAttempt.get(row.id) ?? 0));

    // Single bounded server-side answers pass for BOTH:
    // (1) legacy/missing-score recovery + writtenGradedCount hydration, AND
    // (2) compact server-side `questionAnalytics` (answered count, accuracy %, option distribution).
    // ZERO raw `answers` JSONB ever leaves this server route!
    const finishedAttemptsForAnalytics = attempts.filter(
      (att) => SAFE_ID_RE.test(att.id) && isFinishedAttemptStatus(att.status)
    );
    const finishedAttemptAnswers: ServerAttemptAnswersInput[] = [];

    if (finishedAttemptsForAnalytics.length > 0 && exam.questions.length > 0) {
      const portalQuestions = exam.questions.map((q, idx) =>
        normalizeQuestionToPortal(q, idx)
      );
      const provenMcqOnly = isExamProvenMcqOnly(exam);
      const nowIso = new Date().toISOString();

      // Fetch answers in small batches of 25 strictly server-side
      for (let offset = 0; offset < finishedAttemptsForAnalytics.length; offset += 25) {
        const chunk = finishedAttemptsForAnalytics.slice(offset, offset + 25);
        const inList = chunk.map((a) => `"${a.id}"`).join(",");
        try {
          const ansRes = await serverSupabaseRest(
            `attempts?id=in.(${encodeURIComponent(inList)})&select=id,answers`,
            { signal: AbortSignal.timeout(12_000) }
          );
          if (!ansRes.ok) continue;
          const ansRows = (await ansRes.json()) as Array<{
            id: string;
            answers?: unknown;
          }>;
          const fullAnswersMap = new Map<string, Record<string, unknown>>();
          for (const r of Array.isArray(ansRows) ? ansRows : []) {
            if (r && typeof r.id === "string" && isPlainObject(r.answers)) {
              fullAnswersMap.set(r.id, r.answers);
            }
          }

          const backfillTasks: Promise<void>[] = [];

          for (const att of chunk) {
            const fullObj = fullAnswersMap.get(att.id) ?? null;
            finishedAttemptAnswers.push({
              attemptId: att.id,
              status: att.status,
              rawAnswers: fullObj,
            });
            if (!fullObj) continue;

            const wasMissingScalarScores = needsServerScoreRecomputation(att, exam);
            const needsWrittenCount =
              typeof exam.writtenCount === "number" && exam.writtenCount > 0;
            if (!wasMissingScalarScores && !needsWrittenCount) {
              continue;
            }

            const existingMeta = isPlainObject(fullObj._meta)
              ? { ...fullObj._meta }
              : {};
            const numericAnswers: Record<string, number> = {};
            for (const [k, v] of Object.entries(fullObj)) {
              if (k !== "_meta" && typeof v === "number" && Number.isFinite(v)) {
                numericAnswers[k] = v;
              }
            }
            const answersByOptionId = isPlainObject(existingMeta.answersByOptionId)
              ? (existingMeta.answersByOptionId as Record<string, string>)
              : undefined;
            const writtenAnswers = isPlainObject(existingMeta.writtenAnswers)
              ? (existingMeta.writtenAnswers as Record<string, string>)
              : undefined;
            const writtenGrades = isPlainObject(existingMeta.writtenGrades)
              ? (existingMeta.writtenGrades as Record<string, WrittenResponseGrade>)
              : undefined;

            const summary = evaluateAttempt({
              questions: portalQuestions,
              answersByOptionId,
              answersByIndex: numericAnswers,
              writtenAnswers,
              writtenGrades,
              passingScorePercent: exam.passingScorePercent ?? 50,
              isExplicitlyFinalized:
                existingMeta.gradingStatus === "finalized" ||
                att.gradingStatus === "finalized",
              releasePolicy: exam.resultReleasePolicy,
            });

            // Always attach exact writtenGradedCount for written/mixed exams
            att.writtenGradedCount = summary.writtenGradedCount;

            if (wasMissingScalarScores) {
              att.mcqScore = summary.mcqScore;
              att.mcqMaxMarks = summary.mcqMaxMarks;
              att.mcqPercentage = summary.mcqPercentage;
              att.mcqCorrectCount = summary.mcqCorrectCount;
              att.mcqIncorrectCount = summary.mcqIncorrectCount;
              att.unansweredMcqCount = summary.unansweredMcqCount ?? 0;
              att.writtenMarksAwarded = summary.writtenMarksAwarded;
              att.writtenMaxMarks = summary.writtenMaxMarks;
              att.gradingStatus = summary.gradingStatus;
              att.resultReleaseStatus = summary.resultReleaseStatus;
              att.finalScore = summary.finalScore;
              att.finalPercentage = summary.finalPercentage;
              att.finalPassed = summary.passed;
              att.correctCount = summary.mcqCorrectCount;
              att.totalQuestions = exam.questions.length;
              att.score = summary.hasWrittenQuestions
                ? (summary.finalPercentage ?? summary.mcqPercentage)
                : summary.mcqPercentage;
              att.passed = Boolean(summary.passed);

              // Non-destructively backfill `_meta` ONLY for proven MCQ-only attempts
              // (strictly preserving all student answers and never touching written grades)
              const hasWrittenData =
                (writtenGrades && Object.keys(writtenGrades).length > 0) ||
                (writtenAnswers &&
                  Object.values(writtenAnswers).some((val) =>
                    typeof val === "string" ? val.trim().length > 0 : Boolean(val)
                  ));
              if (provenMcqOnly && !summary.hasWrittenQuestions && !hasWrittenData) {
                const patchedAnswers: Record<string, unknown> = {
                  ...fullObj,
                  _meta: {
                    ...existingMeta,
                    correctCount: summary.mcqCorrectCount,
                    totalQuestions: exam.questions.length,
                    mcqScore: summary.mcqScore,
                    mcqMaxMarks: summary.mcqMaxMarks,
                    mcqPercentage: summary.mcqPercentage,
                    mcqCorrectCount: summary.mcqCorrectCount,
                    mcqIncorrectCount: summary.mcqIncorrectCount,
                    unansweredMcqCount: summary.unansweredMcqCount ?? 0,
                    passed: Boolean(summary.passed),
                    gradingStatus: "finalized",
                    resultReleaseStatus: "released",
                    finalScore: summary.mcqScore,
                    finalPercentage: summary.mcqPercentage,
                    finalPassed: Boolean(summary.passed),
                  },
                };
                backfillTasks.push(
                  serverSupabaseRest(`attempts?id=eq.${encodeURIComponent(att.id)}`, {
                    method: "PATCH",
                    body: JSON.stringify({
                      answers: patchedAnswers,
                      score: summary.mcqPercentage,
                      updated_at: nowIso,
                    }),
                  })
                    .then(() => undefined)
                    .catch(() => undefined)
                );
              }
            }
          }

          if (backfillTasks.length > 0) {
            await Promise.allSettled(backfillTasks.slice(0, 15));
          }
        } catch {
          // Non-fatal: continue with scalar summaries
        }
      }
    }

    const questionAnalytics: ServerQuestionAnalyticsItem[] =
      computeServerQuestionAnalytics({
        questions: exam.questions,
        attemptAnswers: finishedAttemptAnswers,
      });

    // Scope students returned to ONLY those assigned to or having attempted this exam (minimal payload)
    const attemptedUids = new Set(attempts.map((a) => a.studentId));
    const assignedClassSet = new Set(exam.assignedClassIds ?? []);
    const assignedStudentSet = new Set(exam.assignedStudentIds ?? []);

    const scopedStudents: StudentRecord[] = allStudents
      .filter((u) => {
        if (attemptedUids.has(u.uid)) return true;
        if (assignedStudentSet.has(u.uid)) return true;
        if (u.classId && assignedClassSet.has(u.classId)) return true;
        return classes.some(
          (c) => assignedClassSet.has(c.id) && c.studentIds.includes(u.uid)
        );
      })
      .map((u) => {
        const cls =
          classes.find((c) => c.id === u.classId) ||
          classes.find((c) => c.studentIds.includes(u.uid));
        return {
          id: u.uid,
          studentCode: u.studentCode || `HES-${u.uid.slice(-5).toUpperCase()}`,
          name: u.name,
          email: u.email,
          classId: cls?.id ?? u.classId ?? "",
          className: cls?.name ?? u.className ?? "Unassigned",
          photoUrl: null,
          createdAt: String(u.createdAt ?? new Date().toISOString()),
        };
      });

    return NextResponse.json(
      {
        examId: exam.id,
        classes,
        students: scopedStudents,
        attempts,
        questionAnalytics,
      },
      { status: 200, headers: { "Cache-Control": "no-store, private" } }
    );
  } catch (err) {
    const status =
      err &&
      typeof err === "object" &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to load examination attempts summary.",
      },
      { status }
    );
  }
}
