import { NextResponse } from "next/server";
import {
  cleanEnv,
  fetchServerProfile,
  recordAuditLogServer,
  requireAuthorizedProfile,
} from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const { profile: admin } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const uid = typeof body.uid === "string" ? body.uid.trim() : "";
    if (!uid) {
      return NextResponse.json(
        { error: "Target user UID is required." },
        { status: 400 }
      );
    }

    const target = await fetchServerProfile(uid);
    if (!target || !target.email) {
      return NextResponse.json(
        { error: "User profile or email address not found." },
        { status: 404 }
      );
    }

    const apiKey = cleanEnv(process.env.NEXT_PUBLIC_FIREBASE_API_KEY);
    if (!apiKey) {
      return NextResponse.json(
        { error: "Firebase API key is not configured on the server." },
        { status: 500 }
      );
    }

    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestType: "PASSWORD_RESET",
          email: target.email,
        }),
        cache: "no-store",
      }
    );

    const json = (await res.json().catch(() => ({}))) as {
      email?: string;
      error?: { message?: string };
    };

    if (!res.ok) {
      const code = json.error?.message || "PASSWORD_RESET_FAILED";
      return NextResponse.json(
        {
          error:
            code === "EMAIL_NOT_FOUND"
              ? "No Firebase Authentication login exists for this user email."
              : `Unable to send Firebase password reset email (${code}).`,
        },
        { status: code === "EMAIL_NOT_FOUND" ? 404 : 400 }
      );
    }

    await recordAuditLogServer({
      actorUid: admin.uid,
      actorRole: admin.role,
      actorName: admin.name,
      action: "admin_triggered_password_reset",
      targetType: "user_profile",
      targetId: target.uid,
      summary: `Administrator triggered a Firebase password reset email for ${target.name} (${target.role}).`,
      metadata: {
        targetRole: target.role,
        targetEmail: target.email,
      },
    });

    return NextResponse.json(
      { ok: true, email: json.email || target.email },
      { status: 200 }
    );
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to trigger password reset." },
      { status }
    );
  }
}
