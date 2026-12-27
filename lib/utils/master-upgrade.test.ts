import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  createFaceAbsenceTracker,
  evaluateFaceAbsenceTick,
  evaluateFaceFraming,
  FACE_OUT_OF_FRAME_RAPID_BURST_MS,
  resolveViolationSnapshotDataUrl,
} from "../proctoring/face-absence-guard";
import {
  createExtremeHeadTurnTracker,
  evaluateExtremeHeadTurnTick,
  evaluateHeadTurnOcclusion,
  HEAD_TURN_EXTREME_MIN_MS,
  HEAD_TURN_EXTREME_MIN_TICKS,
  HEAD_TURN_EXTREME_RAPID_BURST_MS,
  HEAD_TURN_FAR_CHEEK_EXTREME_MAX,
  HEAD_TURN_FAR_CHEEK_STRAIGHT_MIN,
} from "../proctoring/head-gaze-tracker";
import {
  acknowledgeReminderOkay,
  createReminderStateMachine,
  evaluateReminderTick,
  REMINDER_BANNER_CLEAR_MS,
  REMINDER_CONFIRM_MIN_MS,
  REMINDER_ESCALATION_MS,
  REMINDER_ESCALATION_TITLE,
  REMINDER_HEAD_TURN_CONFIRM_MIN_MS,
  REMINDER_MODAL_AUTO_DISMISS_MS,
  REMINDER_REBLUR_COOLDOWN_MS,
} from "../proctoring/reminder-state-machine";
import { analyzeLiveProctoringLighting } from "./lighting-check";
import {
  getDefaultNotificationPreferences,
  HES_NOTIFICATION_BRAND,
  isEventEnabledForUser,
  normalizeNotificationPreferences,
  NOTIFICATION_POLLING_INTERVALS_MS,
  resolveNotificationHref,
  ROLE_NOTIFICATION_OPTIONS,
  shouldDeliverNotificationToUser,
} from "../notifications";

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

test("head-turn occlusion: natural reading angles stay STRAIGHT, calibrated moderate band, strict symmetrical extreme Left/Right", () => {
  // Straight ahead
  const straight = evaluateHeadTurnOcclusion({
    dLeft: 50,
    dRight: 50,
    smoothedYawDeg: 2,
    used3DMatrix: true,
  });
  assert.equal(straight.state, "STRAIGHT");
  assert.equal(straight.farCheekRatio, 0.5);

  // Natural laptop/mobile reading glance (15-21 deg, farCheekRatio = 0.25 > 0.23) -> STRAIGHT (0 reminder, 0 violation)
  const readingGlance = evaluateHeadTurnOcclusion({
    dLeft: 25,
    dRight: 75,
    smoothedYawDeg: -19,
    used3DMatrix: true,
  });
  assert.equal(readingGlance.state, "STRAIGHT");
  assert.ok(readingGlance.farCheekRatio > HEAD_TURN_FAR_CHEEK_STRAIGHT_MIN);

  // Hoodie/shadow skew with straight 3D yaw (< 16 deg) stays STRAIGHT
  const hoodieShadow = evaluateHeadTurnOcclusion({
    dLeft: 20,
    dRight: 80,
    smoothedYawDeg: -12,
    used3DMatrix: true,
  });
  assert.equal(hoodieShadow.state, "STRAIGHT");

  // Genuine Moderate Left & Right turn (0.14 < farCheekRatio <= 0.23, |yaw| >= 22 deg) -> Reminder (0 strikes)
  const modLeft = evaluateHeadTurnOcclusion({
    dLeft: 18,
    dRight: 82,
    smoothedYawDeg: -26,
    used3DMatrix: true,
  });
  assert.equal(modLeft.state, "MODERATE_TURN_REMINDER");
  assert.equal(modLeft.direction, "left");

  const modRight = evaluateHeadTurnOcclusion({
    dLeft: 82,
    dRight: 18,
    smoothedYawDeg: 26,
    used3DMatrix: true,
  });
  assert.equal(modRight.state, "MODERATE_TURN_REMINDER");
  assert.equal(modRight.direction, "right");

  // Extreme Left & Right turn (farCheekRatio <= 0.14, opposite cheek disappears) -> Violation
  const extLeft = evaluateHeadTurnOcclusion({
    dLeft: 10,
    dRight: 90,
    smoothedYawDeg: -42,
    used3DMatrix: true,
  });
  assert.equal(extLeft.state, "EXTREME_TURN_VIOLATION");
  assert.equal(extLeft.direction, "left");
  assert.ok(extLeft.farCheekRatio <= HEAD_TURN_FAR_CHEEK_EXTREME_MAX);

  const extRight = evaluateHeadTurnOcclusion({
    dLeft: 90,
    dRight: 10,
    smoothedYawDeg: 42,
    used3DMatrix: true,
  });
  assert.equal(extRight.state, "EXTREME_TURN_VIOLATION");
  assert.equal(extRight.direction, "right");
  assert.ok(extRight.farCheekRatio <= HEAD_TURN_FAR_CHEEK_EXTREME_MAX);
});

