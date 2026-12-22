import assert from "node:assert/strict";
import {
  INSTITUTION_TIMEZONE_SHORT,
  evaluateExamScheduleWindow,
  formatPktDateTime,
  fromPktDatetimeInputValue,
  getExamAvailabilityBadge,
  isExamOwnedByTeacher,
  isStudentAssignedToExam,
  resolveExamOwnerTeacherId,
  resolveExamOwnerTeacherName,
  toPktDatetimeInputValue,
  validateExamScheduleRange,
} from "../lib/exam-availability";

function run() {
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  check("Strict teacher exam isolation & Admin-on-behalf attribution", () => {
    const teacherAOwnExam = {
      ownerTeacherId: "teacher-a",
      ownerTeacherName: "Prof. Sara Ahmed",
      createdBy: "teacher-a",
      createdByName: "Prof. Sara Ahmed",
      publishedOnBehalfOfTeacher: false,
    };
    const delegatedForTeacherA = {
      ownerTeacherId: "teacher-a",
      ownerTeacherName: "Prof. Sara Ahmed",
      createdBy: "admin-1",
      createdByName: "Principal Admin",
      publishedByAdminId: "admin-1",
      publishedOnBehalfOfTeacher: true,
    };
    const legacyTeacherBExam = {
      ownerTeacherId: null,
      ownerTeacherName: null,
      createdBy: "teacher-b",
      createdByName: "Mr. Bilal Tariq",
    };

    // Teacher A sees both own and Admin-delegated exams
    assert.equal(isExamOwnedByTeacher(teacherAOwnExam, "teacher-a"), true);
    assert.equal(isExamOwnedByTeacher(delegatedForTeacherA, "teacher-a"), true);

    // Teacher B cannot see Teacher A's own or Admin-delegated exams
    assert.equal(isExamOwnedByTeacher(teacherAOwnExam, "teacher-b"), false);
    assert.equal(isExamOwnedByTeacher(delegatedForTeacherA, "teacher-b"), false);

    // Admin actor ID is not falsely treated as teacher owner of delegated exam
    assert.equal(isExamOwnedByTeacher(delegatedForTeacherA, "admin-1"), false);
    assert.equal(resolveExamOwnerTeacherId(delegatedForTeacherA), "teacher-a");

    // Students see Teacher A's name, never Admin's name
    assert.equal(
      resolveExamOwnerTeacherName(delegatedForTeacherA),
      "Prof. Sara Ahmed"
    );

    // Legacy fallback works for createdBy when ownerTeacherId is null
    assert.equal(isExamOwnedByTeacher(legacyTeacherBExam, "teacher-b"), true);
    assert.equal(isExamOwnedByTeacher(legacyTeacherBExam, "teacher-a"), false);
    assert.equal(
      resolveExamOwnerTeacherName(legacyTeacherBExam),
      "Mr. Bilal Tariq"
    );
  });

  check("Asia/Karachi (PKT) conversions & display formatting round-trip deterministically", () => {
    const utcIso = fromPktDatetimeInputValue("2026-09-01T14:30");
    assert.equal(utcIso, "2026-09-01T09:30:00.000Z");

    const pktLocal = toPktDatetimeInputValue(utcIso);
    assert.equal(pktLocal, "2026-09-01T14:30");

    const midnightPkt = fromPktDatetimeInputValue("2026-09-02T00:15");
    assert.equal(midnightPkt, "2026-09-01T19:15:00.000Z");
    assert.equal(toPktDatetimeInputValue(midnightPkt), "2026-09-02T00:15");

    const formatted = formatPktDateTime(utcIso);
    assert.ok(formatted.includes(INSTITUTION_TIMEZONE_SHORT));
    assert.ok(formatted.includes("2026"));
    assert.equal(formatPktDateTime(null), "—");
  });

  check("Schedule window boundaries & range validation enforce Scheduled, Available, and Expired states", () => {
    const startIso = "2026-10-10T04:00:00.000Z"; // 09:00 AM PKT
    const endIso = "2026-10-10T06:00:00.000Z"; // 11:00 AM PKT
    const startMs = Date.parse(startIso);
    const endMs = Date.parse(endIso);

    const exam = {
      status: "published",
      scheduledAt: startIso,
      scheduledEndAt: endIso,
    };

    const beforeStart = evaluateExamScheduleWindow(exam, startMs - 1);
    assert.equal(beforeStart.windowState, "scheduled");
    assert.equal(beforeStart.isOpen, false);
    assert.equal(beforeStart.isScheduledFuture, true);
    assert.equal(
      getExamAvailabilityBadge(exam, startMs - 1).label,
      "Scheduled"
    );

    const atStart = evaluateExamScheduleWindow(exam, startMs);
    assert.equal(atStart.windowState, "available");
    assert.equal(atStart.isOpen, true);
    assert.equal(getExamAvailabilityBadge(exam, startMs).label, "Available");

    const justBeforeEnd = evaluateExamScheduleWindow(exam, endMs - 1);
    assert.equal(justBeforeEnd.windowState, "available");
    assert.equal(justBeforeEnd.isOpen, true);

    const atEnd = evaluateExamScheduleWindow(exam, endMs);
    assert.equal(atEnd.windowState, "expired");
    assert.equal(atEnd.isOpen, false);
    assert.equal(atEnd.isExpired, true);
    assert.equal(getExamAvailabilityBadge(exam, endMs).label, "Expired");

    const draftExam = evaluateExamScheduleWindow(
      { status: "draft", scheduledAt: startIso, scheduledEndAt: endIso },
      startMs + 60_000
    );
    assert.equal(draftExam.windowState, "draft");
    assert.equal(draftExam.isOpen, false);

    assert.equal(
      validateExamScheduleRange({ scheduledAt: startIso, scheduledEndAt: endIso }).valid,
      true
    );
    assert.equal(
      validateExamScheduleRange({ scheduledAt: endIso, scheduledEndAt: startIso }).valid,
      false
    );
    assert.equal(
      validateExamScheduleRange({ scheduledAt: startIso, scheduledEndAt: startIso }).valid,
      false
    );
    assert.equal(
      validateExamScheduleRange({ scheduledAt: "bad-date", scheduledEndAt: endIso }).valid,
      false
    );
  });

  check("Student exam eligibility matches assigned classes or direct student UIDs", () => {
    const classExam = {
      assignedClassIds: ["cls-10a"],
      assignedStudentIds: ["stu-override"],
    };

    assert.equal(
      isStudentAssignedToExam(classExam, { uid: "stu-1", classId: "cls-10a" }),
      true
    );
    assert.equal(
      isStudentAssignedToExam(classExam, { uid: "stu-override", classId: "cls-9b" }),
      true
    );
    assert.equal(
      isStudentAssignedToExam(classExam, { uid: "stu-2", classId: "cls-9b" }),
      false
    );
    assert.equal(
      isStudentAssignedToExam({ assignedClassIds: [], assignedStudentIds: [] }, { uid: "stu-any", classId: null }),
      true
    );
  });

  console.log(`\nALL ${passed} PHASE 3 CHECKS PASSED`);
}

run();
