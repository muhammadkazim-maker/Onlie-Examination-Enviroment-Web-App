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
        "True if REGISTERED STUDENT (left half) and LIVE CANDIDATE (right half) are the same person, or if there is any ambiguity/blur/lighting difference. False ONLY if you are >= 80% certain they are two completely different human beings.",
    },
    confidence: {
      type: Type.NUMBER,
      description:
        "Confidence score between 0.0 and 1.0 in your isSamePerson verdict.",
    },
    reason: {
      type: Type.STRING,
      description:
        "Concise 1-sentence biometric comparison of permanent facial features between REGISTERED STUDENT (left) and LIVE CANDIDATE (right).",
    },
  },
  required: ["isSamePerson", "confidence", "reason"],
};

const SYSTEM_INSTRUCTION = `You are an ultra-reliable forensic exam identity verifier inspecting a 512x256 side-by-side composite JPEG:
- Left Half (256x256, labeled "REGISTERED STUDENT"): The reference photo of the registered student captured at the start of the exam.
- Right Half (256x256, labeled "LIVE CANDIDATE"): The live cropped webcam face of the candidate currently seated at the screen.

ULTRA-SAFE IDENTITY VERIFICATION RULES (ZERO FALSE POSITIVES ON THE REAL STUDENT):
1. Compare the face on the left ("REGISTERED STUDENT") against the face on the right ("LIVE CANDIDATE").
2. Focus ONLY on permanent biometric facial features: eye shape and inter-ocular spacing, nose bridge and nasal shape, brow structure, cheekbones, jawline, and overall craniofacial structure.
3. CRITICAL ANTI-FALSE-POSITIVE RULE: Explicitly IGNORE all differences in:
   - Room lighting, brightness, shadows, exposure, or webcam color temperature
   - Facial expressions (smiling, talking, squinting, blinking, neutral vs. open mouth, frowning)
   - Slight head tilt, yaw/pitch angle, or leaning closer/further from the webcam
   - Hair falling differently, bangs, or headwear adjustments
   - Putting on, adjusting, or removing prescription eyeglasses
4. Return "isSamePerson": false ONLY when you are clearly certain (confidence >= 0.80) that the two halves show TWO COMPLETELY DIFFERENT HUMAN BEINGS.
5. If the live image is blurry, dark, partially obscured, slightly angled, or if you have ANY doubt whatsoever, ALWAYS return "isSamePerson": true.
6. Output raw JSON only matching the schema with confidence strictly between 0.0 and 1.0.`;

const MODEL_CANDIDATES = [
  "gemini-3.1-flash-lite",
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
        text: `${triggerNote} Compare permanent facial structure between REGISTERED STUDENT (left) and LIVE CANDIDATE (right). Ignore lighting, expression, glasses, or slight pose differences. Return strict JSON only.`,
      },
    ];

    let rawJsonText = "";
    let usedModel = "";
    const modelErrors: string[] = [];

    for (const model of MODEL_CANDIDATES) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: { parts },
          config: {
            systemInstruction: SYSTEM_INSTRUCTION,
            responseMimeType: "application/json",
            responseSchema: VERIFY_IDENTITY_SCHEMA,
            thinkingConfig: {
              thinkingLevel:
                model === "gemini-3.1-flash-lite"
                  ? ThinkingLevel.MINIMAL
                  : ThinkingLevel.LOW,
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
      rawIsSame ? 0.92 : 0.75
    );

    // Ultra-safe guard: only permit isSamePerson: false when confidence >= 0.80
    const isSamePerson = rawIsSame || confidence < 0.8;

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
