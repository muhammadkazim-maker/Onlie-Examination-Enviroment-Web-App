import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

export const runtime = "nodejs";
export const maxDuration = 15;

export type VerifiedDeviceCategory =
  | "mobile_phone"
  | "smartwatch"
  | "camera"
  | "tablet"
  | "laptop"
  | "earbuds_or_smart_glasses"
  | "other_electronic"
  | "none";

export interface VerifyDeviceResponsePayload {
  isProhibitedElectronic: boolean;
  deviceCategory: VerifiedDeviceCategory;
  detectedItem: string;
  confidence: number;
  reason: string;
}

interface VerifyDeviceRequestBody {
  imageBase64?: string;
  cropBase64?: string;
  candidateLabel?: string;
  boundingBox?: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
}

const VERIFY_DEVICE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    isProhibitedElectronic: {
      type: Type.BOOLEAN,
      description:
        "True ONLY if a genuine prohibited electronic device (smartphone front/back, smartwatch with display, digital/action camera, tablet, secondary laptop/monitor, earbuds or smart glasses) is clearly visible.",
    },
    deviceCategory: {
      type: Type.STRING,
      description:
        "One of: mobile_phone, smartwatch, camera, tablet, laptop, earbuds_or_smart_glasses, other_electronic, none.",
    },
    detectedItem: {
      type: Type.STRING,
      description:
        "Concise name of the actual object seen (e.g. 'smartphone back camera bump', 'Apple Watch on wrist', 'office stapler', 'plastic pen', 'eyeglass case', 'coffee mug').",
    },
    confidence: {
      type: Type.NUMBER,
      description: "Confidence score from 0.0 to 1.0.",
    },
    reason: {
      type: Type.STRING,
      description:
        "Brief 1-sentence visual justification explaining why it is or is not a prohibited electronic device.",
    },
  },
  required: [
    "isProhibitedElectronic",
    "deviceCategory",
    "detectedItem",
    "confidence",
    "reason",
  ],
};

const SYSTEM_INSTRUCTION = `You are a high-precision exam proctoring vision verifier.
Your task is to inspect a student's webcam frame (and optional zoomed object crop) and determine whether a PROHIBITED ELECTRONIC DEVICE is present, while strictly rejecting all harmless everyday desk/stationery items.

ULTRA-STRICT RULES:
1. Return "isProhibitedElectronic": true ONLY if you can clearly see a genuine electronic device held, worn visibly in front of the camera, or positioned in view:
   - "mobile_phone": Smartphone held or propped up (visible screen, OR back of phone showing camera lenses/case/edges).
   - "smartwatch": Smartwatch or fitness band with an electronic screen on the wrist or in hand.
   - "camera": Digital camera, webcam held in hand, action camera, or hidden lens device.
   - "tablet": iPad or tablet device.
   - "laptop": Secondary laptop or secondary monitor visible in the frame.
   - "earbuds_or_smart_glasses": Wireless earbuds in ear/hand or smart glasses with camera/LED.
2. Return "isProhibitedElectronic": false and "deviceCategory": "none" for ALL non-electronic everyday, stationery, or room objects:
   - Stapler, hole punch, tape dispenser, pen, pencil, marker, highlighter, ruler, eraser, sharpener.
   - Notebook, paper sheet, book, wallet, ID card, glasses or eyeglass case, watch with a plain non-electronic analog dial (unless clearly a smartwatch screen).
   - Water bottle, coffee mug, cup, snack, furniture, wall switchboard, AC remote sitting untouched on a distant wall/shelf, clothing, hands, or shadows.
3. If the object is blurry, ambiguous, or looks like a stapler / stationery item rather than an electronic device, you MUST return "isProhibitedElectronic": false and "deviceCategory": "none". Never guess against the student.`;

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

const VALID_CATEGORIES = new Set<VerifiedDeviceCategory>([
  "mobile_phone",
  "smartwatch",
  "camera",
  "tablet",
  "laptop",
  "earbuds_or_smart_glasses",
  "other_electronic",
  "none",
]);

