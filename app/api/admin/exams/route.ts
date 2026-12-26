import { NextResponse } from "next/server";
import { validateExamScheduleRange } from "@/lib/exam-scheduling";
import {
  fetchServerProfile,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";
import { classifyExamComposition } from "@/lib/utils/exam-grading";
import { purgeExamContentEdgeCache } from "@/lib/utils/edge-cache";
import type { ExamDoc, ExamQuestion } from "@/types/exam";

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
  target_class_ids?: unknown;
}

function unpackAdminExam(
  row: RawExamRow,
  includeQuestions = true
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
  const ownerTeacherId =
    typeof meta.ownerTeacherId === "string" && meta.ownerTeacherId.trim()
      ? meta.ownerTeacherId.trim()
      : createdBy;
  const ownerTeacherName =
    typeof meta.ownerTeacherName === "string" && meta.ownerTeacherName.trim()
      ? meta.ownerTeacherName.trim()
      : typeof meta.createdByName === "string"
        ? meta.createdByName
        : null;

  return {
    id: row.id,
    title: row.title || "Untitled Exam",
    description: row.description ?? "",
    subject: typeof meta.subject === "string" ? meta.subject : "",
    syllabus: typeof meta.syllabus === "string" ? meta.syllabus : "",
    assignedClassIds: Array.isArray(meta.assignedClassIds)
      ? meta.assignedClassIds.map(String)
      : [],
    targetClassIds: Array.isArray(row.target_class_ids)
      ? row.target_class_ids.map(String)
      : Array.isArray(meta.targetClassIds)
        ? meta.targetClassIds.map(String)
        : Array.isArray(meta.assignedClassIds)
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
    allowRetake: Boolean(meta.allowRetakes ?? meta.allowRetake ?? false),
    allowRetakes: Boolean(meta.allowRetakes ?? meta.allowRetake ?? false),
    maxAttempts:
      meta.maxAttempts === null
        ? null
        : typeof meta.maxAttempts === "number"
          ? meta.maxAttempts
          : 1,
    answerReviewPolicy: "scores_only",
    passingScoreVisible:
      typeof meta.passingScoreVisible === "boolean" ? meta.passingScoreVisible : true,
    instructions: Array.isArray(meta.instructions) ? meta.instructions.map(String) : undefined,
    securitySettings: isPlainObject(meta.securitySettings)
      ? (meta.securitySettings as unknown as ExamDoc["securitySettings"])
      : undefined,
    publishedAt: typeof meta.publishedAt === "string" ? meta.publishedAt : null,
    completedAt: typeof meta.completedAt === "string" ? meta.completedAt : null,
    scheduledAt: typeof meta.scheduledAt === "string" ? meta.scheduledAt : null,
    scheduledEndAt: typeof meta.scheduledEndAt === "string" ? meta.scheduledEndAt : null,
    ownerTeacherId,
    ownerTeacherName,
    createdByAdminId:
      typeof meta.createdByAdminId === "string" ? meta.createdByAdminId : null,
    publishedByAdminId:
      typeof meta.publishedByAdminId === "string" ? meta.publishedByAdminId : null,
    publishedOnBehalfOfTeacher: Boolean(meta.publishedOnBehalfOfTeacher),
    createdBy,
    createdByName: ownerTeacherName,
    durationMinutes:
      typeof row.duration_minutes === "number" && row.duration_minutes > 0
        ? row.duration_minutes
        : 30,
    passingScorePercent:
      typeof meta.passingScorePercent === "number" ? meta.passingScorePercent : 50,
    maxStrikes: typeof meta.maxStrikes === "number" ? meta.maxStrikes : 3,
    gracePeriodSec: typeof meta.gracePeriodSec === "number" ? meta.gracePeriodSec : 12,
    status: (typeof meta.status === "string" ? meta.status : "published") as ExamDoc["status"],
    shuffleQuestions:
      typeof meta.shuffleQuestions === "boolean" ? meta.shuffleQuestions : true,
    shuffleOptions:
      typeof meta.shuffleOptions === "boolean" ? meta.shuffleOptions : true,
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

export async function GET(req: Request) {
  try {
    await requireAuthorizedProfile(req, { allowedRoles: ["admin"] });
    const url = new URL(req.url);
    const examIdParam = url.searchParams.get("examId")?.trim() || "";
    const includeQuestions =
      url.searchParams.get("includeQuestions") === "1" || Boolean(examIdParam);

    const safeExamFilter =
      examIdParam && /^[a-zA-Z0-9_.:@-]{1,128}$/.test(examIdParam)
        ? `id=eq.${encodeURIComponent(examIdParam)}&`
        : "";
    const limitClause = safeExamFilter ? "&limit=1" : "";

    let res: Response;
    if (includeQuestions) {
      res = await serverSupabaseRest(
        `exams?${safeExamFilter}select=id,title,description,duration_minutes,questions,created_by,created_at,updated_at,target_class_ids&order=created_at.desc${limitClause}`,
        { signal: AbortSignal.timeout(12_000) }
      );
    } else {
      // Lightweight PostgREST JSON path projection: fetch ONLY _examMeta, never heavy question arrays
      res = await serverSupabaseRest(
        `exams?select=id,title,description,duration_minutes,created_by,created_at,updated_at,target_class_ids,questions_meta_obj:questions->_examMeta,questions_meta_arr:questions->0->_examMeta&order=created_at.desc`,
        { signal: AbortSignal.timeout(12_000) }
      );
      if (!res.ok && res.status === 400) {
        res = await serverSupabaseRest(
          "exams?select=id,title,description,duration_minutes,created_by,created_at,updated_at,target_class_ids&order=created_at.desc",
          { signal: AbortSignal.timeout(12_000) }
        );
      }
    }

    if (!res.ok) {
      throw new Error(`Unable to load exams (${res.status}).`);
    }
    const rows = (await res.json()) as RawExamRow[];
    const exams = (Array.isArray(rows) ? rows : []).map((row) =>
      unpackAdminExam(row, includeQuestions)
    );
    return NextResponse.json(
      { exams },
      { status: 200, headers: { "Cache-Control": "no-store, private" } }
    );
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load institutional exams." },
      { status }
    );
  }
}

export async function POST(req: Request) {
  try {
    const { profile: admin } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    const body = sanitizeForPostgres(
      (await req.json().catch(() => ({}))) as Record<string, unknown>
    );
    const exam = (isPlainObject(body.exam) ? body.exam : body) as Record<string, unknown>;

    const ownerTeacherId =
      typeof exam.ownerTeacherId === "string" ? exam.ownerTeacherId.trim() : "";
    if (!ownerTeacherId) {
      return NextResponse.json(
        { error: "Select the responsible approved teacher for this exam." },
        { status: 400 }
      );
    }

    const targetTeacher = await fetchServerProfile(ownerTeacherId, {
      includeBiometrics: false,
      includePhoto: false,
    });
    if (!targetTeacher || targetTeacher.role !== "teacher") {
      return NextResponse.json(
        { error: "Selected teacher account does not exist." },
        { status: 404 }
      );
    }
    if ((targetTeacher.approvalStatus ?? "approved") !== "approved") {
      return NextResponse.json(
        { error: "Exams can only be published on behalf of approved teachers." },
        { status: 400 }
      );
    }

    const scheduleRange = validateExamScheduleRange({
      scheduledAt: typeof exam.scheduledAt === "string" ? exam.scheduledAt : null,
      scheduledEndAt:
        typeof exam.scheduledEndAt === "string" ? exam.scheduledEndAt : null,
    });
    if (!scheduleRange.valid) {
      return NextResponse.json(
        { error: scheduleRange.error || "Invalid schedule dates." },
        { status: 400 }
      );
    }

    const title = typeof exam.title === "string" ? exam.title.trim() : "";
    if (!title) {
      return NextResponse.json({ error: "Exam title is required." }, { status: 400 });
    }

    const rawQuestions = Array.isArray(exam.questions) ? exam.questions : [];
    const status =
      typeof exam.status === "string" ? exam.status : "published";
    const nowIso = new Date().toISOString();
    const id =
      typeof exam.id === "string" && exam.id.trim()
        ? exam.id.trim()
        : `exam_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

    const meta = {
      status,
      passingScorePercent:
        typeof exam.passingScorePercent === "number" ? exam.passingScorePercent : 50,
      maxStrikes: typeof exam.maxStrikes === "number" ? exam.maxStrikes : 3,
      gracePeriodSec: typeof exam.gracePeriodSec === "number" ? exam.gracePeriodSec : 12,
      shuffleQuestions: Boolean(exam.shuffleQuestions ?? true),
      shuffleOptions: Boolean(exam.shuffleOptions ?? true),
      createdByName: targetTeacher.name,
      ownerTeacherId: targetTeacher.uid,
      ownerTeacherName: targetTeacher.name,
      createdByAdminId: admin.uid,
      publishedByAdminId: status === "draft" ? null : admin.uid,
      publishedOnBehalfOfTeacher: true,
      subject: typeof exam.subject === "string" ? exam.subject.trim() : "",
      syllabus: typeof exam.syllabus === "string" ? exam.syllabus.trim() : "",
      assignedClassIds: Array.isArray(exam.assignedClassIds)
        ? exam.assignedClassIds.map(String)
        : [],
      assignedStudentIds: Array.isArray(exam.assignedStudentIds)
        ? exam.assignedStudentIds.map(String)
        : [],
      totalMarks: typeof exam.totalMarks === "number" ? exam.totalMarks : undefined,
      ...classifyExamComposition(rawQuestions as Array<Record<string, unknown>>),
      resultReleasePolicy:
        exam.resultReleasePolicy === "auto_when_complete"
          ? "auto_when_complete"
          : "mcq_immediate_final_manual",
      allowRetake: Boolean(exam.allowRetakes ?? exam.allowRetake ?? false),
      allowRetakes: Boolean(exam.allowRetakes ?? exam.allowRetake ?? false),
      maxAttempts:
        exam.maxAttempts === null
          ? null
          : typeof exam.maxAttempts === "number"
            ? exam.maxAttempts
            : 1,
      answerReviewPolicy: "scores_only",
      passingScoreVisible:
        typeof exam.passingScoreVisible === "boolean" ? exam.passingScoreVisible : true,
      instructions: Array.isArray(exam.instructions) ? exam.instructions.map(String) : undefined,
      securitySettings: exam.securitySettings,
      publishedAt: status === "draft" ? null : (exam.publishedAt ?? nowIso),
      scheduledAt: scheduleRange.scheduledAtIso,
      scheduledEndAt: scheduleRange.scheduledEndAtIso,
      sourcePdfMeta: exam.sourcePdfMeta ?? null,
    };

    const packedQuestions =
      rawQuestions.length === 0
        ? { _examMeta: meta, questions: [] }
        : rawQuestions.map((q, idx) => ({
            ...(isPlainObject(q) ? q : {}),
            ...(idx === 0 ? { _examMeta: meta } : {}),
          }));

    const targetClassIds = Array.isArray(exam.targetClassIds)
      ? exam.targetClassIds.map(String)
      : Array.isArray(exam.assignedClassIds)
        ? exam.assignedClassIds.map(String)
        : [];

    const rowPayload = {
      id,
      title,
      description: typeof exam.description === "string" ? exam.description.trim() : "",
      duration_minutes:
        typeof exam.durationMinutes === "number" && exam.durationMinutes > 0
          ? Math.round(exam.durationMinutes)
          : 30,
      target_class_ids: targetClassIds,
      questions: packedQuestions,
      created_by: targetTeacher.uid,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const safeRowPayload = sanitizeForPostgres(rowPayload);

    const saveRes = await serverSupabaseRest("exams?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(safeRowPayload),
    });

    if (!saveRes.ok) {
      const txt = await saveRes.text().catch(() => "");
      const mappedStatus =
        saveRes.status >= 400 && saveRes.status < 500 ? saveRes.status : 502;
      return NextResponse.json(
        { error: `Failed to save delegated exam (${saveRes.status}): ${txt || "Upstream database rejected the request."}` },
        { status: mappedStatus }
      );
    }

    await purgeExamContentEdgeCache(id).catch(() => {});

    try {
      await recordAuditLogServer(
        sanitizeForPostgres({
          actorUid: admin.uid,
          actorRole: admin.role,
          actorName: admin.name,
          action: "admin_published_exam_on_behalf",
          targetType: "exam",
          targetId: id,
          summary: `Administrator saved/published "${title}" on behalf of ${targetTeacher.name}.`,
          metadata: {
            ownerTeacherId: targetTeacher.uid,
            ownerTeacherName: targetTeacher.name,
            status,
            scheduledAt: scheduleRange.scheduledAtIso,
            scheduledEndAt: scheduleRange.scheduledEndAtIso,
          },
        })
      );
    } catch (auditErr) {
      console.warn("[admin/exams] Non-fatal audit log write failed:", auditErr);
    }

    return NextResponse.json({ id, ownerTeacherName: targetTeacher.name }, { status: 201 });
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError" || /timeout|aborted/i.test(err.message));
    const status = isTimeout
      ? 504
      : err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 502;
    return NextResponse.json(
      {
        error: isTimeout
          ? "Database request timed out while saving exam. Please retry."
          : err instanceof Error
            ? err.message
            : "Failed to save exam.",
      },
      { status }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const { profile: admin } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });
    const url = new URL(req.url);
    const examId = url.searchParams.get("examId")?.trim() || "";
    if (!examId) {
      return NextResponse.json({ error: "examId is required." }, { status: 400 });
    }

    await serverSupabaseRest(`violations?exam_id=eq.${encodeURIComponent(examId)}`, {
      method: "DELETE",
    });
    await serverSupabaseRest(`attempts?exam_id=eq.${encodeURIComponent(examId)}`, {
      method: "DELETE",
    });
    const delRes = await serverSupabaseRest(
      `exams?id=eq.${encodeURIComponent(examId)}`,
      { method: "DELETE" }
    );
    if (!delRes.ok) {
      return NextResponse.json(
        { error: `Failed to delete exam (${delRes.status}).` },
        { status: delRes.status >= 400 && delRes.status < 500 ? delRes.status : 502 }
      );
    }

    await purgeExamContentEdgeCache(examId).catch(() => {});

    try {
      await recordAuditLogServer({
        actorUid: admin.uid,
        actorRole: admin.role,
        actorName: admin.name,
        action: "admin_deleted_exam",
        targetType: "exam",
        targetId: examId,
        summary: `Administrator deleted exam "${examId}".`,
      });
    } catch (auditErr) {
      console.warn("[admin/exams] Non-fatal audit log delete write failed:", auditErr);
    }

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError" || /timeout|aborted/i.test(err.message));
    const status = isTimeout
      ? 504
      : err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 502;
    return NextResponse.json(
      {
        error: isTimeout
          ? "Database request timed out while deleting exam. Please retry."
          : err instanceof Error
            ? err.message
            : "Failed to delete exam.",
      },
      { status }
    );
  }
}
