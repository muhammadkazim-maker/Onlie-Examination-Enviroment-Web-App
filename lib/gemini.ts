import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import * as z from "zod";
import type { ParsedPdfQuestion } from "@/types/exam";

export interface ExtractedChunkMcqItem {
  number?: number;
  question: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
}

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

const CHUNK_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    examTitle: {
      type: Type.STRING,
      description: "Optional exam title if present at the top of this chunk.",
    },
    questions: {
      type: Type.ARRAY,
      description: "All multiple-choice questions extracted from this chunk.",
      items: {
        type: Type.OBJECT,
        properties: {
          number: {
            type: Type.INTEGER,
            description: "Original question number if printed (e.g. 1, 2, 45).",
          },
          question: {
            type: Type.STRING,
            description: "Full question stem stripped of leading numbering.",
          },
          options: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description:
              "Ordered answer options (A, B, C, D) stripped of leading 'A.', '(b)', etc.",
          },
          correctIndex: {
            type: Type.INTEGER,
            description:
              "Zero-based index of the correct option (0=A, 1=B, 2=C, 3=D). Solve accurately if not explicitly marked.",
          },
        },
        required: ["question", "options", "correctIndex"],
      },
    },
  },
  required: ["questions"],
};

const CHUNK_SYSTEM_PROMPT = `You are a high-speed academic MCQ extraction engine.
Extract every multiple-choice question from the provided exam chunk into the strict JSON schema.
Rules:
1. Preserve formulas, symbols, and wording accurately.
2. Strip leading prefixes ("1.", "Q2)", "A.", "(b)") from question stems and options.
3. Include the printed question number in "number" when visible.
4. Set "correctIndex" to 0 for A, 1 for B, 2 for C, 3 for D (infer the accurate answer if no key is marked).
5. Output raw JSON only with zero markdown fences or commentary.`;

const MODEL_CANDIDATES = [
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite",
] as const;

export function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status =
    (err as { status?: number; statusCode?: number }).status ??
    (err as { statusCode?: number }).statusCode;
  if (status === 429) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  return (
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("rate limit") ||
    msg.includes("quota")
  );
}

function isTransientDemandError(err: unknown): boolean {
  if (isRateLimitError(err)) return true;
  if (!err || typeof err !== "object") return false;
  const status =
    (err as { status?: number; statusCode?: number }).status ??
    (err as { statusCode?: number }).statusCode;
  if (status === 503 || status === 500) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  return (
    msg.includes("503") ||
    msg.includes("high demand") ||
    msg.includes("service unavailable") ||
    msg.includes("overloaded")
  );
}

/**
 * Strips accidental markdown fences and salvages valid completed question objects
 * if a large JSON array was truncated near the end.
 */
export function parseAndSalvageChunkJson(rawText: string): {
  examTitle?: string;
  questions: ExtractedChunkMcqItem[];
  truncated: boolean;
} {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const normalizeRawQuestionObject = (
    raw: Record<string, unknown>
  ): ExtractedChunkMcqItem | null => {
    const questionText = String(
      raw.question ?? raw.text ?? ""
    ).trim();
    if (!questionText) return null;

    const rawOpts = Array.isArray(raw.options)
      ? raw.options.map((o) => String(o ?? "").trim()).filter(Boolean)
      : [];
    if (rawOpts.length < 2) return null;

    const rawIdx =
      typeof raw.correctIndex === "number"
        ? raw.correctIndex
        : typeof raw.correctOptionIndex === "number"
          ? raw.correctOptionIndex
          : 0;
    const correctIndex = Math.min(
      Math.max(0, Math.trunc(rawIdx)),
      rawOpts.length - 1
    );
    const num =
      typeof raw.number === "number" && Number.isFinite(raw.number)
        ? Math.trunc(raw.number)
        : undefined;

    return {
      number: num,
      question: questionText,
      options: rawOpts.slice(0, 6),
      correctIndex,
      explanation:
        typeof raw.explanation === "string"
          ? raw.explanation.trim()
          : undefined,
    };
  };

  try {
    const parsed = JSON.parse(cleaned) as {
      examTitle?: unknown;
      questions?: unknown[];
    };
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.questions)
        ? parsed.questions
        : [];
    const questions: ExtractedChunkMcqItem[] = [];
    for (const item of list) {
      if (item && typeof item === "object") {
        const norm = normalizeRawQuestionObject(
          item as Record<string, unknown>
        );
        if (norm) questions.push(norm);
      }
    }
    return {
      examTitle:
        typeof parsed?.examTitle === "string"
          ? parsed.examTitle.trim()
          : undefined,
      questions,
      truncated: false,
    };
  } catch {
    // Attempt to salvage completed question objects from a truncated JSON response
    const salvaged: ExtractedChunkMcqItem[] = [];
    const qArrayIdx = cleaned.indexOf('"questions"');
    const searchRegion = qArrayIdx >= 0 ? cleaned.slice(qArrayIdx) : cleaned;

    // Close the JSON at the last complete `}` inside the questions array
    let cutPos = searchRegion.lastIndexOf("}");
    while (cutPos > 0) {
      const candidate =
        qArrayIdx >= 0
          ? `${cleaned.slice(0, qArrayIdx)}${searchRegion.slice(0, cutPos + 1)} ] }`
          : `${searchRegion.slice(0, cutPos + 1)}]`;
      try {
        const parsed = JSON.parse(candidate) as {
          examTitle?: unknown;
          questions?: unknown[];
        };
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.questions)
            ? parsed.questions
            : [];
        for (const item of list) {
          if (item && typeof item === "object") {
            const norm = normalizeRawQuestionObject(
              item as Record<string, unknown>
            );
            if (norm) salvaged.push(norm);
          }
        }
        if (salvaged.length > 0) {
          return {
            examTitle:
              typeof parsed?.examTitle === "string"
                ? parsed.examTitle.trim()
                : undefined,
            questions: salvaged,
            truncated: true,
          };
        }
      } catch {
        cutPos = searchRegion.lastIndexOf("}", cutPos - 1);
      }
    }

    throw new Error(
      "Gemini returned malformed JSON for this chunk. Retrying automatically."
    );
  }
}

