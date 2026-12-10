import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

export const runtime = "nodejs";
export const maxDuration = 15;

export type VerifiedDeviceCategory =
  | "mobile_phone_front"
  | "mobile_phone_back"
  | "mobile_phone_side"
  | "wireless_earbud"
  | "earbuds_or_headphones"
  | "headphones"
  | "smartwatch"
  | "camera"
  | "tablet"
  | "secondary_laptop"
  | "smart_glasses"
  | "none";

export interface VerifyDeviceResponsePayload {
  detected: boolean;
  deviceType: VerifiedDeviceCategory;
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
    | "channel_c_sweep"
    | "channel_d_followup";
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
    detected: {
      type: Type.BOOLEAN,
      description:
        "True ONLY if an unauthorized electronic device from the allowlist is visually present. False for all non-electronic everyday or classroom items (cups, mugs, water bottles, pens, pencils, markers, erasers, rulers, notebooks, paper, eyeglasses, hands, wallets, clothing).",
    },
    deviceType: {
      type: Type.STRING,
      description:
        "Exact category of the electronic device: 'mobile_phone_front', 'mobile_phone_back', 'mobile_phone_side', 'wireless_earbud', 'headphones', 'smartwatch', 'tablet', 'secondary_laptop', 'smart_glasses', 'camera', or 'none'.",
    },
    detectedItem: {
      type: Type.STRING,
      description:
        "Concise human-readable description of the specific object observed (e.g. 'Smartphone (backside camera module) in hand', 'Smartphone (side profile) held near desk', 'Wireless earbud seated in right ear', 'Smartwatch face on wrist', 'Coffee mug', 'Ballpoint pen').",
    },
    confidence: {
      type: Type.NUMBER,
      description:
        "Visual certainty from 0.0 to 1.0. Use 0.88 to 0.99 when unmistakable electronic hardware is clearly visible (phone screen/bezel, camera lens island/case, side profile of smartphone slab, in-ear wireless earbud/AirPod stem, headphones, glowing smartwatch display, tablet, secondary laptop). Use 0.72 to 0.87 when an electronic device is partially occluded by fingers or angled. Use < 0.72 (or 0.0) when no electronic device is present.",
    },
    reason: {
      type: Type.STRING,
      description:
        "Brief 1-sentence visual justification referencing the specific panel (MAIN, LEFT EAR, RIGHT EAR, or OBJECT/HAND) and visible hardware features.",
    },
  },
  required: ["detected", "deviceType", "detectedItem", "confidence", "reason"],
};

