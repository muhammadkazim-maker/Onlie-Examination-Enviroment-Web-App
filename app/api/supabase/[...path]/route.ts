import { type NextRequest } from "next/server";
import { cleanEnvString, normalizeSupabaseUrl } from "@/lib/env-sanitize";
import { isExamOwnedByTeacher } from "@/lib/exam-scheduling";
import { authorizeSupabaseProxyRequest } from "@/lib/proxy-rbac";
import {
  fetchServerProfile,
  getSupabaseServerCredentials,
  serverSupabaseRest,
  verifyFirebaseIdToken,
} from "@/lib/server-auth";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const dynamic = "force-dynamic";

const ALLOWED_REQUEST_HEADERS = [
  "content-type",
  "prefer",
  "accept",
  "accept-profile",
  "content-profile",
  "range",
  "range-unit",
  "x-client-info",
  "x-upsert",
  "cache-control",
  "if-none-match",
  "if-modified-since",
] as const;

const STRIPPED_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "transfer-encoding",
  "content-length",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "upgrade",
  "set-cookie",
]);

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function isDisallowedUpstreamHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "::1" ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  const match172 = host.match(/^172\.(\d+)\./);
  if (match172) {
    const secondOctet = Number(match172[1]);
    if (secondOctet >= 16 && secondOctet <= 31) return true;
  }
  return false;
}

