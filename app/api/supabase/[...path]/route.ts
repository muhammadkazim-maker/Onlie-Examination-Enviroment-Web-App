import { type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

const ALLOWED_REQUEST_HEADERS = [
  "apikey",
  "authorization",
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

function cleanEnvValue(raw?: string): string {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  if (
    !cleaned ||
    cleaned === "undefined" ||
    cleaned === "null" ||
    cleaned.toLowerCase().startsWith("your_")
  ) {
    return "";
  }
  return cleaned;
}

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
  const raw = cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_URL);
  if (!raw) return null;

  const normalized =
    /^https?:\/\//i.test(raw)
      ? raw
      : /^[a-z0-9-]+\.supabase\.co(\/.*)?$/i.test(raw)
        ? `https://${raw}`
        : "";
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

interface RouteContext {
  params: Promise<{ path?: string[] }>;
}

async function proxyToSupabase(
  req: NextRequest,
  context: RouteContext
): Promise<Response> {
  const upstreamBase = getValidatedSupabaseOrigin();
  if (!upstreamBase) {
    return Response.json(
      { error: "Supabase upstream URL is not configured on the server." },
      { status: 500 }
    );
  }

  const { path = [] } = await context.params;
  const targetUrl = buildSafeUpstreamUrl(
    upstreamBase,
    path,
    req.nextUrl.search
  );

  if (!targetUrl) {
    return Response.json({ error: "Invalid proxy path." }, { status: 400 });
  }

  const forwardHeaders = new Headers();
  for (const headerName of ALLOWED_REQUEST_HEADERS) {
    const value = req.headers.get(headerName);
    if (value !== null) {
      forwardHeaders.set(headerName, value);
    }
  }

  // Ensure Supabase apikey header is present if omitted on direct calls
  if (!forwardHeaders.has("apikey")) {
    const fallbackKey = cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    if (fallbackKey) {
      forwardHeaders.set("apikey", fallbackKey);
    }
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  let bodyBuffer: ArrayBuffer | undefined;

  if (hasBody) {
    const rawBuf = await req.arrayBuffer();
    if (rawBuf.byteLength > 0) {
      bodyBuffer = rawBuf;
    }
  }

  try {
    const upstreamRes = await fetch(targetUrl.toString(), {
      method,
      headers: forwardHeaders,
      body: bodyBuffer,
      redirect: "manual",
      cache: "no-store",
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

    const responseBody = await upstreamRes.arrayBuffer();
    return new Response(responseBody, {
      status,
      statusText: upstreamRes.statusText,
      headers: responseHeaders,
    });
  } catch (err) {
    console.error("[Supabase Proxy] Upstream request failed:", err);
    return Response.json(
      { error: "Unable to reach Supabase upstream service." },
      { status: 502 }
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
      "apikey, authorization, content-type, prefer, accept, accept-profile, content-profile, range, range-unit, x-client-info, x-upsert",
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
