import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveExamReminderSettings } from "@/lib/exam-grading";
import {
  createFaceAbsenceTracker,
  evaluateFaceAbsenceTick,
  evaluateFaceFraming,
  FACE_EDGE_REMINDER_MESSAGE,
  FACE_OUT_OF_FRAME_MIN_MS,
  FACE_OUT_OF_FRAME_RAPID_BURST_MS,
  LIGHTING_REMINDER_MESSAGE,
} from "@/lib/proctoring/face-absence-guard";
import {
  createExtremeHeadTurnTracker,
  evaluateExtremeHeadTurnTick,
  evaluateHeadTurnOcclusion,
  HEAD_PITCH_DOWN_THRESHOLD_DEG,
  HEAD_TURN_EXTREME_MIN_MS,
  HEAD_TURN_EXTREME_MIN_TICKS,
  HEAD_TURN_EXTREME_RAPID_BURST_MS,
  HEAD_TURN_FAR_CHEEK_EXTREME_MAX,
  HEAD_TURN_FAR_CHEEK_STRAIGHT_MIN,
} from "@/lib/proctoring/head-gaze-tracker";
import {
  MULTI_FACE_BURST_RECHECK_MS,
  MULTI_FACE_CONFIRMATION_MAX_MS,
} from "@/lib/proctoring/multi-face-guard";
import {
  acknowledgeReminderOkay,
  createReminderStateMachine,
  evaluateReminderTick,
  formatReminderCountdown,
  REMINDER_BANNER_CLEAR_MS,
  REMINDER_CONFIRM_MIN_MS,
  REMINDER_ESCALATION_MS,
  REMINDER_HEAD_TURN_CONFIRM_MIN_MS,
  REMINDER_MODAL_MESSAGES,
} from "@/lib/proctoring/reminder-state-machine";
import {
  analyzeLiveProctoringLighting,
  GLASSES_GLARE_MAX_AREA_RATIO,
  LIVE_LIGHTING_REMINDER_MESSAGE,
} from "@/lib/utils/lighting-check";

