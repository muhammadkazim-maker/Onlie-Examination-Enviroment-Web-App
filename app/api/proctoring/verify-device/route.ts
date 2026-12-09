import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

export const runtime = "nodejs";
export const maxDuration = 15;

export type VerifiedDeviceCategory =
  | "mobile_phone_front"
  | "mobile_phone_back"
  | "earbuds_or_headphones"
  | "smartwatch"
  | "camera"
  | "tablet"
  | "secondary_laptop"
  | "smart_glasses"
  | "none";

export interface VerifyDeviceResponsePayload {
  isProhibitedElectronic: boolean;
  deviceCategory: VerifiedDeviceCategory;
  detectedItem: string;
  confidence: number;
  reason: string;
  model?: string;
}

interface VerifyDeviceRequestBody {
  imageBase64?: string;
  cropBase64?: string;
  candidateLabel?: string;
  triggerChannel?: "channel_a_detector" | "channel_b_motion" | "channel_c_sweep";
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
        "True ONLY if a genuine prohibited electronic device (smartphone front screen, smartphone backside/camera bump/lenses/case, wireless earbuds/AirPods/TWS stems/wired earphones/headphones, smartwatch/smartband, camera, tablet, secondary laptop/monitor, or smart glasses with camera/LED) is clearly visible.",
    },
    deviceCategory: {
      type: Type.STRING,
      description:
        "One of: mobile_phone_front, mobile_phone_back, earbuds_or_headphones, smartwatch, camera, tablet, secondary_laptop, smart_glasses, none.",
    },
    detectedItem: {
      type: Type.STRING,
      description:
        "Concise human-readable description of the detected item (e.g. 'Mobile phone (backside/camera module) held in hand', 'Mobile phone (front screen) in hand', 'Wireless earbuds in right ear', 'Smartwatch on wrist', 'office stapler', 'pen').",
    },
    confidence: {
      type: Type.NUMBER,
      description: "Confidence score from 0.0 to 1.0.",
    },
    reason: {
      type: Type.STRING,
      description:
        "Brief 1-sentence visual justification referencing the specific panel (MAIN, LEFT EAR, RIGHT EAR, or OBJECT/HAND).",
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

const SYSTEM_INSTRUCTION = `You are a high-speed forensic exam proctoring vision verifier inspecting a compact 4-panel composite JPEG (512x384):
- Left Panel (352x384, labeled "MAIN"): Main webcam frame of the student and workspace.
- Top-Right Panel (160x128, labeled "LEFT EAR"): Zoomed crop around the ear on the left side of the image.
- Middle-Right Panel (160x128, labeled "RIGHT EAR"): Zoomed crop around the ear on the right side of the image.
- Bottom-Right Panel (160x128, labeled "OBJECT/HAND"): Zoomed crop of the candidate object, hands, or chest/desk region.

STRICT DETECTION & ZERO-FALSE-POSITIVE RULES:
1. FLAG ("isProhibitedElectronic": true) whenever ANY prohibited electronic device is clearly visible in ANY panel:
   - "mobile_phone_front": Smartphone held, propped, or resting in hand/lap/desk with front screen, bezel, or display glass visible.
   - "mobile_phone_back": Backside of a smartphone held in one or two hands, near chest/desk, or partially covered by fingers. Look specifically for a rectangular/square camera island or bump, 1 to 4 circular camera lenses, flash LED dot, phone case camera cutout, MagSafe ring, or slim rectangular phone slab held in hand. Even if the front screen faces away, a phone backside MUST be flagged as "mobile_phone_back" with "isProhibitedElectronic": true.
   - "earbuds_or_headphones": Inspect "LEFT EAR", "RIGHT EAR", and "MAIN" for wireless earbuds / AirPods / TWS stems or bean-shaped buds seated in the ear, wired earphones/cables, neckband earphones, or over-ear/on-ear headphones.
     * EYEGLASS & EARRING EXCLUSION: Normal eyeglass temple arms resting over the top of the ear, earrings/studs on the earlobe, hair, and ear shadows are NOT earbuds.
   - "smartwatch": Smartwatch or smartband with an electronic/glass screen on wrist or in hand.
   - "camera": Digital camera, action camera, external webcam held in hand, or lens device.
   - "tablet": iPad or tablet screen/device.
   - "secondary_laptop": Secondary laptop or secondary monitor visible in the frame.
   - "smart_glasses": Electronic smart glasses with visible thick camera housing or recording LED (normal eyeglasses are NOT prohibited).

2. REJECT ("isProhibitedElectronic": false, "deviceCategory": "none") for ALL non-electronic everyday or stationery items:
   - Office stapler, hole punch, tape dispenser, pen, pencil, marker, highlighter, ruler, eraser, notebook, paper, book, mug, coffee cup, water bottle.
   - Normal prescription eyeglasses and their temple arms resting over ears, earrings/jewelry, plain analog watch, wallet, ID card, empty hands, clothing, hair, shadows, or furniture.

3. If the object is a stapler, pen, pencil, notebook, paper, mug, bottle, eyeglass arm, earring, or empty hand, you MUST return "isProhibitedElectronic": false and "deviceCategory": "none".
4. Return raw JSON only matching the schema, with confidence strictly between 0.0 and 1.0.`;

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

const VALID_CATEGORIES = new Set<VerifiedDeviceCategory>([
  "mobile_phone_front",
  "mobile_phone_back",
  "earbuds_or_headphones",
  "smartwatch",
  "camera",
  "tablet",
  "secondary_laptop",
  "smart_glasses",
  "none",
]);

function normalizeDeviceCategory(raw: string): VerifiedDeviceCategory {
  const cleaned = raw.trim().toLowerCase();
  if (VALID_CATEGORIES.has(cleaned as VerifiedDeviceCategory)) {
    return cleaned as VerifiedDeviceCategory;
  }
  if (
    cleaned === "mobile_phone" ||
    cleaned === "cell_phone" ||
    cleaned === "phone" ||
    cleaned === "smartphone"
  ) {
    return "mobile_phone_back";
  }
  if (
    cleaned === "earbuds" ||
    cleaned === "headphones" ||
    cleaned === "earphones" ||
    cleaned === "earbuds_or_smart_glasses"
  ) {
    return "earbuds_or_headphones";
  }
  if (cleaned === "laptop" || cleaned === "monitor") {
    return "secondary_laptop";
  }
  if (cleaned === "watch" || cleaned === "smartband") {
    return "smartwatch";
  }
  return "none";
}

function normalizeConfidence(raw: unknown, fallback: number): number {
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
      ? `Candidate region (0..1): x=${body.boundingBox.x.toFixed(2)}, y=${body.boundingBox.y.toFixed(2)}, w=${body.boundingBox.w.toFixed(2)}, h=${body.boundingBox.h.toFixed(2)}.`
      : "Inspect MAIN, LEFT EAR, RIGHT EAR, and OBJECT/HAND panels.";
    const channelHint =
      body.triggerChannel === "channel_c_sweep"
        ? "Trigger: Earbud & Hidden-Device Sweep. Check LEFT EAR and RIGHT EAR closely for wireless earbuds/AirPods or wired earphones, and OBJECT/HAND for any held phone backside or smartwatch."
        : body.triggerChannel === "channel_b_motion"
          ? "Trigger: Foreground Hand/Object Motion settled. Check OBJECT/HAND, MAIN, LEFT EAR, and RIGHT EAR for a smartphone (front or backside camera island/lenses), earbuds, or smartwatch."
          : body.candidateLabel
            ? `Trigger: Local detector candidate "${body.candidateLabel}" (note: local detector can confuse staplers/pens with phones/remotes — verify visual evidence carefully).`
            : "Inspect all 4 composite panels for phones (front or backside), earbuds/headphones, smartwatches, cameras, or tablets.";

    parts.push({
      text: `${channelHint} ${bboxHint} Output strict JSON only.`,
    });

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
            responseSchema: VERIFY_DEVICE_SCHEMA,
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
          `[/api/proctoring/verify-device] model ${model} failed:`,
          errMsg
        );
      }
    }

    if (!rawJsonText) {
      return NextResponse.json(
        {
          error: `Gemini device verification failed across all models (${modelErrors.join(" | ")})`,
          modelErrors,
        },
        { status: 502 }
      );
    }

    const cleaned = rawJsonText
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    let parsed: Partial<VerifyDeviceResponsePayload>;
    try {
      parsed = JSON.parse(cleaned) as Partial<VerifyDeviceResponsePayload>;
    } catch (parseErr) {
      console.warn(
        "[/api/proctoring/verify-device] JSON parse error:",
        parseErr,
        cleaned.slice(0, 300)
      );
      return NextResponse.json(
        {
          error: "Malformed JSON returned by Gemini device verifier.",
          rawSnippet: cleaned.slice(0, 200),
        },
        { status: 502 }
      );
    }

    const deviceCategory = normalizeDeviceCategory(
      String(parsed.deviceCategory || "none")
    );

    const isProhibitedElectronic =
      Boolean(parsed.isProhibitedElectronic) && deviceCategory !== "none";
    const confidence = normalizeConfidence(
      parsed.confidence,
      isProhibitedElectronic ? 0.78 : 0.92
    );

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
      model: usedModel,
    };

    return NextResponse.json(result);
  } catch (err) {
    console.warn("[/api/proctoring/verify-device] unexpected error:", err);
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
