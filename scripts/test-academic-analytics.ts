import assert from "node:assert/strict";
import {
  canStudentRetakeExam,
  canStudentReviewAnswers,
  computeCohortAnalytics,
  computeExamLevelAnalytics,
  computeStudentAnalytics,
  deduplicateAttempts,
  getStudentExamAttemptEligibility,
  isExamEligibleForStudent,
  normalizeExamRetakePolicy,
  sanitizeExamForStudentActiveAttempt,
} from "../lib/academic-analytics";
import { normalizeQuestionToPortal } from "../lib/exam-grading";
import { buildAntiPatternSessionLayout } from "../lib/mcq-randomizer";
import type { ExamDoc } from "../types/exam";
import type {
  PortalAttempt,
  PortalExam,
  PortalQuestion,
} from "../types/teacher-portal";

function makeMcq(
  id: string,
  marks: number,
  correctIdx = 0,
  extra?: Partial<PortalQuestion>
): PortalQuestion {
  return {
    ...normalizeQuestionToPortal(
      {
        id,
        type: "mcq",
        marks,
        text: `MCQ ${id}`,
        options: ["A", "B", "C", "D"],
        correctOptionIndex: correctIdx,
        reviewStatus: "verified",
      },
      0
    ),
    ...extra,
  };
}

function makeWritten(
  id: string,
  marks: number,
  extra?: Partial<PortalQuestion>
): PortalQuestion {
  return {
    ...normalizeQuestionToPortal(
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
    ),
    ...extra,
  };
}

