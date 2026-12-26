import { NextResponse } from "next/server";
import type { NotificationRole } from "@/lib/notifications";
import { fetchServerProfile, verifyBearerRequest } from "@/lib/server-auth";
import { fetchNotificationsForUser } from "@/lib/server-notifications";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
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

    const url = new URL(req.url);
    const since = url.searchParams.get("since");
    const rawLimit = Number.parseInt(url.searchParams.get("limit") || "25", 10);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(50, rawLimit))
      : 25;

    const result = await fetchNotificationsForUser({
      uid: profile.uid,
      role,
      classId: profile.classId ?? null,
      since,
      limit,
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
    return NextResponse.json(
      {
        notifications: [],
        unreadCount: 0,
        serverTime: new Date().toISOString(),
        schemaReady: false,
      },
      { status: 200 }
    );
  }
}
