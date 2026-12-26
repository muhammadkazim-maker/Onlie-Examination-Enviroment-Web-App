import { NextResponse } from "next/server";
import { fetchServerProfile, verifyBearerRequest } from "@/lib/server-auth";
import { dispatchExamCompletedNotifications } from "@/lib/server-notifications";
import {
  gradeAndSubmitStudentAttemptServer,
  isSupabaseServerConfigured,
  isValidRecordId,
} from "@/lib/server-student-exams";
import type { AttemptStatus, ExamAttempt } from "@/types/exam";

const ALLOWED_STATUSES = new Set<string>([
  "submitted",
  "terminated",
  "terminated_violation",
  "auto_submitted",
  "forced_submit",
]);

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ attemptId: string }> }
) {
  const { attemptId } = await context.params;
  if (!isValidRecordId(attemptId)) {
    return NextResponse.json({ error: "Invalid attempt ID." }, { status: 400 });
  }
  if (!isSupabaseServerConfigured()) {
    return NextResponse.json(
      { error: "Server backend unavailable.", fallback: "client" },
      { status: 503 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const examId = typeof body.examId === "string" ? body.examId.trim() : "";
  const studentUid = typeof body.studentUid === "string" ? body.studentUid.trim() : "";
  const status = typeof body.status === "string" ? body.status : "submitted";

  if (!isValidRecordId(examId) || !isValidRecordId(studentUid)) {
    return NextResponse.json(
      { error: "Valid examId and studentUid are required." },
      { status: 400 }
    );
  }

  try {
    const identity = await verifyBearerRequest(req);
    if (identity.uid !== studentUid) {
      return NextResponse.json(
        { error: "Authenticated user does not match studentUid." },
        { status: 403 }
      );
    }
  } catch (authErr) {
    const statusCode =
      authErr &&
      typeof authErr === "object" &&
      "status" in authErr &&
      typeof (authErr as { status?: unknown }).status === "number"
        ? (authErr as { status: number }).status
        : 401;
    return NextResponse.json(
      { error: authErr instanceof Error ? authErr.message : "Unauthorized." },
      { status: statusCode }
    );
  }

  if (!ALLOWED_STATUSES.has(status)) {
    return NextResponse.json({ error: "Invalid submission status." }, { status: 400 });
  }

  const answers: Record<string, number> = {};
  if (body.answers && typeof body.answers === "object" && !Array.isArray(body.answers)) {
    for (const [k, v] of Object.entries(body.answers as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) answers[k] = v;
    }
  }

  const answersByOptionId: Record<string, string> = {};
  if (
    body.answersByOptionId &&
    typeof body.answersByOptionId === "object" &&
    !Array.isArray(body.answersByOptionId)
  ) {
    for (const [k, v] of Object.entries(body.answersByOptionId as Record<string, unknown>)) {
      if (typeof v === "string") answersByOptionId[k] = v;
    }
  }

  const writtenAnswers: Record<string, string> = {};
  if (
    body.writtenAnswers &&
    typeof body.writtenAnswers === "object" &&
    !Array.isArray(body.writtenAnswers)
  ) {
    for (const [k, v] of Object.entries(body.writtenAnswers as Record<string, unknown>)) {
      if (typeof v === "string") writtenAnswers[k] = v;
    }
  }

  try {
    const summary = await gradeAndSubmitStudentAttemptServer({
      attemptId,
      examId,
      studentUid,
      answers,
      answersByOptionId,
      writtenAnswers,
      status: status as Extract<
        AttemptStatus,
        "submitted" | "terminated" | "terminated_violation" | "auto_submitted" | "forced_submit"
      >,
      terminatedReason:
        typeof body.terminatedReason === "string" ? body.terminatedReason : undefined,
      strikes: typeof body.strikes === "number" ? body.strikes : undefined,
      faceStrikes: typeof body.faceStrikes === "number" ? body.faceStrikes : undefined,
      audioStrikes: typeof body.audioStrikes === "number" ? body.audioStrikes : undefined,
      deviceStrikes: typeof body.deviceStrikes === "number" ? body.deviceStrikes : undefined,
      locationStrikes:
        typeof body.locationStrikes === "number" ? body.locationStrikes : undefined,
      identityStrikes:
        typeof body.identityStrikes === "number" ? body.identityStrikes : undefined,
      violationLog: Array.isArray(body.violationLog)
        ? (body.violationLog as ExamAttempt["violationLog"])
        : undefined,
      lastQuestionIndex:
        typeof body.lastQuestionIndex === "number" && Number.isFinite(body.lastQuestionIndex)
          ? Math.max(0, Math.floor(body.lastQuestionIndex))
          : undefined,
      remainingSeconds:
        typeof body.remainingSeconds === "number" && Number.isFinite(body.remainingSeconds)
          ? Math.max(0, Math.floor(body.remainingSeconds))
          : undefined,
    });

    void (async () => {
      try {
        const studentProfile = await fetchServerProfile(studentUid, {
          includeBiometrics: false,
          includePhoto: false,
        });
        const awaitingGrading =
          summary.gradingStatus === "awaiting_manual_grading" ||
          summary.hasWrittenQuestions === true;
        const totalMarks =
          (typeof summary.mcqMaxMarks === "number" ? summary.mcqMaxMarks : 0) +
          (typeof summary.writtenMaxMarks === "number"
            ? summary.writtenMaxMarks
            : 0);
        await dispatchExamCompletedNotifications({
          examId,
          attemptId,
          studentName: studentProfile?.name || "Student",
          obtainedMarks:
            typeof summary.finalScore === "number"
              ? summary.finalScore
              : summary.mcqScore,
          totalMarks,
          percentage:
            typeof summary.finalPercentage === "number"
              ? summary.finalPercentage
              : summary.score,
          awaitingGrading,
        });
      } catch {
        // Non-blocking
      }
    })();

    return NextResponse.json(summary, {
      status: 200,
      headers: { "Cache-Control": "no-store, private" },
    });
  } catch (err) {
    const errStatus =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to grade submission.",
      },
      { status: errStatus }
    );
  }
}
