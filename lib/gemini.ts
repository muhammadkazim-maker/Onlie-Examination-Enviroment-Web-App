import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import * as z from "zod";
import type { ParsedPdfQuestion } from "@/types/exam";

export interface ExtractedChunkMcqItem {
  number?: number;
  type?: "mcq" | "written";
  question: string;
  options: string[];
  correctIndex: number; // -1 when no explicit answer key is printed in PDF
  hasExplicitAnswer?: boolean;
  marks?: number;
  section?: string;
  markingRubric?: string;
  expectedAnswer?: string;
  needsReview?: boolean;
  reviewNotes?: string;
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
    instructions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "General exam instructions if printed in this chunk.",
    },
    questions: {
      type: Type.ARRAY,
      description:
        "All exam questions (both MCQ and Written Response) extracted verbatim from this chunk.",
      items: {
        type: Type.OBJECT,
        properties: {
          number: {
            type: Type.INTEGER,
            description: "Original question number if printed (e.g. 1, 2, 45).",
          },
          type: {
            type: Type.STRING,
            description:
              "Question classification: 'mcq' ONLY when discrete selectable options (A/B/C/D, etc.) exist; otherwise 'written' for short/long/open-ended/problem-solving questions.",
          },
          section: {
            type: Type.STRING,
            description: "Optional section/group header if visible (e.g. 'Section A').",
          },
          question: {
            type: Type.STRING,
            description: "Full faithful question text stripped of leading numbering.",
          },
          options: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description:
              "For 'mcq' only: ordered answer options stripped of 'A.', '(b)', etc. Empty array [] for 'written' questions.",
          },
          hasExplicitAnswer: {
            type: Type.BOOLEAN,
            description:
              "TRUE ONLY if the PDF explicitly prints/marks the correct answer. FALSE if no answer key is printed — NEVER guess or invent a missing key.",
          },
          correctIndex: {
            type: Type.INTEGER,
            description:
              "Zero-based index of the explicitly printed correct option (0=A, 1=B, 2=C, 3=D). MUST be -1 if no answer key is explicitly present in the PDF or if type is 'written'.",
          },
          marks: {
            type: Type.NUMBER,
            description:
              "Explicitly printed marks/points for this question if shown (e.g., 2, 5, 10). Omit if not stated.",
          },
          expectedAnswer: {
            type: Type.STRING,
            description:
              "Model/expected answer for written questions ONLY if explicitly printed in the document.",
          },
          markingRubric: {
            type: Type.STRING,
            description:
              "Marking rubric or grading guidance ONLY if explicitly printed in the document.",
          },
          needsReview: {
            type: Type.BOOLEAN,
            description:
              "TRUE if extraction is uncertain, formatting is ambiguous, options look cut off, or answer key is missing.",
          },
          reviewNotes: {
            type: Type.STRING,
            description: "Brief note explaining why teacher review is needed.",
          },
        },
        required: ["type", "question", "options", "correctIndex", "hasExplicitAnswer"],
      },
    },
  },
  required: ["questions"],
};

const CHUNK_SYSTEM_PROMPT = `You are a strict, faithful academic exam extraction engine.
Extract EVERY question from the provided exam chunk into the strict JSON schema — both Multiple-Choice (MCQ) and Written Response questions.
Critical Rules:
1. Preserve formulas, symbols, and wording faithfully. NEVER invent missing questions, options, marks, or rubrics.
2. Strip leading prefixes ("1.", "Q2)", "A.", "(b)") from question stems and options.
3. Classify as "mcq" ONLY when discrete selectable answer choices are printed. Multi-line prompts, numbered sub-parts, or calculations without selectable options MUST be classified as "written" with options: [].
4. NEVER guess or invent missing answer keys! Set "hasExplicitAnswer": true and "correctIndex": 0..N ONLY when the correct answer is explicitly marked/printed in the document. Otherwise set "hasExplicitAnswer": false, "correctIndex": -1, and "needsReview": true.
5. Extract printed marks/points into "marks" and section headers into "section" when explicitly visible.
6. Flag ambiguous, incomplete, or unreadable items with "needsReview": true and a short "reviewNotes" reason rather than dropping them.
7. Output raw JSON only with zero markdown fences or commentary.`;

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
    const questionText = String(raw.question ?? raw.text ?? "").trim();
    if (!questionText) return null;

    const rawOpts = Array.isArray(raw.options)
      ? raw.options.map((o) => String(o ?? "").trim()).filter(Boolean)
      : [];

    const declaredType =
      raw.type === "written" || raw.type === "open_ended" || raw.type === "essay"
        ? "written"
        : raw.type === "mcq"
          ? "mcq"
          : rawOpts.length >= 2
            ? "mcq"
            : "written";

    // Never classify a question without >=2 options as an MCQ
    const type: "mcq" | "written" =
      declaredType === "mcq" && rawOpts.length >= 2 ? "mcq" : "written";

    const hasExplicitAnswer =
      type === "mcq" && Boolean(raw.hasExplicitAnswer);

    let correctIndex = -1;
    if (type === "mcq" && hasExplicitAnswer) {
      const rawIdx =
        typeof raw.correctIndex === "number"
          ? raw.correctIndex
          : typeof raw.correctOptionIndex === "number"
            ? raw.correctOptionIndex
            : -1;
      if (Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < rawOpts.length) {
        correctIndex = rawIdx;
      }
    }

    const num =
      typeof raw.number === "number" && Number.isFinite(raw.number)
        ? Math.trunc(raw.number)
        : undefined;

    const marks =
      typeof raw.marks === "number" && Number.isFinite(raw.marks) && raw.marks > 0
        ? Math.round(raw.marks * 100) / 100
        : undefined;

    const missingKeyNeedsReview = type === "mcq" && correctIndex < 0;
    const needsReview = Boolean(raw.needsReview) || missingKeyNeedsReview;
    const reviewNotes =
      typeof raw.reviewNotes === "string" && raw.reviewNotes.trim()
        ? raw.reviewNotes.trim()
        : missingKeyNeedsReview
          ? "No explicit answer key found in PDF — verify before publishing."
          : undefined;

    return {
      number: num,
      type,
      question: questionText,
      options: type === "mcq" ? rawOpts.slice(0, 6) : [],
      correctIndex,
      hasExplicitAnswer: type === "mcq" && correctIndex >= 0,
      marks,
      section:
        typeof raw.section === "string" && raw.section.trim()
          ? raw.section.trim()
          : undefined,
      markingRubric:
        typeof raw.markingRubric === "string" && raw.markingRubric.trim()
          ? raw.markingRubric.trim()
          : undefined,
      expectedAnswer:
        typeof raw.expectedAnswer === "string" && raw.expectedAnswer.trim()
          ? raw.expectedAnswer.trim()
          : undefined,
      needsReview,
      reviewNotes,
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
