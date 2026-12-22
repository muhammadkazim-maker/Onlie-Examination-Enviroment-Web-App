import { NextResponse } from "next/server";
import {
  fetchServerClasses,
  fetchServerProfile,
  getSupabaseServerCredentials,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
  verifyBearerRequest,
} from "@/lib/server-auth";
import type { SchoolClass } from "@/types/teacher-portal";

export const dynamic = "force-dynamic";

const ALLOWED_TONES = new Set([
  "indigo",
  "teal",
  "violet",
  "blue",
  "emerald",
  "amber",
]);

export async function GET(req: Request) {
  if (!getSupabaseServerCredentials()) {
    return NextResponse.json(
      { classes: [], configured: false, schemaMissing: false },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  let callerRole: string | null = null;
  if (req.headers.get("authorization")) {
    try {
      const identity = await verifyBearerRequest(req);
      const profile = await fetchServerProfile(identity.uid, {
        includeBiometrics: false,
        includePhoto: false,
      });
      callerRole = profile?.role ?? null;
    } catch {
      callerRole = null;
    }
  }

  try {
    const { classes, schemaMissing } = await fetchServerClasses();
    const isStaff = callerRole === "admin" || callerRole === "teacher";

    const payload = classes.map((cls) => ({
      id: cls.id,
      name: cls.name,
      section: cls.section ?? "",
      academicYear: cls.academicYear ?? "",
      colorTone: cls.colorTone ?? "indigo",
      isActive: cls.isActive !== false,
      studentCount: cls.studentIds.length,
      ...(isStaff
        ? {
            teacherId: cls.teacherId,
            teacherIds: cls.teacherIds ?? [],
            subjectIds: cls.subjectIds ?? [],
            studentIds: cls.studentIds,
            createdAt: cls.createdAt,
            updatedAt: cls.updatedAt,
          }
        : {}),
    }));

    const subjectSet = new Set<string>();
    for (const cls of classes) {
      for (const s of cls.subjectIds ?? []) {
        const clean = String(s ?? "").replace(/\s+/g, " ").trim();
        if (clean) subjectSet.add(clean);
      }
    }

    return NextResponse.json(
      {
        classes: payload,
        subjects: Array.from(subjectSet).sort((a, b) => a.localeCompare(b)),
        configured: true,
        schemaMissing,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load classes." },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const { profile } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const section = typeof body.section === "string" ? body.section.trim() : "";
    const academicYear =
      typeof body.academicYear === "string"
        ? body.academicYear.trim()
        : `${new Date().getFullYear()}-${new Date().getFullYear() + 1}`;
    const rawTone = typeof body.colorTone === "string" ? body.colorTone.trim() : "indigo";
    const colorTone = ALLOWED_TONES.has(rawTone)
      ? (rawTone as SchoolClass["colorTone"])
      : "indigo";

    if (!name || name.length < 2 || name.length > 80) {
      return NextResponse.json(
        { error: "Class name must be between 2 and 80 characters." },
        { status: 400 }
      );
    }

    const teacherIds = Array.isArray(body.teacherIds)
      ? Array.from(new Set(body.teacherIds.map((x) => String(x).trim()).filter(Boolean)))
      : [];
    const subjectIds = Array.isArray(body.subjectIds)
      ? Array.from(new Set(body.subjectIds.map((x) => String(x).trim()).filter(Boolean)))
      : [];

    const id = `cls_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const nowIso = new Date().toISOString();

    const row = {
      id,
      name,
      section: section || null,
      academic_year: academicYear || null,
      color_tone: colorTone,
      teacher_ids: teacherIds,
      subject_ids: subjectIds,
      student_ids: [],
      is_active: true,
      created_by: profile.uid,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const res = await serverSupabaseRest("school_classes", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(row),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return NextResponse.json(
        { error: `Failed to create class (${res.status}): ${txt}` },
        { status: res.status === 404 ? 503 : 500 }
      );
    }

    await recordAuditLogServer({
      actorUid: profile.uid,
      actorRole: profile.role,
      actorName: profile.name,
      action: "class_created",
      targetType: "school_class",
      targetId: id,
      summary: `Created class "${name}${section ? ` (${section})` : ""}".`,
      metadata: { name, section, academicYear, teacherIds, subjectIds },
    });

    const created: SchoolClass = {
      id,
      name,
      section: section || undefined,
      academicYear: academicYear || undefined,
      colorTone,
      teacherId: teacherIds[0],
      teacherIds,
      subjectIds,
      studentIds: [],
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    return NextResponse.json({ schoolClass: created }, { status: 201 });
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create class." },
      { status }
    );
  }
}
