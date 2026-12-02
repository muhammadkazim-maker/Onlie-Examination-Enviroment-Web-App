import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

interface EndpointProbe {
  databaseId: string;
  url: string;
  httpStatus: number | null;
  latencyMs: number;
  exists: boolean;
  statusText: string;
  detail: string;
}

async function pingFirestoreRest(
  projectId: string,
  apiKey: string,
  databaseId: string
): Promise<EndpointProbe> {
  const started = Date.now();
  const safePath = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents/health_check`;
  const fullUrl = `${safePath}?key=${encodeURIComponent(apiKey)}`;

  try {
    const res = await fetch(fullUrl, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    const latencyMs = Date.now() - started;
    let detail = "";
    try {
      const json = (await res.json()) as { error?: { message?: string; status?: string } };
      detail = json?.error?.message || `HTTP ${res.status}`;
    } catch {
      detail = `HTTP ${res.status}`;
    }

    const exists = res.status === 200 || res.status === 403;
    return {
      databaseId,
      url: safePath,
      httpStatus: res.status,
      latencyMs,
      exists,
      statusText:
        res.status === 200
          ? "EXISTS_OPEN"
          : res.status === 403
          ? "EXISTS_SECURED"
          : res.status === 404
          ? "NOT_FOUND"
          : `HTTP_${res.status}`,
      detail,
    };
  } catch (err) {
    return {
      databaseId,
      url: safePath,
      httpStatus: null,
      latencyMs: Date.now() - started,
      exists: false,
      statusText: "NETWORK_ERROR",
      detail: err instanceof Error ? err.message : "Request timed out or blocked",
    };
  }
}

async function pingFirebaseAuthRest(apiKey: string): Promise<{
  reachable: boolean;
  httpStatus: number | null;
  latencyMs: number;
  detail: string;
}> {
  const started = Date.now();
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
        apiKey
      )}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: "diagnostic-probe-token" }),
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      }
    );
    const latencyMs = Date.now() - started;
    let message = `HTTP ${res.status}`;
    try {
      const json = (await res.json()) as { error?: { message?: string } };
      if (json?.error?.message) message = json.error.message;
    } catch {
      // Ignore parse failure
    }
    const reachable =
      res.status === 200 ||
      (res.status === 400 && !message.includes("API_KEY_INVALID"));
    return {
      reachable,
      httpStatus: res.status,
      latencyMs,
      detail: message,
    };
  } catch (err) {
    return {
      reachable: false,
      httpStatus: null,
      latencyMs: Date.now() - started,
      detail: err instanceof Error ? err.message : "Auth request failed",
    };
  }
}

export async function GET() {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim() ?? "";
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() ?? "";
  const authDomain = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim() ?? "";
  const configuredDatabaseId =
    process.env.NEXT_PUBLIC_FIREBASE_DATABASE_ID?.trim().replace(
      /^["']|["']$/g,
      ""
    ) || "default";

  if (!apiKey || !projectId || !authDomain || apiKey.startsWith("your_")) {
    return NextResponse.json(
      {
        ok: false,
        diagnosis: "CONFIG_MISSING",
        message:
          "Missing or placeholder NEXT_PUBLIC_FIREBASE_* values in .env.local.",
        projectId,
        configuredDatabaseId,
      },
      { status: 500 }
    );
  }

  const [auth, parenProbe, literalProbe] = await Promise.all([
    pingFirebaseAuthRest(apiKey),
    pingFirestoreRest(projectId, apiKey, "(default)"),
    pingFirestoreRest(projectId, apiKey, "default"),
  ]);

  const activeProbe =
    configuredDatabaseId === "default" ? literalProbe : parenProbe;

  let detectedDatabaseId: string | null = null;
  if (parenProbe.exists && literalProbe.exists) {
    detectedDatabaseId = configuredDatabaseId;
  } else if (literalProbe.exists) {
    detectedDatabaseId = "default";
  } else if (parenProbe.exists) {
    detectedDatabaseId = "(default)";
  }

  let diagnosis:
    | "OK"
    | "WRONG_DATABASE_ID"
    | "FIRESTORE_NOT_CREATED"
    | "NETWORK_BLOCKED" = "OK";
  let actionRequired: string | null = null;

  if (!parenProbe.httpStatus && !literalProbe.httpStatus) {
    diagnosis = "NETWORK_BLOCKED";
    actionRequired =
      "Cannot reach firestore.googleapis.com from this network. Check firewall, proxy, VPN, or ISP blocking.";
  } else if (!parenProbe.exists && !literalProbe.exists) {
    diagnosis = "FIRESTORE_NOT_CREATED";
    actionRequired = `Neither "(default)" nor "default" Firestore database exists in project "${projectId}". Create a Firestore database in Firebase Console.`;
  } else if (!activeProbe.exists && detectedDatabaseId) {
    diagnosis = "WRONG_DATABASE_ID";
    actionRequired = `Configured database "${configuredDatabaseId}" returned 404, while "${detectedDatabaseId}" exists. Set NEXT_PUBLIC_FIREBASE_DATABASE_ID=${detectedDatabaseId} in .env.local.`;
  }

  return NextResponse.json({
    ok: auth.reachable && activeProbe.exists,
    diagnosis,
    actionRequired,
    projectId,
    authDomain,
    configuredDatabaseId,
    detectedDatabaseId,
    auth,
    firestore: {
      defaultParen: parenProbe,
      literalDefault: literalProbe,
    },
    checkedAt: new Date().toISOString(),
  });
}
