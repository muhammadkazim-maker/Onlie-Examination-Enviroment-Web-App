import { NextResponse } from "next/server";
import {
  fetchSanitizedExamForStudent,
  isSupabaseServerConfigured,
  isValidRecordId,
} from "@/lib/server-student-exams";

export async function GET(
  _req: Request,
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
  try {
    const exam = await fetchSanitizedExamForStudent(examId);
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
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to load exam.",
      },
      { status: 500 }
    );
  }
}
