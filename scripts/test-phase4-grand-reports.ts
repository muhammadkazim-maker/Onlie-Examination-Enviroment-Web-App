import assert from "node:assert/strict";
import {
  computeCohortAnalytics,
  computeStudentAnalytics,
  selectLatestFinalizedAttemptsPerStudentExam,
  summarizeStudentForRoster,
} from "../lib/academic-analytics";
import { normalizeQuestionToPortal } from "../lib/exam-grading";
import { escapeCsvCell, serializeCsvDocument } from "../lib/report-export";
import type {
  PortalAttempt,
  PortalExam,
  PortalQuestion,
} from "../types/teacher-portal";

function makeMcq(id: string, marks: number, correctIdx = 0): PortalQuestion {
  return normalizeQuestionToPortal(
    {
      id,
      type: "mcq",
      marks,
      text: `Question ${id}`,
      options: ["A", "B", "C", "D"],
      correctOptionIndex: correctIdx,
      reviewStatus: "verified",
    },
    0
  );
}

function makeWritten(id: string, marks: number): PortalQuestion {
  return normalizeQuestionToPortal(
    {
      id,
      type: "written",
      marks,
      text: `Written ${id}`,
      options: [],
      correctOptionIndex: -1,
      reviewStatus: "verified",
    },
    0
  );
}

function makeExam(overrides: Partial<PortalExam> & { id: string }): PortalExam {
  const questions = overrides.questions ?? [makeMcq("q1", 5, 0), makeMcq("q2", 5, 1)];
  const mcqMax = questions.filter((q) => q.type !== "written").reduce((s, q) => s + q.marks, 0);
  const writtenMax = questions.filter((q) => q.type === "written").reduce((s, q) => s + q.marks, 0);
  return {
    title: `Exam ${overrides.id}`,
    subject: "Mathematics",
    syllabus: "",
    durationMinutes: 45,
    passingScorePercent: 50,
    totalMarks: mcqMax + writtenMax,
    mcqCount: questions.filter((q) => q.type !== "written").length,
    writtenCount: questions.filter((q) => q.type === "written").length,
    needsReviewCount: 0,
    maxStrikes: 3,
    gracePeriodSec: 10,
    status: "published",
    resultReleasePolicy: "mcq_immediate_final_manual",
    shuffleQuestions: false,
    shuffleOptions: false,
    assignedClassIds: ["cls-10a"],
    assignedStudentIds: [],
    questions,
    createdAt: "2026-09-01T08:00:00.000Z",
    publishedAt: "2026-09-01T09:00:00.000Z",
    createdBy: "t-1",
    createdByName: "Ms. Tariq",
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
    ...overrides,
  };
}

