import assert from "node:assert/strict";
import { computeStudentAnalytics, getExamAvailabilityView } from "../lib/academic-analytics";
import {
  evaluateExamScheduleWindow,
  formatRemainingCountdown,
  getAuthorizedClassIdsForUser,
  isExamOwnedByTeacher,
  validateExamScheduleRange,
} from "../lib/exam-scheduling";
import {
  formatCalendarDate,
  normalizePhoneToE164,
  normalizeSubjectList,
  validateDateOfBirth,
} from "../lib/validation";
import type { PortalAttempt, PortalExam, SchoolClass } from "../types/teacher-portal";

function makeBaseExam(overrides: Partial<PortalExam> = {}): PortalExam {
  return {
    id: "ex_1",
    title: "Midterm Assessment",
    description: "",
    subject: "Mathematics",
    syllabus: "",
    assignedClassIds: ["cls_1"],
    assignedStudentIds: [],
    totalMarks: 100,
    mcqCount: 10,
    writtenCount: 0,
    needsReviewCount: 0,
    shuffleQuestions: false,
    shuffleOptions: false,
    securitySettings: {
      enableVoiceDetection: true,
      enableInFrameFace: true,
      enableFaceTurn: true,
      enableMultiplePeople: true,
      enableUnauthorizedAccess: true,
    },
    reminderSettings: {
      enableReminders: true,
      lightingReminder: true,
      headTurnReminder: true,
      frameCenterReminder: true,
    },
    resultReleasePolicy: "auto_when_complete",
    createdBy: "teacher_1",
    ownerTeacherId: "teacher_1",
    durationMinutes: 60,
    passingScorePercent: 50,
    maxStrikes: 3,
    gracePeriodSec: 12,
    status: "published",
    questions: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeFinalizedAttempt(
  examId: string,
  percentage: number,
  overrides: Partial<PortalAttempt> = {}
): PortalAttempt {
  return {
    id: `att_${examId}_${percentage}`,
    examId,
    studentId: "stu_1",
    studentName: "Amina Tariq",
    studentEmail: "amina@school.edu",
    status: "submitted",
    answers: {},
    answersByOptionId: {},
    writtenAnswers: {},
    writtenGrades: {},
    score: percentage,
    mcqScore: percentage,
    mcqMaxMarks: 100,
    mcqPercentage: percentage,
    writtenMarksAwarded: 0,
    writtenMaxMarks: 0,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalScore: percentage,
    finalPercentage: percentage,
    finalPassed: percentage >= 50,
    correctCount: Math.round(percentage / 10),
    totalQuestions: 10,
    passed: percentage >= 50,
    strikeCount: 0,
    identityStrikes: 0,
    violationLog: [],
    startedAt: "2026-02-01T09:00:00.000Z",
    submittedAt: "2026-02-01T09:45:00.000Z",
    finalizedAt: "2026-02-01T10:00:00.000Z",
    securityEvents: [],
    ...overrides,
  };
}

function run() {
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  check("normalizePhoneToE164 handles PK, US, GB, 00-prefix, and rejects malformed numbers", () => {
    const pk = normalizePhoneToE164("03001234567", "PK");
    assert.equal(pk.valid, true);
    assert.equal(pk.e164, "+923001234567");

    const us = normalizePhoneToE164("+1 415 555 0100");
    assert.equal(us.valid, true);
    assert.equal(us.e164, "+14155550100");

    const gbIntl = normalizePhoneToE164("00447911123456");
    assert.equal(gbIntl.valid, true);
    assert.equal(gbIntl.e164, "+447911123456");

    assert.equal(normalizePhoneToE164("12345", "PK").valid, false);
    assert.equal(normalizePhoneToE164("").valid, false);
  });

  check("validateDateOfBirth enforces real calendar bounds and formats without TZ drift", () => {
    const refNow = new Date("2026-06-15T12:00:00.000Z");
    assert.equal(validateDateOfBirth("2008-02-29", refNow).valid, true);
    assert.equal(validateDateOfBirth("2009-02-30", refNow).valid, false);
    assert.equal(validateDateOfBirth("2027-01-01", refNow).valid, false);
    assert.equal(validateDateOfBirth("2024-01-01", refNow).valid, false);
    assert.equal(validateDateOfBirth("1900-01-01", refNow).valid, false);
    assert.equal(formatCalendarDate("2008-02-29"), "29 Feb 2008");
  });

  check("normalizeSubjectList deduplicates case-insensitively and normalizes spacing", () => {
    assert.deepEqual(
      normalizeSubjectList(["  Mathematics ", "physics", "MATHEMATICS", "   Computer   Science  ", ""]),
      ["Mathematics", "physics", "Computer Science"]
    );
  });

  check("evaluateExamScheduleWindow and validateExamScheduleRange enforce future, open, and expired windows", () => {
    const startIso = "2026-05-10T09:00:00.000Z";
    const endIso = "2026-05-10T12:00:00.000Z";

    assert.equal(validateExamScheduleRange({ scheduledAt: startIso, scheduledEndAt: endIso }).valid, true);
    assert.equal(validateExamScheduleRange({ scheduledAt: endIso, scheduledEndAt: startIso }).valid, false);
    assert.equal(validateExamScheduleRange({ scheduledAt: startIso, scheduledEndAt: startIso }).valid, false);

    const beforeStart = evaluateExamScheduleWindow(
      { status: "scheduled", scheduledAt: startIso, scheduledEndAt: endIso },
      Date.parse("2026-05-10T08:30:00.000Z")
    );
    assert.equal(beforeStart.windowState, "scheduled");
    assert.equal(beforeStart.isOpen, false);

    const duringWindow = evaluateExamScheduleWindow(
      { status: "scheduled", scheduledAt: startIso, scheduledEndAt: endIso },
      Date.parse("2026-05-10T10:00:00.000Z")
    );
    assert.equal(duringWindow.windowState, "available");
    assert.equal(duringWindow.isOpen, true);

    const afterExpiry = evaluateExamScheduleWindow(
      { status: "published", scheduledAt: startIso, scheduledEndAt: endIso },
      Date.parse("2026-05-10T12:00:00.000Z")
    );
    assert.equal(afterExpiry.windowState, "expired");
    assert.equal(afterExpiry.isExpired, true);
    assert.equal(afterExpiry.isOpen, false);

    const draftWin = evaluateExamScheduleWindow({ status: "draft", scheduledAt: startIso, scheduledEndAt: endIso });
    assert.equal(draftWin.windowState, "draft");
    assert.equal(formatRemainingCountdown(0), "Expired");
    assert.equal(formatRemainingCountdown(90_000), "1m 30s left");
  });

  check("getExamAvailabilityView unlocks past-start scheduled exam and locks expired exams", () => {
    const startIso = "2026-05-10T09:00:00.000Z";
    const endIso = "2026-05-10T11:00:00.000Z";
    const schedExam = makeBaseExam({
      status: "scheduled",
      scheduledAt: startIso,
      scheduledEndAt: endIso,
    });

    const openView = getExamAvailabilityView(
      schedExam,
      [],
      Date.parse("2026-05-10T09:30:00.000Z")
    );
    assert.equal(openView.state, "available");
    assert.equal(openView.eligibility.canStart, true);

    const expiredView = getExamAvailabilityView(
      schedExam,
      [],
      Date.parse("2026-05-10T11:05:00.000Z")
    );
    assert.equal(expiredView.state, "completed");
    assert.equal(expiredView.label, "Expired");
    assert.equal(expiredView.eligibility.canStart, false);
  });

  check("isExamOwnedByTeacher & getAuthorizedClassIdsForUser isolate faculty access cleanly", () => {
    assert.equal(
      isExamOwnedByTeacher({ createdBy: "teacher_1", ownerTeacherId: "teacher_1" }, "teacher_1"),
      true
    );
    assert.equal(
      isExamOwnedByTeacher(
        { createdBy: "admin_1", ownerTeacherId: "teacher_2" },
        "teacher_2"
      ),
      true
    );
    assert.equal(
      isExamOwnedByTeacher(
        { createdBy: "admin_1", ownerTeacherId: "teacher_2" },
        "teacher_1"
      ),
      false
    );

    const classes: SchoolClass[] = [
      { id: "c1", name: "Grade 10A", studentIds: [], teacherId: "t1", teacherIds: ["t1"], createdAt: "2026-01-01" },
      { id: "c2", name: "Grade 10B", studentIds: [], teacherIds: ["t2"], createdAt: "2026-01-01" },
      { id: "c3", name: "Grade 11A", studentIds: [], createdAt: "2026-01-01" },
    ];
    const t1Allowed = getAuthorizedClassIdsForUser(
      { uid: "t1", role: "teacher", authorizedClassIds: ["c3"] },
      classes
    );
    assert.deepEqual(Array.from(t1Allowed).sort(), ["c1", "c3"]);

    const adminAllowed = getAuthorizedClassIdsForUser(
      { uid: "admin_1", role: "admin" },
      classes
    );
    assert.deepEqual(Array.from(adminAllowed).sort(), ["c1", "c2", "c3"]);
  });

  check("computeStudentAnalytics builds accurate subject ring averages excluding pending results", () => {
    const exams: PortalExam[] = [
      makeBaseExam({ id: "ex_m1", subject: "Mathematics" }),
      makeBaseExam({ id: "ex_m2", subject: "Mathematics" }),
      makeBaseExam({ id: "ex_p1", subject: "Physics" }),
      makeBaseExam({ id: "ex_p2", subject: "Physics", writtenCount: 2 }),
    ];
    const attempts: PortalAttempt[] = [
      makeFinalizedAttempt("ex_m1", 80),
      makeFinalizedAttempt("ex_m2", 90),
      makeFinalizedAttempt("ex_p1", 70),
      {
        ...makeFinalizedAttempt("ex_p2", 0),
        gradingStatus: "awaiting_manual_grading",
        resultReleaseStatus: "pending",
        finalScore: null,
        finalPercentage: null,
        finalPassed: null,
      },
    ];

    const result = computeStudentAnalytics({ assignedExams: exams, attempts });
    assert.equal(result.finalizedCount, 3);
    assert.equal(result.awaitingReviewCount, 1);
    assert.equal(result.averageFinalizedPercent, 80);

    const math = result.subjectBars.find((s) => s.subject === "Mathematics");
    const phys = result.subjectBars.find((s) => s.subject === "Physics");
    assert.equal(math?.averagePercent, 85);
    assert.equal(math?.finalizedCount, 2);
    assert.equal(phys?.averagePercent, 70);
    assert.equal(phys?.pendingCount, 1);
  });

  console.log(`\nALL ${passed} HES UPGRADE VERIFICATION TESTS PASSED.`);
}

run();
