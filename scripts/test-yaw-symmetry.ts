import assert from "node:assert/strict";
import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  clampCameraPitchOffset,
  clampCameraYawOffset,
  clampCheekBalanceOffset,
  computeBlendedFaceTurnRatio,
  computeMedian,
  createInitialHeadPoseEmaState,
  evaluateFacePoseQualityGate,
  extractEulerAnglesFromMatrix,
  HEAD_CHEEK_DELTA_THRESHOLD,
  HEAD_PITCH_DOWN_THRESHOLD_DEG,
  HEAD_PITCH_UP_THRESHOLD_DEG,
  HEAD_POSE_CALIBRATION_FRAMES,
  HEAD_POSE_PITCH_EMA_ALPHA,
  HEAD_POSE_PITCH_HOLD_MS,
  HEAD_POSE_YAW_CLEAR_HOLD_MS,
  HEAD_POSE_YAW_CLEAR_TICKS,
  HEAD_POSE_YAW_EMA_ALPHA,
  HEAD_POSE_YAW_SLIGHT_HOLD_MS,
  HEAD_POSE_YAW_SLIGHT_TICKS,
  HEAD_RATIO_SAFE_ZONE,
  HEAD_YAW_CHEEK_COMBO_DEG,
  HEAD_YAW_CLEAR_FAST_DEG,
  HEAD_YAW_DIRECT_TURN_DEG,
  HEAD_YAW_HYSTERESIS_EXIT_DEG,
  HEAD_YAW_SAFE_ZONE_DEG,
  MAX_CAMERA_PITCH_OFFSET_DEG,
  MAX_CAMERA_YAW_OFFSET_DEG,
  MAX_CHEEK_BALANCE_OFFSET,
} from "../lib/proctoring/head-gaze-tracker";

function makeSyntheticLandmarks(opts: {
  noseX?: number;
  noseY?: number;
  leftCheekX?: number;
  rightCheekX?: number;
  leftEyeX?: number;
  rightEyeX?: number;
}): NormalizedLandmark[] {
  const arr: NormalizedLandmark[] = Array.from({ length: 478 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 1,
  }));
  // Key landmarks used by head-gaze-tracker
  arr[1] = { x: opts.noseX ?? 0.5, y: opts.noseY ?? 0.52, z: -0.05, visibility: 1 }; // noseTip
  arr[10] = { x: 0.5, y: 0.3, z: 0.02, visibility: 1 }; // forehead
  arr[152] = { x: 0.5, y: 0.72, z: 0.02, visibility: 1 }; // chin
  arr[234] = { x: opts.leftCheekX ?? 0.35, y: 0.52, z: 0.08, visibility: 1 }; // raw-left cheek (student right)
  arr[454] = { x: opts.rightCheekX ?? 0.65, y: 0.52, z: 0.08, visibility: 1 }; // raw-right cheek (student left)
  arr[33] = { x: opts.leftEyeX ?? 0.42, y: 0.44, z: 0.02, visibility: 1 }; // raw-left outer eye
  arr[263] = { x: opts.rightEyeX ?? 0.58, y: 0.44, z: 0.02, visibility: 1 }; // raw-right outer eye
  return arr;
}

function mirrorLandmarksX(lms: NormalizedLandmark[]): NormalizedLandmark[] {
  const mirrored = lms.map((lm) => ({ ...lm, x: 1 - lm.x }));
  // Swap raw-left / raw-right cheek and outer eye indices to represent exact opposite physical turn
  const tmpCheek = mirrored[234];
  mirrored[234] = mirrored[454];
  mirrored[454] = tmpCheek;
  const tmpEye = mirrored[33];
  mirrored[33] = mirrored[263];
  mirrored[263] = tmpEye;
  return mirrored;
}

