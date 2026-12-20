import assert from "node:assert/strict";
import {
  canStudentRetakeExam,
  canStudentReviewAnswers,
  computeCohortAnalytics,
  computeExamLevelAnalytics,
  computeStudentAnalytics,
  deduplicateAttempts,
  isExamEligibleForStudent,
  sanitizeExamForStudentActiveAttempt,
} from "../lib/academic-analytics";
import { normalizeQuestionToPortal } from "../lib/exam-grading";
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

test("Answer review unlocks ONLY after final result release and respects scores_only", () => {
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
  assert.equal(canStudentReviewAnswers({ answerReviewPolicy: "after_final_release" }, releasedAttempt), true);
  assert.equal(canStudentReviewAnswers({ answerReviewPolicy: "scores_only" }, releasedAttempt), false);
});

test("sanitizeExamForStudentActiveAttempt strips answer keys, rubrics, and teacher notes", () => {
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
      },
    ],
  };

  const sanitized = sanitizeExamForStudentActiveAttempt(rawExam);
  const q = sanitized.questions[0];
  assert.equal(q.correctOptionIndex, -1);
  assert.equal(q.correctOptionId, null);
  assert.equal(q.explanation, null);
  assert.equal(q.expectedAnswer, undefined);
  assert.equal(q.markingRubric, undefined);
  assert.equal(q.reviewNotes, undefined);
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
