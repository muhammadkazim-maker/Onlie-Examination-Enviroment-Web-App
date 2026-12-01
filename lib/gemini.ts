import { GoogleGenAI } from "@google/genai";
import * as z from "zod";
import type { ParsedPdfQuestion } from "@/types/exam";

const ExtractedQuestionSchema = z.object({
  text: z.string().min(1),
  options: z.array(z.string().min(1)).min(2).max(6),
  correctOptionIndex: z.number().int().min(0).max(5),
  explanation: z.string().optional(),
});

const ExtractedMcqResponseSchema = z.object({
  examTitle: z.string().optional(),
  questions: z.array(ExtractedQuestionSchema),
});

const MCQ_JSON_SCHEMA = {
  type: "object",
  properties: {
    examTitle: {
      type: "string",
      description: "Suggested exam title detected from the PDF header or topic.",
    },
    questions: {
      type: "array",
      description: "All multiple-choice questions extracted from the PDF.",
      items: {
        type: "object",
        properties: {
          text: {
            type: "string",
            description: "The full question stem without numbering prefix.",
          },
          options: {
            type: "array",
            items: { type: "string" },
            minItems: 2,
            maxItems: 6,
            description:
              "Ordered answer options (e.g. A, B, C, D) stripped of leading 'A.', 'B)', etc.",
          },
          correctOptionIndex: {
            type: "integer",
            description:
              "Zero-based index into options for the correct answer (0=A, 1=B, 2=C, 3=D). Infer the correct answer accurately if no answer key is printed.",
          },
          explanation: {
            type: "string",
            description:
              "Optional brief explanation of why the correct option is right.",
          },
        },
        required: ["text", "options", "correctOptionIndex"],
      },
    },
  },
  required: ["questions"],
} as const;

const SYSTEM_PROMPT = `You are an expert academic assessment parser.
Extract every multiple-choice question (MCQ) from the provided PDF document accurately.
Rules:
1. Preserve mathematical formulas, code snippets, and exact wording cleanly.
2. Strip leading prefixes like "1.", "Q1)", "A.", "(b)" from question stems and option texts.
3. Map the correct answer to zero-based correctOptionIndex (0 for A, 1 for B, 2 for C, 3 for D).
4. If the PDF contains an answer key section at the end or inline markers (*, bold, "Ans:"), use it; otherwise solve the question carefully to determine the accurate correctOptionIndex.
5. Provide a concise 1-2 sentence explanation when helpful or present.`;

const INLINE_PDF_MAX_BYTES = 14 * 1024 * 1024;

export async function extractMcqsFromPdf(params: {
  pdfBuffer: Buffer;
  fileName: string;
  apiKey?: string;
}): Promise<{ examTitle?: string; questions: ParsedPdfQuestion[] }> {
  const apiKey = params.apiKey || process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.startsWith("your_")) {
    throw new Error(
      "GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY to .env.local."
    );
  }

  const ai = new GoogleGenAI({ apiKey });
  const userInstruction = `Parse the attached PDF (${params.fileName}) and return every multiple-choice question matching the JSON schema.`;

  let rawJsonText = "";

  if (params.pdfBuffer.byteLength <= INLINE_PDF_MAX_BYTES) {
    const base64Pdf = params.pdfBuffer.toString("base64");
    const interaction = await ai.interactions.create({
      model: "gemini-4-hydrogen",
      system_instruction: SYSTEM_PROMPT,
      input: [
        { type: "text", text: userInstruction },
        {
          type: "document",
          data: base64Pdf,
          mime_type: "application/pdf",
        },
      ],
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: MCQ_JSON_SCHEMA as unknown as Record<string, unknown>,
      },
      store: false,
    });
    rawJsonText = interaction.output_text ?? "";
  } else {
    const pdfBlob = new Blob([new Uint8Array(params.pdfBuffer)], {
      type: "application/pdf",
    });
    const uploadedFile = await ai.files.upload({
      file: pdfBlob,
      config: { mimeType: "application/pdf" },
    });

    try {
      const interaction = await ai.interactions.create({
        model: "gemini-4-hydrogen",
        system_instruction: SYSTEM_PROMPT,
        input: [
          { type: "text", text: userInstruction },
          {
            type: "document",
            uri: uploadedFile.uri,
            mime_type: uploadedFile.mimeType ?? "application/pdf",
          },
        ],
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: MCQ_JSON_SCHEMA as unknown as Record<string, unknown>,
        },
        store: false,
      });
      rawJsonText = interaction.output_text ?? "";
    } finally {
      if (uploadedFile.name) {
        await ai.files.delete({ name: uploadedFile.name }).catch(() => {});
      }
    }
  }

  if (!rawJsonText) {
    throw new Error("Gemini returned an empty response while parsing the PDF.");
  }

  const parsed = ExtractedMcqResponseSchema.parse(JSON.parse(rawJsonText));

  const questions: ParsedPdfQuestion[] = parsed.questions.map((q, idx) => {
    const safeOptions = q.options.length >= 2 ? q.options : [...q.options, "N/A"];
    const clampedIndex = Math.min(
      Math.max(0, q.correctOptionIndex),
      safeOptions.length - 1
    );
    return {
      id: `q_${Date.now()}_${idx + 1}`,
      text: q.text.trim(),
      options: safeOptions.map((o) => o.trim()),
      correctOptionIndex: clampedIndex,
      explanation: q.explanation?.trim() || undefined,
    };
  });

  return {
    examTitle: parsed.examTitle?.trim() || undefined,
    questions,
  };
}
