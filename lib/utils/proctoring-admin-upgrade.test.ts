import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  createFaceAbsenceTracker,
  evaluateFaceAbsenceTick,
  evaluateFaceFrameVisibility,
  FACE_OUT_OF_FRAME_RAPID_BURST_MS,
} from "../proctoring/face-absence-guard";
import {
  canUserEditExam,
  canUserViewViolationsAndSnapshots,
  resolveAdminEditTeacherAttribution,
} from "../exam-scheduling";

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

test("realistic framing bounds: student reading slightly down near edge stays IN FRAME", () => {
  // Chin extends slightly past bottom edge (maxY = 1.12), ~76% of face box visible, center inside [0,1]
  const readingDown = evaluateFaceFrameVisibility({
    minX: 0.3,
    minY: 0.62,
    maxX: 0.72,
    maxY: 1.12,
  });
  assert.equal(readingDown.isInFrame, true);
  assert.ok(readingDown.visibleAreaRatio >= 0.5);

  // Off-center right while clearly visible inside frame
  const slightlyOffCenter = evaluateFaceFrameVisibility({
    minX: 0.65,
    minY: 0.22,
    maxX: 1.04,
    maxY: 0.72,
  });
  assert.equal(slightlyOffCenter.isInFrame, true);

  // Genuinely exited frame (> 50% cut off & center outside frame)
  const exitedFrame = evaluateFaceFrameVisibility({
    minX: 0.85,
    minY: 0.2,
    maxX: 1.25,
    maxY: 0.7,
  });
  assert.equal(exitedFrame.isInFrame, false);
});

test("face absence guard: genuine departure triggers strictly under 500ms on 3 consecutive live frames", () => {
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
  assert.ok(t3.absentMs >= 260 && t3.absentMs < 500, `Expected <500ms trigger, got ${t3.absentMs}ms`);
});

test("face absence guard: covered/black lens and >50% clipped face trigger in <500ms", () => {
  let blackState = createFaceAbsenceTracker();
  for (let i = 0; i < 3; i += 1) {
    const res = evaluateFaceAbsenceTick(blackState, {
      faceCount: 1,
      meanFrameLuma: 4,
      frameReady: true,
      nowPerfMs: 8000 + i * 135,
    });
    blackState = res.nextState;
    if (i < 2) {
      assert.equal(res.shouldTrigger, false);
    } else {
      assert.equal(res.isFrameBlackOrCovered, true);
      assert.equal(res.shouldTrigger, true);
      assert.ok(res.absentMs < 500);
    }
  }

  let clippedState = createFaceAbsenceTracker();
  for (let i = 0; i < 3; i += 1) {
    const res = evaluateFaceAbsenceTick(clippedState, {
      faceCount: 1,
      meanFrameLuma: 110,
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
