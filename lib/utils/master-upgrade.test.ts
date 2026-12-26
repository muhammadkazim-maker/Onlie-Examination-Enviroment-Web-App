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
  REMINDER_MODAL_AUTO_DISMISS_MS,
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

test("head-turn occlusion: strictly symmetrical Left & Right rules + hoodie/shadow guard", () => {
  // Straight & slight natural glance (farCheekRatio > 0.28)
  const straight = evaluateHeadTurnOcclusion({
    dLeft: 50,
    dRight: 50,
    smoothedYawDeg: 2,
    used3DMatrix: true,
  });
  assert.equal(straight.state, "STRAIGHT");
  assert.equal(straight.farCheekRatio, 0.5);

  const naturalGlance = evaluateHeadTurnOcclusion({
    dLeft: 32,
    dRight: 68,
    smoothedYawDeg: -10,
    used3DMatrix: true,
  });
  assert.equal(naturalGlance.state, "STRAIGHT");
  assert.ok(naturalGlance.farCheekRatio > HEAD_TURN_FAR_CHEEK_STRAIGHT_MIN);

  // Hoodie/shadow skew with straight 3D yaw (< 12 deg) stays STRAIGHT
  const hoodieShadow = evaluateHeadTurnOcclusion({
    dLeft: 20,
    dRight: 80,
    smoothedYawDeg: -8,
    used3DMatrix: true,
  });
  assert.equal(hoodieShadow.state, "STRAIGHT");

  // Moderate Left & Right turn (0.14 < farCheekRatio <= 0.28) -> Reminder (0 strikes)
  const modLeft = evaluateHeadTurnOcclusion({
    dLeft: 21,
    dRight: 79,
    smoothedYawDeg: -22,
    used3DMatrix: true,
  });
  assert.equal(modLeft.state, "MODERATE_TURN_REMINDER");
  assert.equal(modLeft.direction, "left");

  const modRight = evaluateHeadTurnOcclusion({
    dLeft: 79,
    dRight: 21,
    smoothedYawDeg: 22,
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

test("< 500ms hard-lock: Extreme Left & Right Head Turns fire in 3 frames (~390ms) and ignore 1-frame flicker", () => {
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
  // Slight chin clip at bottom (~15-20% disappeared -> >40% visible) -> PARTIAL_EDGE_REMINDER, 0 strike
  const chinClip = evaluateFaceFraming(
    { minX: 0.3, minY: 0.55, maxX: 0.7, maxY: 0.995 },
    480,
    640
  );
  assert.equal(chinClip.state, "PARTIAL_EDGE_REMINDER");
  assert.ok(chinClip.disappearedRatio < 0.6);

  // Genuine >=60% disappeared / 0 faces confirms in < 500ms (3 rapid burst frames)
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

test("lighting & face-box identity gate: dark/backlit face blocks unauthorized strike and triggers reminder; clear-light face is adequately lit", () => {
  // Backlit bright ceiling + dark face box
  const backlitRgba = makeSyntheticRgba(32, 24, (x, y) => {
    const inFace = x >= 10 && x <= 22 && y >= 6 && y <= 18;
    return inFace ? [40, 40, 40] : [225, 225, 225];
  });
  const backlit = analyzeLiveProctoringLighting(backlitRgba, 32, 24, {
    minX: 0.31,
    minY: 0.25,
    maxX: 0.69,
    maxY: 0.75,
  });
  assert.equal(backlit.status, "poor_lighting");
  assert.equal(backlit.isFaceAdequatelyLit, false);
  assert.equal(backlit.isCoveredLens, false);

  // Clear well-lit face -> adequately lit (clear-light imposter enforces strictly)
  const clearRgba = makeSyntheticRgba(32, 24, () => [145, 140, 138]);
  const clear = analyzeLiveProctoringLighting(clearRgba, 32, 24, {
    minX: 0.3,
    minY: 0.2,
    maxX: 0.7,
    maxY: 0.8,
  });
  assert.equal(clear.status, "good");
  assert.equal(clear.isFaceAdequatelyLit, true);
});

test("3-stage Reminder State Machine: validated 450ms confirm -> Blocking Blur Modal -> Okay -> Top Banner Grace -> 10s Escalation", () => {
  let state = createReminderStateMachine();

  // 1-frame flicker never opens modal
  let res = evaluateReminderTick(state, {
    activeIssues: ["head_turn_moderate"],
    frameReady: true,
    nowPerfMs: 1000,
  });
  state = res.nextState;
  assert.equal(res.stage, "NORMAL");
  assert.equal(res.isBlockingBlurActive, false);

  res = evaluateReminderTick(state, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 1120,
  });
  state = res.nextState;
  assert.equal(res.stage, "NORMAL");

  // Sustained moderate head turn (>=3 ticks & >=450ms) -> Stage 1 BLUR_MODAL
  res = evaluateReminderTick(state, {
    activeIssues: ["head_turn_moderate"],
    frameReady: true,
    nowPerfMs: 2000,
  });
  state = res.nextState;
  assert.equal(res.stage, "NORMAL");

  res = evaluateReminderTick(state, {
    activeIssues: ["head_turn_moderate"],
    frameReady: true,
    nowPerfMs: 2220,
  });
  state = res.nextState;
  assert.equal(res.stage, "NORMAL");

  res = evaluateReminderTick(state, {
    activeIssues: ["head_turn_moderate"],
    frameReady: true,
    nowPerfMs: 2000 + REMINDER_CONFIRM_MIN_MS + 20,
  });
  state = res.nextState;
  assert.equal(res.stage, "BLUR_MODAL");
  assert.equal(res.isBlockingBlurActive, true);
  assert.equal(res.isViolationCountingPaused, true);

  // Student clicks "Okay" while STILL misaligned -> Stage 2 TOP_BANNER_GRACE (NO immediate re-blur!)
  const ackRes = acknowledgeReminderOkay(state, 3000, ["head_turn_moderate"]);
  state = ackRes.nextState;
  assert.equal(ackRes.stage, "TOP_BANNER_GRACE");
  assert.equal(ackRes.isBlockingBlurActive, false);
  assert.equal(ackRes.isViolationCountingPaused, false);
  assert.ok(ackRes.bannerMessage.length > 0);

  // At 5 seconds still uncorrected -> stays in TOP_BANNER_GRACE
  res = evaluateReminderTick(state, {
    activeIssues: ["head_turn_moderate"],
    frameReady: true,
    nowPerfMs: 8000,
  });
  state = res.nextState;
  assert.equal(res.stage, "TOP_BANNER_GRACE");
  assert.equal(res.isBlockingBlurActive, false);

  // At 10 continuous seconds still uncorrected -> Stage 3 ESCALATED_BLUR_MODAL
  res = evaluateReminderTick(state, {
    activeIssues: ["head_turn_moderate"],
    frameReady: true,
    nowPerfMs: 3000 + REMINDER_ESCALATION_MS,
  });
  state = res.nextState;
  assert.equal(res.stage, "ESCALATED_BLUR_MODAL");
  assert.equal(res.isBlockingBlurActive, true);
  assert.equal(res.isViolationCountingPaused, true);
  assert.equal(res.title, REMINDER_ESCALATION_TITLE);

  // Fixing face steadily for >= 1000ms auto-dismisses modal cleanly back to NORMAL
  res = evaluateReminderTick(state, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 14_000,
  });
  state = res.nextState;
  assert.equal(res.stage, "ESCALATED_BLUR_MODAL");

  res = evaluateReminderTick(state, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 14_000 + REMINDER_MODAL_AUTO_DISMISS_MS,
  });
  state = res.nextState;
  assert.equal(res.stage, "NORMAL");
  assert.equal(res.isBlockingBlurActive, false);

  // Separate test: fixing during TOP_BANNER_GRACE clears banner after >= 800ms
  const grace = acknowledgeReminderOkay(
    { ...createReminderStateMachine(), stage: "BLUR_MODAL", activeIssues: ["low_light"] },
    20_000,
    ["low_light"]
  );
  const g1 = evaluateReminderTick(grace.nextState, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 21_000,
  });
  assert.equal(g1.stage, "TOP_BANNER_GRACE");
  const g2 = evaluateReminderTick(g1.nextState, {
    activeIssues: [],
    frameReady: true,
    nowPerfMs: 21_000 + REMINDER_BANNER_CLEAR_MS,
  });
  assert.equal(g2.stage, "NORMAL");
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

  // Strict egress-safe polling intervals
  assert.ok(NOTIFICATION_POLLING_INTERVALS_MS.admin >= 45_000);
  assert.ok(NOTIFICATION_POLLING_INTERVALS_MS.teacher >= 45_000);
  assert.ok(NOTIFICATION_POLLING_INTERVALS_MS.student >= 90_000);
  assert.ok(NOTIFICATION_POLLING_INTERVALS_MS.visibilityThrottleAdminTeacher >= 30_000);
  assert.ok(NOTIFICATION_POLLING_INTERVALS_MS.visibilityThrottleStudent >= 60_000);

  // Preference normalization & opt-out suppression
  const teacherPrefs = normalizeNotificationPreferences(
    { violation_detected: false },
    "teacher"
  );
  assert.equal(isEventEnabledForUser("exam_started", "teacher", teacherPrefs), true);
  assert.equal(isEventEnabledForUser("violation_detected", "teacher", teacherPrefs), false);
  assert.equal(isEventEnabledForUser("exam_published", "teacher", teacherPrefs), false);

  // Single-row class broadcast reaches only students in matching class with checkbox enabled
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

  // Click navigation href resolution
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
