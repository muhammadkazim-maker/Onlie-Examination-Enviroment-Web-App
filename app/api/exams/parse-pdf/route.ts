import { NextRequest, NextResponse } from "next/server";
import { extractMcqsFromPdf } from "@/lib/gemini";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  try {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        { error: "Expected multipart/form-data upload containing a PDF 'file'." },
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
      fileName: file.name,
    });

    return NextResponse.json({
      examTitle: result.examTitle ?? file.name.replace(/\.pdf$/i, ""),
      questions: result.questions,
      model: result.model,
    });
  } catch (err) {
    console.warn("PDF-to-MCQ extraction failed:", err);
    const message =
      err instanceof Error ? err.message : "Failed to extract questions from PDF.";
    const lower = message.toLowerCase();
    const status = message.includes("GEMINI_API_KEY")
      ? 503
      : lower.includes("timed out") || lower.includes("timeout")
        ? 504
        : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
