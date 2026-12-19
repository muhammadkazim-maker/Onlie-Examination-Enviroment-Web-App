import assert from "node:assert/strict";
import {
  buildAttemptShuffleOrders,
  evaluateAttempt,
  normalizeQuestionToPortal,
} from "../lib/exam-grading";
import {
  analyzeMcqSemantics,
  buildAntiPatternSessionLayout,
  enforceTwoPhaseOnSavedOrder,
  isCyclicShiftOf,
  orderQuestionsTwoPhase,
  partitionQuestionsTwoPhase,
  resolveDisplayedOptionIndices,
  validateAnswerSequencePatterns,
} from "../lib/mcq-randomizer";
import type { PortalQuestion } from "../types/teacher-portal";

function makeMcq(
  id: string,
  options: string[],
  correctIdx: number,
  marks = 1
): PortalQuestion {
  return normalizeQuestionToPortal(
    {
      id,
      type: "mcq",
      marks,
      text: `MCQ ${id}`,
      options,
      correctOptionIndex: correctIdx,
      reviewStatus: "verified",
    },
    0
  );
}

function makeWritten(id: string, marks = 5): PortalQuestion {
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

function extractCorrectDisplayPositions(
  mcqs: PortalQuestion[],
  layout: ReturnType<typeof buildAntiPatternSessionLayout>
): number[] {
  const byId = new Map(mcqs.map((q) => [q.id, q]));
  return layout.questionOrder
    .map((qid) => byId.get(qid))
    .filter((q): q is PortalQuestion => Boolean(q))
    .map((q) => {
      const optIdOrder = layout.optionOrderByQuestionId[q.id];
      assert.ok(optIdOrder && optIdOrder.length === q.optionObjects.length);
      const pos = optIdOrder.indexOf(q.correctOptionId!);
      assert.ok(pos >= 0, `Correct optionId missing from shuffled order for ${q.id}`);
      return pos;
    });
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// Test 1: Strict Two-Phase Ordering (never mixes MCQs and Written)
test("Test 1: Strict Two-Phase ordering keeps all MCQs in Phase 1 and all Written in Phase 2", () => {
  const mixed: PortalQuestion[] = [
    makeWritten("w1"),
    makeMcq("m1", ["A", "B", "C", "D"], 0),
    makeWritten("w2"),
    makeMcq("m2", ["A", "B", "C", "D"], 1),
    makeMcq("m3", ["A", "B", "C", "D"], 2),
    makeWritten("w3"),
    makeMcq("m4", ["A", "B", "C", "D"], 3),
  ];

  // Unshuffled preserves relative order within each phase
  const unshuffled = orderQuestionsTwoPhase(mixed, false);
  assert.deepEqual(
    unshuffled.map((q) => q.id),
    ["m1", "m2", "m3", "m4", "w1", "w2", "w3"]
  );

  // Shuffled (25 independent runs) NEVER interleaves
  for (let run = 0; run < 25; run += 1) {
    const shuffled = orderQuestionsTwoPhase(mixed, true);
    const seenWritten = { value: false };
    for (const q of shuffled) {
      if (q.type === "written") {
        seenWritten.value = true;
      } else {
        assert.equal(seenWritten.value, false, "MCQ appeared after a Written question!");
      }
    }
    assert.equal(shuffled.length, mixed.length);

    // Also verify buildAttemptShuffleOrders stays strictly two-phase
    const det = buildAttemptShuffleOrders(mixed, `seed_${run}`, true, true);
    const detById = new Map(mixed.map((q) => [q.id, q]));
    let detSeenWritten = false;
    for (const id of det.questionOrder) {
      const q = detById.get(id)!;
      if (q.type === "written") detSeenWritten = true;
      else assert.equal(detSeenWritten, false);
    }
  }

  // Legacy interleaved saved order gets re-partitioned stably
  const legacySaved = ["w2", "m3", "w1", "m1", "m4", "w3", "m2"];
  assert.deepEqual(enforceTwoPhaseOnSavedOrder(mixed, legacySaved), [
    "m3",
    "m1",
    "m4",
    "m2",
    "w2",
    "w1",
    "w3",
  ]);

  // Single-type exams
  const mcqOnlyPart = partitionQuestionsTwoPhase([makeMcq("a", ["1", "2"], 0)]);
  assert.equal(mcqOnlyPart.hasMcqs, true);
  assert.equal(mcqOnlyPart.hasWritten, false);
  assert.equal(mcqOnlyPart.totalPhases, 1);

  const writtenOnlyPart = partitionQuestionsTwoPhase([makeWritten("w")]);
  assert.equal(writtenOnlyPart.hasMcqs, false);
  assert.equal(writtenOnlyPart.hasWritten, true);
  assert.equal(writtenOnlyPart.totalPhases, 1);
});

// Test 2: 20-MCQ & 40-MCQ Anti-Pattern Stress Test (50 Independent Runs each)
for (const count of [20, 40] as const) {
  test(`Test 2 (${count} MCQs x 50 runs): balanced counts & zero forbidden patterns`, () => {
    const mcqs = Array.from({ length: count }, (_, i) =>
      makeMcq(
        `q${i + 1}`,
        [`Opt ${i}-A`, `Opt ${i}-B`, `Opt ${i}-C`, `Opt ${i}-D`],
        i % 4
      )
    );
    const expectedPerLetter = count / 4;

    for (let run = 0; run < 50; run += 1) {
      const layout = buildAntiPatternSessionLayout(mcqs, {
        shuffleQuestions: true,
        shuffleOptions: true,
      });
      const seq = extractCorrectDisplayPositions(mcqs, layout);
      assert.equal(seq.length, count);

      // Balanced distribution check (exact 5 each for 20, exact 10 each for 40)
      const freq = [0, 0, 0, 0];
      for (const pos of seq) freq[pos] += 1;
      for (let opt = 0; opt < 4; opt += 1) {
        assert.equal(
          freq[opt],
          expectedPerLetter,
          `Run ${run}: expected ${expectedPerLetter} for option ${opt}, got ${JSON.stringify(freq)}`
        );
      }

      // Strict anti-pattern rules 1..5
      const report = validateAnswerSequencePatterns(seq, 4);
      assert.equal(
        report.valid,
        true,
        `Run ${run} failed anti-pattern check: ${report.violations.join(", ")} | seq=${seq.join(",")}`
      );
    }
  });
}

// Test 3: Independent randomization (no +1 cyclic shifts or repeated keys)
test("Test 3: Consecutive generated sets are independent and not cyclic shifts", () => {
  const mcqs = Array.from({ length: 24 }, (_, i) =>
    makeMcq(`q${i + 1}`, ["A1", "B1", "C1", "D1"], 0)
  );
  const seqA = extractCorrectDisplayPositions(
    mcqs,
    buildAntiPatternSessionLayout(mcqs, {
      shuffleQuestions: false,
      shuffleOptions: true,
    })
  );
  const seqB = extractCorrectDisplayPositions(
    mcqs,
    buildAntiPatternSessionLayout(mcqs, {
      shuffleQuestions: false,
      shuffleOptions: true,
    })
  );
  assert.notDeepEqual(seqA, seqB, "Consecutive sessions reused identical answer keys");
  assert.equal(
    isCyclicShiftOf(seqA, seqB, 4),
    false,
    "Consecutive sessions must not be a constant cyclic (+k) shift"
  );
});

// Test 4: Semantic Integrity Safeguards
test("Test 4: 'All/None of the above' pinned to D and 'Both A and B' locked in original order", () => {
  const qAllAbove = makeMcq(
    "q_all",
    ["Carbon", "Hydrogen", "Oxygen", "All of the above"],
    3
  );
  const qNoneAbove = makeMcq(
    "q_none",
    ["Mars", "Venus", "Jupiter", "None of the following"],
    1 // "Venus" is correct (movable)
  );
  const qCrossRef = makeMcq(
    "q_cross",
    ["Kinetic energy", "Potential energy", "Both A and B", "Thermal energy"],
    2
  );
  const qLowerRef = makeMcq(
    "q_lower",
    ["Alpha", "Beta", "(a) & (b)", "Gamma"],
    2
  );

  assert.equal(analyzeMcqSemantics(qCrossRef.options).lockOptionOrder, true);
  assert.equal(analyzeMcqSemantics(qLowerRef.options).lockOptionOrder, true);
  assert.equal(analyzeMcqSemantics(qAllAbove.options).lockOptionOrder, false);
  assert.deepEqual(analyzeMcqSemantics(qAllAbove.options).pinnedAnchorIndices, [3]);

  for (let run = 0; run < 30; run += 1) {
    const layout = buildAntiPatternSessionLayout(
      [qAllAbove, qNoneAbove, qCrossRef, qLowerRef],
      { shuffleQuestions: false, shuffleOptions: true }
    );

    // Pinned options stay strictly at index 3 (D)
    assert.equal(layout.optionOrders.q_all[3], 3, "All of the above must stay at index 3");
    assert.equal(layout.optionOrders.q_none[3], 3, "None of the following must stay at index 3");

    // Cross-letter references keep exact original order [0, 1, 2, 3]
    assert.deepEqual(layout.optionOrders.q_cross, [0, 1, 2, 3]);
    assert.deepEqual(layout.optionOrders.q_lower, [0, 1, 2, 3]);

    // True correctOptionId still points to the exact factual text
    const noneDisplayedIdx = layout.optionOrderByQuestionId.q_none.indexOf(
      qNoneAbove.correctOptionId!
    );
    assert.ok(noneDisplayedIdx >= 0 && noneDisplayedIdx <= 2);
    const noneOrigIdx = layout.optionOrders.q_none[noneDisplayedIdx];
    assert.equal(qNoneAbove.optionObjects[noneOrigIdx].text, "Venus");
  }
});

// Test 5: Option-ID Grading Accuracy + Student-Seen Order Resolution
test("Test 5: evaluateAttempt grades shuffled options 100% accurately by option.id", () => {
  const mcqs = Array.from({ length: 12 }, (_, i) =>
    makeMcq(
      `g${i + 1}`,
      [`Wrong1-${i}`, `Correct-${i}`, `Wrong2-${i}`, `Wrong3-${i}`],
      1,
      2
    )
  );
  const written = makeWritten("gw1", 6);
  const layout = buildAntiPatternSessionLayout([...mcqs, written], {
    shuffleQuestions: true,
    shuffleOptions: true,
  });

  // Confirm Phase 1 -> Phase 2 in generated session layout
  assert.equal(layout.questionOrder[layout.questionOrder.length - 1], "gw1");

  // Simulate student picking the displayed option whose text starts with "Correct-"
  const answersByOptionId: Record<string, string> = {};
  for (const q of mcqs) {
    const displayed = resolveDisplayedOptionIndices(
      q,
      layout.optionOrderByQuestionId,
      layout.optionOrders
    );
    const chosenOrigIdx = displayed.find((origIdx) =>
      q.optionObjects[origIdx].text.startsWith("Correct-")
    )!;
    answersByOptionId[q.id] = q.optionObjects[chosenOrigIdx].id;
  }

  const summary = evaluateAttempt({
    questions: [...mcqs, written],
    answersByOptionId,
    writtenAnswers: { gw1: "My answer" },
    passingScorePercent: 50,
  });

  assert.equal(summary.mcqCorrectCount, 12);
  assert.equal(summary.mcqIncorrectCount, 0);
  assert.equal(summary.mcqScore, 24);
  assert.equal(summary.mcqPercentage, 100);
  assert.equal(summary.finalScore, null);
  assert.equal(summary.gradingStatus, "awaiting_manual_grading");
});

console.log(`\nALL ${passed} MCQ RANDOMIZER & TWO-PHASE TEST SUITES PASSED`);
