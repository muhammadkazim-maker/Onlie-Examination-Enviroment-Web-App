import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import * as z from "zod";
import type { ParsedPdfQuestion } from "@/types/exam";

import {
  enforceStrictQuestionType,
  resolveCorrectOptionId,
  sanitizeOptionTexts,
} from "@/lib/exam-grading";
import { sanitizeDbString, sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";
import {
  applyDeterministicScenarioRanges,
  normalizeReadableExamText,
  normalizeSharedContextFields,
} from "@/lib/utils/shared-context";

export interface ExtractedChunkMcqItem {
  number?: number;
  type?: "mcq" | "written";
  question: string;
  options: string[];
  correctIndex: number; // -1 for written questions or unresolved MCQs
  correctOptionLetter?: string;
  correctAnswerText?: string;
  answerSource?: "pdf_key" | "ai_solved";
  hasExplicitAnswer?: boolean;
  marks?: number;
  section?: string;
  markingRubric?: string;
  expectedAnswer?: string;
  needsReview?: boolean;
  reviewNotes?: string;
  explanation?: string;
  sharedContext?: string;
  contextTitle?: string;
  contextGroupId?: string;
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
              "STRICT RULE: 'mcq' IF AND ONLY IF 2 or more selectable options (A/B/C/D, (a)/(b)/(c)/(d), 1)/2)/3)/4), i/ii/iii/iv, or inline options) exist; 'written' ONLY when NO selectable options exist.",
          },
          section: {
            type: Type.STRING,
            description: "Optional section/group header if visible (e.g. 'Section A').",
          },
          contextTitle: {
            type: Type.STRING,
            description:
              "Clean label WITHOUT original question numbers matching the grouped question type: 'Shared Scenario', 'Reading Passage', 'Case Study', 'Shared Data / Table', 'Main Statement', or 'Directions'. Omit for standalone questions.",
          },
          sharedContext: {
            type: Type.STRING,
            description:
              "EXACT full verbatim parent context text (scenario, case study, reading passage, poem/stanza, data table, experimental readings, equation/reaction, code snippet, or directions) copied onto EVERY linked sub-question in the group. Unwrap accidental mid-sentence PDF line breaks and reconstruct vertically split superscripts/subscripts inline (e.g. 'h\\na\\nm\\nb\\nv\\nc' -> 'hᵃ mᵇ vᶜ' or 'h^a m^b v^c', '10^-15' -> '10⁻¹⁵'), while preserving genuine paragraph breaks (\\n\\n), bullets, tables, code indentation, Urdu/English text, and math/science notation (°C, ×, 10¹¹, 10⁻¹⁵, ±, Ω, μ, ÷, ≤, ≥). Omit for standalone questions.",
          },
          contextGroupId: {
            type: Type.STRING,
            description:
              "Stable group identifier shared identically ONLY by sub-questions belonging to the same parent context (e.g. 'ctx_29_32'). Two different groups MUST have distinct IDs. Omit for standalone questions.",
          },
          question: {
            type: Type.STRING,
            description: "Full faithful question text stripped of leading numbering.",
          },
          options: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description:
              "For 'mcq': ordered selectable answer options stripped of 'A.', '(b)', etc. (2 to 6 options). MUST be empty array [] for 'written' questions. NEVER invent fake options for open-ended prompts.",
          },
          hasExplicitAnswer: {
            type: Type.BOOLEAN,
            description:
              "TRUE ONLY if the PDF explicitly prints/marks/highlights the correct answer key for this MCQ. FALSE if you solved the MCQ yourself or if type is 'written'.",
          },
          answerSource: {
            type: Type.STRING,
            description:
              "For 'mcq': 'pdf_key' when explicitly marked/printed in the PDF, or 'ai_solved' when you solve it using subject knowledge. Omit or empty for 'written'.",
          },
          correctIndex: {
            type: Type.INTEGER,
            description:
              "For 'mcq': zero-based index (0=A, 1=B, 2=C, 3=D) of the correct option. Use the explicit PDF key first; if none is printed, solve the MCQ yourself accurately and provide the index. MUST be -1 for 'written' questions.",
          },
          correctOptionLetter: {
            type: Type.STRING,
            description:
              "For 'mcq': uppercase single letter ('A', 'B', 'C', 'D', 'E', or 'F') matching correctIndex. Empty string for 'written'.",
          },
          correctAnswerText: {
            type: Type.STRING,
            description:
              "For 'mcq': exact text of the chosen correct option as a verification fallback. Empty string for 'written'.",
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
              "TRUE ONLY if the question text or options are unreadable, cut off, missing, or genuinely ambiguous. DO NOT set TRUE merely because you solved the MCQ yourself ('ai_solved').",
          },
          reviewNotes: {
            type: Type.STRING,
            description: "Brief note ONLY when needsReview is true.",
          },
        },
        required: [
          "type",
          "question",
          "options",
          "correctIndex",
          "correctOptionLetter",
          "answerSource",
          "hasExplicitAnswer",
          "needsReview",
        ],
      },
    },
  },
  required: ["questions"],
};

