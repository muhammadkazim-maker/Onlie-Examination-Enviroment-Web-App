import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

export const runtime = "nodejs";
export const maxDuration = 15;

export interface VerifyIdentityResponsePayload {
  isSamePerson: boolean;
  confidence: number;
  reason: string;
  model?: string;
}

interface VerifyIdentityRequestBody {
  compositeImageBase64?: string;
  triggerReason?: string;
}

const VERIFY_IDENTITY_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    isSamePerson: {
      type: Type.BOOLEAN,
      description:
        "True if REGISTERED STUDENT (left half) and LIVE CANDIDATE (right half) are the same individual. False if they show different bone structure, facial features, age, gender, or overall identity.",
    },
    confidence: {
      type: Type.NUMBER,
      description:
        "Confidence score strictly between 0.0 and 1.0 in your isSamePerson verdict.",
    },
    reason: {
      type: Type.STRING,
      description:
        "Concise 1-sentence biometric comparison of facial features between REGISTERED STUDENT (left) and LIVE CANDIDATE (right).",
    },
  },
  required: ["isSamePerson", "confidence", "reason"],
};

const SYSTEM_INSTRUCTION = `You are a fast, decisive forensic exam identity verifier inspecting a 384x192 side-by-side composite JPEG:
- Left Half (192x192, labeled "REGISTERED STUDENT"): Reference photo of the registered student.
- Right Half (192x192, labeled "LIVE CANDIDATE"): Live webcam crop of the person currently seated at the exam screen.

DECISIVE ANTI-IMPERSONATION RULES:
1. Compare REGISTERED STUDENT (left) vs LIVE CANDIDATE (right) across permanent identity traits: bone structure, eye shape & spacing, eyebrows, nose width/bridge, mouth/lips, jawline/chin, ears, skin tone, facial hair/beard pattern, and apparent age/gender features.
2. Ignore normal webcam brightness/color temperature shifts, blinking, smiling, slight head angle changes, hair falling differently, or putting on/removing eyeglasses—so the genuine registered student always returns "isSamePerson": true.
3. DO NOT be overly hesitant when a seat swap or impersonation occurs: if the two faces show different bone structure, facial features, age, gender, or overall human identity, immediately return "isSamePerson": false with an accurate confidence score (0.0 to 1.0).
4. Only default to "isSamePerson": true if the face is severely blurred/unreadable; whenever both faces are reasonably visible and clearly belong to different people, decisively return "isSamePerson": false.
5. Output concise raw JSON only matching the schema with confidence strictly between 0.0 and 1.0.`;

const MODEL_CANDIDATES = [
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
] as const;

function stripDataUrlPrefix(input: string): { mimeType: string; data: string } {
  const trimmed = input.trim();
  const match = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/i);
  if (match) {
    return {
      mimeType: match[1].toLowerCase(),
      data: match[2],
    };
  }
  return {
    mimeType: "image/jpeg",
    data: trimmed,
  };
}

