import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  createFaceAbsenceTracker,
  evaluateFaceAbsenceTick,
  evaluateFaceFrameVisibility,
  evaluateFaceFraming,
  FACE_OUT_OF_FRAME_RAPID_BURST_MS,
  resolveViolationSnapshotDataUrl,
} from "../proctoring/face-absence-guard";
import { analyzeLiveProctoringLighting } from "./lighting-check";
import {
  canUserEditExam,
  canUserViewViolationsAndSnapshots,
  resolveAdminEditTeacherAttribution,
} from "../exam-scheduling";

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

test("face absence guard: single-frame flicker resets cleanly with zero false violations", () => {
  let state = createFaceAbsenceTracker();

  // 1-frame camera flicker / transient miss
  const tick1 = evaluateFaceAbsenceTick(state, {
    faceCount: 0,
    meanFrameLuma: 115,
    frameReady: true,
    nowPerfMs: 1000,
  });
  assert.equal(tick1.isAbsent, true);
  assert.equal(tick1.isRapidBurstActive, true);
  assert.equal(tick1.shouldTrigger, false);
  state = tick1.nextState;

  // Next frame recovers inside frame -> resets cleanly to 0
  const tick2 = evaluateFaceAbsenceTick(state, {
    faceCount: 1,
    meanFrameLuma: 118,
    faceBox: { minX: 0.25, minY: 0.2, maxX: 0.75, maxY: 0.85 },
    frameReady: true,
    nowPerfMs: 1000 + FACE_OUT_OF_FRAME_RAPID_BURST_MS,
  });
  assert.equal(tick2.isAbsent, false);
  assert.equal(tick2.framingState, "FULLY_IN_FRAME");
  assert.equal(tick2.shouldTrigger, false);
  assert.equal(tick2.nextState.absentTicks, 0);
  assert.equal(tick2.nextState.absentSincePerfMs, null);
});

test("face absence guard: skips unready/paused video frames without incrementing streak", () => {
  const initial = createFaceAbsenceTracker();
  const res = evaluateFaceAbsenceTick(initial, {
    faceCount: 0,
    meanFrameLuma: 0,
    frameReady: false,
    nowPerfMs: 2000,
  });
  assert.equal(res.skippedUnready, true);
  assert.equal(res.shouldTrigger, false);
  assert.equal(res.nextState.absentTicks, 0);
});

test("strict >=60% disappeared rule: slight/moderate chin or forehead edge clipping emits PARTIAL_EDGE_REMINDER with 0 strikes", () => {
  // Real production case: ~82% face visible on 480x640 portrait camera, chin barely clips bottom edge (~18% disappeared)
  const chinTouchUnclamped = evaluateFaceFraming(
    { minX: 0.26, minY: 0.63, maxX: 0.70, maxY: 1.08 },
    480,
    640
  );
  assert.equal(chinTouchUnclamped.state, "PARTIAL_EDGE_REMINDER");
  assert.ok(chinTouchUnclamped.disappearedRatio < 0.6);
  assert.ok(chinTouchUnclamped.clippedEdges.includes("bottom"));

  // Clamped portrait box where chin touches bottom edge (480x640, ~80% of expected height visible)
  const chinTouchClamped = evaluateFaceFraming(
    { minX: 0.26, minY: 0.68, maxX: 0.70, maxY: 1.0 },
    480,
    640
  );
  assert.equal(chinTouchClamped.state, "PARTIAL_EDGE_REMINDER");
  assert.ok(chinTouchClamped.disappearedRatio < 0.6);

  // Even 50% face clipped at bottom stays < 60% -> PARTIAL_EDGE_REMINDER (0 strikes!)
  const halfFaceClipped = evaluateFaceFraming(
    { minX: 0.25, minY: 0.78, maxX: 0.70, maxY: 1.22 },
    480,
    640
  );
  assert.equal(halfFaceClipped.state, "PARTIAL_EDGE_REMINDER");
  assert.ok(
    halfFaceClipped.disappearedRatio >= 0.45 &&
      halfFaceClipped.disappearedRatio < 0.6
  );

  // Sustained partial chin clipping over 5 consecutive ticks NEVER triggers a violation or strike
  let state = createFaceAbsenceTracker();
  for (let i = 0; i < 5; i += 1) {
    const res = evaluateFaceAbsenceTick(state, {
      faceCount: 1,
      meanFrameLuma: 110,
      isCameraCovered: false,
      faceBox: { minX: 0.26, minY: 0.63, maxX: 0.70, maxY: 1.08 },
      frameWidth: 480,
      frameHeight: 640,
      frameReady: true,
      nowPerfMs: 3000 + i * 135,
    });
    state = res.nextState;
    assert.equal(res.framingState, "PARTIAL_EDGE_REMINDER");
    assert.equal(res.isAbsent, false);
    assert.equal(res.shouldTrigger, false);
    assert.equal(res.absentTicks, 0);
  }

  // Compatibility wrapper agrees: <60% clipped is IN FRAME; >=60% disappeared is OUT OF FRAME
  const slightlyOffCenter = evaluateFaceFrameVisibility({
    minX: 0.65,
    minY: 0.22,
    maxX: 1.04,
    maxY: 0.72,
  });
  assert.equal(slightlyOffCenter.isInFrame, true);
  assert.equal(slightlyOffCenter.state, "PARTIAL_EDGE_REMINDER");

  // Exactly 60% disappeared -> strictly OUT_OF_FRAME_VIOLATION
  const sixtyPctGone = evaluateFaceFraming({
    minX: 0.25,
    minY: 0.82,
    maxX: 0.70,
    maxY: 1.27,
  });
  assert.equal(sixtyPctGone.state, "OUT_OF_FRAME_VIOLATION");
  assert.ok(sixtyPctGone.disappearedRatio >= 0.6);

  // Genuinely exited right edge (62.5% gone) -> OUT_OF_FRAME_VIOLATION
  const exitedFrame = evaluateFaceFrameVisibility({
    minX: 0.85,
    minY: 0.2,
    maxX: 1.25,
    maxY: 0.7,
  });
  assert.equal(exitedFrame.isInFrame, false);
  assert.equal(exitedFrame.state, "OUT_OF_FRAME_VIOLATION");
});

