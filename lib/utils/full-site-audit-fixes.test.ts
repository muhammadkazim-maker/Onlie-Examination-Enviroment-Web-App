import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { computeExamLevelAnalytics } from "@/lib/academic-analytics";
import {
  evaluateExamPageAuthDecision,
  isIOSWebKitBrowser,
  isWithinMobileBootGrace,
  MOBILE_BOOT_GRACE_MS,
  shouldIgnoreExamLifecycleEvent,
  shouldUseMobileSecureMode,
} from "@/lib/proctoring/mobile-exam-safety";
import { computeServerQuestionAnalytics } from "@/lib/utils/question-analytics";
import type { ExamQuestion } from "@/types/exam";
import type { PortalAttempt, PortalExam } from "@/types/teacher-portal";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

/* -------------------------------------------------------------------------- */
/* 1. iPhone / iOS Safari Exam Auto-Back & Mobile Secure Mode Safety Tests    */
/* -------------------------------------------------------------------------- */

test("iOS Safari & WebKit detection triggers Mobile Secure Mode while desktop keeps Fullscreen", () => {
  const iphoneSafariUa =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
  const iphoneChromeUa =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1";
  const ipadDesktopUa =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  const macDesktopUa =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  assert.equal(isIOSWebKitBrowser(iphoneSafariUa, 5, "iPhone"), true);
  assert.equal(isIOSWebKitBrowser(iphoneChromeUa, 5, "iPhone"), true);
  assert.equal(isIOSWebKitBrowser(ipadDesktopUa, 5, "MacIntel"), true);
  assert.equal(isIOSWebKitBrowser(macDesktopUa, 0, "MacIntel"), false);

  // Even if a WebKit shim reports fullscreenApiSupported=true, iPhone Safari MUST use Mobile Secure Mode
  assert.equal(
    shouldUseMobileSecureMode({
      fullscreenApiSupported: true,
      userAgent: iphoneSafariUa,
      maxTouchPoints: 5,
      platform: "iPhone",
    }),
    true
  );
  assert.equal(
    shouldUseMobileSecureMode({
      fullscreenApiSupported: false,
      userAgent: macDesktopUa,
      maxTouchPoints: 0,
      platform: "MacIntel",
    }),
    true
  );
  assert.equal(
    shouldUseMobileSecureMode({
      fullscreenApiSupported: true,
      userAgent: macDesktopUa,
      maxTouchPoints: 0,
      platform: "MacIntel",
    }),
    false
  );
});

test("1.5-second (1500ms) Mobile Boot Grace ignores synthetic mount popstate/pagehide and BFCache events", () => {
  assert.equal(MOBILE_BOOT_GRACE_MS, 1500);
  const mountedAt = 100_000;

  // Inside 1.5s permission & boot grace
  assert.equal(isWithinMobileBootGrace(mountedAt, mountedAt + 0), true);
  assert.equal(isWithinMobileBootGrace(mountedAt, mountedAt + 750), true);
  assert.equal(isWithinMobileBootGrace(mountedAt, mountedAt + 1499), true);
  assert.equal(
    shouldIgnoreExamLifecycleEvent({
      mountedAtMs: mountedAt,
      nowMs: mountedAt + 1200,
      isSubmitting: false,
      eventPersisted: false,
    }),
    true
  );

  // At and after 1500ms, real exit events are enforced
  assert.equal(isWithinMobileBootGrace(mountedAt, mountedAt + 1500), false);
  assert.equal(
    shouldIgnoreExamLifecycleEvent({
      mountedAtMs: mountedAt,
      nowMs: mountedAt + 1500,
      isSubmitting: false,
      eventPersisted: false,
    }),
    false
  );

  // BFCache persisted pagehide and active submissions are always ignored
  assert.equal(
    shouldIgnoreExamLifecycleEvent({
      mountedAtMs: mountedAt,
      nowMs: mountedAt + 30_000,
      isSubmitting: false,
      eventPersisted: true,
    }),
    true
  );
  assert.equal(
    shouldIgnoreExamLifecycleEvent({
      mountedAtMs: mountedAt,
      nowMs: mountedAt + 30_000,
      isSubmitting: true,
      eventPersisted: false,
    }),
    true
  );
});

