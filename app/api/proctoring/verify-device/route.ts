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
  triggerChannel?:
    | "channel_a_detector"
    | "channel_b_motion"
    | "channel_c_sweep";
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
        "True ONLY if a real prohibited electronic device (mobile phone front or backside, earbuds/AirPods/headphones, smartwatch, camera, tablet, secondary laptop/monitor, or smart glasses) is clearly visible. ALWAYS false for cups, mugs, water bottles, pencils, pens, markers, staplers, rulers, notebooks, books, eyeglasses, earrings, hair, hands, or blurry unidentifiable shapes.",
    },
    deviceCategory: {
      type: Type.STRING,
      description:
        "Exact category: 'mobile_phone_front', 'mobile_phone_back', 'earbuds_or_headphones', 'smartwatch', 'camera', 'tablet', 'secondary_laptop', 'smart_glasses', or 'none'.",
    },
    detectedItem: {
      type: Type.STRING,
      description:
        "Specific short item label seen (e.g. 'smartphone backside with triple camera', 'white wireless earbud in left ear', 'smartwatch on wrist', 'coffee cup', 'pencil', 'stapler').",
    },
    confidence: {
      type: Type.NUMBER,
      description:
        "Visual certainty strictly between 0.0 and 1.0 (e.g. 0.92 for clear phone screen/camera lenses/in-ear earbud, 0.0 for non-electronic items).",
    },
    reason: {
      type: Type.STRING,
      description:
        "Short 1-sentence visual proof naming the panel (MAIN, LEFT EAR, RIGHT EAR, or OBJECT/HAND) and visible hardware features.",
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

const SYSTEM_INSTRUCTION = `You are a sub-second forensic exam proctoring vision verifier inspecting a 512x384 4-panel composite JPEG:
- Left Panel (352x384, labeled "MAIN"): Live webcam view of student and workspace (contrast-enhanced).
- Top-Right (160x128, labeled "LEFT EAR"): 2.8x zoomed crop of the left ear and upper neck.
- Middle-Right (160x128, labeled "RIGHT EAR"): 2.8x zoomed crop of the right ear and upper neck.
- Bottom-Right (160x128, labeled "OBJECT/HAND"): High-detail zoomed crop of the candidate object, hands, or desk/chest area.

INSPECT ALL 4 PANELS USING THESE STRICT VISUAL RULES:

1. MOBILE PHONE — FRONT OR BACK (Highest Priority -> isProhibitedElectronic: true):
   - "mobile_phone_front": Glowing or reflective dark glass display rectangle, slim bezels, notch/punch-hole camera, or screen light illuminating hand/face.
   - "mobile_phone_back": Slim rectangular phone body or phone case showing a rear camera island/bump, 1–4 circular or square camera lenses, LED flash dot, rectangular/pill camera cutout on a case, MagSafe ring, matte/glossy glass or metallic smartphone back, or side volume/power buttons held in hand, resting on desk/lap, or pointed toward the webcam.

2. EARBUDS, AIRPODS & HEADPHONES (Inspect LEFT EAR, RIGHT EAR, and MAIN carefully -> deviceCategory: "earbuds_or_headphones"):
   - Flag wireless earbuds / AirPods / TWS (white, black, silver, or colored stems protruding downward from the ear, compact plastic/silicone buds seated inside the ear canal/concha, or charging cases held in hand), wired earphones (earpiece + thin cord descending past jaw/neck), Bluetooth neckbands, and over-ear/on-ear headphones worn or held up.
   - STRICT ANTI-FALSE-POSITIVE EAR RULE: Do NOT confuse normal eyeglass temple arms passing over the top of the ear, earrings/studs/hoops on the earlobe, hair strands, headscarf/hijab pins, or ear cartilage shadows with earbuds. Return "earbuds_or_headphones" ONLY when an actual electronic earpiece, stem, wire, or headphone cup is visibly present.

3. OTHER PROHIBITED ELECTRONIC DEVICES (isProhibitedElectronic: true):
   - "smartwatch": Smartwatch or smartband (digital/black-glass/lit screen worn on wrist or held up; ignore classic analog mechanical watches).
   - "camera": Digital camera or action camera.
   - "tablet": Tablet / iPad / e-reader.
   - "secondary_laptop": Secondary laptop or external monitor.
   - "smart_glasses": Smart glasses with visible camera modules/LEDs on thick temples (NOT normal eyeglasses).

4. MANDATORY NON-ELECTRONIC EXCLUSION (Zero False Positives -> ALWAYS return isProhibitedElectronic: false, deviceCategory: "none", confidence: 0.0):
   - Cups, coffee mugs, tea cups, drinking glasses, water bottles, tumblers.
   - Pencils, pens, markers, highlighters, erasers, sharpeners, rulers.
   - Staplers, scissors, paper clips, non-smart calculators/desk organizers, notebooks, books, papers, folders.
   - Eyeglasses/eyeglass cases, earrings, jewelry, wallets, ID cards, combs, clothing, fingers/hands, furniture, wall switches, or blurry unidentifiable shapes.
   - GOLDEN RULE: If an object looks like a cup, pencil, pen, stapler, book, or is too blurry/ambiguous to be certain it is a real electronic device, ALWAYS return isProhibitedElectronic: false and deviceCategory: "none".
   - Output concise, strict JSON only matching the schema.`;

const MODEL_CANDIDATES = [
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite",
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
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (VALID_CATEGORIES.has(cleaned as VerifiedDeviceCategory)) {
    return cleaned as VerifiedDeviceCategory;
  }
  if (cleaned.includes("phone_front") || cleaned.includes("screen")) {
    return "mobile_phone_front";
  }
  if (
    cleaned === "mobile_phone" ||
    cleaned === "cell_phone" ||
    cleaned === "phone" ||
    cleaned === "smartphone" ||
    cleaned.includes("phone")
  ) {
    return "mobile_phone_back";
  }
  if (
    cleaned.includes("earbud") ||
    cleaned.includes("airpod") ||
    cleaned.includes("headphone") ||
    cleaned.includes("headset") ||
    cleaned.includes("earphone") ||
    cleaned.includes("earpiece")
  ) {
    return "earbuds_or_headphones";
  }
  if (cleaned.includes("watch") || cleaned.includes("smartband")) {
    return "smartwatch";
  }
  if (cleaned.includes("camera")) {
    return "camera";
  }
  if (cleaned.includes("tablet") || cleaned.includes("ipad")) {
    return "tablet";
  }
  if (cleaned.includes("laptop") || cleaned.includes("monitor")) {
    return "secondary_laptop";
  }
  if (cleaned.includes("smart_glass")) {
    return "smart_glasses";
  }
  return "none";
}

const NON_ELECTRONIC_DENYLIST_REGEX =
  /\b(cup|coffee\s*mug|tea\s*cup|mug|water\s*bottle|bottle|tumbler|drinking\s*glass|pencil|pen|ballpoint|marker|highlighter|eraser|sharpener|ruler|stapler|scissors|paper\s*clip|notebook|book|textbook|paper|folder|eyeglasses|eyeglass|prescription\s*glasses|reading\s*glasses|spectacles|temple\s*arm|earring|stud|hoop|jewelry|wallet|id\s*card|comb|hair\s*strand|hijab\s*pin|analog\s*watch|wall\s*switch|furniture|empty\s*hand|fingers|clothing)\b/i;

const ELECTRONIC_ALLOWLIST_REGEX =
  /\b(phone|smartphone|iphone|android|camera\s*island|camera\s*bump|camera\s*lens|camera\s*module|magsafe|earbud|airpod|tws|bluetooth|earpiece|earphone|headphone|headset|neckband|smartwatch|smartband|apple\s*watch|tablet|ipad|laptop|monitor|smart\s*glasses|digital\s*camera|action\s*camera)\b/i;

function isNonElectronicItemDescription(
  detectedItem: string,
  reason: string
): boolean {
  const itemText = detectedItem.trim();
  const combined = `${itemText} ${reason}`.trim();
  if (!combined) return false;
  if (
    NON_ELECTRONIC_DENYLIST_REGEX.test(itemText) &&
    !ELECTRONIC_ALLOWLIST_REGEX.test(itemText)
  ) {
    return true;
  }
  if (
    NON_ELECTRONIC_DENYLIST_REGEX.test(combined) &&
    !ELECTRONIC_ALLOWLIST_REGEX.test(combined)
  ) {
    return true;
  }
  return false;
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
        ? "Trigger: Earbud & Hidden-Device Sweep. Check LEFT EAR and RIGHT EAR closely for wireless earbuds/AirPods/wired earphones (ignoring eyeglass arms, earrings, hair, shadows), and MAIN/OBJECT/HAND for phone front/back or smartwatch."
        : body.triggerChannel === "channel_b_motion"
          ? "Trigger: Foreground Hand/Object Entry Motion. Check OBJECT/HAND, MAIN, LEFT EAR, and RIGHT EAR for a phone (front screen or backside camera lenses/case), earbuds/headphones, smartwatch, or camera. Strictly reject cups, mugs, pencils, pens, staplers, and notebooks."
          : body.candidateLabel
            ? `Trigger: Local pre-check candidate "${body.candidateLabel}". Confirm whether real prohibited electronic hardware is visible; strictly reject cups, mugs, bottles, pencils, pens, staplers, books, eyeglasses, and earrings.`
            : "Inspect all 4 composite panels for mobile phones (front or backside), earbuds/headphones, smartwatches, cameras, tablets, secondary laptops, or smart glasses.";

    parts.push({
      text: `${channelHint} ${bboxHint} Return strict JSON only.`,
    });

    let rawJsonText = "";
    let usedModel = "";
    const modelErrors: string[] = [];

    for (const model of MODEL_CANDIDATES) {
      try {
        const isFlashLite =
          model === "gemini-3.5-flash-lite" ||
          model === "gemini-3.1-flash-lite";

        const response = await ai.models.generateContent({
          model,
          contents: { parts },
          config: isFlashLite
            ? {
                systemInstruction: SYSTEM_INSTRUCTION,
                responseMimeType: "application/json",
                responseSchema: VERIFY_DEVICE_SCHEMA,
                temperature: 0,
                maxOutputTokens: 160,
                thinkingConfig: {
                  thinkingLevel: ThinkingLevel.MINIMAL,
                },
              }
            : {
                // gemini-4-hydrogen matches /api/exams/parse-pdf (no deprecated temperature; LOW thinking)
                systemInstruction: SYSTEM_INSTRUCTION,
                responseMimeType: "application/json",
                responseSchema: VERIFY_DEVICE_SCHEMA,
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

    let parsed: {
      isProhibitedElectronic?: boolean;
      deviceCategory?: string;
      detectedItem?: string;
      confidence?: number | string;
      reason?: string;
    };
    try {
      parsed = JSON.parse(cleaned);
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

    const normalizedCategory = normalizeDeviceCategory(
      String(parsed.deviceCategory || "none")
    );
    const detectedItem =
      typeof parsed.detectedItem === "string" ? parsed.detectedItem.trim() : "";
    const reason =
      typeof parsed.reason === "string" ? parsed.reason.trim() : "";

    const excludedNonElectronic = isNonElectronicItemDescription(
      detectedItem,
      reason
    );

    const isProhibited =
      Boolean(parsed.isProhibitedElectronic) &&
      normalizedCategory !== "none" &&
      !excludedNonElectronic;

    const confidence = normalizeConfidence(
      parsed.confidence,
      isProhibited ? 0.8 : 0.0
    );

    const result: VerifyDeviceResponsePayload = {
      isProhibitedElectronic: isProhibited,
      deviceCategory: isProhibited ? normalizedCategory : "none",
      detectedItem:
        detectedItem ||
        (isProhibited
          ? normalizedCategory.replace(/_/g, " ")
          : "non-electronic object"),
      confidence: isProhibited ? confidence : 0,
      reason,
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
