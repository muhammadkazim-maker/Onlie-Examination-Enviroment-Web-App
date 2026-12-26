import { NextResponse } from "next/server";
import { getAuthorizedClassIdsForUser, isExamOwnedByTeacher } from "@/lib/exam-scheduling";
import {
  fetchServerClasses,
  fetchServerProfile,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";
import { buildAvatarUrl } from "@/lib/utils/avatar-url";
import type {
  AttemptStatus,
  ExamAttempt,
  ExamDoc,
  ExamQuestion,
  ViolationDoc,
  ViolationType,
} from "@/types/exam";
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
  questions: unknown;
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

interface RawViolationRow {
  id: string;
  attempt_id: string;
  exam_id: string;
  student_uid: string;
  student_name?: string | null;
  type: string;
  message?: string | null;
  created_at: string | null;
}

const ATTEMPT_DETAIL_COLUMNS =
  "id,exam_id,student_uid,student_name,student_email,status,strikes,identity_strikes,answers,score,termination_reason,started_at,submitted_at,updated_at";
const VIOLATION_META_COLUMNS =
  "id,attempt_id,exam_id,student_uid,student_name,type,message,created_at";

function mapExamRow(row: RawExamRow): ExamDoc {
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
        typeof cleaned.correctOptionIndex === "number" ? cleaned.correctOptionIndex : 0,
    } as ExamQuestion;
  });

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
    createdAt: row.created_at ?? Date.now(),
    updatedAt: row.updated_at ?? row.created_at ?? Date.now(),
  };
}

function mapAttemptRow(row: RawAttemptRow): ExamAttempt {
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
    questionOrder: Array.isArray(meta.questionOrder)
      ? meta.questionOrder.map(String)
      : undefined,
    optionOrders: isPlainObject(meta.optionOrders)
      ? (meta.optionOrders as Record<string, number[]>)
      : undefined,
    optionOrderByQuestionId: isPlainObject(meta.optionOrderByQuestionId)
      ? (meta.optionOrderByQuestionId as Record<string, string[]>)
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
    answersLoaded: row.answers !== undefined,
    terminationReason: row.termination_reason,
    startedAt: row.started_at ?? Date.now(),
    submittedAt: row.submitted_at,
  };
}

function mapViolationRow(row: RawViolationRow): ViolationDoc {
  const desc =
    typeof row.message === "string" && row.message.trim()
      ? row.message.trim()
      : row.type.replace(/_/g, " ");
  const isCritical =
    row.type === "identity_mismatch" ||
    row.type === "face_mismatch" ||
    row.type === "multiple_faces" ||
    row.type === "fullscreen_exit";
  const sev = isCritical ? "high" : "medium";
  return {
    id: row.id,
    attemptId: row.attempt_id,
    examId: row.exam_id,
    studentId: row.student_uid,
    studentName: row.student_name ?? "Student",
    type: row.type as ViolationType,
    description: desc,
    severity: sev,
    snapshotUrl: null,
    timestamp: row.created_at ?? Date.now(),
  };
}

export async function GET(
  req: Request,
  context: { params: Promise<{ attemptId: string }> }
) {
  try {
    const { attemptId } = await context.params;
    const { profile } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin", "teacher"],
    });

    if (!attemptId || !/^[a-zA-Z0-9_.:@-]{1,128}$/.test(attemptId)) {
      return NextResponse.json({ error: "Invalid attempt identifier." }, { status: 400 });
    }

    const attemptRes = await serverSupabaseRest(
      `attempts?id=eq.${encodeURIComponent(attemptId)}&select=${ATTEMPT_DETAIL_COLUMNS}&limit=1`,
      { signal: AbortSignal.timeout(12_000) }
    );
    const attemptRows = attemptRes.ok
      ? ((await attemptRes.json()) as RawAttemptRow[])
      : [];
    const attemptRow = attemptRows[0];
    if (!attemptRow) {
      return NextResponse.json({ error: "Attempt not found." }, { status: 404 });
    }

    const studentUid = attemptRow.student_uid;
    const [{ classes }, stuProfile, examRes, vioRes] = await Promise.all([
      fetchServerClasses(),
      fetchServerProfile(studentUid, {
        includeBiometrics: false,
        includePhoto: false,
      }),
      serverSupabaseRest(
        `exams?id=eq.${encodeURIComponent(attemptRow.exam_id)}&select=id,title,description,duration_minutes,questions,created_by,created_at,updated_at&limit=1`,
        { signal: AbortSignal.timeout(12_000) }
      ),
      serverSupabaseRest(
        `violations?attempt_id=eq.${encodeURIComponent(attemptId)}&select=${VIOLATION_META_COLUMNS}&order=created_at.asc&limit=200`,
        { signal: AbortSignal.timeout(12_000) }
      ),
    ]);

    const examRows = examRes.ok ? ((await examRes.json()) as RawExamRow[]) : [];
    const examRow = examRows[0];
    if (!examRow) {
      return NextResponse.json(
        { error: "Parent examination record not found." },
        { status: 404 }
      );
    }

    const exam = mapExamRow(examRow);

    if (profile.role !== "admin") {
      const ownsExam = isExamOwnedByTeacher(exam, profile.uid);
      if (!ownsExam) {
        const allowedClassIds = getAuthorizedClassIdsForUser(profile, classes);
        const scopedClasses = classes.filter((c) => allowedClassIds.has(c.id));
        const inAuthorizedClass =
          (stuProfile?.classId && allowedClassIds.has(stuProfile.classId)) ||
          scopedClasses.some((c) => c.studentIds.includes(studentUid));

        if (!inAuthorizedClass) {
          return NextResponse.json(
            { error: "This student attempt falls outside your authorized exam or class roster." },
            { status: 403 }
          );
        }
      }
    }

    const attempt = mapAttemptRow(attemptRow);
    const vioRows = vioRes.ok ? ((await vioRes.json()) as RawViolationRow[]) : [];
    const violations = (Array.isArray(vioRows) ? vioRows : []).map(mapViolationRow);

    const matchedClass =
      classes.find((c) => c.id === stuProfile?.classId) ||
      classes.find((c) => c.studentIds.includes(studentUid));

    const student: StudentRecord = {
      id: studentUid,
      studentCode:
        stuProfile?.studentCode || `HES-${studentUid.slice(-5).toUpperCase()}`,
      name: stuProfile?.name || attempt.studentName || "Student",
      email: stuProfile?.email || attempt.studentEmail || "",
      phone: stuProfile?.phone ?? null,
      phoneVerified: Boolean(stuProfile?.phoneVerified),
      fatherName: stuProfile?.fatherName ?? null,
      fatherPhone: stuProfile?.fatherPhone ?? null,
      fatherPhoneVerified: Boolean(stuProfile?.fatherPhoneVerified),
      dob: stuProfile?.dob ?? null,
      classId: matchedClass?.id ?? stuProfile?.classId ?? "",
      className: matchedClass?.name ?? stuProfile?.className ?? "Unassigned",
      photoUrl: buildAvatarUrl(studentUid),
      createdAt: String(stuProfile?.createdAt ?? new Date().toISOString()),
    };

    const canEditGrades =
      profile.role === "admin" || isExamOwnedByTeacher(exam, profile.uid);

    return NextResponse.json(
      {
        attempt,
        exam,
        student,
        violations,
        canEditGrades,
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
          err instanceof Error ? err.message : "Failed to load read-only attempt report.",
      },
      { status }
    );
  }
}
