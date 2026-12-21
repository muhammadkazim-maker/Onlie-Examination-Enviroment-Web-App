import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  matchAlternativeAgainstDictionary,
  precomputeActiveQuestionDictionary,
} from "@/lib/proctoring/speech-monitor";
import {
  parseSpeechCheckJson,
  stripAudioDataUrlPrefix,
  stripHtmlForVoiceGuard,
} from "@/lib/proctoring/voice-guard-utils";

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

const AI_SPEECH_MIN_CONFIDENCE = 0.45;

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
        "True if even a SINGLE softly pronounced, murmured, or whispered exam word, partial term, number, formula, option letter, or help-seeking cue related to ACTIVE_QUESTION or ACTIVE_OPTIONS is heard.",
    },
    transcript: {
      type: Type.STRING,
      description:
        "Verbatim English transcription of what was spoken or whispered (empty string if pure silence, fan/AC noise, breathing, sigh, cough, keyboard/mouse click).",
    },
    matchedContent: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description:
        "Exact single word(s), partial term, number, formula, option letter, or cue heard from the active question or options (empty array if none).",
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
      typeof body.questionText === "string"
        ? stripHtmlForVoiceGuard(body.questionText)
        : "";
    const options = Array.isArray(body.options)
      ? body.options
          .filter((o): o is string => typeof o === "string")
          .map((o) => stripHtmlForVoiceGuard(o))
          .filter(Boolean)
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

ULTRA-SENSITIVE SINGLE-WORD WHISPER PROCTORING RULES:
1. This 2-second audio clip is gain-boosted to detect VERY QUIET, FAINT, MURMURED, OR WHISPERED speech (including South Asian / Pakistani-accented English).
2. Listen with maximum sensitivity for EVEN A SINGLE word, syllable cluster, number, or option letter spoken softly or slightly mispronounced. Transcribe verbatim into "transcript".
3. Set "isViolation": true if you detect ANY of the following with confidence >= 0.45:
   - EVEN ONE SINGLE WORD, partial term, number, formula, or option value related to ACTIVE_QUESTION or ACTIVE_OPTIONS (even short words like "mass", "ion", "cell", "acid", "9.8", "Na", "photo").
   - Any spoken option letter or choice ("A", "B", "C", "D", "option A", "option B", "option C", "option D", "number A/B/C/D").
   - Any quiet help-seeking word or phrase ("answer", "tell me", "what is the answer").
4. Set "isViolation": false ONLY if the clip is pure silence, non-speech noise (fan, AC, breathing, sigh, cough, keyboard click, mouse click), or clear speech completely unrelated to the exam question, options, or answers -> return "isViolation": false, "matchedContent": [], "reason": "none".`;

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
                  "You are an ultra-sensitive exam audio proctor analyzing a 2-second gain-boosted clip for even a single faint, murmured, or whispered exam word, option letter, number, formula, or help-seeking word (including Pakistani-accented English). Ignore only pure silence, non-speech noise (fan, AC, breathing, cough, sigh, keyboard/mouse clicks), and unrelated speech. Return raw JSON only.",
                responseMimeType: "application/json",
                responseSchema: CHECK_SPEECH_SCHEMA,
                maxOutputTokens: 256,
                thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              }
            : {
                systemInstruction:
                  "You are an ultra-sensitive exam audio proctor analyzing a 2-second gain-boosted clip for even a single faint, murmured, or whispered exam word, option letter, number, formula, or help-seeking word (including Pakistani-accented English). Ignore only pure silence, non-speech noise (fan, AC, breathing, cough, sigh, keyboard/mouse clicks), and unrelated speech. Return raw JSON only.",
                responseMimeType: "application/json",
                responseSchema: CHECK_SPEECH_SCHEMA,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
        });
        rawJsonText = (response.text ?? "").trim();
        if (rawJsonText) break;
      } catch (err) {
        lastErr = err;
        console.warn("[VoiceGuard] check-speech model attempt failed:", {
          model,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (!rawJsonText) {
      throw lastErr instanceof Error
        ? lastErr
        : new Error("Empty response from Gemini speech checker.");
    }

    const parsed = parseSpeechCheckJson(rawJsonText);
    const { transcript, confidence, matchedTerms: aiMatchedTerms } = parsed;

    const hasQuestionContext = Boolean(questionText || options.length > 0);
    const dict = hasQuestionContext
      ? precomputeActiveQuestionDictionary(questionText, options)
      : null;
    const dictMatch =
      dict && transcript
        ? matchAlternativeAgainstDictionary(transcript, dict)
        : null;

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
      hasQuestionContext &&
      parsed.isViolation === true &&
      confidence >= AI_SPEECH_MIN_CONFIDENCE &&
      (matchedFromAi?.matched || aiMatchedTerms.length > 0 || transcript.length > 0)
    ) {
      // Do NOT discard valid whispered/accented Gemini verdicts when strict local
      // matching misses phonetic variants of the active question or options.
      isViolation = true;
      violationReason = sanitizeViolationReason(
        parsed.violationReason || "spoken_exam_content",
        true
      );
      matchedTerms = matchedFromAi?.matched
        ? matchedFromAi.matchedWords.length > 0
          ? matchedFromAi.matchedWords
          : aiMatchedTerms
        : aiMatchedTerms.length > 0
          ? aiMatchedTerms
          : [transcript.slice(0, 60)];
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
