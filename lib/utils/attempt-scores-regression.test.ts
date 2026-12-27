import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { computeExamLevelAnalytics } from "@/lib/academic-analytics";
import { evaluateAttempt } from "@/lib/exam-grading";
import {
  canUserViewExamAttempts,
  isSlimAttemptWithoutAnswers,
  needsServerScoreRecomputation,
  resolvePreservedServerScores,
} from "@/lib/utils/attempt-score-hydration";
import type { ExamAttempt } from "@/types/exam";
import type { PortalAttempt, PortalExam, PortalQuestion } from "@/types/teacher-portal";

function build50MarkMcqExam(overrides?: Partial<PortalExam>): PortalExam {
  const questions: PortalQuestion[] = Array.from({ length: 50 }, (_, idx) => {
    const qId = `q_${idx + 1}`;
    const correctIdx = idx % 4;
    return {
      id: qId,
      order: idx,
      type: "mcq",
      text: `Question ${idx + 1}`,
      options: ["Option A", "Option B", "Option C", "Option D"],
      optionObjects: [0, 1, 2, 3].map((optIdx) => ({
        id: `${qId}_opt_${optIdx}`,
        text: `Option ${String.fromCharCode(65 + optIdx)}`,
        originalIndex: optIdx,
      })),
      correctOptionIndex: correctIdx,
      correctOptionId: `${qId}_opt_${correctIdx}`,
      marks: 1,
      reviewStatus: "verified",
    };
  });

  return {
    id: "exam_2nd_attempt_paper",
    title: "2nd attempt paper",
    description: "50-mark MCQ paper",
    subject: "Science",
    syllabus: "Chapters 1-5",
    assignedClassIds: ["cls_10a"],
    assignedStudentIds: [],
    totalMarks: 50,
    mcqCount: 50,
    writtenCount: 0,
    isMcqOnly: true,
    questionCount: 50,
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
    resultReleasePolicy: "mcq_immediate_final_manual",
    createdBy: "teacher_a",
    ownerTeacherId: "teacher_a",
    ownerTeacherName: "Teacher A",
    durationMinutes: 60,
    passingScorePercent: 50,
    maxStrikes: 3,
    gracePeriodSec: 12,
    status: "published",
    scheduledEndAt: "2026-12-26T00:00:00.000Z", // expired exam
    questions,
    createdAt: "2026-12-24T10:00:00.000Z",
    ...overrides,
  };
}

test("50-mark MCQ slim attempt without answers JSONB preserves exact 38/50 (76%) Final · Pass and never collapses to 0/50", () => {
  const exam = build50MarkMcqExam();
  const slimAttempt: ExamAttempt = {
    id: "att_slim_01",
    examId: exam.id,
    studentId: "stu_01",
    studentName: "Ayesha Khan",
    studentEmail: "ayesha@hes.edu.pk",
    status: "submitted",
    answers: {},
    answersLoaded: false,
    mcqScore: 38,
    mcqMaxMarks: 50,
    mcqPercentage: 76,
    mcqCorrectCount: 38,
    mcqIncorrectCount: 12,
    unansweredMcqCount: 0,
    gradingStatus: "finalized",
    resultReleaseStatus: "released",
    finalScore: 38,
    finalPercentage: 76,
    finalPassed: true,
    score: 76,
    correctCount: 38,
    totalQuestions: 50,
    passed: true,
    strikeCount: 1,
    violationCount: 2,
    startedAt: "2026-12-25T09:00:00.000Z",
    submittedAt: "2026-12-25T09:42:00.000Z",
  };

  assert.equal(isSlimAttemptWithoutAnswers(slimAttempt), true);
  assert.equal(needsServerScoreRecomputation(slimAttempt, exam), false);

  const preserved = resolvePreservedServerScores({
    attempt: slimAttempt,
    exam,
  });

  assert.equal(preserved.mcqScore, 38);
  assert.equal(preserved.mcqMaxMarks, 50);
  assert.equal(preserved.mcqPercentage, 76);
  assert.equal(preserved.finalScore, 38);
  assert.equal(preserved.finalPercentage, 76);
  assert.equal(preserved.finalPassed, true);
  assert.equal(preserved.gradingStatus, "finalized");
  assert.equal(preserved.resultReleaseStatus, "released");
});