function makeYawMatrixRowMajor(yawDeg: number): number[] {
  const rad = (yawDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    c, 0, s, 0,
    0, 1, 0, 0,
    -s, 0, c, -40,
    0, 0, 0, 1,
  ];
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. Untouched Up/Down pitch & updated symmetric yaw constants
test("Constants match exact symmetric yaw spec and leave Up/Down pitch 100% untouched", () => {
  // Yaw constants (shadow-immune direct 3D yaw, zero-bias 10-frame ±12° calibration)
  assert.equal(HEAD_POSE_CALIBRATION_FRAMES, 10);
  assert.equal(MAX_CAMERA_YAW_OFFSET_DEG, 12);
  assert.equal(MAX_CHEEK_BALANCE_OFFSET, 0.12);
  assert.equal(HEAD_POSE_YAW_EMA_ALPHA, 0.85);
  assert.equal(HEAD_YAW_SAFE_ZONE_DEG, 9.0);
  assert.equal(HEAD_RATIO_SAFE_ZONE, 0.1);
  assert.equal(HEAD_YAW_HYSTERESIS_EXIT_DEG, 9.0);
  assert.equal(HEAD_YAW_CHEEK_COMBO_DEG, 11.5);
  assert.equal(HEAD_CHEEK_DELTA_THRESHOLD, 0.13);
  assert.equal(HEAD_YAW_CLEAR_FAST_DEG, 11.5);
  assert.equal(HEAD_YAW_DIRECT_TURN_DEG, 11.5);
  assert.equal(HEAD_POSE_YAW_CLEAR_TICKS, 2);
  assert.equal(HEAD_POSE_YAW_CLEAR_HOLD_MS, 140);
  assert.equal(HEAD_POSE_YAW_SLIGHT_TICKS, 2);
  assert.equal(HEAD_POSE_YAW_SLIGHT_HOLD_MS, 150);

  // Up/Down pitch constants UNTOUCHED
  assert.equal(HEAD_PITCH_UP_THRESHOLD_DEG, 30.0);
  assert.equal(HEAD_PITCH_DOWN_THRESHOLD_DEG, 33.0);
  assert.equal(HEAD_POSE_PITCH_HOLD_MS, 320);
  assert.equal(MAX_CAMERA_PITCH_OFFSET_DEG, 12);
  assert.equal(HEAD_POSE_PITCH_EMA_ALPHA, 0.68);
});

// 2. Median calibration rejects startup outlier glance and clamps properly
test("computeMedian rejects outlier glance and clamps baseline bounds", () => {
  // One wild 14° startup glance among 9 steady 0.5° frames
  const yawSamples = [0.4, 0.5, 0.6, 0.5, 14.0, 0.4, 0.5, 0.6, 0.5, 0.5];
  const medianYaw = computeMedian(yawSamples);
  assert.equal(medianYaw, 0.5);
  assert.equal(clampCameraYawOffset(15), 12);
  assert.equal(clampCameraYawOffset(-15), -12);
  assert.equal(clampCameraYawOffset(9.5), 9.5);
  assert.equal(clampCheekBalanceOffset(0.18), 0.12);
  assert.equal(clampCheekBalanceOffset(-0.18), -0.12);
  assert.equal(clampCameraPitchOffset(20), 12); // untouched ±12°
});

// 3. Exact mathematical mirror symmetry (Left === Right) for blended ratio & EMA gate
test("Left and Right produce exact mirror values with matching sign parity", () => {
  // Student physically turned RIGHT (nose shifts toward raw-left cheek[234])
  const rightTurnLms = makeSyntheticLandmarks({
    noseX: 0.47,
    leftCheekX: 0.35,
    rightCheekX: 0.65,
    leftEyeX: 0.42,
    rightEyeX: 0.58,
  });
  const leftTurnLms = mirrorLandmarksX(rightTurnLms);

  const rightRatio = computeBlendedFaceTurnRatio(rightTurnLms, 640, 480);
  const leftRatio = computeBlendedFaceTurnRatio(leftTurnLms, 640, 480);

  assert.ok(rightRatio.faceTurnRatio > 0, "Physical RIGHT turn must have positive faceTurnRatio");
  assert.ok(leftRatio.faceTurnRatio < 0, "Physical LEFT turn must have negative faceTurnRatio");
  assert.equal(rightRatio.cheekRatio, -leftRatio.cheekRatio);
  assert.equal(rightRatio.eyeRatio, -leftRatio.eyeRatio);
  assert.equal(rightRatio.faceTurnRatio, -leftRatio.faceTurnRatio);

  // Sign-parity lock against intentionally inverted 3D matrix yaw
  const rightEuler = extractEulerAnglesFromMatrix(
    makeYawMatrixRowMajor(-14), // intentionally inverted sign!
    rightTurnLms,
    640,
    480
  )!;
  const leftEuler = extractEulerAnglesFromMatrix(
    makeYawMatrixRowMajor(14), // intentionally inverted sign!
    leftTurnLms,
    640,
    480
  )!;
  assert.ok(rightEuler.yawDeg > 0, "Sign parity must align RIGHT yaw > 0 with positive faceTurnRatio");
  assert.ok(leftEuler.yawDeg < 0, "Sign parity must align LEFT yaw < 0 with negative faceTurnRatio");
  assert.equal(rightEuler.yawDeg, -leftEuler.yawDeg);

  // Gate outputs exact mirror smoothedYaw & turnRatioDelta
  const baseline = {
    cameraYawOffsetDeg: 0,
    cameraPitchOffsetDeg: 0,
    baselineCheekBalance: 0,
    baselineTurnRatio: 0,
    sampleCount: 10,
    locked: true,
  };
  const rightGate = evaluateFacePoseQualityGate(
    rightTurnLms,
    640,
    480,
    makeYawMatrixRowMajor(14),
    baseline,
    null,
    createInitialHeadPoseEmaState()
  );
  const leftGate = evaluateFacePoseQualityGate(
    leftTurnLms,
    640,
    480,
    makeYawMatrixRowMajor(-14),
    baseline,
    null,
    createInitialHeadPoseEmaState()
  );
  assert.equal(rightGate.smoothedYaw, -leftGate.smoothedYaw);
  assert.equal(rightGate.turnRatioDelta, -leftGate.turnRatioDelta!);
  assert.equal(rightGate.signsMatch, true);
  assert.equal(leftGate.signsMatch, true);
});

// 4. Safe straight-ahead reading produces zero false signs / deltas
test("Straight centered face produces yawDelta ≈ 0 and turnRatioDelta ≈ 0", () => {
  const straight = makeSyntheticLandmarks({});
  const ratio = computeBlendedFaceTurnRatio(straight, 640, 480);
  assert.equal(ratio.cheekRatio, 0);
  assert.equal(ratio.eyeRatio, 0);
  assert.equal(ratio.faceTurnRatio, 0);

  const baseline = {
    cameraYawOffsetDeg: 0,
    cameraPitchOffsetDeg: 0,
    baselineCheekBalance: 0,
    baselineTurnRatio: 0,
    sampleCount: 10,
    locked: true,
  };
  const gate = evaluateFacePoseQualityGate(
    straight,
    640,
    480,
    makeYawMatrixRowMajor(0.8),
    baseline,
    null,
    createInitialHeadPoseEmaState()
  );
  assert.ok(Math.abs(gate.smoothedYaw) < HEAD_YAW_SAFE_ZONE_DEG);
  assert.ok(Math.abs(gate.turnRatioDelta ?? 0) < HEAD_RATIO_SAFE_ZONE);
});

console.log(`\nALL ${passed} YAW SYMMETRY TEST SUITES PASSED`);
