import { NextResponse } from "next/server";
import {
  fetchClassChangeRequestsServer,
  fetchServerClasses,
  fetchServerProfile,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
  upsertServerProfile,
} from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireAuthorizedProfile(req, { allowedRoles: ["admin"] });
    const requests = await fetchClassChangeRequestsServer();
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
      { error: err instanceof Error ? err.message : "Failed to fetch class change requests." },
      { status }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const { profile: admin } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
    const decision = body.decision === "approve" ? "approved" : body.decision === "reject" ? "rejected" : null;
    const reviewNotes =
      typeof body.reviewNotes === "string" ? body.reviewNotes.trim().slice(0, 500) : "";

    if (!requestId || !decision) {
      return NextResponse.json(
        { error: "requestId and decision ('approve' | 'reject') are required." },
        { status: 400 }
      );
    }

    const allRequests = await fetchClassChangeRequestsServer();
    const targetReq = allRequests.find((r) => r.id === requestId);
    if (!targetReq) {
      return NextResponse.json(
        { error: "Class change request not found." },
        { status: 404 }
      );
    }
    if (targetReq.status !== "pending") {
      return NextResponse.json(
        { error: "This request has already been reviewed." },
        { status: 409 }
      );
    }

    const nowIso = new Date().toISOString();

    if (decision === "approved") {
      const [{ classes }, student] = await Promise.all([
        fetchServerClasses(),
        fetchServerProfile(targetReq.studentUid, {
          includeBiometrics: false,
          includePhoto: false,
        }),
      ]);
      const targetClass = classes.find((c) => c.id === targetReq.toClassId);
      if (!targetClass) {
        return NextResponse.json(
          { error: "Target class no longer exists or is inactive." },
          { status: 404 }
        );
      }

      if (!student) {
        return NextResponse.json({ error: "Student profile not found." }, { status: 404 });
      }

      const rosterUpdates: Array<Promise<unknown>> = [];
      if (targetReq.fromClassId) {
        const prevClass = classes.find((c) => c.id === targetReq.fromClassId);
        if (prevClass) {
          rosterUpdates.push(
            serverSupabaseRest(
              `school_classes?id=eq.${encodeURIComponent(prevClass.id)}`,
              {
                method: "PATCH",
                body: JSON.stringify({
                  student_ids: (prevClass.studentIds ?? []).filter(
                    (id) => id !== targetReq.studentUid
                  ),
                  updated_at: nowIso,
                }),
              }
            ).catch(() => {})
          );
        }
      }

      rosterUpdates.push(
        serverSupabaseRest(
          `school_classes?id=eq.${encodeURIComponent(targetClass.id)}`,
          {
            method: "PATCH",
            body: JSON.stringify({
              student_ids: Array.from(
                new Set([...(targetClass.studentIds ?? []), targetReq.studentUid])
              ),
              updated_at: nowIso,
            }),
          }
        ).catch(() => {})
      );

      await Promise.all([
        ...rosterUpdates,
        upsertServerProfile(
          {
            ...student,
            classId: targetClass.id,
            className: targetClass.name,
          },
          { updateBiometrics: false, updatePhoto: false }
        ),
      ]);
    }

    const patchRes = await serverSupabaseRest(
      `class_change_requests?id=eq.${encodeURIComponent(requestId)}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          status: decision,
          reviewed_by: admin.uid,
          reviewed_by_name: admin.name,
          reviewed_at: nowIso,
          review_notes: reviewNotes || null,
        }),
      }
    );

    if (!patchRes.ok) {
      return NextResponse.json(
        { error: `Failed to update request (${patchRes.status}).` },
        { status: 500 }
      );
    }

    await recordAuditLogServer({
      actorUid: admin.uid,
      actorRole: admin.role,
      actorName: admin.name,
      action:
        decision === "approved"
          ? "class_change_approved"
          : "class_change_rejected",
      targetType: "class_change_request",
      targetId: requestId,
      summary: `${decision === "approved" ? "Approved" : "Rejected"} class change for ${targetReq.studentName} to ${targetReq.toClassName || targetReq.toClassId}.`,
      metadata: {
        studentUid: targetReq.studentUid,
        fromClassId: targetReq.fromClassId,
        toClassId: targetReq.toClassId,
        reviewNotes,
      },
    });

    return NextResponse.json({ status: decision }, { status: 200 });
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to review class change request." },
      { status }
    );
  }
}
