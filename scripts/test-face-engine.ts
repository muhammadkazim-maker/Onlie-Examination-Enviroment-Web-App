import assert from "node:assert/strict";
import {
  REGISTRATION_MAX_NEUTRAL_CLAMP_DEG,
  REGISTRATION_STEP_TARGET_MS,
  clearLocalEnrolledFace,
  compute2DSymmetryYawRatio,
  computeAdaptiveLoopDelay,
  computeBrightnessAndSharpnessFromRgba,
  createRegistrationState,
  loadLocalEnrolledFace,
  saveLocalEnrolledFace,
  stepRegistrationProgress,
  type PoseReading,
} from "../lib/fast-face-engine";
import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

function makePose(overrides: Partial<PoseReading> = {}): PoseReading {
  return {
    yawDeg: 0,
    pitchDeg: 0,
    faceTurnRatio: 0,
    used3DMatrix: true,
    box: {
      minX: 0.3,
      minY: 0.2,
      maxX: 0.7,
      maxY: 0.8,
      width: 0.4,
      height: 0.6,
      centerX: 0.5,
      centerY: 0.5,
    },
    ...overrides,
  };
}

function makeMinimalLandmarks(noseX: number): NormalizedLandmark[] {
  const arr: NormalizedLandmark[] = new Array(468)
    .fill(null)
    .map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
  arr[1] = { x: noseX, y: 0.5, z: 0, visibility: 1 }; // nose tip
  arr[234] = { x: 0.25, y: 0.5, z: 0, visibility: 1 }; // raw viewer-left cheek
  arr[454] = { x: 0.75, y: 0.5, z: 0, visibility: 1 }; // raw viewer-right cheek
  return arr;
}