test("evaluateExamPageAuthDecision stays on-screen with recovery on transient mobile profile blips (never silent auto-back)", () => {
  // While loading -> wait
  assert.equal(
    evaluateExamPageAuthDecision({
      authLoading: true,
      isConfigured: true,
      hasProfile: false,
      hasFirebaseUser: false,
    }).action,
    "wait"
  );

  // Signed-in Firebase user whose /api/profile hit a cellular hiccup -> RECOVER (NOT redirect!)
  const blipDecision = evaluateExamPageAuthDecision({
    authLoading: false,
    isConfigured: true,
    hasProfile: false,
    hasFirebaseUser: true,
    profileError: "Temporary network error",
  });
  assert.equal(blipDecision.action, "recover");
  assert.equal(blipDecision.redirectTo, undefined);

  // Active exam attempt -> NEVER bounce
  const activeAttemptDecision = evaluateExamPageAuthDecision({
    authLoading: false,
    isConfigured: true,
    hasProfile: false,
    hasFirebaseUser: false,
    hasActiveAttempt: true,
  });
  assert.equal(activeAttemptDecision.action, "recover");

  // Valid student -> allow
  assert.equal(
    evaluateExamPageAuthDecision({
      authLoading: false,
      isConfigured: true,
      hasProfile: true,
      profileRole: "student",
      hasFirebaseUser: true,
    }).action,
    "allow"
  );

  // Genuinely signed out (no Firebase user, no profile, no error) -> redirect to /
  const signedOut = evaluateExamPageAuthDecision({
    authLoading: false,
    isConfigured: true,
    hasProfile: false,
    hasFirebaseUser: false,
    profileError: null,
  });
  assert.equal(signedOut.action, "redirect");
  assert.equal(signedOut.redirectTo, "/");
});

/* -------------------------------------------------------------------------- */
/* 2. Server-Side Question-by-Question Breakdown & Option Distribution Tests  */
/* -------------------------------------------------------------------------- */

test("computeServerQuestionAnalytics computes exact answered count, accuracy %, and option distribution for 50 MCQs x 12 submitted attempts", () => {
  const questions: ExamQuestion[] = Array.from({ length: 50 }, (_, idx) => ({
    id: `q_${idx + 1}`,
    type: "mcq",
    text: `Question ${idx + 1} prompt`,
    marks: 1,
    options: ["Alpha", "Beta", "Gamma", "Delta"],
    correctOptionIndex: idx % 4,
  }));

  // 12 finished attempts + 1 in_progress attempt (in_progress MUST be ignored)
  const attemptAnswers = [
    ...Array.from({ length: 12 }, (_, stuIdx) => {
      const rawAnswers: Record<string, unknown> = {};
      const answersByOptionId: Record<string, string> = {};
      for (let qIdx = 0; qIdx < 50; qIdx++) {
        const qId = `q_${qIdx + 1}`;
        // For Q1 (correctOptionIndex = 0 / "A"):
        // 6 pick A (correct), 3 pick B, 2 pick C, 1 skips (unanswered)
        if (qIdx === 0) {
          if (stuIdx < 6) {
            if (stuIdx % 2 === 0) {
              rawAnswers[qId] = 0; // legacy numeric format
            } else {
              answersByOptionId[qId] = `${qId}_opt_0`; // modern optionId format
            }
          } else if (stuIdx < 9) {
            rawAnswers[qId] = 1;
          } else if (stuIdx < 11) {
            answersByOptionId[qId] = `${qId}_opt_2`;
          }
          // stuIdx === 11 leaves Q1 unanswered
        } else {
          // All 12 answer remaining questions; first 9 get correct, last 3 pick wrong
          const chosen = stuIdx < 9 ? qIdx % 4 : (qIdx + 1) % 4;
          rawAnswers[qId] = chosen;
        }
      }
      rawAnswers._meta = { answersByOptionId };
      return {
        attemptId: `att_${stuIdx + 1}`,
        status: stuIdx === 11 ? "terminated_violation" : "submitted",
        rawAnswers,
      };
    }),
    {
      attemptId: "att_in_progress",
      status: "in_progress",
      rawAnswers: { q_1: 3 },
    },
  ];

  const stats = computeServerQuestionAnalytics({
    questions,
    attemptAnswers,
  });

  assert.equal(stats.length, 50);

  // Verify Q1 exact counts & option distribution
  const q1 = stats[0];
  assert.equal(q1.label, "Q1");
  assert.equal(q1.totalSubmittedAttempts, 12);
  assert.equal(q1.answeredCount, 11);
  assert.equal(q1.unansweredCount, 1);
  assert.equal(q1.correctCount, 6);
  assert.equal(q1.wrongCount, 5);
  assert.equal(q1.accuracyPercent, 50); // 6 / 12 = 50%
  assert.equal(q1.averageMarks, 0.5);
  assert.ok(Array.isArray(q1.optionDistribution));
  assert.equal(q1.optionDistribution.length, 4);
  assert.deepEqual(
    q1.optionDistribution.map((o) => ({
      label: o.optionLabel,
      count: o.count,
      isCorrect: o.isCorrect,
    })),
    [
      { label: "A", count: 6, isCorrect: true },
      { label: "B", count: 3, isCorrect: false },
      { label: "C", count: 2, isCorrect: false },
      { label: "D", count: 0, isCorrect: false },
    ]
  );

  // Verify Q2..Q50 exact 12/12 answered and 75% accuracy (9/12)
  assert.equal(stats[1].answeredCount, 12);
  assert.equal(stats[1].unansweredCount, 0);
  assert.equal(stats[1].correctCount, 9);
  assert.equal(stats[1].wrongCount, 3);
  assert.equal(stats[1].accuracyPercent, 75);

  // Verify egress safety: compact payload (< 4 KB gzipped for 50 MCQs) and ZERO raw answers serialized
  const serialized = JSON.stringify(stats);
  assert.ok(serialized.length < 45_000, `Expected compact raw JSON, got ${serialized.length} bytes`);
  assert.equal(serialized.includes("answersByOptionId"), false);
  assert.equal(serialized.includes("_meta"), false);
});