test("face absence guard: genuine departure (0 faces or >=60% disappeared) triggers strictly under 500ms on 3 consecutive live frames", () => {
  let state = createFaceAbsenceTracker();
  const start = 5000;

  const t1 = evaluateFaceAbsenceTick(state, {
    faceCount: 0,
    meanFrameLuma: 95,
    frameReady: true,
    nowPerfMs: start,
  });
  assert.equal(t1.shouldTrigger, false);
  assert.equal(t1.isRapidBurstActive, true);
  state = t1.nextState;

  const t2 = evaluateFaceAbsenceTick(state, {
    faceCount: 0,
    meanFrameLuma: 95,
    frameReady: true,
    nowPerfMs: start + FACE_OUT_OF_FRAME_RAPID_BURST_MS,
  });
  assert.equal(t2.shouldTrigger, false);
  assert.equal(t2.absentTicks, 2);
  state = t2.nextState;

  const t3 = evaluateFaceAbsenceTick(state, {
    faceCount: 0,
    meanFrameLuma: 95,
    frameReady: true,
    nowPerfMs: start + FACE_OUT_OF_FRAME_RAPID_BURST_MS * 2,
  });
  assert.equal(t3.shouldTrigger, true);
  assert.equal(t3.absentTicks, 3);
  assert.ok(t3.absentMs >= 180 && t3.absentMs <= 300, `Expected <=300ms trigger, got ${t3.absentMs}ms`);
});

