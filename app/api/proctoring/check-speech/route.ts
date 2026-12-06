import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  matchAlternativeAgainstDictionary,
  precomputeActiveQuestionDictionary,
} from "@/lib/proctoring/speech-monitor";

export const runtime = "nodejs";
export const maxDuration = 15;

export interface CheckSpeechResponsePayload {
  hasQuestionWordMatch: boolean;
  matchedWord: string;
  transcript: string;
  confidence: number;
}

interface CheckSpeechRequestBody {
  audioBase64?: string;
  mimeType?: string;
  questionText?: string;
  options?: string[];
}

const CHECK_SPEECH_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    hasQuestionWordMatch: {
      type: Type.BOOLEAN,
      description:
        "True ONLY if the speaker whispered or spoke at least one distinctive word, number, formula symbol, or answer option from the active exam question or its options.",
    },
    matchedWord: {
      type: Type.STRING,
      description:
        "The exact word, number, or option from the active question or options that was spoken (empty string if no match).",
    },
    transcript: {
      type: Type.STRING,
      description:
        "Verbatim transcription of what was whispered or spoken in the audio clip (empty string if silence or non-speech noise).",
    },
    confidence: {
      type: Type.NUMBER,
      description: "Confidence score from 0.0 to 1.0.",
    },
  },
  required: ["hasQuestionWordMatch", "matchedWord", "transcript", "confidence"],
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
  const cleanMime = fallbackMime.split(";")[0].trim().toLowerCase() || "audio/webm";
  return {
    mimeType: cleanMime,
    data: trimmed,
  };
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

    if (!questionText && options.length === 0) {
      return NextResponse.json({
        hasQuestionWordMatch: false,
        matchedWord: "",
        transcript: "",
        confidence: 0,
      } satisfies CheckSpeechResponsePayload);
    }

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

    const promptText = `ACTIVE EXAM QUESTION:
"${questionText}"

ACTIVE MCQ OPTIONS:
${formattedOptions}

INSTRUCTIONS:
1. Transcribe any speech or soft whisper in the audio clip accurately (including South Asian / Indian / Pakistani / Urdu-accented English and scientific or numeric terms).
2. Return "hasQuestionWordMatch": true ONLY if the speaker said or whispered at least ONE distinctive word, number, symbol, or option from the ACTIVE EXAM QUESTION or ACTIVE MCQ OPTIONS above.
3. Ignore all unrelated background voices, family chatter, TV noise, coughing, or general conversation that does NOT match any word in the active question or options ("hasQuestionWordMatch": false).`;

    const modelAttempts: Array<{
      model: string;
      thinkingLevel: ThinkingLevel;
    }> = [
      { model: "gemini-4-hydrogen", thinkingLevel: ThinkingLevel.LOW },
      { model: "gemini-3.1-flash-lite", thinkingLevel: ThinkingLevel.MINIMAL },
    ];

    let rawJsonText = "";
    let lastErr: unknown = null;

    for (const attempt of modelAttempts) {
      try {
        const response = await ai.models.generateContent({
          model: attempt.model,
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
          config: {
            systemInstruction:
              "You are an ultra-sensitive exam audio proctor that detects whispered or spoken words from the active exam question while ignoring unrelated conversation.",
            responseMimeType: "application/json",
            responseSchema: CHECK_SPEECH_SCHEMA,
            thinkingConfig: { thinkingLevel: attempt.thinkingLevel },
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

    // Run deterministic 5-layer dictionary verification on both transcript and matchedWord
    // so any whispered word transcribed by Gemini is strictly verified against the active question & options
    const dict = precomputeActiveQuestionDictionary(questionText, options);
    const transcriptMatch = transcript
      ? matchAlternativeAgainstDictionary(transcript, dict)
      : null;
    const rawMatchedWord =
      typeof parsed.matchedWord === "string" ? parsed.matchedWord.trim() : "";
    const wordMatch =
      !transcriptMatch?.matched && rawMatchedWord
        ? matchAlternativeAgainstDictionary(rawMatchedWord, dict)
        : null;

    const verifiedMatch = transcriptMatch?.matched
      ? transcriptMatch
      : wordMatch?.matched
        ? wordMatch
        : null;

    const hasQuestionWordMatch = Boolean(verifiedMatch?.matched);
    const matchedWord =
      verifiedMatch?.matchedWord ||
      verifiedMatch?.spokenToken ||
      (hasQuestionWordMatch ? rawMatchedWord : "");

    const confidence =
      typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
        ? Math.max(0, Math.min(1, parsed.confidence))
        : hasQuestionWordMatch
          ? 0.85
          : 0;

    return NextResponse.json({
      hasQuestionWordMatch,
      matchedWord: hasQuestionWordMatch ? matchedWord : "",
      transcript,
      confidence,
    } satisfies CheckSpeechResponsePayload);
  } catch (err) {
    console.warn("[/api/proctoring/check-speech] error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to analyze mobile speech clip.",
      },
      { status: 500 }
    );
  }
}