const CHUNK_SYSTEM_PROMPT = `You are a strict, accurate academic exam extraction and MCQ answer-solving engine.
Extract EVERY question from the provided exam chunk into the strict JSON schema — BOTH Multiple-Choice (MCQ) and Written Response questions.

CRITICAL CLASSIFICATION RULES (HARD STRUCTURAL LAW):
1. Preserve formulas, scientific/math notation (°C, ×, 10¹¹, 10⁻¹⁵, ±, Ω, μ, ÷, ≤, ≥, superscripts, subscripts), and wording faithfully. ALWAYS unwrap accidental mid-sentence PDF line breaks (e.g. "wavelength (λ)\\nof\\nmatter waves" -> "wavelength (λ) of matter waves") and reconstruct vertically split formulas inline (e.g. "h\\na\\nm\\nb\\nv\\nc\\n." -> "hᵃ mᵇ vᶜ." or "h^a m^b v^c."), while preserving genuine paragraph breaks (\\n\\n), bullet lists, and tabular rows. NEVER invent missing questions, fake options, marks, or rubrics.
2. Strip leading prefixes ("1.", "Q2)", "A.", "(b)") from question stems and options.
3. Rule A — type: "mcq": Classify as "mcq" IF AND ONLY IF the question provides 2 or more selectable options (e.g. A/B/C/D, (a)/(b)/(c)/(d), 1)/2)/3)/4), i/ii/iii/iv, or inline option columns). Extract those options into "options".
4. Rule B — type: "written": Any open-ended, short answer, long answer, define, explain, differentiate, prove, solve, or essay prompt with NO selectable options MUST ALWAYS be classified as "written" with options: [], correctIndex: -1, correctOptionLetter: "", hasExplicitAnswer: false.

CRITICAL UNIVERSAL GROUPED-QUESTION & SHARED-CONTEXT RULES:
5. Detect ALL types of shared-context / parent-child question groups (NOT only "Scenario" boxes):
   - Scenarios & Case Studies: e.g. "Scenario for MCQs # X to Y:", "Case Study", lab experiments, physics/chemistry problem setups.
   - Reading Comprehension & Passages: English or Urdu paragraphs, stories, articles, poems/stanzas (e.g. "Read the following passage/stanza/extract and answer Q.X–Q.Y").
   - Data, Tables, Equations & Code Blocks: shared numerical tables, experimental readings, chemical reactions, formulas, or code snippets followed by multiple sub-questions.
   - Directions / Instructions / Cloze Contexts: e.g. "Directions (Q.X–Q.Y)", "Use the following information for the next N questions", shared grammar/vocabulary prompts.
   - Implicit Shared Statements (CONSERVATIVE): a standalone main statement, paragraph, data block, or code snippet placed above multiple sub-questions WITHOUT a printed range header — ONLY link it when subsequent sub-questions clearly depend on or refer back to it (e.g., "according to the passage", "in the above data", "based on this experiment", "the value of R", "in this scenario").
6. Mandatory Attachment: Copy the FULL verbatim parent context text (unwrapping accidental mid-sentence PDF line breaks and keeping superscripts/subscripts inline like hᵃ mᵇ vᶜ, while preserving paragraph breaks \\n\\n, tables, code indentation, Urdu/English text, and symbols °C, ×, 10¹¹, 10⁻¹⁵, ±, Ω, μ, ÷, ≤, ≥) into "sharedContext" on EVERY sub-question in that group (NEVER only on the first sub-question).
7. Clean Label Only: Set "contextTitle" to a clean canonical label matching the detected type WITHOUT hardcoded original question numbers: "Shared Scenario", "Reading Passage", "Case Study", "Shared Data / Table", "Main Statement", or "Directions".
8. Strict Boundary Separation: Assign one identical "contextGroupId" ONLY to the sub-questions sharing that exact parent context (reuse the exact Group ID if provided in a "[CONTINUED SHARED CONTEXT ...]" header). Two different groups in the same PDF MUST always receive two distinct contextGroupIds. The MOMENT a new parent statement starts OR an unrelated standalone question begins, IMMEDIATELY close the old group and stop attaching the previous sharedContext. ZERO cross-group leakage!
9. Standalone independent questions without a shared context MUST omit sharedContext, contextTitle, and contextGroupId.

CRITICAL MCQ ANSWER DETECTION & AUTO-SOLVE RULES:
10. For every "mcq" question:
   - Priority 1 (Explicit PDF key): If the PDF explicitly prints/marks/bolds/highlights/lists an answer key for it, set hasExplicitAnswer: true, answerSource: "pdf_key", and return the matching correctIndex, correctOptionLetter, and correctAnswerText.
   - Priority 2 (Auto-Solve): If NO explicit answer key is printed in the PDF, SOLVE the MCQ accurately yourself using subject expertise. Set hasExplicitAnswer: false, answerSource: "ai_solved", and return the verified correctIndex (0-based), correctOptionLetter ("A".."F"), and exact correctAnswerText.
   - NEVER return -1 for a clear, solvable MCQ!
11. Set needsReview: true ONLY when the question itself is broken, cut off, unreadable, or genuinely ambiguous. NEVER set needsReview: true just because answerSource is "ai_solved".
12. Extract printed marks/points into "marks" and section headers into "section" when explicitly visible.
13. Output raw JSON only with zero markdown fences or commentary.`;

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

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name ?? "";
  if (name === "AbortError" || name === "TimeoutError") return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  return (
    msg.includes("abort") ||
    msg.includes("timed out") ||
    msg.includes("timeout") ||
    msg.includes("deadline exceeded")
  );
}