test("< 500ms hard-lock: Extreme Left & Right Head Turns fire in 3 frames (~270-390ms) and ignore 1-frame flicker", () => {
  const tracker = createExtremeHeadTurnTracker();
  assert.equal(HEAD_TURN_EXTREME_MIN_TICKS, 3);
  assert.ok(HEAD_TURN_EXTREME_MIN_MS < 500);
  assert.ok(HEAD_TURN_EXTREME_RAPID_BURST_MS <= 150);

  // 1-frame flicker -> never triggers violation
  const f1 = evaluateExtremeHeadTurnTick(tracker, {
    occlusionState: "EXTREME_TURN_VIOLATION",
    direction: "left",
    frameReady: true,
    nowPerfMs: 1000,
  });
  assert.equal(f1.shouldTriggerViolation, false);
  assert.equal(f1.isRapidBurstActive, true);

  const recover = evaluateExtremeHeadTurnTick(tracker, {
    occlusionState: "STRAIGHT",
    direction: null,
    frameReady: true,
    nowPerfMs: 1130,
  });
  assert.equal(recover.shouldTriggerViolation, false);
  assert.equal(recover.consecutiveTicks, 0);

  // Genuine Extreme Right Turn across 3 rapid live frames (0ms -> 130ms -> 270ms => < 500ms)
  const r1 = evaluateExtremeHeadTurnTick(tracker, {
    occlusionState: "EXTREME_TURN_VIOLATION",
    direction: "right",
    frameReady: true,
    nowPerfMs: 2000,
  });
  assert.equal(r1.shouldTriggerViolation, false);

  const r2 = evaluateExtremeHeadTurnTick(tracker, {
    occlusionState: "EXTREME_TURN_VIOLATION",
    direction: "right",
    frameReady: true,
    nowPerfMs: 2130,
  });
  assert.equal(r2.shouldTriggerViolation, false);

  const r3 = evaluateExtremeHeadTurnTick(tracker, {
    occlusionState: "EXTREME_TURN_VIOLATION",
    direction: "right",
    frameReady: true,
    nowPerfMs: 2270,
  });
  assert.equal(r3.shouldTriggerViolation, true);
  assert.equal(r3.direction, "right");
  assert.ok(r3.elapsedMs >= HEAD_TURN_EXTREME_MIN_MS && r3.elapsedMs < 500);
});

test("< 500ms hard-lock: >=60% Face Out of Frame & Pitch-Black Covered Camera confirm rapidly while slight chin clip never strikes", () => {
  const chinClip = evaluateFaceFraming(
    { minX: 0.3, minY: 0.55, maxX: 0.7, maxY: 0.995 },
    480,
    640
  );
  assert.equal(chinClip.state, "PARTIAL_EDGE_REMINDER");
  assert.ok(chinClip.disappearedRatio < 0.6);

  assert.ok(FACE_OUT_OF_FRAME_RAPID_BURST_MS <= 150);
  let tracker = createFaceAbsenceTracker();
  const t1 = evaluateFaceAbsenceTick(tracker, {
    faceCount: 0,
    meanFrameLuma: 120,
    frameReady: true,
    nowPerfMs: 1000,
  });
  tracker = t1.nextState;
  assert.equal(t1.shouldTrigger, false);
  const t2 = evaluateFaceAbsenceTick(tracker, {
    faceCount: 0,
    meanFrameLuma: 120,
    frameReady: true,
    nowPerfMs: 1130,
  });
  tracker = t2.nextState;
  assert.equal(t2.shouldTrigger, false);
  const t3 = evaluateFaceAbsenceTick(tracker, {
    faceCount: 0,
    meanFrameLuma: 120,
    frameReady: true,
    nowPerfMs: 1280,
  });
  assert.equal(t3.shouldTrigger, true);

  // Pitch-black covered lens -> status === "covered_lens"
  const coveredRgba = makeSyntheticRgba(32, 24, () => [5, 5, 5]);
  const covered = analyzeLiveProctoringLighting(coveredRgba, 32, 24);
  assert.equal(covered.status, "covered_lens");
  assert.equal(covered.isCoveredLens, true);
});