export async function POST(request: NextRequest) {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey.startsWith("your_")) {
      return NextResponse.json(
        { error: "GEMINI_API_KEY is not configured on the server." },
        { status: 503 }
      );
    }

    let body: VerifyDeviceRequestBody;
    try {
      body = (await request.json()) as VerifyDeviceRequestBody;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    if (!body.imageBase64 || typeof body.imageBase64 !== "string") {
      return NextResponse.json(
        { error: "Missing 'imageBase64' field." },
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

    const fullImage = stripDataUrlPrefix(body.imageBase64);
    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    > = [
      {
        inlineData: {
          mimeType: fullImage.mimeType,
          data: fullImage.data,
        },
      },
    ];

    if (body.cropBase64 && typeof body.cropBase64 === "string") {
      const cropImg = stripDataUrlPrefix(body.cropBase64);
      parts.push({
        inlineData: {
          mimeType: cropImg.mimeType,
          data: cropImg.data,
        },
      });
    }

    const bboxHint = body.boundingBox
      ? `Candidate region (normalized 0..1): x=${body.boundingBox.x.toFixed(2)}, y=${body.boundingBox.y.toFixed(2)}, w=${body.boundingBox.w.toFixed(2)}, h=${body.boundingBox.h.toFixed(2)}.`
      : "Inspect the student's hands, wrists, and foreground workspace.";
    const labelHint = body.candidateLabel
      ? `Local detector candidate hint: "${body.candidateLabel}" (note: local COCO detector frequently mistakes staplers, pens, or eyeglass cases for phones/remotes — verify carefully).`
      : "Periodic handheld & wrist sweep for smartwatches, phones, or cameras.";

    parts.push({
      text: `${labelHint} ${bboxHint} Verify if a prohibited electronic device is genuinely visible. Output strict JSON only.`,
    });

    const modelAttempts: Array<{
      model: string;
      thinkingConfig: { thinkingBudget?: number; thinkingLevel?: ThinkingLevel };
    }> = [
      {
        model: "gemini-3.1-flash-lite",
        thinkingConfig: { thinkingBudget: 0 },
      },
      {
        model: "gemini-3.1-flash-lite",
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      },
      {
        model: "gemini-4-hydrogen",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    ];

    let rawJsonText = "";
    let lastErr: unknown = null;

    for (const attempt of modelAttempts) {
      try {
        const response = await ai.models.generateContent({
          model: attempt.model,
          contents: { parts },
          config: {
            systemInstruction: SYSTEM_INSTRUCTION,
            responseMimeType: "application/json",
            responseSchema: VERIFY_DEVICE_SCHEMA,
            thinkingConfig: attempt.thinkingConfig,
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
        : new Error("Empty response from Gemini device verifier.");
    }

    const cleaned = rawJsonText
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    const parsed = JSON.parse(cleaned) as Partial<VerifyDeviceResponsePayload>;

    const rawCat = String(parsed.deviceCategory || "none")
      .trim()
      .toLowerCase() as VerifiedDeviceCategory;
    const deviceCategory: VerifiedDeviceCategory = VALID_CATEGORIES.has(rawCat)
      ? rawCat
      : "none";

    const isProhibitedElectronic =
      Boolean(parsed.isProhibitedElectronic) && deviceCategory !== "none";
    const confidence =
      typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
        ? Math.max(0, Math.min(1, parsed.confidence))
        : isProhibitedElectronic
          ? 0.75
          : 0.9;

    const result: VerifyDeviceResponsePayload = {
      isProhibitedElectronic,
      deviceCategory: isProhibitedElectronic ? deviceCategory : "none",
      detectedItem:
        typeof parsed.detectedItem === "string" && parsed.detectedItem.trim()
          ? parsed.detectedItem.trim()
          : isProhibitedElectronic
            ? deviceCategory.replace(/_/g, " ")
            : "non-electronic object",
      confidence,
      reason:
        typeof parsed.reason === "string" && parsed.reason.trim()
          ? parsed.reason.trim()
          : "",
    };

    return NextResponse.json(result);
  } catch (err) {
    console.warn("[/api/proctoring/verify-device] error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to verify electronic device candidate.",
      },
      { status: 500 }
    );
  }
}
