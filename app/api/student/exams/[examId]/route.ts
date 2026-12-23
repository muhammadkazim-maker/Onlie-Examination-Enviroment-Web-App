import { NextResponse } from "next/server";
import { verifyBearerRequest } from "@/lib/server-auth";
import {
  fetchSanitizedExamForStudent,
  isSupabaseServerConfigured,
  isValidRecordId,
} from "@/lib/server-student-exams";

export const dynamic = "force-dynamic";

export async function GET(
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

  let uid: string;
  try {
    const identity = await verifyBearerRequest(req);
    uid = identity.uid;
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
    const exam = await fetchSanitizedExamForStudent(examId, uid);
    if (!exam) {
      return NextResponse.json(
        { error: "Exam not found or not available." },
        { status: 404 }
      );
    }
    return NextResponse.json(
      { exam },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store, private",
        },
      }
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
        error: err instanceof Error ? err.message : "Failed to load exam.",
      },
      { status }
    );
  }
}
