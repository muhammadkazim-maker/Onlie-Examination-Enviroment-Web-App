import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyExamComposition,
  gradeMcqAttempt,
  isAttemptAwaitingGrading,
  isAutoGradableQuestion,
  isExamProvenMcqOnly,
  isMcqOnlyExam,
  shouldAutoHealMcqAttempt,
} from "./exam-grading";

test("isAutoGradableQuestion recognizes objective variants and rejects subjective variants", () => {
  assert.equal(isAutoGradableQuestion({ type: "mcq", options: ["A", "B"] }), true);
  assert.equal(isAutoGradableQuestion({ type: "multiple_choice", options: ["A", "B"] }), true);
  assert.equal(isAutoGradableQuestion({ type: "multiple-choice", options: ["A", "B"] }), true);
  assert.equal(isAutoGradableQuestion({ type: "objective", options: ["A", "B"] }), true);
  assert.equal(isAutoGradableQuestion({ type: "true_false", options: ["True", "False"] }), true);
  // Legacy record with missing type and >=2 options
  assert.equal(isAutoGradableQuestion({ options: ["Yes", "No"] }), true);

  for (const subj of [
    "written",
    "short_answer",
    "short-answer",
    "long_answer",
    "essay",
    "descriptive",
    "subjective",
  ]) {
    assert.equal(
      isAutoGradableQuestion({ type: subj, options: ["A", "B"] }),
      false,
      `Expected ${subj} to be manual/subjective`
    );
  }
  assert.equal(isAutoGradableQuestion({ options: ["Only one"] }), false);
});

test("isMcqOnlyExam returns false for empty or mixed exams and true for pure MCQ", () => {
  assert.equal(isMcqOnlyExam([]), false);
  assert.equal(
    isMcqOnlyExam([
      { id: "q1", type: "mcq", options: ["A", "B"] },
      { id: "q2", type: "true_false", options: ["T", "F"] },
    ]),
    true
  );
  assert.equal(
    isMcqOnlyExam([
      { id: "q1", type: "mcq", options: ["A", "B"] },
      { id: "q2", type: "written", options: [] },
    ]),
    false
  );
  assert.equal(
    isMcqOnlyExam([
      { id: "q1", type: "mcq", options: ["A", "B"] },
      { id: "q2", type: "short_answer", options: [] },
    ]),
    false
  );
});

test("classifyExamComposition and isExamProvenMcqOnly handle omitted question arrays", () => {
  const comp = classifyExamComposition([
    { id: "q1", type: "mcq", options: ["A", "B"] },
    { id: "q2", type: "objective", options: ["1", "2"] },
  ]);
  assert.deepEqual(comp, {
    questionCount: 2,
    mcqCount: 2,
    writtenCount: 0,
    isMcqOnly: true,
  });

  // Proven MCQ-only purely via compact metadata when questions list is stripped for egress
  assert.equal(isExamProvenMcqOnly({ questions: [], mcqCount: 10, writtenCount: 0 }), true);
  assert.equal(isExamProvenMcqOnly({ questions: [], isMcqOnly: true }), true);
  assert.equal(isExamProvenMcqOnly({ questions: [], mcqCount: 8, writtenCount: 2 }), false);
  assert.equal(isExamProvenMcqOnly({ questions: [] }), false);
});

test("gradeMcqAttempt grades deterministically by optionId and index fallback", () => {
  const questions = [
    {
      id: "q1",
      type: "mcq",
      marks: 2,
      optionObjects: [
        { id: "q1_a", text: "Paris" },
        { id: "q1_b", text: "London" },
      ],
      correctOptionId: "q1_a",
    },
    {
      id: "q2",
      type: "mcq",
      marks: 1,
      options: ["3", "4", "5"],
      correctOptionIndex: 1,
    },
    {
      id: "q3",
      type: "mcq",
      marks: 1,
      options: ["True", "False"],
      correctOptionIndex: 0,
    },
  ];

  const result = gradeMcqAttempt({
    questions,
    answersByOptionId: { q1: "q1_a" },
    answersByIndex: { q2: 0 }, // wrong
    passingScorePercent: 50,
  });

  assert.equal(result.isMcqOnly, true);
  assert.equal(result.mcqCorrectCount, 1);
  assert.equal(result.mcqIncorrectCount, 1);
  assert.equal(result.unansweredMcqCount, 1);
  assert.equal(result.mcqScore, 2);
  assert.equal(result.mcqMaxMarks, 4);
  assert.equal(result.mcqPercentage, 50);
  assert.equal(result.passed, true);
  assert.equal(result.finalScore, 2);
  assert.equal(result.finalPercentage, 50);
  assert.equal(result.finalPassed, true);
  assert.equal(result.gradingStatus, "finalized");
  assert.equal(result.resultReleaseStatus, "released");
});

test("shouldAutoHealMcqAttempt heals stuck/terminated MCQ attempts while protecting written grades", () => {
  const mcqMeta = { mcqCount: 10, writtenCount: 0, isMcqOnly: true };
  const mixedMeta = { mcqCount: 8, writtenCount: 2, isMcqOnly: false };

  // Stuck MCQ-only normal submit
  assert.equal(
    shouldAutoHealMcqAttempt(
      { status: "submitted", gradingStatus: "mcq_available", finalScore: null },
      mcqMeta
    ),
    true
  );

  // Terminated MCQ-only submit (confirmed user choice: auto-finalize with termination badge)
  assert.equal(
    shouldAutoHealMcqAttempt(
      { status: "terminated_violation", gradingStatus: "awaiting_manual_grading", finalScore: null },
      mcqMeta
    ),
    true
  );

  // Already finalized attempt needs no write
  assert.equal(
    shouldAutoHealMcqAttempt(
      {
        status: "submitted",
        gradingStatus: "finalized",
        resultReleaseStatus: "released",
        finalScore: 8,
        finalPercentage: 80,
      },
      mcqMeta
    ),
    false
  );

  // Never heal in-progress attempts
  assert.equal(
    shouldAutoHealMcqAttempt({ status: "in_progress", gradingStatus: "mcq_available" }, mcqMeta),
    false
  );

  // Never heal mixed exams
  assert.equal(
    shouldAutoHealMcqAttempt({ status: "submitted", gradingStatus: "awaiting_manual_grading" }, mixedMeta),
    false
  );

  // Never overwrite manually graded written marks
  assert.equal(
    shouldAutoHealMcqAttempt(
      {
        status: "submitted",
        gradingStatus: "partially_graded",
        writtenGrades: { q1: { status: "graded", marksAwarded: 4 } },
      },
      mcqMeta
    ),
    false
  );
});

test("isAttemptAwaitingGrading excludes completed MCQ-only attempts including terminated ones", () => {
  const mcqMeta = { mcqCount: 5, writtenCount: 0, isMcqOnly: true };
  const mixedMeta = { mcqCount: 5, writtenCount: 1, isMcqOnly: false };

  assert.equal(isAttemptAwaitingGrading({ status: "submitted", gradingStatus: "mcq_available" }, mcqMeta), false);
  assert.equal(
    isAttemptAwaitingGrading({ status: "terminated_violation", gradingStatus: "awaiting_manual_grading" }, mcqMeta),
    false
  );
  assert.equal(
    isAttemptAwaitingGrading({ status: "submitted", gradingStatus: "awaiting_manual_grading" }, mixedMeta),
    true
  );
  assert.equal(isAttemptAwaitingGrading({ status: "submitted", gradingStatus: "finalized" }, mixedMeta), false);
  assert.equal(isAttemptAwaitingGrading({ status: "in_progress", gradingStatus: "mcq_available" }, mixedMeta), false);
});