function makeSyntheticRgba(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => [number, number, number]
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixelAt(x, y);
      const idx = (y * width + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

test("Case 6: centered face with bright window behind & small blue/white glasses glare (<=18%) stays 100% VALID", () => {
  const width = 40;
  const height = 40;
  // Face box covers normalized [0.3, 0.25] -> [0.7, 0.75] (16x20 = 320 px)
  // Add bright blue/white monitor glare on glasses (~10% of face box = 32 px <= 18%)
  const rgba = makeSyntheticRgba(width, height, (x, y) => {
    const inFace = x >= 12 && x < 28 && y >= 10 && y < 30;
    if (!inFace) {
      return [245, 245, 242]; // bright window behind student
    }
    const inGlassesGlare = y >= 16 && y < 18 && x >= 14 && x < 30;
    if (inGlassesGlare) {
      return [238, 244, 255]; // blue/white monitor reflection on glasses
    }
    // Natural skin with moderate facial contrast/features
    const shade = (x + y) % 3 === 0 ? 18 : 0;
    return [148 - shade, 118 - shade, 96 - shade];
  });

  assert.equal(GLASSES_GLARE_MAX_AREA_RATIO, 0.18);
  const res = analyzeLiveProctoringLighting(rgba, width, height, {
    minX: 0.3,
    minY: 0.25,
    maxX: 0.7,
    maxY: 0.75,
  });
  assert.equal(res.isCoveredLens, false);
  assert.equal(res.isFaceClearlyVisible, true);
  assert.equal(res.reminderMessage, null);
});

test("Case 1: uncertain backlit silhouette / dark face triggers exact Reminder copy (0 violation), flat black lens stays <=300ms violation", () => {
  const expectedMsg =
    "Please keep your face in the light so we can see your face clearly and so you do not receive wrong violations.";
  assert.equal(LIVE_LIGHTING_REMINDER_MESSAGE, expectedMsg);
  assert.equal(LIGHTING_REMINDER_MESSAGE, expectedMsg);
  assert.equal(REMINDER_MODAL_MESSAGES.low_light, expectedMsg);
  assert.equal(REMINDER_MODAL_MESSAGES.dark_identity, expectedMsg);

  // Dark/unjudgeable face in front of bright window -> Reminder, NOT covered lens
  const backlitRgba = makeSyntheticRgba(40, 40, (x, y) => {
    const inFace = x >= 12 && x < 28 && y >= 10 && y < 30;
    if (!inFace) return [245, 245, 245];
    const v = (x + y) % 2 === 0 ? 18 : 22;
    return [v, v, v];
  });
  const backlitRes = analyzeLiveProctoringLighting(backlitRgba, 40, 40, {
    minX: 0.3,
    minY: 0.25,
    maxX: 0.7,
    maxY: 0.75,
  });
  assert.equal(backlitRes.isCoveredLens, false);
  assert.equal(backlitRes.isFaceClearlyVisible, false);
  assert.equal(backlitRes.reminderMessage, expectedMsg);

  // Flat pitch-black covered lens -> STRICT violation in <= 300ms (3 frames at 90ms = 180ms elapsed)
  const blackRgba = makeSyntheticRgba(32, 24, (x, y) => {
    const v = (x + y) % 2 === 0 ? 2 : 4;
    return [v, v, v];
  });
  const coveredRes = analyzeLiveProctoringLighting(blackRgba, 32, 24);
  assert.equal(coveredRes.isCoveredLens, true);

  let tracker = createFaceAbsenceTracker();
  for (let i = 0; i < 3; i += 1) {
    const res = evaluateFaceAbsenceTick(tracker, {
      faceCount: 1,
      meanFrameLuma: coveredRes.meanLuminance,
      isCameraCovered: coveredRes.isCoveredLens,
      frameReady: true,
      nowPerfMs: 1000 + i * FACE_OUT_OF_FRAME_RAPID_BURST_MS,
    });
    tracker = res.nextState;
    if (i < 2) {
      assert.equal(res.shouldTrigger, false);
    } else {
      assert.equal(res.shouldTrigger, true);
      assert.equal(res.isFrameBlackOrCovered, true);
      assert.ok(res.absentMs >= FACE_OUT_OF_FRAME_MIN_MS && res.absentMs <= 300);
    }
  }
});

test("Case 2: downward reading/writing immunity (pitch < 55 deg) & moderate L/R turn triggers exact reminder", () => {
  // Slight/moderate downward look while reading/writing stays well below 55 deg threshold
  assert.equal(HEAD_PITCH_DOWN_THRESHOLD_DEG, 55.0);
  assert.ok(42 < HEAD_PITCH_DOWN_THRESHOLD_DEG, "42 deg downward look must be immune");

  assert.equal(HEAD_TURN_FAR_CHEEK_STRAIGHT_MIN, 0.24);
  assert.equal(
    REMINDER_MODAL_MESSAGES.head_turn_moderate,
    "Please bring your face inside the camera and look straight at the camera."
  );

  // Moderate Left turn (farCheekRatio ~0.19, opposite cheek clearly visible)
  const modLeft = evaluateHeadTurnOcclusion({
    dLeft: 19,
    dRight: 81,
    smoothedYawDeg: -26,
    used3DMatrix: true,
  });
  assert.equal(modLeft.state, "MODERATE_TURN_REMINDER");
  assert.equal(modLeft.direction, "left");
  assert.ok(modLeft.farCheekRatio > HEAD_TURN_FAR_CHEEK_EXTREME_MAX);
  assert.ok(modLeft.farCheekRatio <= HEAD_TURN_FAR_CHEEK_STRAIGHT_MIN);

  // Moderate Right turn (farCheekRatio ~0.19)
  const modRight = evaluateHeadTurnOcclusion({
    dLeft: 81,
    dRight: 19,
    smoothedYawDeg: 26,
    used3DMatrix: true,
  });
  assert.equal(modRight.state, "MODERATE_TURN_REMINDER");
  assert.equal(modRight.direction, "right");
});

test("Case 3: extreme L/R head turn (farCheekRatio <= 0.14) fires STRICT violation in <= 300ms rapid burst", () => {
  assert.equal(HEAD_TURN_EXTREME_MIN_TICKS, 3);
  assert.equal(HEAD_TURN_EXTREME_MIN_MS, 180);
  assert.equal(HEAD_TURN_EXTREME_RAPID_BURST_MS, 90);
  assert.equal(MULTI_FACE_CONFIRMATION_MAX_MS, 300);
  assert.equal(MULTI_FACE_BURST_RECHECK_MS, 90);

  const extremeLeft = evaluateHeadTurnOcclusion({
    dLeft: 11,
    dRight: 89,
    smoothedYawDeg: -42,
    used3DMatrix: true,
  });
  assert.equal(extremeLeft.state, "EXTREME_TURN_VIOLATION");
  assert.ok(extremeLeft.farCheekRatio <= HEAD_TURN_FAR_CHEEK_EXTREME_MAX);

  const start = 5000;
  const tracker = createExtremeHeadTurnTracker();
  const r1 = evaluateExtremeHeadTurnTick(tracker, {
    occlusionState: extremeLeft.state,
    direction: extremeLeft.direction,
    frameReady: true,
    nowPerfMs: start,
  });
  assert.equal(r1.shouldTriggerViolation, false);
  assert.equal(r1.isRapidBurstActive, true);

  const r2 = evaluateExtremeHeadTurnTick(tracker, {
    occlusionState: extremeLeft.state,
    direction: extremeLeft.direction,
    frameReady: true,
    nowPerfMs: start + 90,
  });
  assert.equal(r2.shouldTriggerViolation, false);

  const r3 = evaluateExtremeHeadTurnTick(tracker, {
    occlusionState: extremeLeft.state,
    direction: extremeLeft.direction,
    frameReady: true,
    nowPerfMs: start + 180,
  });
  assert.equal(r3.shouldTriggerViolation, true);
  assert.ok(r3.elapsedMs >= 180 && r3.elapsedMs <= 300, `Expected <=300ms, got ${r3.elapsedMs}ms`);
});

test("Cases 4 & 5: all 4 frame borders touching (<=60% gone) trigger reminder; >60% out of frame strikes in <=300ms", () => {
  assert.equal(FACE_EDGE_REMINDER_MESSAGE, "Please keep your face in the center of the camera.");
  assert.equal(REMINDER_MODAL_MESSAGES.edge_clip, "Please keep your face in the center of the camera.");

  const boxes = {
    top: { minX: 0.3, minY: 0.005, maxX: 0.7, maxY: 0.55 },
    bottom: { minX: 0.3, minY: 0.45, maxX: 0.7, maxY: 0.995 },
    left: { minX: 0.005, minY: 0.25, maxX: 0.42, maxY: 0.75 },
    right: { minX: 0.58, minY: 0.25, maxX: 0.995, maxY: 0.75 },
  };
  for (const [edge, box] of Object.entries(boxes)) {
    const res = evaluateFaceFraming(box, 640, 480);
    assert.equal(res.state, "PARTIAL_EDGE_REMINDER", `Expected reminder for ${edge} border touch`);
    assert.ok(res.disappearedRatio < 0.6, `Expected <=60% gone for ${edge} touch`);
  }

  // >60% out of frame -> immediate strict violation in 3 rapid frames at 90ms (180ms <= 300ms)
  const outBox = evaluateFaceFraming({ minX: -0.25, minY: 0.25, maxX: 0.1, maxY: 0.75 }, 640, 480);
  assert.equal(outBox.state, "OUT_OF_FRAME_VIOLATION");
  assert.ok(outBox.disappearedRatio > 0.6);

  let tracker = createFaceAbsenceTracker();
  for (let i = 0; i < 3; i += 1) {
    const res = evaluateFaceAbsenceTick(tracker, {
      faceCount: 1,
      meanFrameLuma: 120,
      faceBox: { minX: -0.25, minY: 0.25, maxX: 0.1, maxY: 0.75 },
      frameWidth: 640,
      frameHeight: 480,
      frameReady: true,
      nowPerfMs: 2000 + i * FACE_OUT_OF_FRAME_RAPID_BURST_MS,
    });
    tracker = res.nextState;
    if (i < 2) {
      assert.equal(res.shouldTrigger, false);
    } else {
      assert.equal(res.shouldTrigger, true);
      assert.ok(res.absentMs >= 180 && res.absentMs <= 300);
    }
  }
});

test("3-Stage Reminder Engine: OK -> Top Box MM:SS -> 299s (0 strike) -> 300s (1 shared strike + restart), and 1s fix clears", () => {
  assert.equal(REMINDER_HEAD_TURN_CONFIRM_MIN_MS, 1200);
  assert.equal(REMINDER_CONFIRM_MIN_MS, 450);
  assert.equal(REMINDER_ESCALATION_MS, 300_000);
  assert.equal(formatReminderCountdown(300_000), "05:00");
  assert.equal(formatReminderCountdown(299_000), "04:59");
  assert.equal(formatReminderCountdown(1_000), "00:01");
  assert.equal(formatReminderCountdown(0), "00:00");

  // Confirm multiple simultaneous unfulfilled issues into Stage 1 BLUR_MODAL
  let state = createReminderStateMachine();
  const multiIssues = ["edge_clip", "low_light"] as const;
  let tick = evaluateReminderTick(state, {
    activeIssues: [...multiIssues],
    frameReady: true,
    nowPerfMs: 1000,
  });
  state = tick.nextState;
  tick = evaluateReminderTick(state, {
    activeIssues: [...multiIssues],
    frameReady: true,
    nowPerfMs: 1250,
  });
  state = tick.nextState;
  tick = evaluateReminderTick(state, {
    activeIssues: [...multiIssues],
    frameReady: true,
    nowPerfMs: 1500,
  });
  state = tick.nextState;
  assert.equal(tick.stage, "BLUR_MODAL");
  assert.equal(tick.shouldTriggerViolation, false);

  // Student clicks OK at t=2000 -> TOP_BANNER_GRACE with single shared 05:00 timer
  const ack = acknowledgeReminderOkay(state, 2000, [...multiIssues]);
  state = ack.nextState;
  assert.equal(ack.stage, "TOP_BANNER_GRACE");
  assert.equal(ack.countdownLabel, "05:00");
  assert.equal(ack.shouldTriggerViolation, false);

  // At 299,000ms elapsed -> 00:01 remaining, STILL 0 strike
  tick = evaluateReminderTick(state, {
    activeIssues: [...multiIssues],
    frameReady: true,
    nowPerfMs: 2000 + 299_000,
  });
  state = tick.nextState;
  assert.equal(tick.stage, "TOP_BANNER_GRACE");
  assert.equal(tick.countdownLabel, "00:01");
  assert.equal(tick.shouldTriggerViolation, false);

  // At 300,000ms elapsed -> fires EXACTLY 1 shared strike (edge_clip priority over low_light), keeps Top Box open, restarts to 05:00
  tick = evaluateReminderTick(state, {
    activeIssues: [...multiIssues],
    frameReady: true,
    nowPerfMs: 2000 + 300_000,
  });
  state = tick.nextState;
  assert.equal(tick.stage, "TOP_BANNER_GRACE");
  assert.equal(tick.isBlockingBlurActive, false);
  assert.equal(tick.shouldTriggerViolation, true);
  assert.ok(tick.violationPayload !== null);
  assert.equal(tick.violationPayload.kind, "edge_clip");
  assert.equal(tick.violationPayload.category, "face_out_of_frame");
  assert.deepEqual(tick.violationPayload.issues, ["edge_clip", "low_light"]);
  assert.equal(tick.countdownLabel, "05:00");
  assert.equal(tick.escalationRemainingMs, 300_000);

  // Fixing issue steadily for 1,000ms clears Top Box to NORMAL
  tick = evaluateReminderTick(state, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 310_000,
  });
  state = tick.nextState;
  assert.equal(tick.stage, "TOP_BANNER_GRACE");
  tick = evaluateReminderTick(state, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 310_000 + REMINDER_BANNER_CLEAR_MS,
  });
  assert.equal(tick.stage, "NORMAL");
  assert.equal(tick.shouldTriggerViolation, false);
});

test("Legacy exams auto-default all reminderSettings to ON, while explicit partial/off flags persist", () => {
  const allOn = {
    enableReminders: true,
    lightingReminder: true,
    headTurnReminder: true,
    frameCenterReminder: true,
  };
  assert.deepEqual(resolveExamReminderSettings(undefined), allOn);
  assert.deepEqual(resolveExamReminderSettings(null), allOn);
  assert.deepEqual(resolveExamReminderSettings({}), allOn);
  assert.deepEqual(resolveExamReminderSettings({ reminderSettings: {} }), allOn);

  // Partial config keeps missing fields ON
  assert.deepEqual(
    resolveExamReminderSettings({ reminderSettings: { headTurnReminder: false } }),
    {
      enableReminders: true,
      lightingReminder: true,
      headTurnReminder: false,
      frameCenterReminder: true,
    }
  );

  // Master OFF preserved cleanly
  assert.deepEqual(
    resolveExamReminderSettings({ reminderSettings: { enableReminders: false } }),
    {
      enableReminders: false,
      lightingReminder: true,
      headTurnReminder: true,
      frameCenterReminder: true,
    }
  );
});
