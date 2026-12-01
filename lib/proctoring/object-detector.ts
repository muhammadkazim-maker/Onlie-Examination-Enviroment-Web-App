import type { ObjectDetection } from "@tensorflow-models/coco-ssd";

let detectorInstance: ObjectDetection | null = null;
let detectorPromise: Promise<ObjectDetection> | null = null;
let offscreenCanvas: HTMLCanvasElement | null = null;

export interface ObjectScanResult {
  personCount: number;
  phoneDetected: boolean;
  bookDetected: boolean;
  labels: string[];
}

export async function loadObjectDetector(
  onProgress?: (msg: string) => void
): Promise<ObjectDetection> {
  if (detectorInstance) return detectorInstance;
  if (detectorPromise) return detectorPromise;

  detectorPromise = (async () => {
    try {
      onProgress?.("Initializing TensorFlow.js runtime...");
      const tf = await import("@tensorflow/tfjs");

      try {
        const wasmMod = await import("@tensorflow/tfjs-backend-wasm");
        if (typeof wasmMod.setWasmPaths === "function") {
          wasmMod.setWasmPaths("/models/tfjs-wasm/");
        }
      } catch {
        // Optional WASM backend registration
      }

      if (tf.getBackend() !== "webgl") {
        try {
          await tf.setBackend("webgl");
        } catch {
          try {
            await tf.setBackend("wasm");
          } catch {
            await tf.setBackend("cpu");
          }
        }
      }
      await tf.ready();

      onProgress?.("Loading COCO-SSD object detection model...");
      const cocoSsd = await import("@tensorflow-models/coco-ssd");
      detectorInstance = await cocoSsd.load({
        base: "lite_mobilenet_v2",
      });
      return detectorInstance;
    } catch (err) {
      detectorPromise = null;
      throw err;
    }
  })();

  return detectorPromise;
}

export async function detectProhibitedObjects(
  detector: ObjectDetection,
  video: HTMLVideoElement
): Promise<ObjectScanResult> {
  if (video.readyState < 2 || video.videoWidth === 0) {
    return {
      personCount: 1,
      phoneDetected: false,
      bookDetected: false,
      labels: [],
    };
  }

  if (!offscreenCanvas) {
    offscreenCanvas = document.createElement("canvas");
  }
  const targetW = 320;
  const targetH = Math.max(
    180,
    Math.round((video.videoHeight / Math.max(1, video.videoWidth)) * targetW)
  );
  offscreenCanvas.width = targetW;
  offscreenCanvas.height = targetH;

  const ctx = offscreenCanvas.getContext("2d");
  if (!ctx) {
    return {
      personCount: 1,
      phoneDetected: false,
      bookDetected: false,
      labels: [],
    };
  }
  ctx.drawImage(video, 0, 0, targetW, targetH);

  const predictions = await detector.detect(offscreenCanvas, 10, 0.42);

  let personCount = 0;
  let phoneDetected = false;
  let bookDetected = false;
  const labels: string[] = [];

  for (const pred of predictions) {
    const cls = pred.class.toLowerCase();
    labels.push(`${cls}:${Math.round(pred.score * 100)}%`);
    if (cls === "person" && pred.score >= 0.48) {
      personCount += 1;
    } else if (cls === "cell phone" && pred.score >= 0.42) {
      phoneDetected = true;
    } else if (cls === "book" && pred.score >= 0.48) {
      bookDetected = true;
    }
  }

  return {
    personCount,
    phoneDetected,
    bookDetected,
    labels,
  };
}