test("50-mark MCQ scalar-only fallback (only percentage score=76, no meta_mcq_score) derives 38/50 (76%) without conflating percentage with raw marks", () => {
  const exam = build50MarkMcqExam();
  const scalarFallbackAttempt: ExamAttempt = {
    id: "att_scalar_02",
    examId: exam.id,
    studentId: "stu_02",
    studentName: "Bilal Ahmed",
    status: "submitted",
    answers: {},
    answersLoaded: false,
    score: 76,
    correctCount: 0,
    totalQuestions: 0,
    passed: true,
    strikeCount: 0,
    startedAt: "2026-12-25T10:00:00.000Z",
    submittedAt: "2026-12-25T10:35:00.000Z",
  };

  assert.equal(isSlimAttemptWithoutAnswers(scalarFallbackAttempt), true);
  // Server-side summary route should also know this row is missing _meta and can recover exact counts
  assert.equal(needsServerScoreRecomputation(scalarFallbackAttempt, exam), true);

  const preserved = resolvePreservedServerScores({
    attempt: scalarFallbackAttempt,
    exam,
  });

  assert.equal(preserved.mcqScore, 38);
  assert.equal(preserved.mcqMaxMarks, 50);
  assert.equal(preserved.mcqPercentage, 76);
  assert.equal(preserved.finalScore, 38);
  assert.equal(preserved.finalPercentage, 76);
  assert.equal(preserved.finalPassed, true);
  assert.equal(preserved.gradingStatus, "finalized");
});

test("legacy submitted attempt with full answers present and missing scalar mcqScore derives exact real MCQ score & Pass/Fail without data loss", () => {
  const exam = build50MarkMcqExam();
  const answersByIndex: Record<string, number> = {};
  for (let i = 0; i < 50; i++) {
    const q = exam.questions[i];
    // 38 correct, 12 wrong
    answersByIndex[q.id] =
      i < 38 ? q.correctOptionIndex : (q.correctOptionIndex + 1) % 4;
  }

  const legacyFullAttempt: ExamAttempt = {
    id: "att_legacy_03",
    examId: exam.id,
    studentId: "stu_03",
    studentName: "Fatima Noor",
    status: "submitted",
    answers: answersByIndex,
    answersLoaded: true,
    score: 0,
    strikeCount: 0,
    startedAt: "2026-12-25T11:00:00.000Z",
    submittedAt: "2026-12-25T11:48:00.000Z",
  };

  assert.equal(isSlimAttemptWithoutAnswers(legacyFullAttempt), false);
  assert.equal(needsServerScoreRecomputation(legacyFullAttempt, exam), true);

  const evaluated = evaluateAttempt({
    questions: exam.questions,
    answersByOptionId: legacyFullAttempt.answersByOptionId,
    answersByIndex: legacyFullAttempt.answers,
    writtenAnswers: legacyFullAttempt.writtenAnswers,
    writtenGrades: {},
    passingScorePercent: exam.passingScorePercent,
    isExplicitlyFinalized: false,
    releasePolicy: exam.resultReleasePolicy,
  });

  assert.equal(evaluated.mcqScore, 38);
  assert.equal(evaluated.mcqMaxMarks, 50);
  assert.equal(evaluated.mcqPercentage, 76);
  assert.equal(evaluated.mcqCorrectCount, 38);
  assert.equal(evaluated.mcqIncorrectCount, 12);
  assert.equal(evaluated.finalScore, 38);
  assert.equal(evaluated.finalPercentage, 76);
  assert.equal(evaluated.passed, true);
  assert.equal(evaluated.gradingStatus, "finalized");
});

test("genuine 0-answer full attempt (answersLoaded: true) is NOT misclassified as slim and accurately evaluates to 0/50 Fail", () => {
  const exam = build50MarkMcqExam();
  const blankFullAttempt: ExamAttempt = {
    id: "att_blank_04",
    examId: exam.id,
    studentId: "stu_04",
    status: "submitted",
    answers: {},
    answersLoaded: true,
    score: 0,
    strikeCount: 0,
    startedAt: "2026-12-25T12:00:00.000Z",
    submittedAt: "2026-12-25T12:05:00.000Z",
  };

  assert.equal(isSlimAttemptWithoutAnswers(blankFullAttempt), false);

  const evaluated = evaluateAttempt({
    questions: exam.questions,
    answersByIndex: blankFullAttempt.answers,
    passingScorePercent: exam.passingScorePercent,
  });
  assert.equal(evaluated.mcqScore, 0);
  assert.equal(evaluated.mcqMaxMarks, 50);
  assert.equal(evaluated.finalPercentage, 0);
  assert.equal(evaluated.passed, false);
});

