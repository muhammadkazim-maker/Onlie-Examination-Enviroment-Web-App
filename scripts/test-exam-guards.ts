import assert from "node:assert/strict";
import {
  addLockedQuestionId,
  evaluateExitAttemptStrike,
  EXIT_ATTEMPT_DEBOUNCE_MS,
  EXIT_ATTEMPT_MAX_STRIKES,
  EXIT_TERMINATED_MESSAGE,
  EXIT_TERMINATION_REASON_CODE,
  getExitAttemptStorageKey,
  isQuestionAnswered,
  shouldLockQuestionOnLeave,
} from "../lib/proctoring/exam-session-guards";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("Exit attempt constants and localStorage key format match spec", () => {
  assert.equal(EXIT_ATTEMPT_MAX_STRIKES, 2);
  assert.equal(EXIT_ATTEMPT_DEBOUNCE_MS, 1500);
  assert.equal(EXIT_TERMINATION_REASON_CODE, "exam_exit_master_violation");
  assert.equal(
    EXIT_TERMINATED_MESSAGE,
    "Exam Terminated — 2nd attempt to close or exit the examination"
  );
  assert.equal(
    getExitAttemptStorageKey("exam-42", "attempt-9"),
    "examExitStrikes_exam-42_attempt-9"
  );
});

test("Exit attempt strike 1 issues final warning and strike 2 terminates", () => {
  const s1 = evaluateExitAttemptStrike(0);
  assert.equal(s1.nextStrikes, 1);
  assert.equal(s1.isFinalWarning, true);
  assert.equal(s1.isTerminated, false);
  assert.equal(s1.strikeLabel, "Strike 1 of 2 — Final Warning");

  const s2 = evaluateExitAttemptStrike(s1.nextStrikes);
  assert.equal(s2.nextStrikes, 2);
  assert.equal(s2.isFinalWarning, false);
  assert.equal(s2.isTerminated, true);
  assert.equal(s2.strikeLabel, "Strike 2 of 2 — Exam Terminated");

  // Capped cleanly at 2 strikes even if called repeatedly
  const s3 = evaluateExitAttemptStrike(5);
  assert.equal(s3.nextStrikes, 2);
  assert.equal(s3.isTerminated, true);
});

test("Answer locking detects answered MCQ and non-empty written responses", () => {
  const mcq = { id: "q1", type: "mcq" };
  const written = { id: "q2", type: "written" };

  assert.equal(isQuestionAnswered(mcq, {}, {}), false);
  assert.equal(shouldLockQuestionOnLeave(mcq, {}, {}), false);
  assert.equal(isQuestionAnswered(mcq, { q1: 0 }, {}), true);
  assert.equal(shouldLockQuestionOnLeave(mcq, { q1: 0 }, {}), true);

  assert.equal(isQuestionAnswered(written, {}, {}), false);
  assert.equal(isQuestionAnswered(written, {}, { q2: "   \n  " }), false);
  assert.equal(shouldLockQuestionOnLeave(written, {}, { q2: "  " }), false);
  assert.equal(isQuestionAnswered(written, {}, { q2: "Photosynthesis" }), true);
  assert.equal(shouldLockQuestionOnLeave(written, {}, { q2: "Photosynthesis" }), true);
});

test("addLockedQuestionId appends uniquely without mutating previous array", () => {
  const initial = ["q1"];
  const next = addLockedQuestionId(initial, "q2");
  assert.deepEqual(initial, ["q1"]);
  assert.deepEqual(next, ["q1", "q2"]);

  const deduped = addLockedQuestionId(next, "q1");
  assert.deepEqual(deduped, ["q1", "q2"]);
});

console.log(`\nALL ${passed} EXAM SESSION GUARD TESTS PASSED.`);