const SYSTEM_INSTRUCTION = `You are a high-speed forensic exam proctoring vision verifier inspecting a compact 4-panel composite JPEG (512x384):
- Left Panel (352x384, labeled "MAIN"): Main webcam frame of the student and workspace.
- Top-Right Panel (160x128, labeled "LEFT EAR"): Zoomed crop around the ear on the left side of the image.
- Middle-Right Panel (160x128, labeled "RIGHT EAR"): Zoomed crop around the ear on the right side of the image.
- Bottom-Right Panel (160x128, labeled "OBJECT/HAND"): Zoomed crop of the candidate object, hands, or chest/desk region.

1. COMPREHENSIVE ELECTRONIC DEVICE ALLOWLIST (Detect across ALL angles — return "detected": true):
   - "mobile_phone_front": Smartphone / mobile phone shown from the front (display screen, illuminated glass, dark glossy screen with bezels, or app UI visible in hand, on lap, or on desk).
   - "mobile_phone_back": Smartphone / mobile phone shown from the back (rectangular/square camera module or bump, 1–4 circular camera lenses, flash LED, phone case with camera cutout, MagSafe ring, or rectangular phone back held in one/two hands or resting on desk).
   - "mobile_phone_side": Smartphone / mobile phone held in side profile or angled edge view (thin rectangular device slab with metallic/cased rails held between fingers, propped at an angle, or partially visible in hand/on desk).
   - "wireless_earbud": Wireless earbuds, AirPods, TWS stems, in-ear Bluetooth earpieces (including small white/black/colored buds seated inside the ear concha/canal in "LEFT EAR" or "RIGHT EAR"), or wired in-ear earphones.
   - "headphones": Over-ear headphones, on-ear headset, or neckband Bluetooth earphones.
   - "smartwatch": Smartwatch or digital fitness band on wrist or in hand showing a square/round glass electronic display face.
   - "tablet": iPad, tablet, or e-reader held in hand or on desk.
   - "secondary_laptop": Secondary laptop, monitor, or portable display visible in frame.
   - "smart_glasses": Electronic smart glasses with thick camera temples or recording LED indicator (standard prescription/reading eyeglasses are NOT smart glasses).
   - "camera": Digital camera, action camera, or standalone external camera.

2. STRICT NON-ELECTRONIC DENYLIST (Zero False Positives — MUST return "detected": false, "deviceType": "none", "confidence": 0.0):
   - NEVER flag any non-electronic everyday or classroom item:
     * Drinkware: cups, coffee mugs, tea cups, glasses, tumblers, water bottles, thermoses, cans.
     * Stationery & Desk Items: pens, ballpoint pens, pencils, mechanical pencils, markers, highlighters, erasers, rulers, protractors, compasses, office staplers, scissors, tape dispensers.
     * Paper & Personal Items: notebooks, spiral pads, loose paper, question sheets, textbooks, folders, sticky notes, wallets, cardholders, ID cards, non-electronic pouches/cases.
     * Eyewear, Clothing & Body: normal prescription eyeglasses or reading glasses (including eyeglass temple arms resting over the ear), earrings, ear studs, jewelry, analog wristwatches with physical hands, hair clips, headbands, empty hands, fingers touching face/chin/ear, or clothing.

3. CONFIDENCE SCORINGCALIBRATION:
   - Return confidence >= 0.88 (0.88–0.99) when a real electronic device is clearly identifiable (e.g., phone screen, phone back camera lenses/case, phone side profile held in hand, earbud seated in ear, headphones, smartwatch screen, tablet, secondary laptop).
   - Return confidence 0.72–0.87 when an electronic device is likely present but partially occluded by fingers or motion blur.
   - Return "detected": false, "deviceType": "none", and confidence < 0.72 (0.0) if the item is on the non-electronic denylist or could plausibly be a cup, mug, water bottle, pen, pencil, marker, eraser, ruler, notebook, paper, eyeglasses, hand, wallet, or clothing.
4. Output strict JSON only matching the schema.`;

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
  "mobile_phone_side",
  "wireless_earbud",
  "earbuds_or_headphones",
  "headphones",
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
  if (cleaned.includes("phone_side") || cleaned.includes("side_profile")) {
    return "mobile_phone_side";
  }
  if (
    cleaned === "mobile_phone" ||
    cleaned === "cell_phone" ||
    cleaned === "phone" ||
    cleaned === "smartphone" ||
    cleaned.includes("phone_back") ||
    cleaned.includes("phone")
  ) {
    return "mobile_phone_back";
  }
  if (
    cleaned.includes("earbud") ||
    cleaned.includes("airpod") ||
    cleaned.includes("earpiece") ||
    cleaned.includes("earphone")
  ) {
    return "wireless_earbud";
  }
  if (cleaned.includes("headphone") || cleaned.includes("headset")) {
    return "headphones";
  }
  if (cleaned.includes("laptop") || cleaned.includes("monitor")) {
    return "secondary_laptop";
  }
  if (cleaned.includes("tablet") || cleaned.includes("ipad")) {
    return "tablet";
  }
  if (cleaned.includes("watch") || cleaned.includes("smartband")) {
    return "smartwatch";
  }
  if (cleaned.includes("smart_glass")) {
    return "smart_glasses";
  }
  if (cleaned.includes("camera")) {
    return "camera";
  }
  return "none";
}

const NON_ELECTRONIC_DENYLIST_REGEX =
  /\b(cup|mug|coffee|tea|water\s*bottle|bottle|tumbler|thermos|drinking\s*glass|pen|ballpoint|pencil|marker|highlighter|eraser|ruler|protractor|compass|stapler|scissors|notebook|spiral\s*pad|paper|sheet|textbook|folder|sticky\s*note|wallet|purse|cardholder|id\s*card|eyeglasses|prescription\s*glasses|reading\s*glasses|spectacles|eyeglass\s*arm|temple\s*arm|earring|stud|analog\s*watch|empty\s*hand|clothing|shirt|collar|hoodie)\b/i;

