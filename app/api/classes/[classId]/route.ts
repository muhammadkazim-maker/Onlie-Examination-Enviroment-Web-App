import { NextResponse } from "next/server";
import {
  clearServerProfileCache,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";

export const dynamic = "force-dynamic";

const ALLOWED_TONES = new Set([
  "indigo",
  "teal",
  "violet",
  "blue",
  "emerald",
  "amber",
]);

export async function PATCH(
  req: Request,
  context: { params: Promise<{ classId: string }> }
) {
  try {
    const { profile } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });
    const { classId } = await context.params;
    if (!classId || classId.length > 128) {
      return NextResponse.json({ error: "Invalid class ID." }, { status: 400 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const patchPayload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (typeof body.name === "string") {
      const trimmed = body.name.trim();
      if (trimmed.length < 2 || trimmed.length > 80) {
        return NextResponse.json(
          { error: "Class name must be between 2 and 80 characters." },
          { status: 400 }
        );
      }
      patchPayload.name = trimmed;
    }
    if (typeof body.section === "string") {
      patchPayload.section = body.section.trim() || null;
    }
    if (typeof body.academicYear === "string") {
      patchPayload.academic_year = body.academicYear.trim() || null;
    }
    if (typeof body.colorTone === "string" && ALLOWED_TONES.has(body.colorTone.trim())) {
      patchPayload.color_tone = body.colorTone.trim();
    }
    if (typeof body.isActive === "boolean") {
      patchPayload.is_active = body.isActive;
    }
    if (Array.isArray(body.teacherIds)) {
      patchPayload.teacher_ids = Array.from(
        new Set(body.teacherIds.map((x) => String(x).trim()).filter(Boolean))
      );
    }
    if (Array.isArray(body.subjectIds)) {
      patchPayload.subject_ids = Array.from(
        new Set(body.subjectIds.map((x) => String(x).trim()).filter(Boolean))
      );
    }

    const res = await serverSupabaseRest(
      `school_classes?id=eq.${encodeURIComponent(classId)}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(patchPayload),
      }
    );

    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return NextResponse.json(
        { error: `Failed to update class (${res.status}): ${txt}` },
        { status: 500 }
      );
    }

    const updatedRows = (await res.json()) as unknown[];
    if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
      return NextResponse.json({ error: "Class not found." }, { status: 404 });
    }

    // Keep class_name synced on student_profiles if renamed
    if (typeof patchPayload.name === "string") {
      await serverSupabaseRest(
        `student_profiles?class_id=eq.${encodeURIComponent(classId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            class_name: patchPayload.name,
            updated_at: new Date().toISOString(),
          }),
        }
      ).catch(() => {});
      clearServerProfileCache();
    }

    await recordAuditLogServer({
      actorUid: profile.uid,
      actorRole: profile.role,
      actorName: profile.name,
      action: "class_updated",
      targetType: "school_class",
      targetId: classId,
      summary: `Updated class metadata for "${classId}".`,
      metadata: patchPayload,
    });

    return NextResponse.json({ updated: updatedRows[0] }, { status: 200 });
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update class." },
      { status }
    );
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ classId: string }> }
) {
  try {
    const { profile } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });
    const { classId } = await context.params;
    if (!classId || classId.length > 128) {
      return NextResponse.json({ error: "Invalid class ID." }, { status: 400 });
    }

    const url = new URL(req.url);
    const hardDelete = url.searchParams.get("hard") === "true";

    const res = hardDelete
      ? await serverSupabaseRest(`school_classes?id=eq.${encodeURIComponent(classId)}`, {
          method: "DELETE",
        })
      : await serverSupabaseRest(`school_classes?id=eq.${encodeURIComponent(classId)}`, {
          method: "PATCH",
          body: JSON.stringify({
            is_active: false,
            updated_at: new Date().toISOString(),
          }),
        });

    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return NextResponse.json(
        { error: `Failed to remove class (${res.status}): ${txt}` },
        { status: 500 }
      );
    }

    await recordAuditLogServer({
      actorUid: profile.uid,
      actorRole: profile.role,
      actorName: profile.name,
      action: hardDelete ? "class_deleted" : "class_archived",
      targetType: "school_class",
      targetId: classId,
      summary: `${hardDelete ? "Deleted" : "Archived"} class "${classId}".`,
    });

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to remove class." },
      { status }
    );
  }
}
