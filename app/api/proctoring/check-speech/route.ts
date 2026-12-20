import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  detectCheatingOrAssistantPhrase,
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

const AI_SPEECH_MIN_CONFIDENCE = 0.75;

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
        "True ONLY if the audio clearly contains spoken exam question/option content, cheating/help-seeking phrases, AI assistant wake phrases, or an external voice giving answers.",
    },
    violationReason: {
      type: Type.STRING,
      description:
        'Must be one of: "spoken_exam_content", "asking_for_help", "external_voice_answering", or "none".',
    },
    transcript: {
      type: Type.STRING,
      description:
        "Verbatim English transcription of what was spoken or whispered (empty string if silence, fan/AC noise, typing, coughing, sighs, or filler sounds).",
    },
    matchedTerms: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        "Exact distinctive exam terms, numbers, formulas, or cheating/help-seeking phrases detected (empty array if none).",
    },
    confidence: {
      type: Type.NUMBER,
      description: "Confidence score strictly between 0.0 and 1.0.",
    },
  },
  required: [
    "isViolation",
    "violationReason",
    "transcript",
    "matchedTerms",
    "confidence",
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

    const promptText = `ACTIVE EXAM QUESTION (NO ANSWER KEY):
"${questionText}"

ACTIVE MCQ OPTIONS:
${formattedOptions}

STRICT VALIDITY RULES:
1. Transcribe any clear English speech or whisper accurately.
2. Flag "isViolation": true ONLY if at least one applies with high confidence (>= 0.75):
   a) "spoken_exam_content": Speaker reads >= 2 distinct meaningful words (>= 4 chars) from the active question/options, OR 1 distinctive domain/long word (>= 7 chars), OR an exact numeric/formula phrase from the question/options.
   b) "asking_for_help": Speaker says help-seeking or AI assistant wake phrases (e.g., "what is the answer", "tell me the answer", "which option", "option A/B/C/D", "hey google", "hey siri", "alexa", "chatgpt", "gemini").
   c) "external_voice_answering": Another person clearly dictates or tells an answer or option letter.
3. IGNORE ALL fans, AC, traffic, keyboard typing, mouse clicks, coughs, sighs, throat clearing, silence, single short filler words ("hmm", "uh", "um", "okay"), or unrelated background talk -> return "isViolation": false, "violationReason": "none", "matchedTerms": [].`;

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
    const parsed = JSON.parse(cleaned) as Partial<CheckSpeechResponsePayload>;

    const transcript =
      typeof parsed.transcript === "string" ? parsed.transcript.trim() : "";
    const confidence = normalizeConfidence(parsed.confidence, 0);
    const aiMatchedTerms = Array.isArray(parsed.matchedTerms)
      ? parsed.matchedTerms
          .filter((t): t is string => typeof t === "string")
          .map((t) => t.trim())
          .filter(Boolean)
      : [];

    const cheatPhraseMatch = transcript
      ? detectCheatingOrAssistantPhrase(transcript)
      : null;

    const dict =
      questionText || options.length > 0
        ? precomputeActiveQuestionDictionary(questionText, options)
        : null;
    const dictMatch =
      dict && transcript
        ? matchAlternativeAgainstDictionary(transcript, dict)
        : null;

    const aiDirectViolation =
      parsed.isViolation === true &&
      confidence >= AI_SPEECH_MIN_CONFIDENCE &&
      (parsed.violationReason === "asking_for_help" ||
        parsed.violationReason === "external_voice_answering");

    let isViolation = false;
    let violationReason: SpeechViolationReason = "none";
    let matchedTerms: string[] = [];

    if (cheatPhraseMatch) {
      isViolation = true;
      violationReason = "asking_for_help";
      matchedTerms = [cheatPhraseMatch.phrase];
    } else if (dictMatch?.matched) {
      isViolation = true;
      violationReason = "spoken_exam_content";
      matchedTerms =
        dictMatch.matchedWords.length > 0
          ? dictMatch.matchedWords
          : [dictMatch.matchedWord].filter(Boolean);
    } else if (aiDirectViolation) {
      isViolation = true;
      violationReason = sanitizeViolationReason(parsed.violationReason, true);
      matchedTerms =
        aiMatchedTerms.length > 0
          ? aiMatchedTerms
          : transcript
            ? [transcript.slice(0, 60)]
            : [];
    }

    const effectiveConfidence = isViolation
      ? Math.max(confidence, cheatPhraseMatch || dictMatch?.matched ? 0.85 : 0)
      : confidence;

    const primaryMatchedWord = matchedTerms[0] ?? "";

    return NextResponse.json({
      isViolation,
      violationReason,
      transcript,
      matchedTerms,
      confidence: effectiveConfidence,
      hasQuestionWordMatch: isViolation,
      matchedWord: isViolation ? primaryMatchedWord : "",
    } satisfies CheckSpeechResponsePayload);
  } catch (err) {
    console.warn("[/api/proctoring/check-speech] error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to analyze speech audio clip.",
      },
      { status: 500 }
    );
  }
}