test("live lighting check: distinguishes dim/backlit room (non-strike reminder) from flat pitch-black covered lens (strict <500ms violation)", () => {
  // 1. Flat pitch-black covered lens (mean luma ~4, stdDev ~1) -> covered_lens
  const coveredRgba = makeSyntheticRgba(32, 24, (x, y) => {
    const v = (x + y) % 2 === 0 ? 3 : 5;
    return [v, v, v];
  });
  const coveredRes = analyzeLiveProctoringLighting(coveredRgba, 32, 24);
  assert.equal(coveredRes.status, "covered_lens");
  assert.equal(coveredRes.isCoveredLens, true);
  assert.equal(coveredRes.reminderMessage, null);

  // Covered lens MUST trigger Face Out of Frame strictly in <500ms
  let coveredState = createFaceAbsenceTracker();
  for (let i = 0; i < 3; i += 1) {
    const res = evaluateFaceAbsenceTick(coveredState, {
      faceCount: 1,
      meanFrameLuma: coveredRes.meanLuminance,
      isCameraCovered: coveredRes.isCoveredLens,
      frameReady: true,
      nowPerfMs: 8000 + i * 135,
    });
    coveredState = res.nextState;
    if (i < 2) {
      assert.equal(res.shouldTrigger, false);
    } else {
      assert.equal(res.isFrameBlackOrCovered, true);
      assert.equal(res.shouldTrigger, true);
      assert.ok(res.absentMs < 500);
    }
  }

  // 2. Dim room (mean luma ~34, real scene variation) -> poor_lighting (NOT covered_lens)
  const dimRgba = makeSyntheticRgba(32, 24, (x, y) => {
    const v = x >= 8 && x <= 24 && y >= 5 && y <= 19 ? 42 : 26;
    return [v, v, v];
  });
  const dimRes = analyzeLiveProctoringLighting(dimRgba, 32, 24);
  assert.equal(dimRes.status, "poor_lighting");
  assert.equal(dimRes.isCoveredLens, false);
  assert.equal(dimRes.isDimRoom, true);
  assert.equal(dimRes.needsBoostedSensitivity, true);
  assert.ok(dimRes.reminderMessage?.includes("Please keep your face in the light"));

  // 3. Strong overhead ceiling-bulb backlight (bright outer/top ~220, dark center face ~70) -> poor_lighting
  const backlitRgba = makeSyntheticRgba(32, 24, (x, y) => {
    const isCenterFace = x >= 8 && x <= 24 && y >= 6 && y <= 20;
    const v = isCenterFace ? 72 : 218;
    return [v, v, v];
  });
  const backlitRes = analyzeLiveProctoringLighting(backlitRgba, 32, 24);
  assert.equal(backlitRes.status, "poor_lighting");
  assert.equal(backlitRes.isCoveredLens, false);
  assert.equal(backlitRes.isBacklit, true);
  assert.equal(backlitRes.needsBoostedSensitivity, true);
  assert.ok(backlitRes.reminderMessage?.includes("Please keep your face in the light"));

  // Dim/backlit room while face IS visible NEVER triggers a violation
  let backlitState = createFaceAbsenceTracker();
  for (let i = 0; i < 4; i += 1) {
    const res = evaluateFaceAbsenceTick(backlitState, {
      faceCount: 1,
      meanFrameLuma: backlitRes.meanLuminance,
      isCameraCovered: backlitRes.isCoveredLens,
      faceBox: { minX: 0.28, minY: 0.22, maxX: 0.72, maxY: 0.78 },
      frameWidth: 480,
      frameHeight: 640,
      frameReady: true,
      nowPerfMs: 9500 + i * 135,
    });
    backlitState = res.nextState;
    assert.equal(res.isAbsent, false);
    assert.equal(res.shouldTrigger, false);
  }

  // 4. >=60% clipped face still triggers strictly in <500ms
  let clippedState = createFaceAbsenceTracker();
  for (let i = 0; i < 3; i += 1) {
    const res = evaluateFaceAbsenceTick(clippedState, {
      faceCount: 1,
      meanFrameLuma: 110,
      isCameraCovered: false,
      faceBox: { minX: 0.88, minY: 0.2, maxX: 1.28, maxY: 0.7 },
      frameReady: true,
      nowPerfMs: 12000 + i * 135,
    });
    clippedState = res.nextState;
    if (i < 2) {
      assert.equal(res.shouldTrigger, false);
    } else {
      assert.equal(res.isClippedOutOfFrame, true);
      assert.equal(res.shouldTrigger, true);
      assert.ok(res.absentMs < 500);
    }
  }
});

test("instant frozen-frame snapshot binding: preserves exact offending frame and prevents late async overwrite", () => {
  let lateCaptureCalled = false;
  const offendingFrame = "data:image/jpeg;base64,OFFENDING_MOMENT_FRAME";
  const resolved = resolveViolationSnapshotDataUrl(offendingFrame, () => {
    lateCaptureCalled = true;
    return "data:image/jpeg;base64,LATE_RECOVERY_FRAME";
  });
  assert.equal(resolved, offendingFrame);
  assert.equal(lateCaptureCalled, false);

  // When no pre-frozen frame was supplied, captures synchronously right away
  let syncCaptureCalled = false;
  const fallback = resolveViolationSnapshotDataUrl(null, () => {
    syncCaptureCalled = true;
    return "data:image/jpeg;base64,SYNC_INSTANT_FRAME";
  });
  assert.equal(fallback, "data:image/jpeg;base64,SYNC_INSTANT_FRAME");
  assert.equal(syncCaptureCalled, true);

  // Static production lock: use-proctoring.ts must never re-capture snapshots asynchronously inside setTimeout
  const hookSrc = readFileSync(
    path.join(process.cwd(), "hooks/use-proctoring.ts"),
    "utf8"
  );
  assert.equal(
    hookSrc.includes("captureSnapshotAsync"),
    false,
    "use-proctoring.ts must use synchronous frozen-frame snapshots, never async late re-capture"
  );
  assert.ok(
    hookSrc.includes("resolveViolationSnapshotDataUrl("),
    "commitCategoryStrike/logBrowserEvent must bind frozen snapshots synchronously"
  );
});