function getValidatedSupabaseOrigin(): URL | null {
  const normalized = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  if (!normalized) return null;

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (!parsed.hostname || isDisallowedUpstreamHost(parsed.hostname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function buildSafeUpstreamUrl(
  upstreamBase: URL,
  pathSegments: string[],
  search: string
): URL | null {
  for (const segment of pathSegments) {
    if (
      !segment ||
      segment === "." ||
      segment === ".." ||
      segment.includes("/") ||
      segment.includes("\\") ||
      segment.includes("\0") ||
      /^[a-z]+:/i.test(segment)
    ) {
      return null;
    }
  }

  const basePath = upstreamBase.pathname.replace(/\/+$/, "");
  const encodedPath = pathSegments.map((seg) => encodeURIComponent(seg)).join("/");
  const target = new URL(`${basePath}/${encodedPath}${search}`, upstreamBase.origin);

  if (target.origin !== upstreamBase.origin) {
    return null;
  }

  return target;
}

function extractCallerFirebaseToken(req: NextRequest): string | null {
  const dedicated = req.headers.get("x-firebase-auth")?.trim();
  if (dedicated) return dedicated;

  const authHeader = req.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match?.[1]) return null;

  const bearer = match[1].trim();
  const anonKey = cleanEnvString(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  // Do not confuse Supabase's browser anon key with a Firebase ID token
  if (anonKey && bearer === anonKey) {
    return null;
  }
  return bearer;
}

async function verifyExistingAttemptOwner(
  attemptId: string,
  callerUid: string
): Promise<boolean> {
  const res = await serverSupabaseRest(
    `attempts?id=eq.${encodeURIComponent(attemptId)}&select=id,student_uid&limit=1`
  );
  if (!res.ok) return false;
  const rows = (await res.json().catch(() => [])) as Array<{ student_uid?: string }>;
  if (!Array.isArray(rows) || rows.length === 0) return false;
  return rows[0]?.student_uid === callerUid;
}

async function verifyExistingExamOwner(
  examId: string,
  teacherUid: string
): Promise<boolean> {
  const res = await serverSupabaseRest(
    `exams?id=eq.${encodeURIComponent(examId)}&select=id,created_by,questions&limit=1`
  );
  if (!res.ok) return false;
  const rows = (await res.json().catch(() => [])) as Array<{
    created_by?: string | null;
    questions?: unknown;
  }>;
  if (!Array.isArray(rows) || rows.length === 0) return false;
  const row = rows[0];
  let ownerTeacherId: string | null = null;
  if (Array.isArray(row.questions) && row.questions[0] && typeof row.questions[0] === "object") {
    const meta = (row.questions[0] as { _examMeta?: { ownerTeacherId?: unknown } })._examMeta;
    if (typeof meta?.ownerTeacherId === "string") {
      ownerTeacherId = meta.ownerTeacherId;
    }
  } else if (row.questions && typeof row.questions === "object" && !Array.isArray(row.questions)) {
    const meta = (row.questions as { _examMeta?: { ownerTeacherId?: unknown } })._examMeta;
    if (typeof meta?.ownerTeacherId === "string") {
      ownerTeacherId = meta.ownerTeacherId;
    }
  }
  return isExamOwnedByTeacher(
    { createdBy: row.created_by ?? "", ownerTeacherId },
    teacherUid
  );
}

interface RouteContext {
  params: Promise<{ path?: string[] }>;
}

async function proxyToSupabase(
  req: NextRequest,
  context: RouteContext
): Promise<Response> {
  const upstreamBase = getValidatedSupabaseOrigin();
  const serverCreds = getSupabaseServerCredentials();
  if (!upstreamBase || !serverCreds) {
    return Response.json(
      { error: "Supabase upstream configuration is incomplete on the server." },
      { status: 500 }
    );
  }

  const { path = [] } = await context.params;
  const normalizedPath = path.map((seg) => seg.toLowerCase()).join("/");
  const upgradeHeader = (req.headers.get("upgrade") || "").toLowerCase();
  if (
    upgradeHeader === "websocket" ||
    normalizedPath.startsWith("realtime/v1/websocket") ||
    (normalizedPath.startsWith("realtime/") && normalizedPath.includes("websocket"))
  ) {
    return Response.json(
      {
        error:
          "Supabase Realtime WebSocket upgrades are disabled on this proxy. Use REST polling instead.",
        code: "REALTIME_WS_UNSUPPORTED",
      },
      {
        status: 426,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  const targetUrl = buildSafeUpstreamUrl(
    upstreamBase,
    path,
    req.nextUrl.search
  );

  if (!targetUrl) {
    return Response.json({ error: "Invalid proxy path." }, { status: 400 });
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  let bodyBuffer: ArrayBuffer | undefined;
  let parsedBody: unknown;

  if (hasBody) {
    const rawBuf = await req.arrayBuffer();
    if (rawBuf.byteLength > 0) {
      bodyBuffer = rawBuf;
      const contentType = req.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        try {
          parsedBody = JSON.parse(new TextDecoder().decode(rawBuf));
        } catch {
          return Response.json(
            { error: "Invalid JSON request body." },
            { status: 400 }
          );
        }
        // Deep-sanitize JSON payloads targeting public.exams so null bytes or
        // lone UTF-16 surrogates can never trigger PostgreSQL 22P05 upstream.
        if (path.some((seg) => seg.toLowerCase() === "exams")) {
          parsedBody = sanitizeForPostgres(parsedBody);
          const encoded = new TextEncoder().encode(JSON.stringify(parsedBody));
          bodyBuffer = encoded.buffer.slice(
            encoded.byteOffset,
            encoded.byteOffset + encoded.byteLength
          );
        }
      }
    }
  }

  // Enforce verified Firebase authentication & RBAC on all data operations
  if (method !== "OPTIONS" && method !== "HEAD") {
    const firebaseToken = extractCallerFirebaseToken(req);
    if (!firebaseToken) {
      return Response.json(
        { error: "Authentication required for database proxy access." },
        { status: 401 }
      );
    }

    let profile;
    try {
      const identity = await verifyFirebaseIdToken(firebaseToken);
      profile = await fetchServerProfile(identity.uid);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Invalid authentication session.";
      return Response.json({ error: msg }, { status: 401 });
    }

    if (!profile) {
      return Response.json(
        { error: "User profile record not found." },
        { status: 403 }
      );
    }

    const decision = authorizeSupabaseProxyRequest({
      method,
      pathSegments: path,
      searchParams: req.nextUrl.searchParams,
      profile,
      body: parsedBody,
    });

    if (!decision.allowed) {
      return Response.json(
        { error: decision.error || "Forbidden." },
        { status: decision.status ?? 403 }
      );
    }

    if (decision.verifyAttemptOwnershipId) {
      const ownsAttempt = await verifyExistingAttemptOwner(
        decision.verifyAttemptOwnershipId,
        profile.uid
      );
      if (!ownsAttempt) {
        return Response.json(
          { error: "You are not authorized to access this exam attempt." },
          { status: 403 }
        );
      }
    }

    if (decision.verifyExamOwnershipId) {
      const ownsExam = await verifyExistingExamOwner(
        decision.verifyExamOwnershipId,
        profile.uid
      );
      if (!ownsExam) {
        return Response.json(
          { error: "Only the assigned teacher owner or an admin may modify this exam." },
          { status: 403 }
        );
      }
    }
  }

  const forwardHeaders = new Headers();
  for (const headerName of ALLOWED_REQUEST_HEADERS) {
    const value = req.headers.get(headerName);
    if (value !== null) {
      forwardHeaders.set(headerName, value);
    }
  }

  // Always inject server-side credentials upstream (never exposed to browser)
  forwardHeaders.set("apikey", serverCreds.key);
  forwardHeaders.set("Authorization", `Bearer ${serverCreds.key}`);

  try {
    const upstreamRes = await fetch(targetUrl.toString(), {
      method,
      headers: forwardHeaders,
      body: bodyBuffer,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });

    const responseHeaders = new Headers();
    upstreamRes.headers.forEach((value, key) => {
      if (!STRIPPED_RESPONSE_HEADERS.has(key.toLowerCase())) {
        responseHeaders.set(key, value);
      }
    });

    const status = upstreamRes.status;
    if (method === "HEAD" || NULL_BODY_STATUSES.has(status)) {
      return new Response(null, {
        status,
        statusText: upstreamRes.statusText,
        headers: responseHeaders,
      });
    }

    return new Response(upstreamRes.body, {
      status,
      statusText: upstreamRes.statusText,
      headers: responseHeaders,
    });
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" ||
        err.name === "AbortError" ||
        /timeout|aborted/i.test(err.message));
    if (isTimeout) {
      console.warn("[Supabase Proxy] Upstream request timed out after 15s:", targetUrl.pathname);
      return Response.json(
        { error: "Database request timed out. Please retry shortly." },
        { status: 504, headers: { "Cache-Control": "no-store" } }
      );
    }
    console.error("[Supabase Proxy] Upstream request failed:", err);
    return Response.json(
      { error: "Unable to reach Supabase upstream service." },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function GET(req: NextRequest, ctx: RouteContext) {
  return proxyToSupabase(req, ctx);
}

export async function POST(req: NextRequest, ctx: RouteContext) {
  return proxyToSupabase(req, ctx);
}

export async function PUT(req: NextRequest, ctx: RouteContext) {
  return proxyToSupabase(req, ctx);
}

export async function PATCH(req: NextRequest, ctx: RouteContext) {
  return proxyToSupabase(req, ctx);
}

export async function DELETE(req: NextRequest, ctx: RouteContext) {
  return proxyToSupabase(req, ctx);
}

export async function HEAD(req: NextRequest, ctx: RouteContext) {
  return proxyToSupabase(req, ctx);
}

export async function OPTIONS(req: NextRequest) {
  const origin = req.headers.get("origin");
  const headers = new Headers({
    Allow: "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
    "Access-Control-Allow-Headers":
      "apikey, authorization, x-firebase-auth, content-type, prefer, accept, accept-profile, content-profile, range, range-unit, x-client-info, x-upsert",
    "Access-Control-Max-Age": "86400",
  });

  if (origin && origin === req.nextUrl.origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }

  return new Response(null, {
    status: 204,
    headers,
  });
}
