import assert from "node:assert/strict";
import {
  buildAttemptShuffleOrders,
  calculateExamTotals,
  evaluateAttempt,
  getSecuritySettingsFromExam,
  normalizeQuestionToPortal,
  validateExamForPublish,
  validateWrittenGradeInput,
} from "../lib/exam-grading";
import type { PortalQuestion, WrittenResponseGrade } from "../types/teacher-portal";

function makeMcq(
  id: string,
  marks: number,
  options: string[],
  correctIdx: number
): PortalQuestion {
  return normalizeQuestionToPortal(
    {
      id,
      type: "mcq",
      marks,
      text: `Question ${id}`,
      options,
      correctOptionIndex: correctIdx,
      reviewStatus: correctIdx >= 0 ? "verified" : "needs_review",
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
      text: `Written prompt ${id}`,
      options: [],
      correctOptionIndex: -1,
      reviewStatus: "verified",
    },
    0
  );
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. Shuffled MCQ option-ID auto-grading
test("Shuffled MCQ options grade accurately by stable optionId regardless of display position", () => {
  const q1 = makeMcq("q1", 2, ["Alpha", "Beta", "Gamma", "Delta"], 2); // Gamma is correct
  const q2 = makeMcq("q2", 3, ["One", "Two", "Three", "Four"], 0); // One is correct

  const ordersA = buildAttemptShuffleOrders([q1, q2], "attempt_seed_alpha", true, true);
  const ordersB = buildAttemptShuffleOrders([q1, q2], "attempt_seed_alpha", true, true);
  assert.deepEqual(ordersA, ordersB, "Shuffle order must be deterministic per attempt");

  // Confirm displayed order preserves exact original indices without duplicates or mutation
  assert.equal(ordersA.optionOrders.q1.length, 4);
  assert.deepEqual([...ordersA.optionOrders.q1].sort(), [0, 1, 2, 3]);
  assert.equal(q1.optionObjects[2].text, "Gamma");

  // Select using stable optionIds (not display indices)
  const summary = evaluateAttempt({
    questions: [q1, q2],
    answersByOptionId: {
      q1: q1.optionObjects[2].id, // Correct
      q2: q2.optionObjects[1].id, // Wrong
    },
    passingScorePercent: 40,
  });

  assert.equal(summary.mcqCorrectCount, 1);
  assert.equal(summary.mcqIncorrectCount, 1);
  assert.equal(summary.mcqScore, 2);
  assert.equal(summary.mcqMaxMarks, 5);
  assert.equal(summary.mcqPercentage, 40);
  assert.equal(summary.gradingStatus, "finalized");
  assert.equal(summary.resultReleaseStatus, "released");
  assert.equal(summary.finalScore, 2);
  assert.equal(summary.passed, true); // boundary >= 40%
});

// 2. Two-stage scoring separation & manual finalization
test("Mixed exam keeps finalScore null until all written items graded & manually finalized", () => {
  const mcq = makeMcq("m1", 4, ["A", "B", "C", "D"], 1);
  const w1 = makeWritten("w1", 6);
  const w2 = makeWritten("w2", 10);

  // Stage 1: zero written grades
  const stage1 = evaluateAttempt({
    questions: [mcq, w1, w2],
    answersByOptionId: { m1: mcq.optionObjects[1].id },
    writtenAnswers: { w1: "Answer 1", w2: "Answer 2" },
    writtenGrades: {},
    passingScorePercent: 60,
    isExplicitlyFinalized: false,
    releasePolicy: "mcq_immediate_final_manual",
  });

  assert.equal(stage1.mcqScore, 4);
  assert.equal(stage1.mcqPercentage, 100);
  assert.equal(stage1.finalScore, null);
  assert.equal(stage1.finalPercentage, null);
  assert.equal(stage1.passed, null);
  assert.equal(stage1.gradingStatus, "awaiting_manual_grading");
  assert.equal(stage1.resultReleaseStatus, "pending");
  assert.equal(stage1.canFinalize, false);

  // Stage 2a: partially graded with decimal marks (4.5 / 6)
  const partialGrades: Record<string, WrittenResponseGrade> = {
    w1: {
      attemptId: "a1",
      questionId: "w1",
      submittedResponse: "Answer 1",
      maxMarks: 6,
      marksAwarded: 4.5,
      feedback: "Good",
      gradedBy: "t1",
      gradedAt: new Date().toISOString(),
      status: "graded",
    },
  };
  const stage2a = evaluateAttempt({
    questions: [mcq, w1, w2],
    answersByOptionId: { m1: mcq.optionObjects[1].id },
    writtenAnswers: { w1: "Answer 1", w2: "Answer 2" },
    writtenGrades: partialGrades,
    passingScorePercent: 60,
    isExplicitlyFinalized: true, // Even if forced, ungraded item blocks finalization
    releasePolicy: "mcq_immediate_final_manual",
  });
  assert.equal(stage2a.gradingStatus, "partially_graded");
  assert.equal(stage2a.finalScore, null);
  assert.equal(stage2a.canFinalize, false);

  // Stage 2b: all graded, awaiting manual release button
  const fullGrades: Record<string, WrittenResponseGrade> = {
    ...partialGrades,
    w2: {
      attemptId: "a1",
      questionId: "w2",
      submittedResponse: "Answer 2",
      maxMarks: 10,
      marksAwarded: 3.4,
      feedback: "Needs more depth",
      gradedBy: "t1",
      gradedAt: new Date().toISOString(),
      status: "graded",
    },
  };
  const stage2b = evaluateAttempt({
    questions: [mcq, w1, w2],
    answersByOptionId: { m1: mcq.optionObjects[1].id },
    writtenAnswers: { w1: "Answer 1", w2: "Answer 2" },
    writtenGrades: fullGrades,
    passingScorePercent: 60,
    isExplicitlyFinalized: false,
    releasePolicy: "mcq_immediate_final_manual",
  });
  assert.equal(stage2b.gradingStatus, "ready_for_finalization");
  assert.equal(stage2b.canFinalize, true);
  assert.equal(stage2b.finalScore, null);

  // Stage 3: teacher clicks Finalize & Release Result
  const finalized = evaluateAttempt({
    questions: [mcq, w1, w2],
    answersByOptionId: { m1: mcq.optionObjects[1].id },
    writtenAnswers: { w1: "Answer 1", w2: "Answer 2" },
    writtenGrades: fullGrades,
    passingScorePercent: 60,
    isExplicitlyFinalized: true,
    releasePolicy: "mcq_immediate_final_manual",
  });
  assert.equal(finalized.gradingStatus, "finalized");
  assert.equal(finalized.resultReleaseStatus, "released");
  assert.equal(finalized.finalScore, 11.9); // 4 + 4.5 + 3.4
  assert.equal(finalized.finalPercentage, 59.5);
  assert.equal(finalized.passed, false); // strictly < 60% boundary
});

// 3. Validation edge cases
test("Pre-publish validation blocks empty title, 0 questions, and missing MCQ answer key", () => {
  const emptyCheck = validateExamForPublish({
    title: "   ",
    durationMinutes: 30,
    passingScorePercent: 50,
    questions: [],
  });
  assert.equal(emptyCheck.valid, false);
  assert.ok(emptyCheck.blockingErrors.some((e) => e.toLowerCase().includes("title")));
  assert.ok(emptyCheck.blockingErrors.some((e) => e.toLowerCase().includes("at least one question")));

  const missingKeyQ = normalizeQuestionToPortal(
    {
      id: "q_nokey",
      type: "mcq",
      marks: 2,
      text: "Unkeyed MCQ",
      options: ["A", "B", "C", "D"],
      correctOptionIndex: -1,
      reviewStatus: "needs_review",
    },
    0
  );
  const keyCheck = validateExamForPublish({
    title: "Midterm",
    durationMinutes: 45,
    passingScorePercent: 50,
    questions: [missingKeyQ],
  });
  assert.equal(keyCheck.valid, false);
  assert.ok(keyCheck.questionErrors.q_nokey?.length);
});

test("Written grade validator blocks negative marks, NaN, and marks > maxMarks while allowing decimals", () => {
  assert.equal(validateWrittenGradeInput("-1", 5).valid, false);
  assert.equal(validateWrittenGradeInput("5.1", 5).valid, false);
  assert.equal(validateWrittenGradeInput("abc", 5).valid, false);
  assert.equal(validateWrittenGradeInput("", 5).valid, false);

  const ok = validateWrittenGradeInput("4.75", 5);
  assert.equal(ok.valid, true);
  assert.equal(ok.value, 4.75);
});

test("Totals calculation and security toggle defaults stay consistent", () => {
  const q1 = makeMcq("t1", 2.5, ["A", "B"], 0);
  const q2 = makeWritten("t2", 7.5);
  const totals = calculateExamTotals([q1, q2]);
  assert.equal(totals.mcqCount, 1);
  assert.equal(totals.writtenCount, 1);
  assert.equal(totals.mcqMarks, 2.5);
  assert.equal(totals.writtenMarks, 7.5);
  assert.equal(totals.totalMarks, 10);

  const defaults = getSecuritySettingsFromExam(null);
  assert.equal(defaults.enableVoiceDetection, true);
  assert.equal(defaults.enableInFrameFace, true);
  assert.equal(defaults.enableFaceTurn, true);
  assert.equal(defaults.enableMultiplePeople, true);
  assert.equal(defaults.enableUnauthorizedAccess, true);

  const custom = getSecuritySettingsFromExam({
    securitySettings: {
      enableVoiceDetection: false,
      enableInFrameFace: true,
      enableFaceTurn: false,
      enableMultiplePeople: true,
      enableUnauthorizedAccess: false,
    },
  });
  assert.equal(custom.enableVoiceDetection, false);
  assert.equal(custom.enableFaceTurn, false);
  assert.equal(custom.enableUnauthorizedAccess, false);
});

console.log(`\nALL ${passed} UNIT TEST SUITES PASSED`);