test("computeExamLevelAnalytics preserves real cohort averages on slim attempts and never fabricates 0% per-question accuracy", () => {
  const exam = build50MarkMcqExam();
  const slimPortalAttempts: PortalAttempt[] = [
    {
      id: "att_a",
      examId: exam.id,
      studentId: "stu_a",
      studentName: "Student A",
      status: "submitted",
      answers: {},
      answersLoaded: false,
      answersByOptionId: {},
      writtenAnswers: {},
      writtenGrades: {},
      mcqScore: 40,
      mcqMaxMarks: 50,
      mcqPercentage: 80,
      mcqCorrectCount: 40,
      mcqIncorrectCount: 10,
      unansweredMcqCount: 0,
      writtenMarksAwarded: 0,
      writtenMaxMarks: 0,
      gradingStatus: "finalized",
      resultReleaseStatus: "released",
      finalScore: 40,
      finalPercentage: 80,
      finalPassed: true,
      score: 80,
      correctCount: 40,
      totalQuestions: 50,
      passed: true,
      strikeCount: 0,
      securityEvents: [],
      startedAt: "2026-12-25T09:00:00.000Z",
      submittedAt: "2026-12-25T09:40:00.000Z",
    },
    {
      id: "att_b",
      examId: exam.id,
      studentId: "stu_b",
      studentName: "Student B",
      status: "submitted",
      answers: {},
      answersLoaded: false,
      answersByOptionId: {},
      writtenAnswers: {},
      writtenGrades: {},
      mcqScore: 30,
      mcqMaxMarks: 50,
      mcqPercentage: 60,
      mcqCorrectCount: 30,
      mcqIncorrectCount: 20,
      unansweredMcqCount: 0,
      writtenMarksAwarded: 0,
      writtenMaxMarks: 0,
      gradingStatus: "finalized",
      resultReleaseStatus: "released",
      finalScore: 30,
      finalPercentage: 60,
      finalPassed: true,
      score: 60,
      correctCount: 30,
      totalQuestions: 50,
      passed: true,
      strikeCount: 1,
      securityEvents: [],
      startedAt: "2026-12-25T09:10:00.000Z",
      submittedAt: "2026-12-25T09:50:00.000Z",
    },
  ];

  const analytics = computeExamLevelAnalytics({
    exam,
    attempts: slimPortalAttempts,
    totalAssignedCount: 2,
  });

  assert.equal(analytics.finalizedCount, 2);
  assert.equal(analytics.provisionalMcqAverage, 70);
  assert.equal(analytics.finalizedAverage, 70);
  assert.equal(analytics.passRatePercent, 100);
  // Slim rows do not have per-question answers loaded, so accuracy must be null (never fabricated 0%)
  assert.equal(analytics.questionAccuracy[0].accuracyPercent, null);
  assert.equal(analytics.questionAccuracy[0].averageMarks, null);
});

test("RBAC isolation: Admin can view active & expired teacher exams; Teacher A stays strictly isolated from Teacher B", () => {
  const teacherAExpiredExam = build50MarkMcqExam({
    createdBy: "teacher_a",
    ownerTeacherId: "teacher_a",
    scheduledEndAt: "2026-12-25T23:59:59.000Z",
  });
  const teacherBActiveExam = build50MarkMcqExam({
    id: "exam_teacher_b",
    createdBy: "teacher_b",
    ownerTeacherId: "teacher_b",
    scheduledEndAt: "2027-01-15T23:59:59.000Z",
  });

  // Admin can inspect both active and expired exams of any teacher
  assert.equal(
    canUserViewExamAttempts({ role: "admin", uid: "admin_1", exam: teacherAExpiredExam }),
    true
  );
  assert.equal(
    canUserViewExamAttempts({ role: "admin", uid: "admin_1", exam: teacherBActiveExam }),
    true
  );

  // Teacher A can inspect their own exam, but NOT Teacher B's exam
  assert.equal(
    canUserViewExamAttempts({ role: "teacher", uid: "teacher_a", exam: teacherAExpiredExam }),
    true
  );
  assert.equal(
    canUserViewExamAttempts({ role: "teacher", uid: "teacher_a", exam: teacherBActiveExam }),
    false
  );

  // Students and unauthenticated callers are strictly denied
  assert.equal(
    canUserViewExamAttempts({ role: "student", uid: "stu_1", exam: teacherAExpiredExam }),
    false
  );
  assert.equal(
    canUserViewExamAttempts({ role: null, uid: null, exam: teacherAExpiredExam }),
    false
  );
});

test("egress lock: /api/exams/[examId]/attempts-summary never ships raw answers JSONB, photo_url, face_descriptor, or snapshot_url in summary list query", () => {
  const routePath = path.join(
    process.cwd(),
    "app/api/exams/[examId]/attempts-summary/route.ts"
  );
  const src = readFileSync(routePath, "utf8");
  const selectMatch = src.match(/const EXAM_ATTEMPTS_SUMMARY_SELECT = \[([\s\S]*?)\]\.join/);
  assert.ok(selectMatch, "EXAM_ATTEMPTS_SUMMARY_SELECT must exist");
  const selectBlock = selectMatch[1];
  assert.equal(selectBlock.includes('"answers"'), false, "Summary query must not select raw answers column");
  assert.equal(selectBlock.includes("photo_url"), false);
  assert.equal(selectBlock.includes("face_descriptor"), false);
  assert.equal(selectBlock.includes("snapshot_url"), false);
  assert.equal(src.includes("select=*"), false, "Must never use select=*");
});
