import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clampResumedQuestionIndex,
  evaluateRetakeEligibility,
  formatRetakePolicySummary,
  formatStudentRetakeActionLabel,
  isAttemptTerminatedForRetake,
  resolveExamRetakePolicy,
  resolveResumedRemainingSeconds,
  type RetakeAttemptSnapshot,
} from "./retake-policy";

function makeAttempt(
  id: string,
  attemptNumber: number,
  status: string,
  opts?: {
    retakeReason?: "completion" | "termination" | null;
    terminationReason?: string | null;
    lastQuestionIndex?: number | null;
    remainingSeconds?: number | null;
  }
): RetakeAttemptSnapshot {
  const baseMs = 1_700_000_000_000 + attemptNumber * 60_000;
  return {
    id,
    attemptNumber,
    status,
    startedAt: baseMs,
    submittedAt: baseMs + 30_000,
    retakeReason: opts?.retakeReason ?? null,
    terminationReason: opts?.terminationReason ?? null,
    lastQuestionIndex: opts?.lastQuestionIndex ?? null,
    remainingSeconds: opts?.remainingSeconds ?? null,
  };
}

describe("Dual Exam Retake Policy & Terminated-Exam Resume Engine", () => {
  it("Scenario 1: After Completion = 3, After Termination = 2 (Termination-first shared budget)", () => {
    const policy = resolveExamRetakePolicy({
      completionRetakesAllowed: 3,
      terminationRetakesAllowed: 2,
      resumeFromTerminatedQuestion: true,
    });
    assert.equal(policy.overallRetakeCap, 3);

    // Attempt #1 terminated -> 2 termination retakes left (and should resume)
    const after1 = evaluateRetakeEligibility(
      [makeAttempt("a1", 1, "terminated")],
      policy
    );
    assert.equal(after1.canRetake, true);
    assert.equal(after1.retakeType, "termination");
    assert.equal(after1.terminationRetakesUsed, 0);
    assert.equal(after1.totalRetakesUsed, 0);
    assert.equal(after1.remainingTerminationRetakes, 2);
    assert.equal(after1.shouldResumeFromTerminated, true);
    assert.equal(after1.resumeSourceAttemptId, "a1");
    assert.equal(
      formatStudentRetakeActionLabel(after1),
      "Resume Exam (2 Termination Retakes Left)"
    );

    // Retake #1 (Attempt #2) terminated -> 1 termination retake left
    const after2 = evaluateRetakeEligibility(
      [
        makeAttempt("a1", 1, "terminated"),
        makeAttempt("a2", 2, "terminated_violation", { retakeReason: "termination" }),
      ],
      policy
    );
    assert.equal(after2.canRetake, true);
    assert.equal(after2.retakeType, "termination");
    assert.equal(after2.terminationRetakesUsed, 1);
    assert.equal(after2.totalRetakesUsed, 1);
    assert.equal(after2.remainingTerminationRetakes, 1);
    assert.equal(after2.resumeSourceAttemptId, "a2");

    // Retake #2 (Attempt #3) COMPLETED -> 2 total retakes already used, so ONLY 1 completion retake left (3 - 2 = 1)!
    const after3Completed = evaluateRetakeEligibility(
      [
        makeAttempt("a1", 1, "terminated"),
        makeAttempt("a2", 2, "terminated", { retakeReason: "termination" }),
        makeAttempt("a3", 3, "submitted", { retakeReason: "termination" }),
      ],
      policy
    );
    assert.equal(after3Completed.canRetake, true);
    assert.equal(after3Completed.retakeType, "completion");
    assert.equal(after3Completed.terminationRetakesUsed, 2);
    assert.equal(after3Completed.completionRetakesUsed, 0);
    assert.equal(after3Completed.totalRetakesUsed, 2);
    assert.equal(after3Completed.remainingCompletionRetakes, 1);
    assert.equal(after3Completed.shouldResumeFromTerminated, false);
    assert.equal(after3Completed.resumeSourceAttemptId, null);
    assert.equal(
      formatStudentRetakeActionLabel(after3Completed),
      "Retake Exam (1 Retake Left)"
    );

    // If Retake #2 (Attempt #3) had been TERMINATED instead -> 0 termination retakes left (blocked!)
    const after3Terminated = evaluateRetakeEligibility(
      [
        makeAttempt("a1", 1, "terminated"),
        makeAttempt("a2", 2, "terminated", { retakeReason: "termination" }),
        makeAttempt("a3", 3, "terminated", { retakeReason: "termination" }),
      ],
      policy
    );
    assert.equal(after3Terminated.canRetake, false);
    assert.equal(after3Terminated.terminationRetakesUsed, 2);
    assert.equal(after3Terminated.remainingTerminationRetakes, 0);
    assert.equal(after3Terminated.shouldResumeFromTerminated, false);

    // Retake #3 (Attempt #4) COMPLETED -> 3 total retakes used -> BLOCKED (0 left)
    const after4Completed = evaluateRetakeEligibility(
      [
        makeAttempt("a1", 1, "terminated"),
        makeAttempt("a2", 2, "terminated", { retakeReason: "termination" }),
        makeAttempt("a3", 3, "submitted", { retakeReason: "termination" }),
        makeAttempt("a4", 4, "submitted", { retakeReason: "completion" }),
      ],
      policy
    );
    assert.equal(after4Completed.canRetake, false);
    assert.equal(after4Completed.totalRetakesUsed, 3);
    assert.equal(after4Completed.remainingCompletionRetakes, 0);
    assert.equal(formatStudentRetakeActionLabel(after4Completed), "No Retakes Remaining");
  });

  it("Scenario 2: After Completion = 3, After Termination = 2 (Completion-first prevents double-dipping)", () => {
    const policy = resolveExamRetakePolicy({
      completionRetakesAllowed: 3,
      terminationRetakesAllowed: 2,
      resumeFromTerminatedQuestion: true,
    });

    // Attempt #1 + 3 completion retakes -> Retake #3 ends in TERMINATED -> totalRetakesUsed = 3 == overallCap(3) -> BLOCKED!
    const result = evaluateRetakeEligibility(
      [
        makeAttempt("a1", 1, "submitted"),
        makeAttempt("a2", 2, "submitted"),
        makeAttempt("a3", 3, "submitted"),
        makeAttempt("a4", 4, "terminated"),
      ],
      policy
    );
    assert.equal(result.completionRetakesUsed, 3);
    assert.equal(result.terminationRetakesUsed, 0);
    assert.equal(result.totalRetakesUsed, 3);
    assert.equal(result.remainingTerminationRetakes, 0);
    assert.equal(result.canRetake, false);
    assert.equal(result.shouldResumeFromTerminated, false);
  });

  it("Scenario 3: After Completion = 0, After Termination = 2 (Termination-only retakes)", () => {
    const policy = resolveExamRetakePolicy({
      completionRetakesAllowed: 0,
      terminationRetakesAllowed: 2,
      resumeFromTerminatedQuestion: false,
    });
    assert.equal(policy.overallRetakeCap, 2);

    // Normal completion on Attempt #1 -> BLOCKED
    const afterComp1 = evaluateRetakeEligibility(
      [makeAttempt("a1", 1, "submitted")],
      policy
    );
    assert.equal(afterComp1.canRetake, false);
    assert.equal(afterComp1.remainingCompletionRetakes, 0);

    // Terminated on Attempt #1 -> ALLOWED (2 left, fresh start because resume is OFF)
    const afterTerm1 = evaluateRetakeEligibility(
      [makeAttempt("a1", 1, "terminated")],
      policy
    );
    assert.equal(afterTerm1.canRetake, true);
    assert.equal(afterTerm1.retakeType, "termination");
    assert.equal(afterTerm1.remainingTerminationRetakes, 2);
    assert.equal(afterTerm1.shouldResumeFromTerminated, false);
    assert.equal(
      formatStudentRetakeActionLabel(afterTerm1),
      "Retake Exam (2 Termination Retakes Left)"
    );

    // Retake #1 after termination completes normally -> BLOCKED (0 completion retakes allowed)
    const afterTermThenComp = evaluateRetakeEligibility(
      [
        makeAttempt("a1", 1, "terminated"),
        makeAttempt("a2", 2, "submitted"),
      ],
      policy
    );
    assert.equal(afterTermThenComp.canRetake, false);
    assert.equal(afterTermThenComp.remainingCompletionRetakes, 0);
  });

  it("Scenario 4: After Completion = 2, After Termination = 0 (Completion-only retakes)", () => {
    const policy = resolveExamRetakePolicy({
      completionRetakesAllowed: 2,
      terminationRetakesAllowed: 0,
      resumeFromTerminatedQuestion: true,
    });

    // Terminated on Attempt #1 -> BLOCKED
    const afterTerm = evaluateRetakeEligibility(
      [makeAttempt("a1", 1, "terminated")],
      policy
    );
    assert.equal(afterTerm.canRetake, false);
    assert.equal(afterTerm.remainingTerminationRetakes, 0);
    assert.equal(afterTerm.shouldResumeFromTerminated, false);

    // Normal completion on Attempt #1 -> ALLOWED (2 left, fresh start)
    const afterComp = evaluateRetakeEligibility(
      [makeAttempt("a1", 1, "submitted")],
      policy
    );
    assert.equal(afterComp.canRetake, true);
    assert.equal(afterComp.retakeType, "completion");
    assert.equal(afterComp.remainingCompletionRetakes, 2);
    assert.equal(afterComp.shouldResumeFromTerminated, false);
  });

  it("Scenario 5: Timer expiry auto_submitted counts as normal completion, NOT violation termination", () => {
    const timerExpired = makeAttempt("a1", 1, "auto_submitted", {
      terminationReason: "Exam expiry window reached — automatically submitted with saved answers.",
    });
    assert.equal(isAttemptTerminatedForRetake(timerExpired), false);

    const strikeAutoSub = makeAttempt("a2", 1, "auto_submitted", {
      terminationReason: "Terminated after 3/3 proctoring violation strikes.",
    });
    assert.equal(isAttemptTerminatedForRetake(strikeAutoSub), true);

    const policy = resolveExamRetakePolicy({
      completionRetakesAllowed: 0,
      terminationRetakesAllowed: 2,
      resumeFromTerminatedQuestion: true,
    });
    // Timer expiry must NOT unlock termination-only retakes
    assert.equal(evaluateRetakeEligibility([timerExpired], policy).canRetake, false);
    // Proctoring strike termination DOES unlock termination retake with resume
    const strikeElig = evaluateRetakeEligibility([strikeAutoSub], policy);
    assert.equal(strikeElig.canRetake, true);
    assert.equal(strikeElig.shouldResumeFromTerminated, true);
  });

  it("Scenario 6: Resume question clamping and remaining-seconds hydration rules", () => {
    assert.equal(clampResumedQuestionIndex(14, 25), 14);
    assert.equal(clampResumedQuestionIndex(99, 25), 24);
    assert.equal(clampResumedQuestionIndex(-3, 25), 0);
    assert.equal(clampResumedQuestionIndex(null, 25), 0);

    // Saved remaining seconds preserved and clamped to full exam duration
    assert.equal(resolveResumedRemainingSeconds(742, 30), 742);
    assert.equal(resolveResumedRemainingSeconds(5000, 30), 1800);
    // Missing remaining seconds falls back to full duration
    assert.equal(resolveResumedRemainingSeconds(null, 30), 1800);
    assert.equal(resolveResumedRemainingSeconds(undefined, 20), 1200);
    // Non-positive saved remaining seconds gets safe minimum 60s
    assert.equal(resolveResumedRemainingSeconds(0, 30), 60);
    assert.equal(resolveResumedRemainingSeconds(-10, 30), 60);
  });

  it("Scenario 7: Legacy exam backward compatibility maps existing retakes to BOTH completion and termination", () => {
    // Legacy exam with maxAttempts = 3 -> 2 completion retakes AND 2 termination retakes, resume OFF
    const legacyLimited = resolveExamRetakePolicy({
      allowRetakes: true,
      maxAttempts: 3,
    });
    assert.equal(legacyLimited.completionRetakesAllowed, 2);
    assert.equal(legacyLimited.terminationRetakesAllowed, 2);
    assert.equal(legacyLimited.overallRetakeCap, 2);
    assert.equal(legacyLimited.resumeFromTerminatedQuestion, false);
    assert.equal(legacyLimited.legacyUnlimited, false);

    // Legacy exam with allowRetakes = false / maxAttempts = 1 -> 0 / 0
    const legacySingle = resolveExamRetakePolicy({
      allowRetakes: false,
      maxAttempts: 1,
    });
    assert.equal(legacySingle.completionRetakesAllowed, 0);
    assert.equal(legacySingle.terminationRetakesAllowed, 0);
    assert.equal(formatRetakePolicySummary(legacySingle).shortBadge, "1 Attempt Only");

    // Legacy exam with unlimited retakes (maxAttempts = null, allowRetakes = true)
    const legacyUnlimited = resolveExamRetakePolicy({
      allowRetakes: true,
      maxAttempts: null,
    });
    assert.equal(legacyUnlimited.legacyUnlimited, true);
    const unlimitedElig = evaluateRetakeEligibility(
      [makeAttempt("a1", 1, "terminated"), makeAttempt("a2", 2, "submitted")],
      legacyUnlimited
    );
    assert.equal(unlimitedElig.canRetake, true);
    assert.equal(unlimitedElig.remainingRetakesForCurrentState, null);
  });
});
