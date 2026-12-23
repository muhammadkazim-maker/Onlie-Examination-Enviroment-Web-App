import { NextResponse } from "next/server";
import { verifyBearerRequest } from "@/lib/server-auth";
import {
  isSupabaseServerConfigured,
  isValidRecordId,
  startOrResumeStudentAttemptServer,
} from "@/lib/server-student-exams";
import type { BaselineLocation } from "@/types/exam";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ examId: string }> }
) {
  const { examId } = await context.params;
  if (!isValidRecordId(examId)) {
    return NextResponse.json({ error: "Invalid exam ID." }, { status: 400 });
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

  const studentUid = typeof body.studentUid === "string" ? body.studentUid.trim() : "";
  if (!isValidRecordId(studentUid)) {
    return NextResponse.json({ error: "Authenticated student ID is required." }, { status: 400 });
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
    const status =
      authErr &&
      typeof authErr === "object" &&
      "status" in authErr &&
      typeof (authErr as { status?: unknown }).status === "number"
        ? (authErr as { status: number }).status
        : 401;
    return NextResponse.json(
      { error: authErr instanceof Error ? authErr.message : "Unauthorized." },
      { status }
    );
  }

  try {
    const result = await startOrResumeStudentAttemptServer({
      examId,
      studentUid,
      studentName: typeof body.studentName === "string" ? body.studentName : "Student",
      studentEmail: typeof body.studentEmail === "string" ? body.studentEmail : "",
      studentPhotoUrl:
        typeof body.studentPhotoUrl === "string" ? body.studentPhotoUrl : null,
      baselineLocation:
        body.baselineLocation && typeof body.baselineLocation === "object"
          ? (body.baselineLocation as BaselineLocation)
          : null,
    });

    return NextResponse.json(result, {
      status: result.isResumed ? 200 : 201,
      headers: { "Cache-Control": "no-store, private" },
    });
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Unable to start exam attempt.",
      },
      { status }
    );
  }
}
