import { NextResponse } from "next/server";
import { sanitizeExamForStudentActiveAttempt } from "@/lib/academic-analytics";
import {
  fetchAllServerProfiles,
  fetchServerClasses,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";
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
  answers: unknown;
  score: number | string | null;
  termination_reason: string | null;
  started_at: string | null;
  submitted_at: string | null;
  updated_at: string | null;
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

  const questionCount = includeQuestions
    ? questions.length
    : typeof meta.questionCount === "number"
      ? meta.questionCount
      : rawList.length > 0
        ? rawList.length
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
  return {
    id: row.id,
    examId: row.exam_id,
    examTitle: typeof meta.examTitle === "string" ? meta.examTitle : undefined,
    attemptNumber: typeof meta.attemptNumber === "number" ? meta.attemptNumber : 1,
    studentId: row.student_uid,
    studentName: row.student_name ?? "Student",
    studentEmail: row.student_email ?? "",
    status: (row.status || "in_progress") as AttemptStatus,
    answers,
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
      typeof meta.mcqCorrectCount === "number"
        ? meta.mcqCorrectCount
        : typeof meta.correctCount === "number"
          ? meta.correctCount
          : undefined,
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
    finalizedBy: typeof meta.finalizedBy === "string" ? meta.finalizedBy : null,
    finalizedByName:
      typeof meta.finalizedByName === "string" ? meta.finalizedByName : null,
    finalizedAt: typeof meta.finalizedAt === "string" ? meta.finalizedAt : null,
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
    identityStrikes: typeof row.identity_strikes === "number" ? row.identity_strikes : 0,
    violationLog: Array.isArray(meta.violationLog)
      ? (meta.violationLog as ExamAttempt["violationLog"])
      : [],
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

    const [{ classes }, allUsers, initialExamsRes, attemptsRes] = await Promise.all([
      fetchServerClasses(),
      fetchAllServerProfiles("student", {
        includeBiometrics: false,
        includePhoto: false,
      }),
      serverSupabaseRest(examQuery, { signal: AbortSignal.timeout(12_000) }),
      serverSupabaseRest(
        "attempts?select=id,exam_id,student_uid,student_name,student_email,status,strikes,identity_strikes,answers,score,termination_reason,started_at,submitted_at&order=started_at.desc",
        { signal: AbortSignal.timeout(12_000) }
      ),
    ]);

    let examsRes = initialExamsRes;
    if (!includeQuestions && !examsRes.ok && examsRes.status === 400) {
      examsRes = await serverSupabaseRest(
        "exams?select=id,title,description,duration_minutes,questions,created_by,created_at,updated_at&order=created_at.desc",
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
    const scopedAttempts = (Array.isArray(rawAttempts) ? rawAttempts : [])
      .map(mapAttemptRowBasic)
      .filter((a) => profile.role === "admin" || allowedStudentSet.has(a.studentId));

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