function run() {
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  check("adaptive loop delay clamps cleanly between 65ms and 220ms", () => {
    assert.equal(computeAdaptiveLoopDelay(10), 65);
    assert.equal(computeAdaptiveLoopDelay(100), 135);
    assert.equal(computeAdaptiveLoopDelay(350), 220);
  });

  check("brightness & sharpness distinguish black frame from lit textured frame", () => {
    const w = 16;
    const h = 16;
    const black = new Uint8ClampedArray(w * h * 4);
    const blackMetrics = computeBrightnessAndSharpnessFromRgba(black, w, h);
    assert.equal(blackMetrics.brightness, 0);
    assert.equal(blackMetrics.sharpness, 0);

    const lit = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const val = (x + y) % 2 === 0 ? 180 : 120;
        const i = (y * w + x) * 4;
        lit[i] = val;
        lit[i + 1] = val;
        lit[i + 2] = val;
        lit[i + 3] = 255;
      }
    }
    const litMetrics = computeBrightnessAndSharpnessFromRgba(lit, w, h);
    assert.ok(litMetrics.brightness >= 120);
    assert.ok(litMetrics.sharpness > 20);
  });

  check("brief blink/wobble (<650ms) pauses progress steadily without dropping below 2%", () => {
    let state = createRegistrationState();
    // Advance Step 1 ~500ms
    for (let i = 0; i < 5; i += 1) {
      state = stepRegistrationProgress(state, makePose(), 100).state;
    }
    const beforeBlinkMs = state.capturedMs;
    assert.ok(beforeBlinkMs >= 490);

    // 4 missed ticks (400ms < 650ms grace) — must HOLD exact capturedMs!
    for (let i = 0; i < 4; i += 1) {
      const r = stepRegistrationProgress(state, null, 100);
      state = r.state;
      assert.equal(state.capturedMs, beforeBlinkMs);
      assert.ok(r.overallPercent > 15);
    }
  });

  check("absence >900ms decays gently (-15%/sec) instead of hard-resetting to 0%", () => {
    let state = createRegistrationState();
    for (let i = 0; i < 6; i += 1) {
      state = stepRegistrationProgress(state, makePose(), 100).state;
    }
    const peak = state.capturedMs;
    // 10 ticks away (1000ms > 900ms) -> only tiny decay (~12.75ms)
    for (let i = 0; i < 10; i += 1) {
      state = stepRegistrationProgress(state, null, 100).state;
    }
    assert.ok(state.capturedMs < peak);
    assert.ok(state.capturedMs > peak * 0.9, `expected gentle decay, got ${state.capturedMs} from ${peak}`);
  });

  check("full 3-step cumulative enrollment advances Straight -> Left -> Right to 100%", () => {
    let state = createRegistrationState();

    // Step 1: Look Straight (9 ticks * 100ms >= 850ms)
    for (let i = 0; i < 9; i += 1) {
      const res = stepRegistrationProgress(state, makePose({ yawDeg: 2, pitchDeg: -3 }), 100);
      state = res.state;
    }
    assert.equal(state.stepIndex, 1);
    assert.equal(state.calibrated, true);

    // Step 2: Turn Left (negative yawDeg)
    for (let i = 0; i < 9; i += 1) {
      const res = stepRegistrationProgress(state, makePose({ yawDeg: -22, pitchDeg: 0 }), 100);
      state = res.state;
    }
    assert.equal(state.stepIndex, 2);

    // Step 3: Turn Right (positive yawDeg)
    let finalPct = 0;
    for (let i = 0; i < 9; i += 1) {
      const res = stepRegistrationProgress(state, makePose({ yawDeg: 22, pitchDeg: 0 }), 100);
      state = res.state;
      finalPct = res.overallPercent;
    }
    assert.equal(state.allCompleted, true);
    assert.equal(finalPct, 100);
  });

  check("neutral calibration clamps extreme offset to ±12°", () => {
    let state = createRegistrationState();
    for (let i = 0; i < 4; i += 1) {
      state = stepRegistrationProgress(state, makePose({ yawDeg: 18, pitchDeg: -20 }), 100).state;
    }
    assert.equal(state.calibrated, true);
    assert.ok(state.neutralYawDeg <= REGISTRATION_MAX_NEUTRAL_CLAMP_DEG);
    assert.ok(state.neutralPitchDeg >= -REGISTRATION_MAX_NEUTRAL_CLAMP_DEG);
  });

  check("2D symmetry fallback matches mirror-aware physical left/right signs", () => {
    const leftRatio = compute2DSymmetryYawRatio(makeMinimalLandmarks(0.62));
    const rightRatio = compute2DSymmetryYawRatio(makeMinimalLandmarks(0.38));
    assert.ok(leftRatio < -0.1, `expected left ratio < -0.1, got ${leftRatio}`);
    assert.ok(rightRatio > 0.1, `expected right ratio > 0.1, got ${rightRatio}`);

    // Verify fallback path completes Left step using 2D ratio only
    let state = createRegistrationState();
    state.stepIndex = 1;
    state.calibrated = true;
    for (let i = 0; i < 9; i += 1) {
      state = stepRegistrationProgress(
        state,
        makePose({ used3DMatrix: false, faceTurnRatio: leftRatio }),
        100
      ).state;
    }
    assert.equal(state.stepIndex, 2);
    assert.ok(REGISTRATION_STEP_TARGET_MS === 850);
  });

  check("localStorage enrolled face backup saves, loads, and clears cleanly by userId", () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        setItem: (k: string, v: string) => store.set(k, v),
        getItem: (k: string) => store.get(k) ?? null,
        removeItem: (k: string) => store.delete(k),
      },
    };
    try {
      const desc = new Array<number>(128).fill(0.1);
      assert.equal(
        saveLocalEnrolledFace("student_abc", {
          photoDataUrl: "data:image/jpeg;base64,abc123",
          faceDescriptor: desc,
          confidence: 0.94,
        }),
        true
      );
      const loaded = loadLocalEnrolledFace("student_abc");
      assert.ok(loaded);
      assert.equal(loaded.photoDataUrl, "data:image/jpeg;base64,abc123");
      assert.equal(loaded.faceDescriptor?.length, 128);
      assert.equal(loadLocalEnrolledFace("other_student"), null);
      clearLocalEnrolledFace("student_abc");
      assert.equal(loadLocalEnrolledFace("student_abc"), null);
    } finally {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
    }
  });

  console.log(`\nALL ${passed} FACE ENGINE TESTS PASSED.`);
}

run();