test("computeExamLevelAnalytics restores full Question Breakdown on slim attempts when serverQuestionAnalytics is supplied", () => {
  const exam: PortalExam = {
    id: "exam_50",
    title: "2nd attempt paper",
    description: "",
    subject: "Science",
    syllabus: "",
    assignedClassIds: ["c1"],
    assignedStudentIds: [],
    createdBy: "t1",
    durationMinutes: 45,
    passingScorePercent: 50,
    maxStrikes: 3,
    gracePeriodSec: 12,
    status: "published",
    totalMarks: 2,
    mcqCount: 1,
    writtenCount: 1,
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
    questions: [
      {
        id: "q1",
        order: 1,
        type: "mcq",
        text: "Capital of Pakistan?",
        marks: 1,
        options: ["Islamabad", "Lahore"],
        optionObjects: [
          { id: "q1_opt_0", text: "Islamabad" },
          { id: "q1_opt_1", text: "Lahore" },
        ],
        correctOptionIndex: 0,
        correctOptionId: "q1_opt_0",
        reviewStatus: "verified",
      },
      {
        id: "q2",
        order: 2,
        type: "written",
        text: "Explain photosynthesis.",
        marks: 5,
        options: [],
        optionObjects: [],
        correctOptionIndex: -1,
        correctOptionId: null,
        reviewStatus: "verified",
      },
    ],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const serverQuestionAnalytics = computeServerQuestionAnalytics({
    questions: exam.questions,
    attemptAnswers: [
      {
        attemptId: "a1",
        status: "submitted",
        rawAnswers: {
          q1: 0,
          _meta: {
            writtenAnswers: { q2: "Plants convert sunlight into energy." },
            writtenGrades: { q2: { status: "graded", marksAwarded: 4 } },
          },
        },
      },
      {
        attemptId: "a2",
        status: "submitted",
        rawAnswers: {
          q1: 1,
          _meta: {
            writtenAnswers: { q2: "Sunlight + CO2 -> glucose." },
          },
        },
      },
    ],
  });

  // Slim attempts with answers: {} and answersLoaded: false
  const slimAttempts: PortalAttempt[] = [
    {
      id: "a1",
      examId: "exam_50",
      studentId: "s1",
      studentName: "Ali",
      studentEmail: "ali@example.com",
      status: "submitted",
      answers: {},
      answersLoaded: false,
      answersByOptionId: {},
      writtenAnswers: {},
      writtenGrades: {},
      mcqScore: 1,
      mcqMaxMarks: 1,
      mcqPercentage: 100,
      mcqCorrectCount: 1,
      mcqIncorrectCount: 0,
      writtenMarksAwarded: 4,
      writtenMaxMarks: 5,
      writtenGradedCount: 1,
      gradingStatus: "finalized",
      resultReleaseStatus: "released",
      finalScore: 5,
      finalPercentage: 83.3,
      finalPassed: true,
      score: 83.3,
      correctCount: 1,
      totalQuestions: 2,
      passed: true,
      strikeCount: 0,
      strikes: 0,
      identityStrikes: 0,
      violationCount: 0,
      violationLog: [],
      securityEvents: [],
      terminationReason: null,
      startedAt: Date.now(),
      submittedAt: Date.now(),
    },
  ];

  const analytics = computeExamLevelAnalytics({
    exam,
    attempts: slimAttempts,
    totalAssignedCount: 2,
    serverQuestionAnalytics,
  });

  assert.equal(analytics.questionAccuracy.length, 2);
  assert.equal(analytics.questionAccuracy[0].answeredCount, 2);
  assert.equal(analytics.questionAccuracy[0].accuracyPercent, 50);
  assert.equal(analytics.questionAccuracy[0].optionDistribution?.[0].count, 1);
  assert.equal(analytics.questionAccuracy[0].optionDistribution?.[1].count, 1);
  assert.equal(analytics.questionAccuracy[1].answeredCount, 2);
  assert.equal(analytics.questionAccuracy[1].correctOrGradedCount, 1);
  assert.equal(analytics.questionAccuracy[1].pendingCount, 1);
  assert.equal(analytics.questionAccuracy[1].averageMarks, 4);
});

/* -------------------------------------------------------------------------- */
/* 3. Static Hardening, Egress Lock & Notification RLS Safety Checks          */
/* -------------------------------------------------------------------------- */

test("static lock: attempts-summary computes server-side questionAnalytics with RBAC, zero select=*, and zero raw answers leaked", () => {
  const routeSrc = readRepoFile("app/api/exams/[examId]/attempts-summary/route.ts");
  assert.equal(routeSrc.includes("requireAuthorizedProfile"), true);
  assert.equal(routeSrc.includes("canUserViewExamAttempts"), true);
  assert.equal(routeSrc.includes("computeServerQuestionAnalytics"), true);
  assert.equal(routeSrc.includes("questionAnalytics"), true);
  assert.equal(routeSrc.includes("select=*"), false);
  assert.equal(routeSrc.includes("answersLoaded: false"), true);
});

test("static lock: Teacher & Admin Exam Details both pass serverQuestionAnalytics to ExamAnalyticsPanel", () => {
  const teacherSrc = readRepoFile("app/teacher/exams/[examId]/page.tsx");
  const adminSrc = readRepoFile("app/admin/exams/[examId]/page.tsx");
  assert.equal(teacherSrc.includes("serverQuestionAnalytics={questionAnalytics}"), true);
  assert.equal(adminSrc.includes("serverQuestionAnalytics={questionAnalytics}"), true);
});

test("static lock: Student Exam Page provides on-screen Retry + Back recovery and uses non-bouncing auth decision", () => {
  const examPageSrc = readRepoFile("app/student/exam/[examId]/page.tsx");
  assert.equal(examPageSrc.includes("evaluateExamPageAuthDecision"), true);
  assert.equal(examPageSrc.includes("unlockInFlightRef"), true);
  assert.equal(examPageSrc.includes("handleRetryExamLoad"), true);
  assert.equal(examPageSrc.includes("Back to Student Portal"), true);
});

test("static lock: Notifications operate exclusively through serverSupabaseRest (RLS-safe) with zero direct browser supabase.from('notifications')", () => {
  const serverNotifSrc = readRepoFile("lib/server-notifications.ts");
  assert.equal(serverNotifSrc.includes("serverSupabaseRest"), true);
  assert.equal(serverNotifSrc.includes("select=*"), false);

  const clientHookSrc = readRepoFile("hooks/use-notifications.ts");
  assert.equal(clientHookSrc.includes(".from(\"notifications\")"), false);
  assert.equal(clientHookSrc.includes(".from('notifications')"), false);
  assert.equal(clientHookSrc.includes("/api/notifications"), true);
});
