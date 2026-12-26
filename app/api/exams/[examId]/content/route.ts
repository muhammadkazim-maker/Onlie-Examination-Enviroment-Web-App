import { NextResponse } from "next/server";
import { sanitizeExamForStudentActiveAttempt } from "@/lib/academic-analytics";
import { isStudentAssignedToExam } from "@/lib/exam-availability";
import { isExamOwnedByTeacher } from "@/lib/exam-scheduling";
import { requireAuthorizedProfile } from "@/lib/server-auth";
import {
  fetchAuthoritativeExamById,
  isSupabaseServerConfigured,
  isValidRecordId,
} from "@/lib/server-student-exams";
import {
  buildEdgeCacheJsonResponse,
  buildExamContentCacheRequest,
  getCloudflareEdgeCache,
  purgeExamContentEdgeCache,
} from "@/lib/utils/edge-cache";
import type { ExamDoc } from "@/types/exam";

export const dynamic = "force-dynamic";

const EXAM_CONTENT_CACHE_TTL_SEC = 120;

export async function GET(
  req: Request,
  context: { params: Promise<{ examId: string }> }
) {
  try {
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

    // 1. Always verify Firebase auth token and profile BEFORE reading cached content
    const { profile } = await requireAuthorizedProfile(req);
    const isStaff = profile.role === "admin" || profile.role === "teacher";
    const audience = isStaff ? "staff" : "student";
    const url = new URL(req.url);
    const versionParam = url.searchParams.get("v");

    // 2. Check Cloudflare Edge Cache (audience-isolated: student payloads NEVER carry answer keys)
    const edgeCache = getCloudflareEdgeCache();
    const audienceCacheReq = edgeCache
      ? buildExamContentCacheRequest(examId, audience, versionParam)
      : null;

    let examPayload: ExamDoc | null = null;
    if (edgeCache && audienceCacheReq) {
      try {
        const hit = await edgeCache.match(audienceCacheReq);
        if (hit) {
          const parsed = (await hit.json()) as ExamDoc | { exam?: ExamDoc };
          const candidate =
            parsed && typeof parsed === "object" && "exam" in parsed && parsed.exam
              ? parsed.exam
              : (parsed as ExamDoc);
          if (candidate && candidate.id === examId) {
            examPayload = candidate;
          }
        }
      } catch {
        // Safe no-op in local Node/dev
      }
    }

    if (!examPayload) {
      const fullExam = await fetchAuthoritativeExamById(examId, {
        skipEdgeCache: Boolean(url.searchParams.get("refresh") === "1"),
      });
      if (!fullExam) {
        return NextResponse.json(
          { error: "Exam not found." },
          { status: 404, headers: { "Cache-Control": "private, no-store" } }
        );
      }

      // Enforce ownership/assignment BEFORE populating or returning payload
      if (profile.role === "teacher" && !isExamOwnedByTeacher(fullExam, profile.uid)) {
        return NextResponse.json(
          { error: "You do not have permission to view this examination." },
          { status: 403, headers: { "Cache-Control": "private, no-store" } }
        );
      }
      if (
        profile.role === "student" &&
        !isStudentAssignedToExam(fullExam, {
          uid: profile.uid,
          classId: profile.classId,
        })
      ) {
        return NextResponse.json(
          { error: "You are not assigned to this examination." },
          { status: 403, headers: { "Cache-Control": "private, no-store" } }
        );
      }
      if (
        profile.role === "student" &&
        fullExam.status !== "published" &&
        fullExam.status !== "scheduled" &&
        fullExam.status !== "in_progress" &&
        fullExam.status !== "completed"
      ) {
        return NextResponse.json(
          { error: "This examination is not currently available." },
          { status: 403, headers: { "Cache-Control": "private, no-store" } }
        );
      }

      examPayload = isStaff
        ? fullExam
        : sanitizeExamForStudentActiveAttempt(fullExam);

      if (edgeCache && audienceCacheReq) {
        try {
          await edgeCache.put(
            audienceCacheReq,
            buildEdgeCacheJsonResponse(examPayload, EXAM_CONTENT_CACHE_TTL_SEC)
          );
        } catch {
          // Non-blocking edge cache store
        }
      }
    } else {
      // Re-verify per-user access on every cache hit
      if (profile.role === "teacher" && !isExamOwnedByTeacher(examPayload, profile.uid)) {
        return NextResponse.json(
          { error: "You do not have permission to view this examination." },
          { status: 403, headers: { "Cache-Control": "private, no-store" } }
        );
      }
      if (
        profile.role === "student" &&
        !isStudentAssignedToExam(examPayload, {
          uid: profile.uid,
          classId: profile.classId,
        })
      ) {
        return NextResponse.json(
          { error: "You are not assigned to this examination." },
          { status: 403, headers: { "Cache-Control": "private, no-store" } }
        );
      }
    }

    return NextResponse.json(
      { exam: examPayload },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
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
      { error: err instanceof Error ? err.message : "Failed to load exam content." },
      { status, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ examId: string }> }
) {
  try {
    const { profile } = await requireAuthorizedProfile(req, {
      allowedRoles: ["teacher", "admin"],
    });
    const { examId } = await context.params;
    if (!isValidRecordId(examId)) {
      return NextResponse.json({ error: "Invalid exam ID." }, { status: 400 });
    }
    if (profile.role === "teacher") {
      const existing = await fetchAuthoritativeExamById(examId, { skipEdgeCache: true }).catch(
        () => null
      );
      if (existing && !isExamOwnedByTeacher(existing, profile.uid)) {
        return NextResponse.json({ error: "Forbidden." }, { status: 403 });
      }
    }
    await purgeExamContentEdgeCache(examId);
    return NextResponse.json(
      { purged: true },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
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
      { error: err instanceof Error ? err.message : "Failed to purge exam cache." },
      { status }
    );
  }
}