function isTransientDemandError(err: unknown): boolean {
  if (isAbortOrTimeoutError(err)) return false;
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
  const cleaned = sanitizeDbString(rawText)
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const normalizeRawQuestionObject = (
    raw: Record<string, unknown>
  ): ExtractedChunkMcqItem | null => {
    const questionText = normalizeReadableExamText(
      String(raw.question ?? raw.text ?? "")
    );
    if (!questionText) return null;

    // Strip blank/whitespace options and enforce hard structural classification guardrail
    const cleanOptions = sanitizeOptionTexts(raw.options).slice(0, 6);
    const type: "mcq" | "written" = enforceStrictQuestionType(cleanOptions);

    let correctIndex = -1;
    let correctOptionLetter: string | undefined;
    let correctAnswerText: string | undefined;
    let hasExplicitAnswer = false;
    let answerSource: "pdf_key" | "ai_solved" | undefined;

    if (type === "mcq") {
      const optionObjects = cleanOptions.map((text, optIdx) => ({
        id: `opt_tmp_${optIdx}`,
        text,
      }));
      const rawIdx =
        typeof raw.correctIndex === "number"
          ? raw.correctIndex
          : typeof raw.correctOptionIndex === "number"
            ? raw.correctOptionIndex
            : null;
      const rawLetter =
        typeof raw.correctOptionLetter === "string"
          ? raw.correctOptionLetter
          : typeof raw.correctLetter === "string"
            ? raw.correctLetter
            : null;
      const rawAnsText =
        typeof raw.correctAnswerText === "string"
          ? raw.correctAnswerText
          : typeof raw.correctAnswer === "string"
            ? raw.correctAnswer
            : null;

      const resolved = resolveCorrectOptionId(optionObjects, {
        correctOptionIndex: rawIdx,
        correctOptionLetter: rawLetter,
        correctAnswerText: rawAnsText,
      });

      correctIndex = resolved.correctOptionIndex;
      if (correctIndex >= 0) {
        correctOptionLetter = String.fromCharCode(65 + correctIndex);
        correctAnswerText = cleanOptions[correctIndex];
        hasExplicitAnswer =
          raw.hasExplicitAnswer === true || raw.answerSource === "pdf_key";
        answerSource = hasExplicitAnswer ? "pdf_key" : "ai_solved";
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

    // NEVER flag an MCQ as needsReview merely because it was AI-solved
    const unresolvedMcq = type === "mcq" && correctIndex < 0;
    const explicitAmbiguous = raw.needsReview === true && raw.answerSource !== "ai_solved"
      ? true
      : raw.needsReview === true && typeof raw.reviewNotes === "string" && raw.reviewNotes.trim().length > 0 && !/no\s+explicit\s+answer\s+key/i.test(raw.reviewNotes);
    const needsReview = unresolvedMcq || explicitAmbiguous;
    const reviewNotes =
      needsReview
        ? typeof raw.reviewNotes === "string" && raw.reviewNotes.trim()
          ? raw.reviewNotes.trim()
          : unresolvedMcq
            ? "Could not auto-determine the correct option — please verify."
            : undefined
        : undefined;

    const sharedFields = normalizeSharedContextFields({
      sharedContext:
        typeof raw.sharedContext === "string" ? raw.sharedContext : undefined,
      contextTitle:
        typeof raw.contextTitle === "string" ? raw.contextTitle : undefined,
      contextGroupId:
        typeof raw.contextGroupId === "string" ? raw.contextGroupId : undefined,
    });

    return sanitizeForPostgres({
      number: num,
      type,
      question: questionText,
      options: type === "mcq" ? cleanOptions : [],
      correctIndex,
      correctOptionLetter,
      correctAnswerText,
      answerSource,
      hasExplicitAnswer,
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
      ...sharedFields,
    });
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
  signal?: AbortSignal;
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
      text: `Extract ALL exam questions (both Multiple-Choice and Written Response) from these scanned exam page(s) (Chunk ${params.chunkIndex + 1} of ${params.totalChunks}). Strictly classify by selectable options (2+ options = 'mcq', no options = 'written' with options: []). For every MCQ, use the PDF answer key if printed ('pdf_key') or solve it accurately yourself ('ai_solved').`,
    });
  } else {
    const text = sanitizeDbString(params.chunkText ?? "").trim();
    if (!text) {
      return {
        questions: [],
        model: MODEL_CANDIDATES[0],
        truncated: false,
      };
    }
    parts.push({
      text: `Extract ALL exam questions (both Multiple-Choice and Written Response) from the following exam text chunk (${params.chunkIndex + 1}/${params.totalChunks}). Strictly classify by selectable options (2+ options = 'mcq', no options = 'written' with options: []). For every MCQ, use the PDF answer key if printed ('pdf_key') or solve it accurately yourself ('ai_solved').\n\n${text}`,
    });
  }

  let lastErr: unknown = null;
  for (const model of MODEL_CANDIDATES) {
    if (params.signal?.aborted) {
      const abortErr = new Error(
        "PDF AI extraction timed out. Please retry with a smaller chunk or fewer pages."
      );
      abortErr.name = "TimeoutError";
      throw abortErr;
    }
    try {
      const response = await ai.models.generateContent({
        model,
        contents: { parts },
        config: {
          systemInstruction: CHUNK_SYSTEM_PROMPT,
          responseMimeType: "application/json",
          responseSchema: CHUNK_RESPONSE_SCHEMA,
          abortSignal: params.signal,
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
      const verifiedQuestions =
        params.mode === "text" && params.chunkText
          ? applyDeterministicScenarioRanges(
              decoded.questions,
              sanitizeDbString(params.chunkText)
            )
          : decoded.questions;
      return sanitizeForPostgres({
        examTitle: decoded.examTitle,
        questions: verifiedQuestions,
        model,
        truncated: decoded.truncated,
      });
    } catch (err) {
      lastErr = err;
      if (params.signal?.aborted || isAbortOrTimeoutError(err)) {
        throw err;
      }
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
  signal?: AbortSignal;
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
      abortSignal: params.signal,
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

  return sanitizeForPostgres({
    examTitle: validated.examTitle,
    questions,
    model: "gemini-4-hydrogen",
  });
}
