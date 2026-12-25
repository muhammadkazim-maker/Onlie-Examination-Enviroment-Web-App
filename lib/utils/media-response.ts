const SAFE_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export function parseSafeImageDataUrl(
  raw: string
): { mime: string; bytes: Uint8Array } | null {
  const trimmed = raw.trim();
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    trimmed
  );
  if (!match) return null;

  let mime = match[1].toLowerCase();
  if (mime === "image/jpg") mime = "image/jpeg";
  if (!SAFE_IMAGE_MIMES.has(mime)) return null;

  const base64Payload = match[2].replace(/\s+/g, "");
  if (!base64Payload || base64Payload.length > 2_000_000) return null;

  try {
    const binary = atob(base64Payload);
    const len = binary.length;
    if (len === 0) return null;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { mime, bytes };
  } catch {
    return null;
  }
}

export function buildMediaImageResponse(params: {
  req: Request;
  rawValue: string | null | undefined;
  version?: string | null;
  cacheControl: string;
}): Response {
  const raw = typeof params.rawValue === "string" ? params.rawValue.trim() : "";
  if (!raw) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Cache-Control": "public, max-age=3600, s-maxage=3600",
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  }

  if (raw.startsWith("https://")) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: raw,
        "Cache-Control": params.cacheControl,
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const parsed = parseSafeImageDataUrl(raw);
  if (!parsed) {
    return new Response("Invalid or missing image", {
      status: 404,
      headers: {
        "Cache-Control": "public, max-age=3600, s-maxage=3600",
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  }

  const safeVersion = (params.version || "1")
    .replace(/[^a-zA-Z0-9._:-]/g, "")
    .slice(0, 48);
  const etag = `W/"${parsed.bytes.byteLength}-${safeVersion || "1"}"`;

  const ifNoneMatch = params.req.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch.trim() === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": params.cacheControl,
      },
    });
  }

  const bodyBytes = new Uint8Array(parsed.bytes.byteLength);
  bodyBytes.set(parsed.bytes);

  return new Response(bodyBytes.buffer, {
    status: 200,
    headers: {
      "Content-Type": parsed.mime,
      "Content-Length": String(bodyBytes.byteLength),
      "Cache-Control": params.cacheControl,
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
