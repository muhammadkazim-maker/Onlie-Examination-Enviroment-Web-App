import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  matchAlternativeAgainstDictionary,
  precomputeActiveQuestionDictionary,
} from "@/lib/proctoring/speech-monitor";

export const runtime = "nodejs";
export const maxDuration = 15;

export type SpeechViolationReason =
  | "spoken_exam_content"
  | "asking_for_help"
  | "external_voice_answering"
  | "none";

export interface CheckSpeechResponsePayload {
  isViolation: boolean;
  reason: string;
  matchedContent: string[];
  violationReason: SpeechViolationReason;
  transcript: string;
  matchedTerms: string[];
  confidence: number;
  hasQuestionWordMatch: boolean;
  matchedWord: string;
}

interface CheckSpeechRequestBody {
  audioBase64?: string;
  mimeType?: string;
  questionText?: string;
  options?: string[];
}

const AI_SPEECH_MIN_CONFIDENCE = 0.68;

const MODEL_CANDIDATES = [
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
] as const;

const CHECK_SPEECH_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    isViolation: {
      type: Type.BOOLEAN,
      description:
        "True ONLY if the audio clearly contains spoken or whispered words/terms/numbers/formulas from the ACTIVE EXAM QUESTION or ACTIVE MCQ OPTIONS.",
    },
    transcript: {
      type: Type.STRING,
      description:
        "Verbatim English transcription of what was spoken or whispered (empty string if silence, fan/AC noise, typing, coughing, sighs, or filler sounds).",
    },
    matchedContent: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        "Exact distinctive words, numbers, formulas, or option text from the active question or options heard in the audio (empty array if none).",
    },
    confidence: {
      type: Type.NUMBER,
      description: "Confidence score strictly between 0.0 and 1.0.",
    },
    reason: {
      type: Type.STRING,
      description:
        'Brief explanation of the match (or "none" if no active question or option content was spoken).',
    },
  },
  required: [
    "isViolation",
    "transcript",
    "matchedContent",
    "confidence",
    "reason",
  ],
};

function stripAudioDataUrlPrefix(
  input: string,
  fallbackMime = "audio/webm"
): { mimeType: string; data: string } {
  const trimmed = input.trim();
  const match = trimmed.match(/^data:(audio\/[a-zA-Z0-9.+;-]+);base64,(.+)$/i);
  if (match) {
    const rawMime = match[1].split(";")[0].trim().toLowerCase();
    return {
      mimeType: rawMime || fallbackMime,
      data: match[2],
    };
  }
  const cleanMime =
    fallbackMime.split(";")[0].trim().toLowerCase() || "audio/webm";
  return {
    mimeType: cleanMime,
    data: trimmed,
  };
}

function normalizeConfidence(raw: unknown, fallback: number): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string"
        ? Number.parseFloat(raw)
        : NaN;
  if (!Number.isFinite(num)) return fallback;
  const scaled = num > 1 ? num / 100 : num;
  return Math.max(0, Math.min(1, Number(scaled.toFixed(3))));
}

function sanitizeViolationReason(
  raw: unknown,
  isViolation: boolean
): SpeechViolationReason {
  if (!isViolation) return "none";
  if (
    raw === "spoken_exam_content" ||
    raw === "asking_for_help" ||
    raw === "external_voice_answering"
  ) {
    return raw;
  }
  return "spoken_exam_content";
}

