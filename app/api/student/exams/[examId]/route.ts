import { NextResponse } from "next/server";
import { verifyBearerRequest } from "@/lib/server-auth";
import {
  fetchSanitizedExamForStudent,
  isSupabaseServerConfigured,
  isValidRecordId,
} from "@/lib/server-student-exams";

import {
  buildEdgeCacheJsonResponse,
  buildExamContentCacheRequest,
  getCloudflareEdgeCache,
} from "@/lib/utils/edge-cache";
import { isStudentAssignedToExam } from "@/lib/exam-availability";
import { fetchServerProfile } from "@/lib/server-auth";
import type { ExamDoc } from "@/types/exam";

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
    const edgeCache = getCloudflareEdgeCache();
    const cacheReq = edgeCache
      ? buildExamContentCacheRequest(examId, "student")
      : null;

    let cachedStudentExam: ExamDoc | null = null;
    if (edgeCache && cacheReq) {
      try {
        const hit = await edgeCache.match(cacheReq);
        if (hit) {
          const parsed = (await hit.json()) as { exam?: ExamDoc };
          if (parsed?.exam && parsed.exam.id === examId) {
            cachedStudentExam = parsed.exam;
          }
        }
      } catch {
        // Safe no-op in local Node/dev
      }
    }

    if (cachedStudentExam) {
      const studentProfile = await fetchServerProfile(uid).catch(() => null);
      if (studentProfile) {
        if (
          studentProfile.approvalStatus === "suspended" ||
          studentProfile.approvalStatus === "rejected"
        ) {
          return NextResponse.json(
            {
              error:
                "Your account access has been suspended or disabled by an administrator.",
            },
            { status: 403 }
          );
        }
        if (
          studentProfile.role === "student" &&
          !isStudentAssignedToExam(cachedStudentExam, {
            uid: studentProfile.uid,
            classId: studentProfile.classId,
          })
        ) {
          return NextResponse.json(
            { error: "You are not assigned to this examination." },
            { status: 403 }
          );
        }
      }
      return NextResponse.json(
        { exam: cachedStudentExam },
        { status: 200, headers: { "Cache-Control": "no-store, private" } }
      );
    }

    const exam = await fetchSanitizedExamForStudent(examId, uid);
    if (!exam) {
      return NextResponse.json(
        { error: "Exam not found or not available." },
        { status: 404 }
      );
    }

    if (edgeCache && cacheReq) {
      try {
        await edgeCache.put(cacheReq, buildEdgeCacheJsonResponse({ exam }, 120));
      } catch {
        // Non-blocking edge cache store
      }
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
