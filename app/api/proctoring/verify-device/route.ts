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
        "True ONLY if a genuine prohibited electronic device (smartphone front screen, smartphone backside/camera bump/case, wireless earbuds/AirPods/wired earphones/headphones, smartwatch with display, digital/action camera, tablet, secondary laptop/monitor, or smart glasses with camera/LED) is clearly visible.",
    },
    deviceCategory: {
      type: Type.STRING,
      description:
        "One of: mobile_phone_front, mobile_phone_back, earbuds_or_headphones, smartwatch, camera, tablet, secondary_laptop, smart_glasses, none.",
    },
    detectedItem: {
      type: Type.STRING,
      description:
        "Concise human-readable description of the detected item (e.g. 'Wireless earbuds detected in right ear', 'Mobile phone (backside/camera module) held in hand', 'Mobile phone (front screen) in hand', 'Smartwatch on wrist', 'office stapler', 'plastic pen', 'eyeglass temple arm').",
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

const SYSTEM_INSTRUCTION = `You are a forensic exam proctoring vision verifier inspecting a 4-panel composite image (640x480):
- Left Panel (440x480, labeled "MAIN"): Main webcam frame of the student and workspace.
- Top-Right Panel (200x160, labeled "LEFT EAR"): 2.5x-3x zoomed crop around the ear on the left side of the image.
- Middle-Right Panel (200x160, labeled "RIGHT EAR"): 2.5x-3x zoomed crop around the ear on the right side of the image.
- Bottom-Right Panel (200x160, labeled "OBJECT/HAND"): Tightly zoomed crop of the candidate object, hands, or torso region.

STRICT DETECTION & ANTI-FALSE-POSITIVE RULES:
1. Inspect ALL FOUR PANELS carefully:
   - "mobile_phone_front": Smartphone held, propped up, or resting in hand/lap with front glass/bezel or screen illumination visible.
   - "mobile_phone_back": Backside of a smartphone held in one or two hands, propped near the chest/desk, or partially covered by fingers. Look specifically for a rectangular or square camera island/bump in the corner, 1 to 4 circular camera lenses, LED flash dot, phone case camera cutout, MagSafe ring, or rounded metal/plastic phone rails held between fingers. Even if the front screen faces away from the webcam, a phone backside MUST be flagged as "mobile_phone_back" with "isProhibitedElectronic": true.
   - "earbuds_or_headphones": Inspect the "LEFT EAR" and "RIGHT EAR" zoomed crops and "MAIN" panel for wireless in-ear buds (white/black/colored AirPods, stem or bean-shaped in-ear buds seated inside the concha/tragus), wired earphones with cables hanging from the ear, neckband earphones, or over-ear/on-ear headphones.
     * CRITICAL EYEGLASS & EARRING EXCLUSION: Do NOT confuse eyeglass temple arms resting over the top of the ear, small decorative earrings/studs on the earlobe, hair strands, or ear shadows with earbuds. Only return "earbuds_or_headphones" when an actual earbud housing/stem in the ear canal, earphone wire, or headphone earcup is clearly present.
   - "smartwatch": Smartwatch or digital fitness band with an illuminated/glass electronic display on the wrist or held in hand.
   - "camera": Digital camera, action camera, external webcam held in hand, or hidden lens device.
   - "tablet": iPad or tablet screen/device.
   - "secondary_laptop": Secondary laptop or secondary monitor visible in the frame.
   - "smart_glasses": Electronic smart glasses with visible thick camera housing or recording LED on the frame corners (normal prescription/reading eyeglasses are NOT prohibited).

2. Return "isProhibitedElectronic": false and "deviceCategory": "none" for ALL non-electronic everyday, stationery, or personal items:
   - Office stapler, hole punch, tape dispenser, pen, pencil, marker, highlighter, ruler, eraser, calculator cover, eyeglass case.
   - Notebook, paper sheet, textbook, wallet, ID card, normal prescription eyeglasses (and their temple arms resting over the ears), normal earrings/jewelry, plain analog watch without digital screen.
   - Water bottle, coffee mug, cup, snack, furniture, wall switchboard, distant untouched AC remote on a wall/shelf, clothing, empty hands, or shadows.

3. If the object is clearly a stapler, pen, mug, eyeglass frame, earring, or empty hand, you MUST return "isProhibitedElectronic": false and "deviceCategory": "none".`;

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
  if (cleaned === "mobile_phone" || cleaned === "cell_phone" || cleaned === "phone") {
    return "mobile_phone_back";
  }
  if (cleaned === "earbuds" || cleaned === "headphones" || cleaned === "earbuds_or_smart_glasses") {
    return "earbuds_or_headphones";
  }
  if (cleaned === "laptop") {
    return "secondary_laptop";
  }
  return "none";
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
      ? `Candidate region (normalized 0..1): x=${body.boundingBox.x.toFixed(2)}, y=${body.boundingBox.y.toFixed(2)}, w=${body.boundingBox.w.toFixed(2)}, h=${body.boundingBox.h.toFixed(2)}.`
      : "Inspect MAIN, LEFT EAR, RIGHT EAR, and OBJECT/HAND panels.";
    const channelHint =
      body.triggerChannel === "channel_c_sweep"
        ? "Trigger: Automatic Earbud & Hidden-Device Sweep. Pay special attention to LEFT EAR and RIGHT EAR zoomed panels for wireless earbuds/AirPods or wired earphones, and OBJECT/HAND for a phone held by its backside."
        : body.triggerChannel === "channel_b_motion"
          ? "Trigger: Foreground Hand/Torso/Head-Side Motion settled. Inspect OBJECT/HAND, MAIN, LEFT EAR, and RIGHT EAR for a smartphone backside (camera lenses/bump/case), phone screen, earbuds, or smartwatch."
          : body.candidateLabel
            ? `Trigger: Local detector candidate "${body.candidateLabel}" (note: local COCO detector can confuse staplers/pens with phones/remotes — verify visual details carefully).`
            : "Inspect all 4 composite panels for phones (front or backside), earbuds/headphones, smartwatches, or cameras.";

    parts.push({
      text: `${channelHint} ${bboxHint} Output strict JSON only.`,
    });

    const configuredModel = process.env.GEMINI_VERIFY_DEVICE_MODEL?.trim();
    const modelAttempts: Array<{
      model: string;
      thinkingConfig: { thinkingBudget?: number; thinkingLevel?: ThinkingLevel };
    }> = [
      ...(configuredModel
        ? [
            {
              model: configuredModel,
              thinkingConfig: { thinkingBudget: 0 },
            },
          ]
        : []),
      {
        model: "gemini-2.5-flash",
        thinkingConfig: { thinkingBudget: 0 },
      },
      {
        model: "gemini-4-hydrogen",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
      {
        model: "gemini-3.1-flash-lite",
        thinkingConfig: { thinkingBudget: 0 },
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

    const deviceCategory = normalizeDeviceCategory(
      String(parsed.deviceCategory || "none")
    );

    const isProhibitedElectronic =
      Boolean(parsed.isProhibitedElectronic) && deviceCategory !== "none";
    const confidence =
      typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
        ? Math.max(0, Math.min(1, parsed.confidence))
        : isProhibitedElectronic
          ? 0.78
          : 0.92;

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
