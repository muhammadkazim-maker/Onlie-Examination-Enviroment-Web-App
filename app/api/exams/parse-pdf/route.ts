import { NextRequest, NextResponse } from "next/server";
import {
  extractMcqsFromChunk,
  extractMcqsFromPdf,
  isRateLimitError,
} from "@/lib/gemini";
import { sanitizeDbString, sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const runtime = "nodejs";
export const maxDuration = 60;

interface ChunkRequestPayload {
  mode?: "text" | "vision";
  chunkText?: string;
  chunkImages?: string[];
  chunkIndex?: number;
  totalChunks?: number;
  fileName?: string;
}

export async function POST(request: NextRequest) {
  try {
    const contentType = (
      request.headers.get("content-type") ?? ""
    ).toLowerCase();

    // Primary path: lightweight client-chunked JSON payload (text or 2-page JPEG vision chunk)
    if (contentType.includes("application/json")) {
      let body: ChunkRequestPayload;
      try {
        body = (await request.json()) as ChunkRequestPayload;
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON payload in chunk request." },
          { status: 400 }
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
          { status: 400 }
        );
      }

      if (
        mode === "vision" &&
        (!Array.isArray(body.chunkImages) || body.chunkImages.length === 0)
      ) {
        return NextResponse.json(
          { error: "Missing 'chunkImages' in vision chunk payload." },
          { status: 400 }
        );
      }

      const result = await extractMcqsFromChunk({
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
      });

      return NextResponse.json(
        sanitizeForPostgres({
          examTitle: result.examTitle,
          questions: result.questions,
          model: result.model,
          truncated: result.truncated,
          chunkIndex,
        })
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
        { status: 400 }
      );
    }

    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { error: "Please upload a PDF file under the 'file' form field." },
        { status: 400 }
      );
    }

    if (file.size === 0) {
      return NextResponse.json(
        { error: "Uploaded PDF file is empty." },
        { status: 400 }
      );
    }

    if (
      file.type !== "application/pdf" &&
      !file.name.toLowerCase().endsWith(".pdf")
    ) {
      return NextResponse.json(
        { error: "Only PDF documents (.pdf) are supported." },
        { status: 400 }
      );
    }

    if (file.size > 25 * 1024 * 1024) {
      return NextResponse.json(
        { error: "PDF file exceeds the 25 MB upload limit." },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const pdfBuffer = Buffer.from(arrayBuffer);

    const result = await extractMcqsFromPdf({
      pdfBuffer,
      fileName: sanitizeDbString(file.name),
    });

    return NextResponse.json(
      sanitizeForPostgres({
        examTitle: sanitizeDbString(
          result.examTitle ?? file.name.replace(/\.pdf$/i, "")
        ),
        questions: result.questions,
        model: result.model,
      })
    );
  } catch (err) {
    console.warn("PDF-to-MCQ extraction failed:", err);
    const message =
      err instanceof Error
        ? err.message
        : "Failed to extract questions from PDF.";
    const lower = message.toLowerCase();

    const status = message.includes("GEMINI_API_KEY")
      ? 503
      : isRateLimitError(err)
        ? 429
        : lower.includes("timed out") ||
            lower.includes("timeout") ||
            lower.includes("deadline")
          ? 504
          : 500;

    return NextResponse.json({ error: message }, { status });
  }
}
