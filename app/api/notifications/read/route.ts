import { NextResponse } from "next/server";
import type { NotificationRole } from "@/lib/notifications";
import { fetchServerProfile, verifyBearerRequest } from "@/lib/server-auth";
import { markNotificationsReadForUser } from "@/lib/server-notifications";

export const dynamic = "force-dynamic";

export async function PATCH(req: Request) {
  try {
    const identity = await verifyBearerRequest(req);
    const profile = await fetchServerProfile(identity.uid, {
      includeBiometrics: false,
      includePhoto: false,
    });
    if (!profile) {
      return NextResponse.json(
        { error: "Account profile not found." },
        { status: 403 }
      );
    }

    const role: NotificationRole =
      profile.role === "admin" || profile.role === "teacher"
        ? profile.role
        : "student";

    const body = (await req.json().catch(() => ({}))) as {
      notificationId?: string;
      markAll?: boolean;
    };

    const result = await markNotificationsReadForUser({
      uid: profile.uid,
      role,
      classId: profile.classId ?? null,
      notificationId:
        typeof body.notificationId === "string" ? body.notificationId : null,
      markAll: Boolean(body.markAll),
    });

    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    const status =
      typeof (err as { status?: unknown })?.status === "number"
        ? (err as { status: number }).status
        : 500;
    if (status === 401 || status === 403) {
      return NextResponse.json(
        { error: "Authentication required." },
        { status }
      );
    }
    return NextResponse.json({ ok: false, schemaReady: false }, { status: 200 });
  }
}
