import { NextResponse } from "next/server";
import {
  fetchClassChangeRequestsServer,
  fetchServerClasses,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const { profile } = await requireAuthorizedProfile(req, {
      allowedRoles: ["student"],
    });
    const requests = await fetchClassChangeRequestsServer(profile.uid);
    return NextResponse.json(
      { requests },
      { status: 200, headers: { "Cache-Control": "no-store, private" } }
    );
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load class change requests." },
      { status }
    );
  }
}

export async function POST(req: Request) {
  try {
    const { profile } = await requireAuthorizedProfile(req, {
      allowedRoles: ["student"],
    });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const toClassId = typeof body.toClassId === "string" ? body.toClassId.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";

    if (!toClassId) {
      return NextResponse.json(
        { error: "Target class is required." },
        { status: 400 }
      );
    }
    if (toClassId === profile.classId) {
      return NextResponse.json(
        { error: "You are already enrolled in that class." },
        { status: 400 }
      );
    }

    const { classes } = await fetchServerClasses();
    const targetClass = classes.find((c) => c.id === toClassId);
    if (!targetClass) {
      return NextResponse.json(
        { error: "Selected target class does not exist or is inactive." },
        { status: 404 }
      );
    }

    const existing = await fetchClassChangeRequestsServer(profile.uid);
    if (existing.some((r) => r.status === "pending")) {
      return NextResponse.json(
        { error: "You already have a pending class change request awaiting admin review." },
        { status: 409 }
      );
    }

    const id = `ccr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const nowIso = new Date().toISOString();

    const row = {
      id,
      student_uid: profile.uid,
      student_name: profile.name,
      from_class_id: profile.classId ?? null,
      from_class_name: profile.className ?? null,
      to_class_id: targetClass.id,
      to_class_name: targetClass.name,
      reason: reason || null,
      status: "pending",
      created_at: nowIso,
    };

    const res = await serverSupabaseRest("class_change_requests", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(row),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return NextResponse.json(
        { error: `Failed to submit request (${res.status}): ${txt}` },
        { status: 500 }
      );
    }

    await recordAuditLogServer({
      actorUid: profile.uid,
      actorRole: "student",
      actorName: profile.name,
      action: "class_change_requested",
      targetType: "class_change_request",
      targetId: id,
      summary: `${profile.name} requested transfer from "${profile.className || "Unassigned"}" to "${targetClass.name}".`,
      metadata: {
        fromClassId: profile.classId,
        toClassId: targetClass.id,
        toClassName: targetClass.name,
      },
    });

    return NextResponse.json(
      {
        request: {
          id,
          studentUid: profile.uid,
          studentName: profile.name,
          fromClassId: profile.classId ?? null,
          fromClassName: profile.className ?? null,
          toClassId: targetClass.id,
          toClassName: targetClass.name,
          reason: reason || null,
          status: "pending",
          createdAt: nowIso,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to submit class change request." },
      { status }
    );
  }
}