test("Clarity-First Lighting Gate: clear face in bright backlight or moderately dim room -> 0 reminder; unreadable dark/glare face -> reminder; covered lens -> violation", () => {
  const faceBox = { minX: 0.31, minY: 0.25, maxX: 0.69, maxY: 0.75 };

  // 1. Bright ceiling bulb behind student (outer=225), but face itself IS clearly visible (luma ~85 with clear contrast) -> 0 reminder!
  const clearFaceWithBrightBacklight = makeSyntheticRgba(32, 24, (x, y) => {
    const inFace = x >= 10 && x <= 22 && y >= 6 && y <= 18;
    if (!inFace) return [225, 225, 225];
    const v = (x + y) % 2 === 0 ? 70 : 105;
    return [v, v, v];
  });
  const resBrightBg = analyzeLiveProctoringLighting(
    clearFaceWithBrightBacklight,
    32,
    24,
    faceBox
  );
  assert.equal(resBrightBg.status, "good");
  assert.equal(resBrightBg.isFaceClearlyVisible, true);
  assert.equal(resBrightBg.reminderMessage, null);

  // 2. Moderately dim room (outer=38), but face itself IS clearly visible (luma ~64 with clear contrast) -> 0 reminder (boosted sensitivity stays active)
  const clearFaceInModDimRoom = makeSyntheticRgba(32, 24, (x, y) => {
    const inFace = x >= 10 && x <= 22 && y >= 6 && y <= 18;
    if (!inFace) return [38, 38, 38];
    const v = (x + y) % 2 === 0 ? 50 : 78;
    return [v, v, v];
  });
  const resModDim = analyzeLiveProctoringLighting(
    clearFaceInModDimRoom,
    32,
    24,
    faceBox
  );
  assert.equal(resModDim.status, "good");
  assert.equal(resModDim.isFaceClearlyVisible, true);
  assert.equal(resModDim.needsBoostedSensitivity, true);
  assert.equal(resModDim.reminderMessage, null);

  // 3. Genuinely silhouetted dark face against bright backlight (face=32, outer=225) -> triggers Lighting Reminder (0 strikes)
  const silhouettedDarkFace = makeSyntheticRgba(32, 24, (x, y) => {
    const inFace = x >= 10 && x <= 22 && y >= 6 && y <= 18;
    return inFace ? [32, 32, 32] : [225, 225, 225];
  });
  const resSilhouette = analyzeLiveProctoringLighting(
    silhouettedDarkFace,
    32,
    24,
    faceBox
  );
  assert.equal(resSilhouette.status, "poor_lighting");
  assert.equal(resSilhouette.isFaceClearlyVisible, false);
  assert.equal(resSilhouette.isCoveredLens, false);

  // 4. Severely washed-out glare on face (face=250, flat contrast) -> triggers Lighting Reminder (0 strikes)
  const washedOutGlareFace = makeSyntheticRgba(32, 24, (x, y) => {
    const inFace = x >= 10 && x <= 22 && y >= 6 && y <= 18;
    return inFace ? [250, 250, 250] : [120, 120, 120];
  });
  const resGlare = analyzeLiveProctoringLighting(
    washedOutGlareFace,
    32,
    24,
    faceBox
  );
  assert.equal(resGlare.status, "poor_lighting");
  assert.equal(resGlare.isFaceClearlyVisible, false);
  assert.equal(resGlare.isCoveredLens, false);
});