export async function POST(request: NextRequest) {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey.startsWith("your_")) {
      return NextResponse.json(
        { error: "GEMINI_API_KEY is not configured on the server." },
        { status: 503 }
      );
    }

    let body: CheckSpeechRequestBody;
    try {
      body = (await request.json()) as CheckSpeechRequestBody;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    if (!body.audioBase64 || typeof body.audioBase64 !== "string") {
      return NextResponse.json(
        { error: "Missing 'audioBase64' field." },
        { status: 400 }
      );
    }

    const questionText =
      typeof body.questionText === "string" ? body.questionText.trim() : "";
    const options = Array.isArray(body.options)
      ? body.options.filter((o): o is string => typeof o === "string")
      : [];

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });

    const audioData = stripAudioDataUrlPrefix(
      body.audioBase64,
      body.mimeType || "audio/webm"
    );

    const formattedOptions = options
      .map((opt, idx) => `${String.fromCharCode(65 + idx)}: ${opt}`)
      .join("\n");

    const promptText = `ACTIVE_QUESTION:
"${questionText}"

ACTIVE_OPTIONS:
${formattedOptions}

STRICT EXAM-CONTENT-ONLY RULES:
1. Transcribe any clear English speech or soft whisper accurately (even low-volume whispers).
2. Set "isViolation": true ONLY if the speaker speaks or whispers content from ACTIVE_QUESTION or ACTIVE_OPTIONS with confidence >= 0.68:
   - At least 2 meaningful words (>= 3 chars, ignoring stop words like the/is/are/what/which/and/or/not/of/to/in/on/at/for/by/with/from/that/this/all/none/above/following), OR
   - At least 1 distinctive keyword (>= 6 chars) from ACTIVE_QUESTION or ACTIVE_OPTIONS, OR
   - An exact short option, number, or formula from ACTIVE_OPTIONS / ACTIVE_QUESTION.
3. DO NOT flag generic wake phrases, unrelated speech, fan/AC noise, typing, coughs, sighs, silence, or filler words ("hmm", "uh", "um", "okay") if they do NOT match ACTIVE_QUESTION or ACTIVE_OPTIONS -> return "isViolation": false, "matchedContent": [], "reason": "none".`;

    let rawJsonText = "";
    let lastErr: unknown = null;

    for (const model of MODEL_CANDIDATES) {
      const isFlashLite = model === "gemini-3.5-flash-lite";
      try {
        const response = await ai.models.generateContent({
          model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: audioData.mimeType,
                  data: audioData.data,
                },
              },
              { text: promptText },
            ],
          },
          config: isFlashLite
            ? {
                systemInstruction:
                  "You are a strict, high-precision exam audio proctor detecting cheating speech while ignoring ambient noise, coughs, and fillers. Return raw JSON only.",
                responseMimeType: "application/json",
                responseSchema: CHECK_SPEECH_SCHEMA,
                temperature: 0,
                maxOutputTokens: 200,
                thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              }
            : {
                systemInstruction:
                  "You are a strict, high-precision exam audio proctor detecting cheating speech while ignoring ambient noise, coughs, and fillers. Return raw JSON only.",
                responseMimeType: "application/json",
                responseSchema: CHECK_SPEECH_SCHEMA,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
        });
        rawJsonText = (response.text ?? "").trim();
        if (rawJsonText) break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!rawJsonText) {
      throw lastErr instanceof Error
        ? lastErr
        : new Error("Empty response from Gemini speech checker.");
    }

    const cleaned = rawJsonText
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    const parsed = JSON.parse(cleaned) as {
      isViolation?: boolean;
      transcript?: string;
      matchedContent?: string[];
      matchedTerms?: string[];
      confidence?: number;
      reason?: string;
      violationReason?: string;
    };

    const transcript =
      typeof parsed.transcript === "string" ? parsed.transcript.trim() : "";
    const confidence = normalizeConfidence(parsed.confidence, 0);
    const rawMatched = Array.isArray(parsed.matchedContent)
      ? parsed.matchedContent
      : Array.isArray(parsed.matchedTerms)
        ? parsed.matchedTerms
        : [];
    const aiMatchedTerms = rawMatched
      .filter((t): t is string => typeof t === "string")
      .map((t) => t.trim())
      .filter(Boolean);

    const dict =
      questionText || options.length > 0
        ? precomputeActiveQuestionDictionary(questionText, options)
        : null;
    const dictMatch =
      dict && transcript
        ? matchAlternativeAgainstDictionary(transcript, dict)
        : null;

    // Strictly verify against ACTIVE_QUESTION / ACTIVE_OPTIONS (no wake-phrase-only triggers)
    const matchedFromAi =
      dict && aiMatchedTerms.length > 0
        ? matchAlternativeAgainstDictionary(aiMatchedTerms.join(" "), dict)
        : null;

    let isViolation = false;
    let violationReason: SpeechViolationReason = "none";
    let matchedTerms: string[] = [];

    if (dictMatch?.matched) {
      isViolation = true;
      violationReason = "spoken_exam_content";
      matchedTerms =
        dictMatch.matchedWords.length > 0
          ? dictMatch.matchedWords
          : [dictMatch.matchedWord].filter(Boolean);
    } else if (
      parsed.isViolation === true &&
      confidence >= AI_SPEECH_MIN_CONFIDENCE &&
      matchedFromAi?.matched
    ) {
      isViolation = true;
      violationReason = sanitizeViolationReason(
        parsed.violationReason || "spoken_exam_content",
        true
      );
      matchedTerms =
        matchedFromAi.matchedWords.length > 0
          ? matchedFromAi.matchedWords
          : aiMatchedTerms;
    }

    const effectiveConfidence = isViolation
      ? Math.max(confidence, dictMatch?.matched ? 0.85 : AI_SPEECH_MIN_CONFIDENCE)
      : confidence;

    const primaryMatchedWord = matchedTerms[0] ?? "";
    const reasonText = isViolation
      ? (typeof parsed.reason === "string" && parsed.reason.trim()) ||
        `Matched active exam content: ${matchedTerms.join(", ")}`
      : "none";

    return NextResponse.json({
      isViolation,
      reason: reasonText,
      matchedContent: isViolation ? matchedTerms : [],
      violationReason,
      transcript,
      matchedTerms: isViolation ? matchedTerms : [],
      confidence: effectiveConfidence,
      hasQuestionWordMatch: isViolation,
      matchedWord: isViolation ? primaryMatchedWord : "",
    } satisfies CheckSpeechResponsePayload);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "Failed to analyze speech audio clip.";
    console.warn("[VoiceGuard] /api/proctoring/check-speech error:", message);
    return NextResponse.json(
      {
        error: message,
        code: "SPEECH_CHECK_FAILED",
      },
      { status: 500 }
    );
  }
}