const ELECTRONIC_ALLOWLIST_REGEX =
  /\b(phone|smartphone|iphone|android|camera\s*module|camera\s*bump|camera\s*island|camera\s*lens|magsafe|earbud|airpod|bluetooth|earpiece|earphone|headphone|headset|smartwatch|apple\s*watch|smartband|tablet|ipad|laptop|monitor|smart\s*glasses|digital\s*camera|electronic)\b/i;

function isExplicitlyNonElectronicDescription(
  detectedItem: string,
  reason: string
): boolean {
  const combined = `${detectedItem} ${reason}`.trim();
  if (!combined) return false;
  if (
    NON_ELECTRONIC_DENYLIST_REGEX.test(combined) &&
    !ELECTRONIC_ALLOWLIST_REGEX.test(detectedItem)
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
      body.triggerChannel === "channel_d_followup"
        ? "Trigger: Consecutive-frame confirmation check for a suspected electronic device. Verify carefully whether a real phone (front, back, or side profile), earbud, headphone, smartwatch, tablet, or laptop is present."
        : body.triggerChannel === "channel_c_sweep"
          ? "Trigger: Earbud & Hidden-Device Sweep. Check LEFT EAR and RIGHT EAR closely for in-ear wireless earbuds/AirPods or headphones, and OBJECT/HAND + MAIN for any phone (front, back, side profile) or smartwatch."
          : body.triggerChannel === "channel_b_motion"
            ? "Trigger: Foreground Hand/Object Motion. Check OBJECT/HAND, MAIN, LEFT EAR, and RIGHT EAR for a smartphone (front screen, backside camera lenses/case, or side profile), wireless earbuds in ear, headphones, smartwatch, or tablet."
            : body.candidateLabel
              ? `Trigger: Local pre-check candidate "${body.candidateLabel}" (note: local COCO model can confuse cups, pens, notebooks, or wallets with phones/remotes — verify visual hardware features and strictly exclude non-electronic items).`
              : "Inspect all 4 composite panels for phones (front, backside, or side profile), earbuds/headphones, smartwatches, tablets, secondary laptops, or smart glasses.";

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
                model === "gemini-3.5-flash-lite" ||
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

    let parsed: {
      detected?: boolean;
      deviceType?: string;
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

    const rawDeviceType = String(
      parsed.deviceType || parsed.deviceCategory || "none"
    );
    const normalizedType = normalizeDeviceCategory(rawDeviceType);
    const rawDetectedItem =
      typeof parsed.detectedItem === "string" ? parsed.detectedItem.trim() : "";
    const rawReason =
      typeof parsed.reason === "string" ? parsed.reason.trim() : "";

    const rawDetectedBool =
      typeof parsed.detected === "boolean"
        ? parsed.detected
        : Boolean(parsed.isProhibitedElectronic);

    const denylisted = isExplicitlyNonElectronicDescription(
      rawDetectedItem,
      rawReason
    );

    const rawConfidence = normalizeConfidence(
      parsed.confidence,
      rawDetectedBool ? 0.82 : 0.0
    );

    const isConfirmedDetection =
      rawDetectedBool &&
      normalizedType !== "none" &&
      !denylisted &&
      rawConfidence >= 0.72;

    const finalType: VerifiedDeviceCategory = isConfirmedDetection
      ? normalizedType
      : "none";

    const result: VerifyDeviceResponsePayload = {
      detected: isConfirmedDetection,
      deviceType: finalType,
      isProhibitedElectronic: isConfirmedDetection,
      deviceCategory: finalType,
      detectedItem:
        rawDetectedItem ||
        (isConfirmedDetection
          ? finalType.replace(/_/g, " ")
          : "non-electronic object"),
      confidence: isConfirmedDetection ? rawConfidence : 0,
      reason: rawReason,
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