test("3-stage Reminder State Machine: 1,350ms moderate head-turn sustain, 5-minute (300,000ms) escalation, and global 5-minute re-blur cooldown", () => {
  assert.equal(REMINDER_ESCALATION_MS, 300_000);
  assert.equal(REMINDER_REBLUR_COOLDOWN_MS, 300_000);
  assert.ok(REMINDER_HEAD_TURN_CONFIRM_MIN_MS >= 1200);

  let state = createReminderStateMachine();

  // Brief moderate head-turn glance (600ms < 1,350ms) NEVER triggers a reminder
  for (const t of [1000, 1200, 1400, 1600]) {
    const r = evaluateReminderTick(state, {
      activeIssues: ["head_turn_moderate"],
      frameReady: true,
      nowPerfMs: t,
    });
    state = r.nextState;
    assert.equal(r.stage, "NORMAL");
  }
  // Glance returns straight -> resets cleanly
  state = evaluateReminderTick(state, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 1750,
  }).nextState;

  // Sustained moderate head turn (>= 4 ticks & >= 1,350ms) -> Stage 1 BLUR_MODAL
  let res = evaluateReminderTick(state, {
    activeIssues: ["head_turn_moderate"],
    frameReady: true,
    nowPerfMs: 2000,
  });
  state = res.nextState;
  assert.equal(res.stage, "NORMAL");
  for (const t of [2450, 2900]) {
    res = evaluateReminderTick(state, {
      activeIssues: ["head_turn_moderate"],
      frameReady: true,
      nowPerfMs: t,
    });
    state = res.nextState;
    assert.equal(res.stage, "NORMAL");
  }
  res = evaluateReminderTick(state, {
    activeIssues: ["head_turn_moderate"],
    frameReady: true,
    nowPerfMs: 2000 + REMINDER_HEAD_TURN_CONFIRM_MIN_MS,
  });
  state = res.nextState;
  assert.equal(res.stage, "BLUR_MODAL");
  assert.equal(res.isBlockingBlurActive, true);
  assert.equal(res.isViolationCountingPaused, true);

  // Student clicks "Okay" at t=4,000ms -> Stage 2 TOP_BANNER_GRACE + global 5-minute blur cooldown
  const ackRes = acknowledgeReminderOkay(state, 4000, ["head_turn_moderate"]);
  state = ackRes.nextState;
  assert.equal(ackRes.stage, "TOP_BANNER_GRACE");
  assert.equal(ackRes.isBlockingBlurActive, false);
  assert.equal(ackRes.isViolationCountingPaused, false);
  assert.equal(ackRes.isReblurCooldownActive, true);

  // NEVER re-blurs at 10s, 60s, or 299s of continuous noncompliance!
  for (const elapsed of [10_000, 60_000, 299_000]) {
    res = evaluateReminderTick(state, {
      activeIssues: ["head_turn_moderate"],
      frameReady: true,
      nowPerfMs: 4000 + elapsed,
    });
    state = res.nextState;
    assert.equal(res.stage, "TOP_BANNER_GRACE");
    assert.equal(res.isBlockingBlurActive, false);
  }

  // Fires STRICT VIOLATION at >= 300,000ms (5 full minutes), keeps compact TOP_BANNER_GRACE open, and restarts 5-min timer!
  res = evaluateReminderTick(state, {
    activeIssues: ["head_turn_moderate"],
    frameReady: true,
    nowPerfMs: 4000 + REMINDER_ESCALATION_MS,
  });
  state = res.nextState;
  assert.equal(res.stage, "TOP_BANNER_GRACE");
  assert.equal(res.isBlockingBlurActive, false);
  assert.equal(res.shouldTriggerViolation, true);
  assert.ok(res.violationPayload !== null);
  assert.equal(res.violationPayload.kind, "head_turn");
  assert.equal(res.violationPayload.category, "head_pose");
  assert.equal(res.escalationRemainingMs, REMINDER_ESCALATION_MS);
  assert.equal(res.countdownLabel, "05:00");

  // Clears cleanly when fixed steadily for >= REMINDER_BANNER_CLEAR_MS
  res = evaluateReminderTick(state, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 310_000,
  });
  state = res.nextState;
  assert.equal(res.stage, "TOP_BANNER_GRACE");
  assert.equal(res.shouldTriggerViolation, false);
  res = evaluateReminderTick(state, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 310_000 + REMINDER_BANNER_CLEAR_MS,
  });
  state = res.nextState;
  assert.equal(res.stage, "NORMAL");
  assert.equal(res.shouldTriggerViolation, false);
});

test("Global 5-minute blur cooldown prevents blur spam on brief flicker resets or switching reminder types", () => {
  // Click Okay on Stage 1 Blur Modal at t = 10,000ms -> cooldown until 310,000ms
  const ack = acknowledgeReminderOkay(
    { ...createReminderStateMachine(), stage: "BLUR_MODAL", activeIssues: ["head_turn_moderate"] },
    10_000,
    ["head_turn_moderate"]
  );
  let state = ack.nextState;
  assert.equal(ack.stage, "TOP_BANNER_GRACE");

  // Issue clears for 1 second -> returns to NORMAL while preserving 5-minute blur cooldown
  state = evaluateReminderTick(state, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 12_000,
  }).nextState;
  const cleared = evaluateReminderTick(state, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 12_000 + REMINDER_BANNER_CLEAR_MS + 50,
  });
  state = cleared.nextState;
  assert.equal(cleared.stage, "NORMAL");
  assert.equal(cleared.isReblurCooldownActive, true);

  // 20 seconds later, a DIFFERENT reminder type (edge_clip) confirms (>= 3 ticks & >= 450ms)
  // Because global 5-min cooldown is active, it MUST show ONLY unblurred TOP_BANNER_GRACE (NO re-blur!)
  for (const t of [32_000, 32_250]) {
    state = evaluateReminderTick(state, {
      activeIssues: ["edge_clip"],
      frameReady: true,
      nowPerfMs: t,
    }).nextState;
  }
  const recur = evaluateReminderTick(state, {
    activeIssues: ["edge_clip"],
    frameReady: true,
    nowPerfMs: 32_000 + REMINDER_CONFIRM_MIN_MS + 50,
  });
  state = recur.nextState;
  assert.equal(recur.stage, "TOP_BANNER_GRACE");
  assert.equal(recur.isBlockingBlurActive, false);
  assert.ok(recur.bannerMessage.includes("center of the camera"));
});