function makeAttempt(
  overrides: Partial<PortalAttempt> & { id: string; examId: string; studentId: string }
): PortalAttempt {
  return {
    examTitle: `Exam ${overrides.examId}`,
    studentName: "Student One",
    studentEmail: "s1@school.edu",
    status: "submitted",
    score: 0,
    correctCount: 0,
    totalQuestions: 2,
    passed: false,
    startedAt: "2026-09-10T09:00:00.000Z",
    submittedAt: "2026-09-10T09:40:00.000Z",
    answers: {},
    answersByOptionId: {},
    writtenAnswers: {},
    writtenGrades: {},
    mcqScore: 0,
    mcqMaxMarks: 10,
    mcqPercentage: 0,
    writtenMarksAwarded: 0,
    writtenMaxMarks: 0,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalScore: 0,
    finalPercentage: 0,
    finalPassed: false,
    strikes: 0,
    strikeCount: 0,
    violationLog: [],
    securityEvents: [],
    ...overrides,
  };
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("Retakes strictly select LATEST finalized attempt per exam even when Attempt #2 scores lower than Attempt #1", () => {
  const exam = makeExam({ id: "ex-retake", subject: "Physics", allowRetakes: true, maxAttempts: 3 });
  const att1 = makeAttempt({
    id: "att-1",
    examId: "ex-retake",
    studentId: "stu-1",
    attemptNumber: 1,
    finalScore: 9,
    finalPercentage: 90,
    finalPassed: true,
    submittedAt: "2026-09-01T10:00:00.000Z",
    finalizedAt: "2026-09-01T11:00:00.000Z",
  });
  const att2 = makeAttempt({
    id: "att-2",
    examId: "ex-retake",
    studentId: "stu-1",
    attemptNumber: 2,
    finalScore: 6,
    finalPercentage: 60,
    finalPassed: true,
    submittedAt: "2026-09-05T10:00:00.000Z",
    finalizedAt: "2026-09-05T11:00:00.000Z",
  });

  const analytics = computeStudentAnalytics({
    assignedExams: [exam],
    attempts: [att1, att2],
  });

  assert.equal(analytics.finalizedCount, 1);
  assert.equal(analytics.averageFinalizedPercent, 60);
  assert.equal(analytics.overallRing.percentage, 60);
  assert.equal(analytics.trendPoints.length, 1);
  assert.equal(analytics.trendPoints[0].attemptId, "att-2");

  const ring = analytics.subjectRings.find((r) => r.subject === "Physics");
  assert.ok(ring, "Physics ring should exist dynamically");
  assert.equal(ring.averagePercent, 60);
  assert.equal(ring.finalizedCount, 1);

  const roster = summarizeStudentForRoster("stu-1", [att1, att2]);
  assert.equal(roster.attemptCount, 2);
  assert.equal(roster.finalizedExamCount, 1);
  assert.equal(roster.averageFinalPercent, 60);
});

test("Subject rings normalize percentages across mixed total marks (e.g., 16/20 and 90/100 => 85%)", () => {
  const exSmall = makeExam({
    id: "ex-20",
    subject: "Computer Science",
    questions: [makeMcq("c1", 20, 0)],
  });
  const exLarge = makeExam({
    id: "ex-100",
    subject: "Computer Science",
    questions: [makeMcq("c2", 100, 0)],
  });

  const attSmall = makeAttempt({
    id: "a-20",
    examId: "ex-20",
    studentId: "stu-1",
    mcqMaxMarks: 20,
    finalScore: 16,
    finalPercentage: 80,
    finalPassed: true,
    submittedAt: "2026-09-01T10:00:00.000Z",
  });
  const attLarge = makeAttempt({
    id: "a-100",
    examId: "ex-100",
    studentId: "stu-1",
    mcqMaxMarks: 100,
    finalScore: 90,
    finalPercentage: 90,
    finalPassed: true,
    submittedAt: "2026-09-04T10:00:00.000Z",
  });

  const analytics = computeStudentAnalytics({
    assignedExams: [exSmall, exLarge],
    attempts: [attSmall, attLarge],
  });

  const csRing = analytics.subjectRings.find((r) => r.subject === "Computer Science");
  assert.ok(csRing);
  assert.equal(csRing.averagePercent, 85);
  assert.equal(csRing.finalizedCount, 2);
  assert.equal(csRing.obtainedTotal, 106);
  assert.equal(csRing.maxTotal, 120);
  assert.match(csRing.formulaText, /80% \+ 90%/);
});

test("Pending-only subject produces ring with null averagePercent and excludes unfinalized written from overall avg", () => {
  const bioFinal = makeExam({ id: "ex-bio", subject: "Biology" });
  const engPending = makeExam({
    id: "ex-eng",
    subject: "English Literature",
    questions: [makeMcq("em", 10, 0), makeWritten("ew", 40)],
  });

  const attBio = makeAttempt({
    id: "a-bio",
    examId: "ex-bio",
    studentId: "stu-1",
    finalScore: 8,
    finalPercentage: 80,
    finalPassed: true,
  });
  const attEng = makeAttempt({
    id: "a-eng",
    examId: "ex-eng",
    studentId: "stu-1",
    mcqScore: 10,
    mcqMaxMarks: 10,
    mcqPercentage: 100,
    writtenMaxMarks: 40,
    gradingStatus: "awaiting_manual_grading",
    resultReleaseStatus: "pending",
    finalScore: null,
    finalPercentage: null,
    finalPassed: null,
  });

  const analytics = computeStudentAnalytics({
    assignedExams: [bioFinal, engPending],
    attempts: [attBio, attEng],
  });

  assert.equal(analytics.averageFinalizedPercent, 80);
  const engRing = analytics.subjectRings.find((r) => r.subject === "English Literature");
  assert.ok(engRing, "Pending-only subject should appear dynamically in subjectRings");
  assert.equal(engRing.averagePercent, null);
  assert.equal(engRing.finalizedCount, 0);
  assert.equal(engRing.pendingCount, 1);
  assert.match(engRing.formulaText, /awaiting grading/i);
});

test("Cohort analytics deduplicate multiple finalized retakes per (student, exam) to latest attempt", () => {
  const ex = makeExam({ id: "ex-c", subject: "Mathematics" });
  const s1a1 = makeAttempt({
    id: "s1-1",
    examId: "ex-c",
    studentId: "s1",
    attemptNumber: 1,
    finalPercentage: 40,
    finalScore: 4,
    submittedAt: "2026-09-01T10:00:00.000Z",
  });
  const s1a2 = makeAttempt({
    id: "s1-2",
    examId: "ex-c",
    studentId: "s1",
    attemptNumber: 2,
    finalPercentage: 80,
    finalScore: 8,
    submittedAt: "2026-09-05T10:00:00.000Z",
  });
  const s2a1 = makeAttempt({
    id: "s2-1",
    examId: "ex-c",
    studentId: "s2",
    attemptNumber: 1,
    finalPercentage: 60,
    finalScore: 6,
    submittedAt: "2026-09-02T10:00:00.000Z",
  });

  const selected = selectLatestFinalizedAttemptsPerStudentExam([s1a1, s1a2, s2a1]);
  assert.equal(selected.length, 2);

  const cohort = computeCohortAnalytics({
    studentsCount: 2,
    exams: [ex],
    attempts: [s1a1, s1a2, s2a1],
  });
  assert.equal(cohort.finalizedCount, 2);
  assert.equal(cohort.averageFinalizedPercent, 70);
});

test("CSV export helper neutralizes formula injection and escapes quotes/commas cleanly", () => {
  assert.equal(escapeCsvCell("=cmd|' /C calc'!A0"), "'=cmd|' /C calc'!A0");
  assert.equal(escapeCsvCell("+SUM(A1:A2)"), "'+SUM(A1:A2)");
  assert.equal(escapeCsvCell("-10%"), "'-10%");
  assert.equal(escapeCsvCell("@mention"), "'@mention");
  assert.equal(escapeCsvCell('Ada "Lovelace", CS'), '"Ada ""Lovelace"", CS"');

  const doc = serializeCsvDocument(["Name", "Avg"], [["Ayesha", "88.5%"]]);
  assert.equal(doc, "Name,Avg\r\nAyesha,88.5%");
});

console.log(`\nAll ${passed} Phase 4 Grand Report tests passed.`);
