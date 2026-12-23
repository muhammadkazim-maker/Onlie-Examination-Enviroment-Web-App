import { NextRequest, NextResponse } from "next/server";
import {
  extractMcqsFromChunk,
  extractMcqsFromPdf,
  isRateLimitError,
} from "@/lib/gemini";
import { sanitizeDbString, sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PDF_EXTRACTION_TIMEOUT_MS = 22_000;
const MAX_JSON_PAYLOAD_BYTES = 20 * 1024 * 1024;
const MAX_MULTIPART_FILE_BYTES = 20 * 1024 * 1024;
const MAX_CHUNK_TEXT_CHARS = 200_000;
const MAX_CHUNK_IMAGES = 6;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
};

interface ChunkRequestPayload {
  mode?: "text" | "vision";
  chunkText?: string;
  chunkImages?: string[];
  chunkIndex?: number;
  totalChunks?: number;
  fileName?: string;
}

class ExtractionTimeoutError extends Error {
  constructor() {
    super(
      "PDF extraction took longer than 22 seconds and timed out. Please retry this chunk or upload fewer pages at once."
    );
    this.name = "TimeoutError";
  }
}

async function runWithTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new ExtractionTimeoutError();
      controller.abort(err);
      reject(err);
    }, timeoutMs);
  });

  try {
    return await Promise.race([work(controller.signal), timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function POST(request: NextRequest) {
  try {
    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader) {
      const parsedLength = Number(contentLengthHeader);
      if (Number.isFinite(parsedLength) && parsedLength > MAX_JSON_PAYLOAD_BYTES) {
        return NextResponse.json(
          {
            error:
              "PDF chunk payload exceeds the 20 MB limit. Please retry with fewer pages.",
          },
          { status: 413, headers: NO_STORE_HEADERS }
        );
      }
    }

    const contentType = (
      request.headers.get("content-type") ?? ""
    ).toLowerCase();

    // Primary path: lightweight client-chunked JSON payload (text or JPEG vision chunk)
    if (contentType.includes("application/json")) {
      let rawText: string;
      try {
        rawText = await request.text();
      } catch {
        return NextResponse.json(
          { error: "Unable to read chunk request payload." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      if (rawText.length > MAX_JSON_PAYLOAD_BYTES) {
        return NextResponse.json(
          {
            error:
              "PDF chunk payload exceeds the 20 MB limit. Please retry with fewer pages.",
          },
          { status: 413, headers: NO_STORE_HEADERS }
        );
      }

      let body: ChunkRequestPayload;
      try {
        body = JSON.parse(rawText) as ChunkRequestPayload;
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON payload in chunk request." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const mode = body.mode === "vision" ? "vision" : "text";
      const chunkIndex =
        typeof body.chunkIndex === "number" ? body.chunkIndex : 0;
      const totalChunks =
        typeof body.totalChunks === "number" ? body.totalChunks : 1;

      if (
        mode === "text" &&
        (!body.chunkText || typeof body.chunkText !== "string")
      ) {
        return NextResponse.json(
          { error: "Missing 'chunkText' in text chunk payload." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      if (
        mode === "text" &&
        typeof body.chunkText === "string" &&
        body.chunkText.length > MAX_CHUNK_TEXT_CHARS
      ) {
        return NextResponse.json(
          {
            error: `Text chunk is too large (max ${MAX_CHUNK_TEXT_CHARS.toLocaleString()} characters). Please split the PDF into smaller chunks and retry.`,
          },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      if (
        mode === "vision" &&
        (!Array.isArray(body.chunkImages) || body.chunkImages.length === 0)
      ) {
        return NextResponse.json(
          { error: "Missing 'chunkImages' in vision chunk payload." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      if (
        mode === "vision" &&
        Array.isArray(body.chunkImages) &&
        body.chunkImages.length > MAX_CHUNK_IMAGES
      ) {
        return NextResponse.json(
          {
            error: `Too many page images in one chunk (max ${MAX_CHUNK_IMAGES}). Please retry with fewer pages.`,
          },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const result = await runWithTimeout(
        (signal) =>
          extractMcqsFromChunk({
            mode,
            chunkText:
              typeof body.chunkText === "string"
                ? sanitizeDbString(body.chunkText)
                : undefined,
            chunkImages: body.chunkImages,
            chunkIndex,
            totalChunks,
            fileName:
              typeof body.fileName === "string"
                ? sanitizeDbString(body.fileName)
                : undefined,
            signal,
          }),
        PDF_EXTRACTION_TIMEOUT_MS
      );

      return NextResponse.json(
        sanitizeForPostgres({
          examTitle: result.examTitle,
          questions: result.questions,
          model: result.model,
          truncated: result.truncated,
          chunkIndex,
        }),
        { headers: NO_STORE_HEADERS }
      );
    }

    // Backwards-compatible fallback: small raw multipart/form-data file upload
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        {
          error:
            "Expected JSON chunk payload or multipart/form-data containing a PDF 'file'.",
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { error: "Please upload a PDF file under the 'file' form field." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (file.size === 0) {
      return NextResponse.json(
        { error: "Uploaded PDF file is empty." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (
      file.type !== "application/pdf" &&
      !file.name.toLowerCase().endsWith(".pdf")
    ) {
      return NextResponse.json(
        { error: "Only PDF documents (.pdf) are supported." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (file.size > MAX_MULTIPART_FILE_BYTES) {
      return NextResponse.json(
        { error: "PDF file exceeds the 20 MB upload limit." },
        { status: 413, headers: NO_STORE_HEADERS }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const pdfBuffer = Buffer.from(arrayBuffer);

    const result = await runWithTimeout(
      (signal) =>
        extractMcqsFromPdf({
          pdfBuffer,
          fileName: sanitizeDbString(file.name),
          signal,
        }),
      PDF_EXTRACTION_TIMEOUT_MS
    );

    return NextResponse.json(
      sanitizeForPostgres({
        examTitle: sanitizeDbString(
          result.examTitle ?? file.name.replace(/\.pdf$/i, "")
        ),
        questions: result.questions,
        model: result.model,
      }),
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    console.warn("PDF-to-MCQ extraction failed:", err);
    const errName = err && typeof err === "object" ? (err as { name?: string }).name ?? "" : "";
    const message = sanitizeDbString(
      err instanceof Error
        ? err.message
        : "Failed to extract questions from PDF. Please retry."
    );
    const lower = message.toLowerCase();

    const isTimeout =
      errName === "TimeoutError" ||
      errName === "AbortError" ||
      lower.includes("timed out") ||
      lower.includes("timeout") ||
      lower.includes("deadline") ||
      lower.includes("aborted");

    const status = message.includes("GEMINI_API_KEY")
      ? 503
      : isRateLimitError(err)
        ? 429
        : isTimeout
          ? 504
          : 502;

    const responseMessage = isTimeout
      ? "PDF extraction timed out after 22 seconds. Please retry this chunk."
      : message;

    return NextResponse.json(
      { error: responseMessage, retryable: status === 504 || status === 429 || status === 502 },
      { status, headers: NO_STORE_HEADERS }
    );
  }
}