test("synchronous offending-frame snapshot preservation keeps exact-moment frame over late frame", () => {
  const offendingFrame = "data:image/jpeg;base64,/9j/OFFENDING_EXACT_MS";
  const lateFrame = "data:image/jpeg;base64,/9j/LATE_RECOVERY_FRAME";
  assert.equal(
    resolveViolationSnapshotDataUrl(offendingFrame, () => lateFrame),
    offendingFrame
  );
});

test("HES Examination System Notifications: role options, preferences, single-row class broadcast, hrefs, and egress-safe polling floors", () => {
  assert.equal(HES_NOTIFICATION_BRAND, "HES Examination System");
  assert.equal(ROLE_NOTIFICATION_OPTIONS.teacher.length, 3);
  assert.equal(ROLE_NOTIFICATION_OPTIONS.admin.length, 4);
  assert.equal(ROLE_NOTIFICATION_OPTIONS.student.length, 1);

  assert.ok(NOTIFICATION_POLLING_INTERVALS_MS.admin >= 45_000);
  assert.ok(NOTIFICATION_POLLING_INTERVALS_MS.teacher >= 45_000);
  assert.ok(NOTIFICATION_POLLING_INTERVALS_MS.student >= 90_000);
  assert.ok(NOTIFICATION_POLLING_INTERVALS_MS.visibilityThrottleAdminTeacher >= 30_000);
  assert.ok(NOTIFICATION_POLLING_INTERVALS_MS.visibilityThrottleStudent >= 60_000);

  const teacherPrefs = normalizeNotificationPreferences(
    { violation_detected: false },
    "teacher"
  );
  assert.equal(isEventEnabledForUser("exam_started", "teacher", teacherPrefs), true);
  assert.equal(isEventEnabledForUser("violation_detected", "teacher", teacherPrefs), false);
  assert.equal(isEventEnabledForUser("exam_published", "teacher", teacherPrefs), false);

  const classBroadcast = {
    recipientUid: "class:cls-10a",
    targetRole: "student" as const,
    targetClassId: "cls-10a",
    eventType: "exam_published" as const,
  };
  const studentDefault = getDefaultNotificationPreferences("student");
  assert.equal(
    shouldDeliverNotificationToUser(
      classBroadcast,
      { uid: "stu-1", role: "student", classId: "cls-10a" },
      studentDefault
    ),
    true
  );
  assert.equal(
    shouldDeliverNotificationToUser(
      classBroadcast,
      { uid: "stu-2", role: "student", classId: "cls-10b" },
      studentDefault
    ),
    false
  );
  assert.equal(
    shouldDeliverNotificationToUser(
      classBroadcast,
      { uid: "stu-1", role: "student", classId: "cls-10a" },
      { ...studentDefault, exam_published: false }
    ),
    false
  );

  assert.equal(
    resolveNotificationHref(
      { eventType: "violation_detected", examId: "ex-1", attemptId: "att-1", violationId: "v-1" },
      "admin"
    ),
    "/admin/violations"
  );
  assert.equal(
    resolveNotificationHref(
      { eventType: "exam_completed", examId: "ex-1", attemptId: "att-1", violationId: null },
      "teacher"
    ),
    "/teacher/exams/ex-1"
  );
  assert.equal(
    resolveNotificationHref(
      { eventType: "exam_published", examId: "ex-1", attemptId: null, violationId: null },
      "student"
    ),
    "/student/exams"
  );
});

test("static egress & hardening lock: notifications server helper has zero select=* queries", () => {
  const serverNotifsSrc = readFileSync(
    path.join(process.cwd(), "lib/server-notifications.ts"),
    "utf8"
  );
  assert.equal(/select=\*/i.test(serverNotifsSrc), false);
});
