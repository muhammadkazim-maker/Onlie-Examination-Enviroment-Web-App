import { NextResponse } from "next/server";
import {
  getDefaultNotificationPreferences,
  type NotificationPreferences,
  type NotificationRole,
} from "@/lib/notifications";
import { fetchServerProfile, verifyBearerRequest } from "@/lib/server-auth";
import {
  fetchUserNotificationPrefsAndReadIds,
  saveUserNotificationPreferences,
} from "@/lib/server-notifications";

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

    const res = await fetchUserNotificationPrefsAndReadIds(profile.uid, role);
    return NextResponse.json(
      {
        preferences: res.preferences,
        schemaReady: res.schemaReady,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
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
        preferences: getDefaultNotificationPreferences("student"),
        schemaReady: false,
      },
      { status: 200 }
    );
  }
}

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
      preferences?: Partial<NotificationPreferences>;
    };

    const saved = await saveUserNotificationPreferences(
      profile.uid,
      role,
      body.preferences ?? {}
    );

    return NextResponse.json(saved, {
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
        preferences: getDefaultNotificationPreferences("student"),
        persisted: false,
        schemaReady: false,
      },
      { status: 200 }
    );
  }
}
