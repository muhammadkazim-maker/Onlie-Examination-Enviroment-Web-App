import { NextRequest, NextResponse } from "next/server";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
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
  | "other_electronic"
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
        "True ONLY if a real prohibited electronic device (mobile phone front or backside, wired/wireless earphones/earbuds/AirPods/headphones/neckband, smartwatch, camera, tablet, secondary laptop/monitor, smart glasses, or unauthorized handheld electronic gadget) is clearly visible. ALWAYS false for cups, mugs, water bottles, pencils, pens, markers, staplers, erasers, rulers, books, notebooks, paper, eyeglasses, earrings, wallets, ID cards, hair, hands, or blurry unidentifiable shapes.",
    },
    deviceCategory: {
      type: Type.STRING,
      description:
        "Exact category: 'mobile_phone_front', 'mobile_phone_back', 'earbuds_or_headphones', 'smartwatch', 'camera', 'tablet', 'secondary_laptop', 'smart_glasses', 'other_electronic', or 'none'.",
    },
    detectedItem: {
      type: Type.STRING,
      description:
        "Specific short item label seen (e.g. 'smartphone backside with camera island', 'white wireless earbud in left ear', 'wired earphone cord on neck', 'smartwatch on wrist', 'coffee cup', 'pencil', 'stapler').",
    },
    confidence: {
      type: Type.NUMBER,
      description:
        "Visual certainty strictly between 0.0 and 1.0 (e.g. 0.90 for clear phone screen/camera lenses/in-ear earbud/wired cord, 0.0 for non-electronic items).",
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

const SYSTEM_INSTRUCTION = `You are a sub-second forensic exam proctoring vision verifier inspecting a 640x480 4-panel composite JPEG:
- Left Panel (420x480, labeled "MAIN"): Live webcam view of the student and workspace (contrast-boosted so dark phones stand out against dark clothing).
- Top-Right (220x160, labeled "LEFT EAR"): 3.2x zoomed, contrast-boosted crop of the left ear canal, concha, earlobe, jaw, and upper neck/collar.
- Middle-Right (220x160, labeled "RIGHT EAR"): 3.2x zoomed, contrast-boosted crop of the right ear canal, concha, earlobe, jaw, and upper neck/collar.
- Bottom-Right (220x160, labeled "OBJECT/HAND"): Tightly zoomed crop of the candidate object, foreground hand motion region, or desk/chest area.

INSPECT ALL 4 PANELS WITH RAZOR-SHARP PRECISION:

1. MOBILE PHONES — FRONT OR BACK (Highest Priority -> isProhibitedElectronic: true):
   - "mobile_phone_front": Lit or black reflective glass display rectangle, slim bezels, notch/punch-hole, screen glow, or dark rectangular smartphone slab held in hand or peeking from the bottom/side of the frame.
   - "mobile_phone_back": Smartphone seen from the back or side angle: camera bump/island, 1–4 circular or square lenses, LED flash dot, camera cutout on a rubber/silicone/hard phone case, glossy or matte smartphone back, MagSafe ring, thin metallic/plastic phone edge with side volume/power buttons, or a phone partially peeking from the bottom/side edge.

2. EARPHONES, EARBUDS, AIRPODS & HEADPHONES (Inspect LEFT EAR, RIGHT EAR, and MAIN closely -> deviceCategory: "earbuds_or_headphones"):
   - Carefully examine BOTH ear canals, ear conchas, earlobes, and upper neck/collar lines.
   - Immediately flag ANY white, black, silver, or colored wireless earbud / TWS / AirPod stem or in-ear bud seated in the ear, wired earphone earpiece OR thin earphone cable/cord hanging down from the ear toward the jaw/neck/shirt, Bluetooth neckband resting on the collar, or over-ear/on-ear headphones (worn OR held).
   - STRICT ANTI-FALSE-POSITIVE EAR RULE: Strictly IGNORE normal eyeglass temple arms passing over the top of the ear, earrings/studs/hoops on the earlobe, hair strands, scarf/hijab pins, and ear cartilage shadows.

3. EVERY OTHER PROHIBITED ELECTRONIC DEVICE (isProhibitedElectronic: true):
   - "smartwatch": Smartwatch or digital fitness band worn on wrist or held up (ignore classic analog mechanical watches).
   - "camera": Digital camera or action camera.
   - "tablet": Tablet / iPad / e-reader.
   - "secondary_laptop": Secondary laptop, external monitor, or unauthorized digital-screen calculator.
   - "smart_glasses": Smart glasses with visible camera modules/LEDs on thick temples (NOT normal eyeglasses).
   - "other_electronic": USB/Bluetooth audio receiver, wireless remote/clicker, or handheld electronic gadget.

4. STRICT NON-ELECTRONIC EXCLUSION (Zero False Positives -> ALWAYS return isProhibitedElectronic: false, deviceCategory: "none", confidence: 0.0):
   - Cups, coffee mugs, tea cups, drinking glasses, water bottles, tumblers.
   - Pencils, pens, markers, highlighters, erasers, sharpeners, rulers, staplers, scissors, paper clips.
   - Books, notebooks, papers, folders, eyeglass frames/cases, earrings, jewelry, wallets, ID cards, hands/fingers, clothing, furniture, and wall fixtures.
   - Output concise raw JSON only matching the schema.`;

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

const VALID_CATEGORIES = new Set<VerifiedDeviceCategory>([
  "mobile_phone_front",
  "mobile_phone_back",
  "earbuds_or_headphones",
  "smartwatch",
  "camera",
  "tablet",
  "secondary_laptop",
  "smart_glasses",
  "other_electronic",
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
    cleaned.includes("earpiece") ||
    cleaned.includes("neckband")
  ) {
    return "earbuds_or_headphones";
  }
  if (
    cleaned.includes("watch") ||
    cleaned.includes("smartband") ||
    cleaned.includes("fitness_band")
  ) {
    return "smartwatch";
  }
  if (cleaned.includes("camera")) {
    return "camera";
  }
  if (cleaned.includes("tablet") || cleaned.includes("ipad")) {
    return "tablet";
  }
  if (
    cleaned.includes("laptop") ||
    cleaned.includes("monitor") ||
    cleaned.includes("calculator")
  ) {
    return "secondary_laptop";
  }
  if (cleaned.includes("smart_glass")) {
    return "smart_glasses";
  }
  if (
    cleaned.includes("electronic") ||
    cleaned.includes("gadget") ||
    cleaned.includes("bluetooth") ||
    cleaned.includes("usb") ||
    cleaned.includes("receiver")
  ) {
    return "other_electronic";
  }
  return "none";
}

const NON_ELECTRONIC_DENYLIST_REGEX =
  /\b(cup|coffee\s*mug|tea\s*cup|mug|water\s*bottle|bottle|tumbler|drinking\s*glass|pencil|pen|ballpoint|marker|highlighter|eraser|sharpener|ruler|stapler|scissors|paper\s*clip|notebook|book|textbook|paper|folder|eyeglasses|eyeglass|prescription\s*glasses|reading\s*glasses|spectacles|temple\s*arm|earring|stud|hoop|jewelry|wallet|id\s*card|comb|hair\s*strand|hijab\s*pin|scarf\s*pin|analog\s*watch|wall\s*switch|wall\s*fixture|furniture|empty\s*hand|fingers|clothing)\b/i;

const ELECTRONIC_ALLOWLIST_REGEX =
  /\b(phone|smartphone|iphone|android|camera\s*island|camera\s*bump|camera\s*lens|camera\s*module|magsafe|earbud|airpod|tws|bluetooth|earpiece|earphone|earphone\s*cord|earphone\s*cable|wired\s*cord|headphone|headset|neckband|smartwatch|smartband|fitness\s*band|apple\s*watch|tablet|ipad|laptop|monitor|smart\s*glasses|digital\s*camera|action\s*camera|digital\s*calculator|usb\s*receiver|handheld\s*gadget)\b/i;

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
        ? "Trigger: Earphone & Hidden-Device Sweep. Check LEFT EAR and RIGHT EAR closely for wireless earbuds/AirPods, wired earphone buds/cords, neckbands, or headphones (ignoring eyeglass arms, earrings, hair, shadows), and MAIN/OBJECT/HAND for phone front/back, smartwatch, or camera."
        : body.triggerChannel === "channel_b_motion"
          ? "Trigger: Foreground Hand/Object Entry Motion. Check OBJECT/HAND, MAIN, LEFT EAR, and RIGHT EAR for a phone (front screen, dark slab, or backside camera lenses/case), earphones/earbuds/headphones, smartwatch, camera, or gadget. Strictly reject cups, mugs, bottles, pencils, pens, staplers, and notebooks."
          : body.candidateLabel
            ? `Trigger: Local pre-check candidate "${body.candidateLabel}". Confirm whether real prohibited electronic hardware is visible; strictly reject cups, mugs, bottles, pencils, pens, staplers, books, eyeglasses, and earrings.`
            : "Inspect all 4 composite panels for mobile phones (front or backside), earphones/earbuds/headphones, smartwatches, cameras, tablets, secondary laptops, smart glasses, or unauthorized electronic gadgets.";

    parts.push({
      text: `${channelHint} ${bboxHint} Return strict JSON only.`,
    });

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
                responseSchema: VERIFY_DEVICE_SCHEMA,
                temperature: 0,
                maxOutputTokens: 150,
                thinkingConfig: {
                  thinkingLevel: ThinkingLevel.MINIMAL,
                },
              }
            : {
                // gemini-4-hydrogen fallback matching /api/exams/parse-pdf (no deprecated temperature; LOW thinking)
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
        if (isFlashLite && /thinking/i.test(errMsg)) {
          try {
            const retryRes = await ai.models.generateContent({
              model,
              contents: { parts },
              config: {
                systemInstruction: SYSTEM_INSTRUCTION,
                responseMimeType: "application/json",
                responseSchema: VERIFY_DEVICE_SCHEMA,
                temperature: 0,
                maxOutputTokens: 150,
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
              `[/api/proctoring/verify-device] model ${model} retry failed:`,
              retryMsg
            );
          }
        }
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