test("RBAC: Admin can edit any teacher exam & view all violations; teachers isolated; students blocked", () => {
  const admin = { uid: "admin_1", role: "admin" as const };
  const teacherA = { uid: "teacher_a", role: "teacher" as const, authorizedClassIds: ["cls_1"] };
  const teacherB = { uid: "teacher_b", role: "teacher" as const, authorizedClassIds: ["cls_2"] };
  const student = { uid: "student_1", role: "student" as const };

  const examByA = { ownerTeacherId: "teacher_a", createdBy: "teacher_a" };
  const legacyExamByB = { createdBy: "teacher_b" };

  // Exam editing
  assert.equal(canUserEditExam(admin, examByA), true);
  assert.equal(canUserEditExam(admin, legacyExamByB), true);
  assert.equal(canUserEditExam(teacherA, examByA), true);
  assert.equal(canUserEditExam(teacherA, legacyExamByB), false);
  assert.equal(canUserEditExam(student, examByA), false);

  // Violation & snapshot visibility
  assert.equal(canUserViewViolationsAndSnapshots(admin, { exam: examByA }), true);
  assert.equal(canUserViewViolationsAndSnapshots(admin, { exam: legacyExamByB }), true);
  assert.equal(canUserViewViolationsAndSnapshots(teacherA, { exam: examByA }), true);
  assert.equal(canUserViewViolationsAndSnapshots(teacherA, { exam: legacyExamByB }), false);
  assert.equal(canUserViewViolationsAndSnapshots(teacherB, { exam: legacyExamByB }), true);
  assert.equal(canUserViewViolationsAndSnapshots(student, { exam: examByA }), false);
});

test("Admin exam edit preserves original teacher attribution by default and supports optional reassignment", () => {
  const preserved = resolveAdminEditTeacherAttribution({
    isExistingExam: true,
    existingCreatedBy: "teacher_orig",
    existingOwnerTeacherId: "teacher_orig",
    existingOwnerTeacherName: "Ms. Fatima",
    existingPublishedOnBehalf: false,
    requestedOwnerTeacherId: "teacher_orig",
    requestedOwnerTeacherName: "Ms. Fatima",
    adminUid: "admin_1",
  });
  assert.equal(preserved.createdBy, "teacher_orig");
  assert.equal(preserved.ownerTeacherId, "teacher_orig");
  assert.equal(preserved.ownerTeacherName, "Ms. Fatima");
  assert.equal(preserved.publishedOnBehalfOfTeacher, false);
  assert.equal(preserved.reassigned, false);

  const reassigned = resolveAdminEditTeacherAttribution({
    isExistingExam: true,
    existingCreatedBy: "teacher_orig",
    existingOwnerTeacherId: "teacher_orig",
    existingOwnerTeacherName: "Ms. Fatima",
    existingPublishedOnBehalf: false,
    requestedOwnerTeacherId: "teacher_new",
    requestedOwnerTeacherName: "Mr. Bilal",
    adminUid: "admin_1",
  });
  assert.equal(reassigned.createdBy, "teacher_new");
  assert.equal(reassigned.ownerTeacherId, "teacher_new");
  assert.equal(reassigned.ownerTeacherName, "Mr. Bilal");
  assert.equal(reassigned.reassigned, true);
});

test("egress & security lock: Admin violations list never returns raw snapshot_url Base64 blobs", () => {
  const root = process.cwd();
  const routeSrc = readFileSync(
    path.join(root, "app/api/admin/violations/route.ts"),
    "utf8"
  );
  assert.ok(routeSrc.includes('allowedRoles: ["admin"]'));
  assert.equal(routeSrc.includes("select=*"), false);
  const colsMatch = routeSrc.match(/const ADMIN_VIOLATION_META_COLUMNS =\s*"([^"]+)"/);
  assert.ok(colsMatch, "ADMIN_VIOLATION_META_COLUMNS constant must exist");
  assert.equal(
    colsMatch[1].includes("snapshot_url"),
    false,
    "Violation list metadata columns must never include snapshot_url"
  );

  const mediaSrc = readFileSync(
    path.join(root, "app/api/media/violation/[violationId]/route.ts"),
    "utf8"
  );
  assert.ok(mediaSrc.includes('"admin"'));
  assert.ok(mediaSrc.includes("caches"));
});
