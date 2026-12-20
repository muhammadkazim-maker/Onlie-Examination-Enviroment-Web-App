import assert from "node:assert/strict";
import {
  applyIsolatedCategoryStrike,
  buildReferenceFaceStorageKey,
  decideIdentityVerificationAction,
  evaluateIdentityQualityGate,
} from "../lib/proctoring/identity-rules";
import {
  evaluateSpeechBandGate,
  updateAmbientSpeechFloorDownward,
  VOCAL_GATE_FLOOR_MULTIPLIER,
  VOCAL_GATE_MIN_RMS,
} from "../lib/proctoring/audio-monitor";
import {
  detectCheatingOrAssistantPhrase,
  doesSpeechMatchActiveQuestion,
} from "../lib/proctoring/speech-monitor";

function run() {
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  check("reference storage key includes examId, attemptId, and userId", () => {
    const k1 = buildReferenceFaceStorageKey("exam1", "att1", "user1");
    const k2 = buildReferenceFaceStorageKey("exam1", "att2", "user1");
    const k3 = buildReferenceFaceStorageKey("exam1", "att1", "user2");
    assert.notEqual(k1, k2);
    assert.notEqual(k1, k3);
    assert.ok(k1.includes("exam1"));
    assert.ok(k1.includes("att1"));
    assert.ok(k1.includes("user1"));
  });

  const cleanRef = {
    faceCount: 1,
    isClipped: false,
    yawDeg: 4,
    pitchDeg: -5,
    rollDeg: 2,
    faceBoxWidth: 0.22,
    centerMotionDelta: 0.01,
    averageLuma: 110,
  };

  check("reference quality gate passes clean frontal well-lit face", () => {
    assert.equal(evaluateIdentityQualityGate(cleanRef, "reference").passed, true);
  });

  check("reference quality gate rejects |yaw| > 12°", () => {
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, yawDeg: 13 }, "reference").passed,
      false
    );
  });

  check("reference quality gate rejects |pitch| > 12°", () => {
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, pitchDeg: -13 }, "reference").passed,
      false
    );
  });

  check("reference quality gate rejects face width < 14%", () => {
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, faceBoxWidth: 0.13 }, "reference").passed,
      false
    );
  });

  check("live quality gate allows up to 22°/20°/18° and rejects beyond", () => {
    assert.equal(
      evaluateIdentityQualityGate(
        { ...cleanRef, yawDeg: 22, pitchDeg: 20, rollDeg: 18, centerMotionDelta: 0.029, averageLuma: 35 },
        "live"
      ).passed,
      true
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, yawDeg: 23 }, "live").passed,
      false
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, pitchDeg: 21 }, "live").passed,
      false
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, rollDeg: 19 }, "live").passed,
      false
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, centerMotionDelta: 0.03 }, "live").passed,
      false
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, averageLuma: 34.9 }, "live").passed,
      false
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, isClipped: true }, "live").passed,
      false
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, faceCount: 2 }, "live").passed,
      false
    );
  });

  check("identity gate fires immediate strike at confidence >= 0.86", () => {
    const res = decideIdentityVerificationAction({
      isSamePerson: false,
      confidence: 0.86,
      isConfirmationRecheck: false,
    });
    assert.equal(res.action, "strike");
    assert.equal(res.isSamePerson, false);
  });

  check("identity gate normalizes percentage confidence (> 1)", () => {
    const res = decideIdentityVerificationAction({
      isSamePerson: false,
      confidence: 92,
      isConfirmationRecheck: false,
    });
    assert.equal(res.action, "strike");
    assert.equal(res.normalizedConfidence, 0.92);
  });

  check("identity gate triggers 1 re-check for borderline 0.70..0.85", () => {
    const first = decideIdentityVerificationAction({
      isSamePerson: false,
      confidence: 0.78,
      isConfirmationRecheck: false,
    });
    assert.equal(first.action, "recheck");

    const confirmed = decideIdentityVerificationAction({
      isSamePerson: false,
      confidence: 0.72,
      isConfirmationRecheck: true,
    });
    assert.equal(confirmed.action, "strike");

    const cleared = decideIdentityVerificationAction({
      isSamePerson: true,
      confidence: 0.91,
      isConfirmationRecheck: true,
    });
    assert.equal(cleared.action, "pass");
  });

  check("identity gate passes when confidence < 0.70 or isSamePerson === true", () => {
    assert.equal(
      decideIdentityVerificationAction({ isSamePerson: false, confidence: 0.69 }).action,
      "pass"
    );
    assert.equal(
      decideIdentityVerificationAction({ isSamePerson: true, confidence: 0.95 }).action,
      "pass"
    );
  });

  check("multiple_people=2/3 AND unauthorized_person=2/3 does NOT terminate", () => {
    let state = {
      head_pose: 0,
      multiple_people: 0,
      unauthorized_person: 0,
      voice_context: 0,
      screen_security: 0,
      electronic_device: 0,
    };

    let res = applyIsolatedCategoryStrike(state, "multiple_people", 3);
    state = res.nextMap;
    assert.equal(res.nextCount, 1);
    assert.equal(res.isTerminated, false);

    res = applyIsolatedCategoryStrike(state, "multiple_people", 3);
    state = res.nextMap;
    assert.equal(res.nextCount, 2);
    assert.equal(res.isTerminated, false);

    res = applyIsolatedCategoryStrike(state, "unauthorized_person", 3);
    state = res.nextMap;
    assert.equal(res.nextCount, 1);
    assert.equal(res.isTerminated, false);

    res = applyIsolatedCategoryStrike(state, "unauthorized_person", 3);
    state = res.nextMap;
    assert.equal(res.nextCount, 2);
    assert.equal(state.multiple_people, 2);
    assert.equal(state.unauthorized_person, 2);
    assert.equal(res.isTerminated, false);

    res = applyIsolatedCategoryStrike(state, "unauthorized_person", 3);
    state = res.nextMap;
    assert.equal(res.nextCount, 3);
    assert.equal(state.multiple_people, 2);
    assert.equal(res.isTerminated, true);
  });

  check("speech-band gate uses max(0.018, floor * 2.3)", () => {
    const lowFloor = evaluateSpeechBandGate(0.017, 0.005);
    assert.equal(lowFloor.threshold, VOCAL_GATE_MIN_RMS);
    assert.equal(lowFloor.isActive, false);

    const lowFloorActive = evaluateSpeechBandGate(0.02, 0.005);
    assert.equal(lowFloorActive.isActive, true);

    const higherFloor = evaluateSpeechBandGate(0.03, 0.015);
    assert.ok(Math.abs(higherFloor.threshold - 0.015 * VOCAL_GATE_FLOOR_MULTIPLIER) < 1e-6);
    assert.equal(higherFloor.isActive, false);

    const higherFloorActive = evaluateSpeechBandGate(0.04, 0.015);
    assert.equal(higherFloorActive.isActive, true);
  });

  check("ambient floor adapts gently downward only (never upward)", () => {
    const floor = 0.015;
    assert.equal(updateAmbientSpeechFloorDownward(floor, 0.05), floor);
    const lowered = updateAmbientSpeechFloorDownward(floor, 0.005);
    assert.ok(lowered < floor);
    assert.ok(lowered > 0.005);
  });

  const qText = "Which force causes a ball to fall toward the Earth?";
  const qOpts = ["Magnetic", "Gravity", "Friction", "9.8 m/s"];

  check("ignores fillers, stop words, and single short words (< 7 chars)", () => {
    assert.equal(doesSpeechMatchActiveQuestion("hmm uh okay", qText, qOpts).matched, false);
    assert.equal(doesSpeechMatchActiveQuestion("cough sigh wait", qText, qOpts).matched, false);
    assert.equal(doesSpeechMatchActiveQuestion("ball", qText, qOpts).matched, false);
    assert.equal(doesSpeechMatchActiveQuestion("force", qText, qOpts).matched, false);
  });

  check("triggers on >= 2 distinct meaningful words (>= 4 chars)", () => {
    const res = doesSpeechMatchActiveQuestion("ball force", qText, qOpts);
    assert.equal(res.matched, true);
  });

  check("triggers on 1 distinctive domain/long word (>= 7 chars)", () => {
    const res = doesSpeechMatchActiveQuestion("gravity", qText, qOpts);
    assert.equal(res.matched, true);
    assert.equal(doesSpeechMatchActiveQuestion("friction", qText, qOpts).matched, true);
  });

  check("triggers on exact numeric/formula option match", () => {
    const res = doesSpeechMatchActiveQuestion("it is 9.8", qText, qOpts);
    assert.equal(res.matched, true);
  });

  check("triggers on cheating, help-seeking, and AI assistant wake phrases", () => {
    assert.ok(detectCheatingOrAssistantPhrase("what is the answer"));
    assert.ok(detectCheatingOrAssistantPhrase("tell me the answer please"));
    assert.ok(detectCheatingOrAssistantPhrase("which option should I pick"));
    assert.ok(detectCheatingOrAssistantPhrase("is it option b"));
    assert.ok(detectCheatingOrAssistantPhrase("hey google solve this"));
    assert.ok(detectCheatingOrAssistantPhrase("hey siri help"));
    assert.ok(detectCheatingOrAssistantPhrase("ask chatgpt"));
    assert.ok(detectCheatingOrAssistantPhrase("hey gemini"));
    assert.equal(
      doesSpeechMatchActiveQuestion("hey siri what is this", qText, qOpts).matched,
      true
    );
  });

  console.log(`\nALL ${passed} PROCTORING UPGRADE TESTS PASSED.`);
}

run();
