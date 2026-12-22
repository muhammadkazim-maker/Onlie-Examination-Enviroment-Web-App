import { NextResponse } from "next/server";
import {
  checkServerRateLimit,
  cleanEnv,
  fetchAllServerProfiles,
  fetchServerProfile,
  getClientIp,
  getSupabaseServerCredentials,
  hashSecretScrypt,
  recordAuditLogServer,
  safeCompareSecrets,
  serverSupabaseRest,
  upsertServerProfile,
  verifyBearerRequest,
} from "@/lib/server-auth";

export const dynamic = "force-dynamic";

async function readBootstrapLockState(): Promise<{
  hasAdmin: boolean;
  locked: boolean;
}> {
  if (!getSupabaseServerCredentials()) {
    return { hasAdmin: false, locked: false };
  }

  let hasAdmin = false;
  try {
    const admins = await fetchAllServerProfiles("admin");
    hasAdmin = admins.length > 0;
  } catch {
    hasAdmin = false;
  }

  let locked = hasAdmin;
  try {
    const stateRes = await serverSupabaseRest(
      "system_bootstrap_state?id=eq.singleton&select=bootstrap_locked&limit=1"
    );
    if (stateRes.ok) {
      const rows = (await stateRes.json()) as Array<{ bootstrap_locked?: boolean }>;
      if (Array.isArray(rows) && rows[0]?.bootstrap_locked) {
        locked = true;
      }
    }
  } catch {
    // Table optional before migration
  }

  return { hasAdmin, locked: locked || hasAdmin };
}

export async function GET() {
  const configured = Boolean(getSupabaseServerCredentials());
  const secretRequired = Boolean(cleanEnv(process.env.ADMIN_BOOTSTRAP_SECRET));

  if (!configured) {
    return NextResponse.json(
      {
        configured: false,
        hasAdmin: false,
        bootstrapLocked: false,
        secretRequired,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const state = await readBootstrapLockState();
  return NextResponse.json(
    {
      configured: true,
      hasAdmin: state.hasAdmin,
      bootstrapLocked: state.locked,
      secretRequired,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rate = checkServerRateLimit(`admin_bootstrap:${ip}`, 6, 15 * 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many bootstrap attempts. Please wait before trying again." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
    );
  }

  if (!getSupabaseServerCredentials()) {
    return NextResponse.json(
      { error: "Supabase backend is not configured on the server." },
      { status: 503 }
    );
  }

  try {
    const identity = await verifyBearerRequest(req);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const providedSecret =
      typeof body.bootstrapSecret === "string" ? body.bootstrapSecret.trim() : "";
    const serverSecret = cleanEnv(process.env.ADMIN_BOOTSTRAP_SECRET);

    const state = await readBootstrapLockState();

    // If an admin secret exists on the server, verify via constant-time compare.
    // Otherwise allow strictly one first-run claim when zero admins exist yet.
    if (serverSecret) {
      if (!providedSecret || !safeCompareSecrets(providedSecret, serverSecret)) {
        return NextResponse.json(
          { error: "Invalid administrator bootstrap credential." },
          { status: 403 }
        );
      }
      if (state.locked && body.allowSecondaryWithSecret !== true) {
        return NextResponse.json(
          { error: "Initial administrator has already been provisioned." },
          { status: 403 }
        );
      }
    } else if (state.locked || state.hasAdmin) {
      return NextResponse.json(
        {
          error:
            "Administrator bootstrap is permanently locked because an administrator already exists.",
        },
        { status: 403 }
      );
    }

    const existing = await fetchServerProfile(identity.uid);
    const adminName =
      (typeof body.name === "string" && body.name.trim()) ||
      existing?.name ||
      identity.displayName ||
      "System Administrator";

    const nowIso = new Date().toISOString();
    const adminProfile = await upsertServerProfile({
      uid: identity.uid,
      name: adminName,
      email: identity.email,
      role: "admin",
      approvalStatus: "approved",
      mustChangePassword: false,
      phone: existing?.phone ?? null,
      phoneVerified: existing?.phoneVerified ?? false,
      fatherName: null,
      fatherPhone: null,
      fatherPhoneVerified: false,
      dob: null,
      classId: null,
      className: null,
      studentCode: null,
      subjects: existing?.subjects ?? [],
      authorizedClassIds: existing?.authorizedClassIds ?? [],
      photoUrl: existing?.photoUrl ?? null,
      faceDescriptor: existing?.faceDescriptor ?? null,
      instituteId: existing?.instituteId ?? null,
      createdAt: existing?.createdAt ?? nowIso,
      lastLoginAt: nowIso,
    });

    await serverSupabaseRest("system_bootstrap_state?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({
        id: "singleton",
        bootstrap_locked: true,
        first_admin_uid: identity.uid,
        admin_secret_hash: serverSecret ? hashSecretScrypt(serverSecret) : null,
        locked_at: nowIso,
      }),
    }).catch(() => {});

    await recordAuditLogServer({
      actorUid: identity.uid,
      actorRole: "admin",
      actorName: adminName,
      action: "admin_bootstrap_completed",
      targetType: "user_profile",
      targetId: identity.uid,
      summary: `Administrator "${adminName}" claimed governance via bootstrap.`,
      metadata: { ip },
    });

    return NextResponse.json({ profile: adminProfile }, { status: 200 });
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to complete admin bootstrap." },
      { status }
    );
  }
}