function makeExam(overrides: Partial<PortalExam> & { id: string }): PortalExam {
  const questions = overrides.questions ?? [makeMcq("q1", 2, 0), makeMcq("q2", 2, 1)];
  const mcqMaxMarks = questions
    .filter((q) => q.type !== "written")
    .reduce((s, q) => s + q.marks, 0);
  const writtenMaxMarks = questions
    .filter((q) => q.type === "written")
    .reduce((s, q) => s + q.marks, 0);

  return {
    title: `Exam ${overrides.id}`,
    subject: "Mathematics",
    syllabus: "",
    durationMinutes: 45,
    passingScorePercent: 50,
    totalMarks: mcqMaxMarks + writtenMaxMarks,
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
    mcqMaxMarks: 4,
    mcqPercentage: 0,
    writtenMarksAwarded: 0,
    writtenMaxMarks: 0,
    gradingStatus: "mcq_available",
    resultReleaseStatus: "pending",
    finalScore: null,
    finalPercentage: null,
    finalPassed: null,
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

test("0 records produce null averages and null ring (never fabricated 0%)", () => {
  const result = computeStudentAnalytics({
    assignedExams: [],
    attempts: [],
  });
  assert.equal(result.totalAssigned, 0);
  assert.equal(result.totalAttempted, 0);
  assert.equal(result.finalizedCount, 0);
  assert.equal(result.averageFinalizedPercent, null);
  assert.equal(result.highestFinalizedPercent, null);
  assert.equal(result.lowestFinalizedPercent, null);
  assert.equal(result.overallRing.percentage, null);
  assert.equal(result.participationRatePercent, null);
  assert.equal(result.hasEnoughDistributionData, false);
  assert.equal(result.topicPerformance.available, false);
  assert.equal(result.mcqVsWritten.available, false);
});

test("1 finalized exam populates ring & trend with insufficient distribution flag", () => {
  const exam = makeExam({ id: "ex-1", subject: "Physics" });
  const att = makeAttempt({
    id: "att-1",
    examId: "ex-1",
    studentId: "stu-1",
    answersByOptionId: {
      q1: exam.questions[0].optionObjects[0].id,
      q2: exam.questions[1].optionObjects[1].id,
    },
    mcqScore: 4,
    mcqMaxMarks: 4,
    mcqPercentage: 100,
    finalScore: 4,
    finalPercentage: 100,
    finalPassed: true,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalizedAt: "2026-09-10T10:00:00.000Z",
  });

  const result = computeStudentAnalytics({ assignedExams: [exam], attempts: [att] });
  assert.equal(result.finalizedCount, 1);
  assert.equal(result.averageFinalizedPercent, 100);
  assert.equal(result.overallRing.percentage, 100);
  assert.equal(result.trendPoints.length, 1);
  assert.equal(result.hasEnoughDistributionData, false);
});

test("Multiple finalized exams sort chronologically and compute normalized subject averages", () => {
  const ex1 = makeExam({ id: "ex-m1", subject: "Mathematics" });
  const ex2 = makeExam({ id: "ex-m2", subject: "Mathematics" });
  const ex3 = makeExam({ id: "ex-s1", subject: "Science" });

  const attLater = makeAttempt({
    id: "att-2",
    examId: "ex-m2",
    studentId: "stu-1",
    finalScore: 2,
    finalPercentage: 50,
    mcqMaxMarks: 4,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    submittedAt: "2026-09-20T09:00:00.000Z",
    finalizedAt: "2026-09-20T10:00:00.000Z",
  });
  const attEarlier = makeAttempt({
    id: "att-1",
    examId: "ex-m1",
    studentId: "stu-1",
    finalScore: 4,
    finalPercentage: 100,
    mcqMaxMarks: 4,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    submittedAt: "2026-09-05T09:00:00.000Z",
    finalizedAt: "2026-09-05T10:00:00.000Z",
  });
  const attSci = makeAttempt({
    id: "att-3",
    examId: "ex-s1",
    studentId: "stu-1",
    finalScore: 3,
    finalPercentage: 75,
    mcqMaxMarks: 4,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    submittedAt: "2026-09-12T09:00:00.000Z",
    finalizedAt: "2026-09-12T10:00:00.000Z",
  });

  const result = computeStudentAnalytics({
    assignedExams: [ex1, ex2, ex3],
    attempts: [attLater, attSci, attEarlier],
  });

  assert.deepEqual(
    result.trendPoints.map((p) => p.examId),
    ["ex-m1", "ex-s1", "ex-m2"],
    "Trend points must be sorted oldest-to-newest"
  );
  assert.equal(result.hasEnoughDistributionData, true);
  assert.equal(result.averageFinalizedPercent, 75);
  assert.equal(result.highestFinalizedPercent, 100);
  assert.equal(result.lowestFinalizedPercent, 50);

  const mathBar = result.subjectBars.find((b) => b.subject === "Mathematics");
  assert.equal(mathBar?.averagePercent, 75);
  assert.equal(mathBar?.finalizedCount, 2);
});

test("Pending written exams are strictly excluded from finalized averages, trends, ring, and MCQ-vs-Written", () => {
  const mixedFinalized = makeExam({
    id: "ex-mix-1",
    subject: "Biology",
    questions: [makeMcq("m1", 4, 0), makeWritten("w1", 6)],
  });
  const mixedPending = makeExam({
    id: "ex-mix-2",
    subject: "Chemistry",
    questions: [makeMcq("m2", 4, 0), makeWritten("w2", 6)],
  });

  const attFinal = makeAttempt({
    id: "att-f",
    examId: "ex-mix-1",
    studentId: "stu-1",
    answersByOptionId: { m1: mixedFinalized.questions[0].optionObjects[0].id },
    writtenAnswers: { w1: "Cell division details" },
    writtenGrades: {
      w1: {
        attemptId: "att-f",
        questionId: "w1",
        submittedResponse: "Cell division details",
        marksAwarded: 5,
        maxMarks: 6,
        feedback: "Clear explanation",
        status: "graded",
        gradedAt: "2026-09-11T10:00:00.000Z",
        gradedBy: "t-1",
      },
    },
    mcqScore: 4,
    mcqMaxMarks: 4,
    mcqPercentage: 100,
    writtenMarksAwarded: 5,
    writtenMaxMarks: 6,
    finalScore: 9,
    finalPercentage: 90,
    finalPassed: true,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalizedAt: "2026-09-11T10:00:00.000Z",
  });

  const attPending = makeAttempt({
    id: "att-p",
    examId: "ex-mix-2",
    studentId: "stu-1",
    answersByOptionId: { m2: mixedPending.questions[0].optionObjects[1].id },
    writtenAnswers: { w2: "Pending essay" },
    writtenGrades: {},
    mcqScore: 0,
    mcqMaxMarks: 4,
    mcqPercentage: 0,
    writtenMarksAwarded: 0,
    writtenMaxMarks: 6,
    finalScore: null,
    finalPercentage: null,
    finalPassed: null,
    gradingStatus: "awaiting_manual_grading",
    resultReleaseStatus: "pending",
  });

  const result = computeStudentAnalytics({
    assignedExams: [mixedFinalized, mixedPending],
    attempts: [attFinal, attPending],
  });

  assert.equal(result.finalizedCount, 1);
  assert.equal(result.awaitingReviewCount, 1);
  assert.equal(result.averageFinalizedPercent, 90, "Pending attempt must not pull down average to 45%");
  assert.equal(result.overallRing.percentage, 90);
  assert.equal(result.trendPoints.length, 1);
  assert.equal(result.mcqVsWritten.available, true);
  assert.equal(result.mcqVsWritten.examCount, 1);
  assert.equal(result.mcqVsWritten.mcqObtained, 4);
  assert.equal(result.mcqVsWritten.mcqMax, 4);
  assert.equal(result.mcqVsWritten.writtenObtained, 5);
  assert.equal(result.mcqVsWritten.writtenMax, 6);
});

test("Missing topic metadata or generic Section A stays hidden; explicit topics enable Topic Performance", () => {
  const genericExam = makeExam({
    id: "ex-gen",
    questions: [makeMcq("g1", 2, 0, { section: "Section A" }), makeMcq("g2", 2, 0)],
  });
  const genericAtt = makeAttempt({
    id: "att-gen",
    examId: "ex-gen",
    studentId: "stu-1",
    answersByOptionId: { g1: genericExam.questions[0].optionObjects[0].id },
    finalScore: 2,
    finalPercentage: 50,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
  });
  const rGeneric = computeStudentAnalytics({
    assignedExams: [genericExam],
    attempts: [genericAtt],
  });
  assert.equal(rGeneric.topicPerformance.available, false);

  const taggedExam = makeExam({
    id: "ex-tag",
    questions: [
      makeMcq("t1", 2, 0, { topic: "Algebra" }),
      makeMcq("t2", 2, 0, { topic: "Geometry" }),
    ],
  });
  const taggedAtt = makeAttempt({
    id: "att-tag",
    examId: "ex-tag",
    studentId: "stu-1",
    answersByOptionId: {
      t1: taggedExam.questions[0].optionObjects[0].id,
      t2: taggedExam.questions[1].optionObjects[2].id,
    },
    finalScore: 2,
    finalPercentage: 50,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
  });
  const rTagged = computeStudentAnalytics({
    assignedExams: [taggedExam],
    attempts: [taggedAtt],
  });
  assert.equal(rTagged.topicPerformance.available, true);
  const alg = rTagged.topicPerformance.items.find((t) => t.topic === "Algebra");
  const geo = rTagged.topicPerformance.items.find((t) => t.topic === "Geometry");
  assert.equal(alg?.percentage, 100);
  assert.equal(geo?.percentage, 0);
});

test("Duplicate attempt IDs deduplicate preferring finalized attempt", () => {
  const draft = makeAttempt({
    id: "dup-1",
    examId: "ex-1",
    studentId: "stu-1",
    gradingStatus: "mcq_available",
    resultReleaseStatus: "pending",
    finalPercentage: null,
  });
  const finalized = makeAttempt({
    id: "dup-1",
    examId: "ex-1",
    studentId: "stu-1",
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalScore: 4,
    finalPercentage: 100,
    finalizedAt: "2026-09-12T10:00:00.000Z",
  });
  const deduped = deduplicateAttempts([finalized, draft]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].gradingStatus, "finalized");
  assert.equal(deduped[0].finalPercentage, 100);
});

test("Retake policy is strict opt-in (allowRetake === true)", () => {
  assert.equal(canStudentRetakeExam({ allowRetake: undefined }), false);
  assert.equal(canStudentRetakeExam({ allowRetake: false }), false);
  assert.equal(canStudentRetakeExam({ allowRetake: true }), true);
});

test("MCQ answer key review is strictly disabled for students under all policies", () => {
  const pendingAttempt = makeAttempt({
    id: "a-p",
    examId: "e-1",
    studentId: "s-1",
    gradingStatus: "awaiting_manual_grading",
    resultReleaseStatus: "pending",
    finalPercentage: null,
  });
  const releasedAttempt = makeAttempt({
    id: "a-r",
    examId: "e-1",
    studentId: "s-1",
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalScore: 3,
    finalPercentage: 75,
  });

  assert.equal(canStudentReviewAnswers({ answerReviewPolicy: "after_final_release" }, pendingAttempt), false);
  assert.equal(canStudentReviewAnswers({ answerReviewPolicy: "after_final_release" }, releasedAttempt), false);
  assert.equal(canStudentReviewAnswers({ answerReviewPolicy: "scores_only" }, releasedAttempt), false);
});

test("normalizeExamRetakePolicy backward-defaults older exams to single attempt", () => {
  const legacy = normalizeExamRetakePolicy({});
  assert.equal(legacy.allowRetakes, false);
  assert.equal(legacy.maxAttempts, 1);

  const limited = normalizeExamRetakePolicy({ allowRetakes: true, maxAttempts: 3 });
  assert.equal(limited.allowRetakes, true);
  assert.equal(limited.maxAttempts, 3);

  const unlimited = normalizeExamRetakePolicy({ allowRetakes: true, maxAttempts: null });
  assert.equal(unlimited.allowRetakes, true);
  assert.equal(unlimited.maxAttempts, null);
});

test("getStudentExamAttemptEligibility enforces single, limited, unlimited, and active resume rules", () => {
  const singleExam = makeExam({ id: "ex-single", allowRetakes: false, maxAttempts: 1 });
  const a1 = makeAttempt({ id: "att-s1", examId: "ex-single", studentId: "stu-1", status: "submitted" });

  const singleBefore = getStudentExamAttemptEligibility(singleExam, [], "stu-1");
  assert.equal(singleBefore.canStart, true);
  assert.equal(singleBefore.canRetake, false);

  const singleAfter = getStudentExamAttemptEligibility(singleExam, [a1], "stu-1");
  assert.equal(singleAfter.canStart, false);
  assert.equal(singleAfter.canRetake, false);
  assert.equal(singleAfter.attemptsExhausted, true);
  assert.equal(singleAfter.usedAttempts, 1);

  // Limited: maxAttempts = 3 (allows Attempt 2 and Attempt 3, blocks Attempt 4)
  const limitedExam = makeExam({ id: "ex-lim", allowRetakes: true, maxAttempts: 3 });
  const l1 = makeAttempt({ id: "att-l1", examId: "ex-lim", studentId: "stu-1", status: "submitted", attemptNumber: 1 });
  const l2 = makeAttempt({ id: "att-l2", examId: "ex-lim", studentId: "stu-1", status: "submitted", attemptNumber: 2 });
  const l3 = makeAttempt({ id: "att-l3", examId: "ex-lim", studentId: "stu-1", status: "submitted", attemptNumber: 3 });

  const limAfter1 = getStudentExamAttemptEligibility(limitedExam, [l1], "stu-1");
  assert.equal(limAfter1.canRetake, true);
  assert.equal(limAfter1.remainingAttempts, 2);

  const limAfter2 = getStudentExamAttemptEligibility(limitedExam, [l1, l2], "stu-1");
  assert.equal(limAfter2.canRetake, true);
  assert.equal(limAfter2.remainingAttempts, 1);

  const limAfter3 = getStudentExamAttemptEligibility(limitedExam, [l1, l2, l3], "stu-1");
  assert.equal(limAfter3.canRetake, false);
  assert.equal(limAfter3.attemptsExhausted, true);
  assert.equal(limAfter3.remainingAttempts, 0);

  // Active in_progress resumes without burning a new attempt
  const activeInProg = makeAttempt({ id: "att-l3-ip", examId: "ex-lim", studentId: "stu-1", status: "in_progress", attemptNumber: 3 });
  const limActive = getStudentExamAttemptEligibility(limitedExam, [l1, l2, activeInProg], "stu-1");
  assert.equal(limActive.canContinue, true);
  assert.equal(limActive.canRetake, false);
  assert.equal(limActive.usedAttempts, 2);
  assert.equal(limActive.nextAttemptNumber, 3);

  // Unlimited retakes
  const unlimExam = makeExam({ id: "ex-unlim", allowRetakes: true, maxAttempts: null });
  const u1 = makeAttempt({ id: "att-u1", examId: "ex-unlim", studentId: "stu-1", status: "submitted", attemptNumber: 1 });
  const u2 = makeAttempt({ id: "att-u2", examId: "ex-unlim", studentId: "stu-1", status: "submitted", attemptNumber: 2 });
  const u3 = makeAttempt({ id: "att-u3", examId: "ex-unlim", studentId: "stu-1", status: "submitted", attemptNumber: 3 });
  const unlimAfter3 = getStudentExamAttemptEligibility(unlimExam, [u1, u2, u3], "stu-1");
  assert.equal(unlimAfter3.canRetake, true);
  assert.equal(unlimAfter3.remainingAttempts, Infinity);
  assert.equal(unlimAfter3.attemptsExhausted, false);
});

test("sanitizeExamForStudentActiveAttempt strips all answer keys, letters, rubrics, and teacher notes", () => {
  const rawExam: ExamDoc = {
    id: "ex-sec",
    title: "Secret Exam",
    subject: "History",
    durationMinutes: 30,
    passingScorePercent: 50,
    maxStrikes: 3,
    gracePeriodSec: 10,
    status: "published",
    createdBy: "t-1",
    createdAt: Date.now(),
    questions: [
      {
        id: "q1",
        type: "mcq",
        text: "Capital?",
        options: ["Paris", "Rome"],
        correctOptionIndex: 0,
        correctOptionId: "opt_a",
        explanation: "France capital",
        expectedAnswer: "Paris",
        markingRubric: "1 pt",
        reviewNotes: "Verified by HOD",
        ...({
          correctOptionLetter: "A",
          correctAnswer: "Paris",
          correctAnswerText: "Paris",
          answerKey: "A",
        } as Record<string, unknown>),
      },
    ],
  };

  const sanitized = sanitizeExamForStudentActiveAttempt(rawExam);
  const q = sanitized.questions[0] as unknown as Record<string, unknown>;
  assert.equal(q.correctOptionIndex, -1);
  assert.equal(q.correctOptionId, null);
  assert.equal(q.explanation, null);
  assert.equal(q.expectedAnswer, undefined);
  assert.equal(q.markingRubric, undefined);
  assert.equal(q.reviewNotes, undefined);
  assert.equal(q.correctOptionLetter, undefined);
  assert.equal(q.correctAnswer, undefined);
  assert.equal(q.correctAnswerText, undefined);
  assert.equal(q.answerKey, undefined);
});

test("Multi-attempt student analytics selects latest finalized score per exam and preserves persisted MCQ counts", () => {
  const rawExam = makeExam({
    id: "ex-multi",
    subject: "Biology",
    allowRetakes: true,
    maxAttempts: 3,
    questions: [makeMcq("m1", 2, 0), makeMcq("m2", 2, 1)],
  });
  const sanitizedExam: PortalExam = {
    ...rawExam,
    questions: rawExam.questions.map((q) => ({
      ...q,
      correctOptionIndex: -1,
      correctOptionId: null,
    })),
  };

  const att1 = makeAttempt({
    id: "att-m1",
    examId: "ex-multi",
    studentId: "stu-1",
    attemptNumber: 1,
    mcqScore: 2,
    mcqMaxMarks: 4,
    mcqPercentage: 50,
    mcqCorrectCount: 1,
    mcqIncorrectCount: 1,
    unansweredMcqCount: 0,
    finalScore: 2,
    finalPercentage: 50,
    finalPassed: true,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    submittedAt: "2026-09-10T09:00:00.000Z",
    finalizedAt: "2026-09-10T10:00:00.000Z",
  });
  const att2 = makeAttempt({
    id: "att-m2",
    examId: "ex-multi",
    studentId: "stu-1",
    attemptNumber: 2,
    mcqScore: 4,
    mcqMaxMarks: 4,
    mcqPercentage: 100,
    mcqCorrectCount: 2,
    mcqIncorrectCount: 0,
    unansweredMcqCount: 0,
    finalScore: 4,
    finalPercentage: 100,
    finalPassed: true,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    submittedAt: "2026-09-12T09:00:00.000Z",
    finalizedAt: "2026-09-12T10:00:00.000Z",
  });

  const analytics = computeStudentAnalytics({
    assignedExams: [sanitizedExam],
    attempts: [att1, att2],
  });
  assert.equal(analytics.finalizedCount, 1);
  assert.equal(analytics.averageFinalizedPercent, 100);
  assert.equal(analytics.overallRing.percentage, 100);
  assert.equal(analytics.mcqAnalysis.correct, 2);
  assert.equal(analytics.mcqAnalysis.incorrect, 0);
  assert.equal(analytics.mcqAnalysis.unanswered, 0);
});

test("Retake generates valid independent Two-Phase layout without mutating Attempt #1", () => {
  const exam = makeExam({
    id: "ex-layout",
    shuffleQuestions: true,
    shuffleOptions: true,
    questions: [
      makeMcq("m1", 1, 0),
      makeMcq("m2", 1, 1),
      makeMcq("m3", 1, 2),
      makeWritten("w1", 5),
    ],
  });

  const layout1 = buildAntiPatternSessionLayout(exam.questions, {
    shuffleQuestions: true,
    shuffleOptions: true,
  });
  const snapshot1 = [...layout1.questionOrder];
  const layout2 = buildAntiPatternSessionLayout(exam.questions, {
    shuffleQuestions: true,
    shuffleOptions: true,
  });

  assert.deepEqual(layout1.questionOrder, snapshot1, "Attempt #1 layout must remain immutable");
  assert.equal(layout2.questionOrder.length, 4);
  assert.equal(layout2.questionOrder[3], "w1", "Phase 2 written question must remain after all Phase 1 MCQs");
});

test("isExamEligibleForStudent blocks drafts and unrelated classes", () => {
  const draft = makeExam({ id: "e-draft", status: "draft" });
  const otherClass = makeExam({ id: "e-other", assignedClassIds: ["cls-9b"] });
  const mine = makeExam({ id: "e-mine", assignedClassIds: ["cls-10a"] });

  assert.equal(isExamEligibleForStudent(draft, "stu-1", ["cls-10a"]), false);
  assert.equal(isExamEligibleForStudent(otherClass, "stu-1", ["cls-10a"]), false);
  assert.equal(isExamEligibleForStudent(mine, "stu-1", ["cls-10a"]), true);
  assert.equal(isExamEligibleForStudent(mine, null, ["cls-10a"]), false);
});

test("Teacher exam-level and cohort analytics stay consistent with finalized-only rule", () => {
  const exam = makeExam({ id: "ex-t1", subject: "Physics", assignedStudentIds: ["s1", "s2"] });
  const a1 = makeAttempt({
    id: "at-1",
    examId: "ex-t1",
    studentId: "s1",
    mcqScore: 4,
    mcqMaxMarks: 4,
    mcqPercentage: 100,
    finalScore: 4,
    finalPercentage: 100,
    finalPassed: true,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
  });
  const a2 = makeAttempt({
    id: "at-2",
    examId: "ex-t1",
    studentId: "s2",
    mcqScore: 2,
    mcqMaxMarks: 4,
    mcqPercentage: 50,
    finalScore: null,
    finalPercentage: null,
    gradingStatus: "awaiting_manual_grading",
    resultReleaseStatus: "pending",
  });

  const examStats = computeExamLevelAnalytics({
    exam,
    attempts: [a1, a2],
    totalAssignedCount: 2,
  });
  assert.equal(examStats.provisionalMcqAverage, 75);
  assert.equal(examStats.finalizedAverage, 100);
  assert.equal(examStats.gradingCompletionPercent, 50);

  const cohortStats = computeCohortAnalytics({
    studentsCount: 2,
    exams: [exam],
    attempts: [a1, a2],
  });
  assert.equal(cohortStats.finalizedCount, 1);
  assert.equal(cohortStats.awaitingGradingCount, 1);
  assert.equal(cohortStats.averageFinalizedPercent, 100);
});

console.log(`\nAll ${passed} academic analytics tests passed.`);
