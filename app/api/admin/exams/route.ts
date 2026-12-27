import { NextResponse } from "next/server";
import {
  resolveAdminEditTeacherAttribution,
  validateExamScheduleRange,
} from "@/lib/exam-scheduling";
import {
  fetchServerProfile,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";
import { dispatchExamPublishedNotifications } from "@/lib/server-notifications";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";
import { classifyExamComposition } from "@/lib/utils/exam-grading";
import { purgeExamContentEdgeCache } from "@/lib/utils/edge-cache";
import { resolveExamRetakePolicy } from "@/lib/utils/retake-policy";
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
  completion_retakes_allowed?: number | null;
  termination_retakes_allowed?: number | null;
  resume_from_terminated_question?: boolean | null;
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
    ...(() => {
      const retakePolicy = resolveExamRetakePolicy({
        completionRetakesAllowed:
          typeof row.completion_retakes_allowed === "number"
            ? row.completion_retakes_allowed
            : typeof meta.completionRetakesAllowed === "number"
              ? meta.completionRetakesAllowed
              : undefined,
        terminationRetakesAllowed:
          typeof row.termination_retakes_allowed === "number"
            ? row.termination_retakes_allowed
            : typeof meta.terminationRetakesAllowed === "number"
              ? meta.terminationRetakesAllowed
              : undefined,
        resumeFromTerminatedQuestion:
          typeof row.resume_from_terminated_question === "boolean"
            ? row.resume_from_terminated_question
            : typeof meta.resumeFromTerminatedQuestion === "boolean"
              ? meta.resumeFromTerminatedQuestion
              : undefined,
        allowRetake: typeof meta.allowRetake === "boolean" ? meta.allowRetake : undefined,
        allowRetakes: typeof meta.allowRetakes === "boolean" ? meta.allowRetakes : undefined,
        maxAttempts:
          meta.maxAttempts === null
            ? null
            : typeof meta.maxAttempts === "number"
              ? meta.maxAttempts
              : undefined,
      });
      return {
        allowRetake: retakePolicy.allowRetakes,
        allowRetakes: retakePolicy.allowRetakes,
        maxAttempts: retakePolicy.maxAttempts,
        completionRetakesAllowed: retakePolicy.completionRetakesAllowed,
        terminationRetakesAllowed: retakePolicy.terminationRetakesAllowed,
        resumeFromTerminatedQuestion: retakePolicy.resumeFromTerminatedQuestion,
      };
    })(),
    answerReviewPolicy: "scores_only",
    passingScoreVisible:
      typeof meta.passingScoreVisible === "boolean" ? meta.passingScoreVisible : true,
    instructions: Array.isArray(meta.instructions) ? meta.instructions.map(String) : undefined,
    securitySettings: isPlainObject(meta.securitySettings)
      ? (meta.securitySettings as unknown as ExamDoc["securitySettings"])
      : undefined,
    reminderSettings: isPlainObject(meta.reminderSettings)
      ? (meta.reminderSettings as unknown as ExamDoc["reminderSettings"])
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

function extractMetaFromQuestions(rawQuestions: unknown): Record<string, unknown> {
  if (isPlainObject(rawQuestions) && isPlainObject(rawQuestions._examMeta)) {
    return rawQuestions._examMeta;
  }
  if (
    Array.isArray(rawQuestions) &&
    rawQuestions.length > 0 &&
    isPlainObject(rawQuestions[0]) &&
    isPlainObject(rawQuestions[0]._examMeta)
  ) {
    return rawQuestions[0]._examMeta;
  }
  return {};
}

async function handleSaveAdminExam(req: Request, method: "POST" | "PATCH") {
  try {
    const { profile: admin } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    const body = sanitizeForPostgres(
      (await req.json().catch(() => ({}))) as Record<string, unknown>
    );
    const exam = (isPlainObject(body.exam) ? body.exam : body) as Record<string, unknown>;

    const requestedId =
      typeof exam.id === "string" && exam.id.trim() ? exam.id.trim() : "";

    // Load existing row if updating so we preserve original created_at & teacher ownership
    let existingRow: RawExamRow | null = null;
    let existingMeta: Record<string, unknown> = {};
    if (requestedId && /^[a-zA-Z0-9_.:@-]{1,128}$/.test(requestedId)) {
      const existingRes = await serverSupabaseRest(
        `exams?id=eq.${encodeURIComponent(requestedId)}&select=id,created_by,created_at,questions_meta_obj:questions->_examMeta,questions_meta_arr:questions->0->_examMeta&limit=1`,
        { signal: AbortSignal.timeout(8_000) }
      ).catch(() => null);
      if (existingRes && existingRes.ok) {
        const rows = (await existingRes.json().catch(() => [])) as RawExamRow[];
        if (Array.isArray(rows) && rows[0]) {
          existingRow = rows[0];
          existingMeta = isPlainObject(rows[0].questions_meta_obj)
            ? rows[0].questions_meta_obj
            : isPlainObject(rows[0].questions_meta_arr)
              ? rows[0].questions_meta_arr
              : extractMetaFromQuestions(rows[0].questions);
        }
      }
    }

    const isExistingExam = Boolean(existingRow);
    if (method === "PATCH" && !requestedId) {
      return NextResponse.json(
        { error: "Exam ID is required to edit an existing exam." },
        { status: 400 }
      );
    }

    const existingOwnerId =
      (typeof existingMeta.ownerTeacherId === "string" && existingMeta.ownerTeacherId.trim()) ||
      existingRow?.created_by?.trim() ||
      "";
    const existingOwnerName =
      (typeof existingMeta.ownerTeacherName === "string" &&
        existingMeta.ownerTeacherName.trim()) ||
      (typeof existingMeta.createdByName === "string" && existingMeta.createdByName.trim()) ||
      (typeof exam.ownerTeacherName === "string" && exam.ownerTeacherName.trim()) ||
      "";

    const requestedOwnerTeacherId =
      typeof exam.ownerTeacherId === "string" ? exam.ownerTeacherId.trim() : "";

    let validatedTargetTeacher: { uid: string; name: string } | null = null;
    const isReassigningOrNew =
      !isExistingExam ||
      (Boolean(requestedOwnerTeacherId) && requestedOwnerTeacherId !== existingOwnerId);

    if (isReassigningOrNew) {
      if (!requestedOwnerTeacherId) {
        return NextResponse.json(
          { error: "Select the responsible approved teacher for this exam." },
          { status: 400 }
        );
      }

      const targetTeacher = await fetchServerProfile(requestedOwnerTeacherId, {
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
          { error: "Exams can only be assigned to approved teachers." },
          { status: 400 }
        );
      }
      validatedTargetTeacher = { uid: targetTeacher.uid, name: targetTeacher.name };
    } else if (existingOwnerId && !existingOwnerName) {
      // Backfill display name cleanly when legacy exam has created_by UID only
      const existingProfile = await fetchServerProfile(existingOwnerId, {
        includeBiometrics: false,
        includePhoto: false,
      }).catch(() => null);
      if (existingProfile?.name) {
        validatedTargetTeacher = {
          uid: existingOwnerId,
          name: existingProfile.name,
        };
      }
    }

    const attribution = resolveAdminEditTeacherAttribution({
      isExistingExam,
      existingCreatedBy: existingRow?.created_by ?? null,
      existingOwnerTeacherId: existingOwnerId || null,
      existingOwnerTeacherName:
        existingOwnerName || validatedTargetTeacher?.name || null,
      existingPublishedOnBehalf: Boolean(existingMeta.publishedOnBehalfOfTeacher),
      existingCreatedByAdminId:
        typeof existingMeta.createdByAdminId === "string"
          ? existingMeta.createdByAdminId
          : null,
      requestedOwnerTeacherId: validatedTargetTeacher?.uid ?? requestedOwnerTeacherId,
      requestedOwnerTeacherName:
        validatedTargetTeacher?.name ??
        (typeof exam.ownerTeacherName === "string" ? exam.ownerTeacherName.trim() : null),
      adminUid: admin.uid,
    });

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
      requestedId ||
      `exam_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

    const existingPublishedAt =
      typeof existingMeta.publishedAt === "string" ? existingMeta.publishedAt : null;

    const meta = {
      status,
      passingScorePercent:
        typeof exam.passingScorePercent === "number" ? exam.passingScorePercent : 50,
      maxStrikes: typeof exam.maxStrikes === "number" ? exam.maxStrikes : 3,
      gracePeriodSec: typeof exam.gracePeriodSec === "number" ? exam.gracePeriodSec : 12,
      shuffleQuestions: Boolean(exam.shuffleQuestions ?? true),
      shuffleOptions: Boolean(exam.shuffleOptions ?? true),
      createdByName: attribution.ownerTeacherName,
      ownerTeacherId: attribution.ownerTeacherId,
      ownerTeacherName: attribution.ownerTeacherName,
      createdByAdminId: attribution.createdByAdminId,
      publishedByAdminId:
        status === "draft"
          ? null
          : isExistingExam
            ? typeof existingMeta.publishedByAdminId === "string"
              ? existingMeta.publishedByAdminId
              : null
            : admin.uid,
      publishedOnBehalfOfTeacher: attribution.publishedOnBehalfOfTeacher,
      lastEditedByAdminId: admin.uid,
      lastEditedByAdminName: admin.name,
      lastEditedAt: nowIso,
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
      ...(() => {
        const resolvedRetake = resolveExamRetakePolicy({
          completionRetakesAllowed:
            typeof exam.completionRetakesAllowed === "number"
              ? exam.completionRetakesAllowed
              : undefined,
          terminationRetakesAllowed:
            typeof exam.terminationRetakesAllowed === "number"
              ? exam.terminationRetakesAllowed
              : undefined,
          resumeFromTerminatedQuestion:
            typeof exam.resumeFromTerminatedQuestion === "boolean"
              ? exam.resumeFromTerminatedQuestion
              : undefined,
          allowRetake: typeof exam.allowRetake === "boolean" ? exam.allowRetake : undefined,
          allowRetakes: typeof exam.allowRetakes === "boolean" ? exam.allowRetakes : undefined,
          maxAttempts:
            exam.maxAttempts === null
              ? null
              : typeof exam.maxAttempts === "number"
                ? exam.maxAttempts
                : undefined,
        });
        return {
          allowRetake: resolvedRetake.allowRetakes,
          allowRetakes: resolvedRetake.allowRetakes,
          maxAttempts: resolvedRetake.maxAttempts,
          completionRetakesAllowed: resolvedRetake.completionRetakesAllowed,
          terminationRetakesAllowed: resolvedRetake.terminationRetakesAllowed,
          resumeFromTerminatedQuestion: resolvedRetake.resumeFromTerminatedQuestion,
        };
      })(),
      answerReviewPolicy: "scores_only",
      passingScoreVisible:
        typeof exam.passingScoreVisible === "boolean" ? exam.passingScoreVisible : true,
      instructions: Array.isArray(exam.instructions) ? exam.instructions.map(String) : undefined,
      securitySettings: exam.securitySettings,
      reminderSettings: isPlainObject(exam.reminderSettings)
        ? (exam.reminderSettings as unknown as ExamDoc["reminderSettings"])
        : {
            enableReminders: true,
            lightingReminder: true,
            headTurnReminder: true,
            frameCenterReminder: true,
          },
      publishedAt:
        status === "draft"
          ? null
          : existingPublishedAt ??
            (typeof exam.publishedAt === "string" ? exam.publishedAt : nowIso),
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

    const baseRowPayload = {
      id,
      title,
      description: typeof exam.description === "string" ? exam.description.trim() : "",
      duration_minutes:
        typeof exam.durationMinutes === "number" && exam.durationMinutes > 0
          ? Math.round(exam.durationMinutes)
          : 30,
      target_class_ids: targetClassIds,
      questions: packedQuestions,
      created_by: attribution.createdBy,
      created_at: existingRow?.created_at ?? nowIso,
      updated_at: nowIso,
    };

    const rowPayload = {
      ...baseRowPayload,
      completion_retakes_allowed: meta.completionRetakesAllowed,
      termination_retakes_allowed: meta.terminationRetakesAllowed,
      resume_from_terminated_question: meta.resumeFromTerminatedQuestion,
    };

    const safeRowPayload = sanitizeForPostgres(rowPayload);

    let saveRes = await serverSupabaseRest("exams?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(safeRowPayload),
    });

    if (!saveRes.ok && saveRes.status === 400) {
      const errTxt = await saveRes.clone().text().catch(() => "");
      if (
        errTxt.includes("42703") ||
        errTxt.includes("PGRST204") ||
        errTxt.includes("does not exist") ||
        errTxt.includes("schema cache")
      ) {
        saveRes = await serverSupabaseRest("exams?on_conflict=id", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify(sanitizeForPostgres(baseRowPayload)),
        });
      }
    }

    if (!saveRes.ok) {
      const txt = await saveRes.text().catch(() => "");
      const mappedStatus =
        saveRes.status >= 400 && saveRes.status < 500 ? saveRes.status : 502;
      return NextResponse.json(
        {
          error: `Failed to save exam (${saveRes.status}): ${txt || "Upstream database rejected the request."}`,
        },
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
          action: isExistingExam
            ? "admin_edited_exam"
            : "admin_published_exam_on_behalf",
          targetType: "exam",
          targetId: id,
          summary: isExistingExam
            ? attribution.reassigned
              ? `Administrator updated "${title}" and reassigned responsibility to ${attribution.ownerTeacherName}.`
              : `Administrator updated "${title}" (original teacher ${attribution.ownerTeacherName} preserved).`
            : `Administrator saved/published "${title}" on behalf of ${attribution.ownerTeacherName}.`,
          metadata: {
            ownerTeacherId: attribution.ownerTeacherId,
            ownerTeacherName: attribution.ownerTeacherName,
            reassigned: attribution.reassigned,
            status,
            scheduledAt: scheduleRange.scheduledAtIso,
            scheduledEndAt: scheduleRange.scheduledEndAtIso,
          },
        })
      );
    } catch (auditErr) {
      console.warn("[admin/exams] Non-fatal audit log write failed:", auditErr);
    }

    const wasAlreadyPublished =
      isExistingExam && existingMeta.status === "published";
    if (status === "published" && !wasAlreadyPublished) {
      void dispatchExamPublishedNotifications({
        examId: id,
        examTitle: title,
        durationMinutes: rowPayload.duration_minutes,
        publisherName: attribution.ownerTeacherName || admin.name,
        publisherRole: "admin",
        targetClassIds,
      }).catch(() => {});
    }

    return NextResponse.json(
      {
        id,
        ownerTeacherId: attribution.ownerTeacherId,
        ownerTeacherName: attribution.ownerTeacherName,
        reassigned: attribution.reassigned,
      },
      { status: isExistingExam ? 200 : 201 }
    );
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" ||
        err.name === "AbortError" ||
        /timeout|aborted/i.test(err.message));
    const status = isTimeout
      ? 504
      : err &&
          typeof err === "object" &&
          "status" in err &&
          typeof (err as { status?: unknown }).status === "number"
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

export async function POST(req: Request) {
  return handleSaveAdminExam(req, "POST");
}

export async function PATCH(req: Request) {
  return handleSaveAdminExam(req, "PATCH");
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