export function normalizeIdentityConfidence(
  raw: unknown,
  fallback: number
): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string"
        ? Number.parseFloat(raw)
        : NaN;
  if (!Number.isFinite(num)) {
    return fallback;
  }
  const scaled = num > 1 ? num / 100 : num;
  return Math.max(0, Math.min(1, Number(scaled.toFixed(3))));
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

    let body: VerifyIdentityRequestBody;
    try {
      body = (await request.json()) as VerifyIdentityRequestBody;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    if (
      !body.compositeImageBase64 ||
      typeof body.compositeImageBase64 !== "string"
    ) {
      return NextResponse.json(
        { error: "Missing 'compositeImageBase64' field." },
        { status: 400 }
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

    const compositeImg = stripDataUrlPrefix(body.compositeImageBase64);
    const triggerNote = body.triggerReason
      ? `Verification trigger: ${body.triggerReason}.`
      : "Compare REGISTERED STUDENT (left) vs LIVE CANDIDATE (right).";

    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    > = [
      {
        inlineData: {
          mimeType: compositeImg.mimeType,
          data: compositeImg.data,
        },
      },
      {
        text: `${triggerNote} Compare REGISTERED STUDENT (left) vs LIVE CANDIDATE (right) across bone structure, eyes, eyebrows, nose, mouth, jawline, ears, skin tone, facial hair, and age/gender. Ignore lighting, expression, slight angle, or glasses, but decisively flag different individuals. Return strict JSON only.`,
      },
    ];

    let rawJsonText = "";
    let usedModel = "";
    const modelErrors: string[] = [];

    for (const model of MODEL_CANDIDATES) {
      const isFlashLite = model === "gemini-3.5-flash-lite";
      try {
        const response = await ai.models.generateContent({
          model,
          contents: { parts },
          config: isFlashLite
            ? {
                systemInstruction: SYSTEM_INSTRUCTION,
                responseMimeType: "application/json",
                responseSchema: VERIFY_IDENTITY_SCHEMA,
                temperature: 0,
                maxOutputTokens: 120,
                thinkingConfig: {
                  thinkingLevel: ThinkingLevel.MINIMAL,
                },
              }
            : {
                // gemini-4-hydrogen fallback matching /api/exams/parse-pdf (no deprecated temperature; LOW thinking)
                systemInstruction: SYSTEM_INSTRUCTION,
                responseMimeType: "application/json",
                responseSchema: VERIFY_IDENTITY_SCHEMA,
                thinkingConfig: {
                  thinkingLevel: ThinkingLevel.LOW,
                },
              },
        });
        const text = (response.text ?? "").trim();
        if (text) {
          rawJsonText = text;
          usedModel = model;
          break;
        }
        modelErrors.push(`${model}: empty response`);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        modelErrors.push(`${model}: ${errMsg}`);
        console.warn(
          `[/api/proctoring/verify-identity] model ${model} failed:`,
          errMsg
        );
        // If Flash Lite rejected thinkingConfig specifically, retry once without thinkingConfig before falling back
        if (isFlashLite && /thinking/i.test(errMsg)) {
          try {
            const retryRes = await ai.models.generateContent({
              model,
              contents: { parts },
              config: {
                systemInstruction: SYSTEM_INSTRUCTION,
                responseMimeType: "application/json",
                responseSchema: VERIFY_IDENTITY_SCHEMA,
                temperature: 0,
                maxOutputTokens: 120,
              },
            });
            const retryText = (retryRes.text ?? "").trim();
            if (retryText) {
              rawJsonText = retryText;
              usedModel = model;
              break;
            }
          } catch (retryErr) {
            const retryMsg =
              retryErr instanceof Error ? retryErr.message : String(retryErr);
            modelErrors.push(`${model} (no-thinking retry): ${retryMsg}`);
            console.warn(
              `[/api/proctoring/verify-identity] model ${model} retry failed:`,
              retryMsg
            );
          }
        }
      }
    }

    if (!rawJsonText) {
      return NextResponse.json(
        {
          error: `Gemini identity verification failed across all models (${modelErrors.join(" | ")})`,
          modelErrors,
        },
        { status: 502 }
      );
    }

    const cleaned = rawJsonText
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    let parsed: Partial<VerifyIdentityResponsePayload>;
    try {
      parsed = JSON.parse(cleaned) as Partial<VerifyIdentityResponsePayload>;
    } catch (parseErr) {
      console.warn(
        "[/api/proctoring/verify-identity] JSON parse error:",
        parseErr,
        cleaned.slice(0, 300)
      );
      return NextResponse.json(
        {
          error: "Malformed JSON returned by Gemini identity verifier.",
          rawSnippet: cleaned.slice(0, 200),
        },
        { status: 502 }
      );
    }

    const rawIsSame =
      typeof parsed.isSamePerson === "boolean" ? parsed.isSamePerson : true;
    const confidence = normalizeIdentityConfidence(
      parsed.confidence,
      rawIsSame ? 0.92 : 0.68
    );

    // Decisive mismatch gate: trigger mismatch whenever isSamePerson === false && confidence >= 0.65
    const isSamePerson = rawIsSame || confidence < 0.65;

    const result: VerifyIdentityResponsePayload = {
      isSamePerson,
      confidence,
      reason:
        typeof parsed.reason === "string" && parsed.reason.trim()
          ? parsed.reason.trim()
          : isSamePerson
            ? "Biometric facial structure matches registered student."
            : "Biometric facial features clearly belong to a different individual.",
      model: usedModel,
    };

    return NextResponse.json(result);
  } catch (err) {
    console.warn("[/api/proctoring/verify-identity] unexpected error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to verify candidate identity.",
      },
      { status: 500 }
    );
  }
}