/**
 * Fast server-side chunk extraction using @google/genai Structured JSON Output
 * (`responseMimeType: "application/json"` + `responseSchema`) with low thinking latency.
 */
export async function extractMcqsFromChunk(params: {
  mode: "text" | "vision";
  chunkText?: string;
  chunkImages?: string[];
  chunkIndex: number;
  totalChunks: number;
  fileName?: string;
  apiKey?: string;
}): Promise<{
  examTitle?: string;
  questions: ExtractedChunkMcqItem[];
  model: string;
  truncated: boolean;
}> {
  const apiKey = params.apiKey || process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.startsWith("your_")) {
    throw new Error(
      "AI PDF extraction is unavailable because GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets or .env.local."
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  const parts: Array<
    | { text: string }
    | { inlineData: { mimeType: string; data: string } }
  > = [];

  if (params.mode === "vision" && Array.isArray(params.chunkImages)) {
    for (const imgUrl of params.chunkImages) {
      const base64Data = imgUrl.includes(",")
        ? imgUrl.split(",")[1]
        : imgUrl;
      if (base64Data) {
        parts.push({
          inlineData: {
            mimeType: "image/jpeg",
            data: base64Data,
          },
        });
      }
    }
    parts.push({
      text: `Extract all multiple-choice questions from these scanned exam page(s) (Chunk ${params.chunkIndex + 1} of ${params.totalChunks}).`,
    });
  } else {
    const text = (params.chunkText ?? "").trim();
    if (!text) {
      return {
        questions: [],
        model: MODEL_CANDIDATES[0],
        truncated: false,
      };
    }
    parts.push({
      text: `Extract all multiple-choice questions from the following exam text chunk (${params.chunkIndex + 1}/${params.totalChunks}):\n\n${text}`,
    });
  }

  let lastErr: unknown = null;
  for (const model of MODEL_CANDIDATES) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: { parts },
        config: {
          systemInstruction: CHUNK_SYSTEM_PROMPT,
          responseMimeType: "application/json",
          responseSchema: CHUNK_RESPONSE_SCHEMA,
          thinkingConfig: {
            thinkingLevel:
              model === "gemini-3.1-flash-lite"
                ? ThinkingLevel.MINIMAL
                : ThinkingLevel.LOW,
          },
        },
      });

      const rawText = (response.text ?? "").trim();
      if (!rawText) {
        throw new Error("Empty response from Gemini model.");
      }

      const decoded = parseAndSalvageChunkJson(rawText);
      return {
        examTitle: decoded.examTitle,
        questions: decoded.questions,
        model,
        truncated: decoded.truncated,
      };
    } catch (err) {
      lastErr = err;
      if (!isTransientDemandError(err)) {
        throw err;
      }
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error("Failed to extract MCQs from chunk.");
}

/**
 * Backwards-compatible single-file PDF extractor for small raw file uploads.
 */
export async function extractMcqsFromPdf(params: {
  pdfBuffer: Buffer;
  fileName: string;
  apiKey?: string;
}): Promise<{
  examTitle?: string;
  questions: ParsedPdfQuestion[];
  model: string;
}> {
  const apiKey = params.apiKey || process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.startsWith("your_")) {
    throw new Error(
      "AI PDF extraction is unavailable because GEMINI_API_KEY is not configured on the server."
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  const base64Pdf = params.pdfBuffer.toString("base64");
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: "application/pdf",
            data: base64Pdf,
          },
        },
        {
          text: `Parse the attached PDF (${params.fileName}) and return every multiple-choice question matching the JSON schema.`,
        },
      ],
    },
    config: {
      systemInstruction: CHUNK_SYSTEM_PROMPT,
      responseMimeType: "application/json",
      responseSchema: CHUNK_RESPONSE_SCHEMA,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  const rawText = (response.text ?? "").trim();
  const salvaged = parseAndSalvageChunkJson(rawText);
  const validated = ExtractedMcqResponseSchema.parse({
    examTitle: salvaged.examTitle,
    questions: salvaged.questions.map((q) => ({
      text: q.question,
      options: q.options,
      correctOptionIndex: q.correctIndex,
      explanation: q.explanation,
    })),
  });

  const questions: ParsedPdfQuestion[] = validated.questions.map((q, idx) => ({
    id: `q_${Date.now()}_${idx + 1}`,
    text: q.text.trim(),
    options: q.options.map((o) => o.trim()),
    correctOptionIndex: Math.min(
      Math.max(0, q.correctOptionIndex),
      q.options.length - 1
    ),
    explanation: q.explanation?.trim() || undefined,
  }));

  return {
    examTitle: validated.examTitle,
    questions,
    model: "gemini-4-hydrogen",
  };
}
