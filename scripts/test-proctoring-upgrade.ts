import assert from "node:assert/strict";
import {
  IDENTITY_RECHECK_DELAY_MS,
  applyIsolatedCategoryStrike,
  buildReferenceFaceStorageKey,
  decideIdentityVerificationAction,
  evaluateIdentityQualityGate,
  evaluateMultiAngleLocalMatch,
} from "../lib/proctoring/identity-rules";
import { filterDistinctValidFaces } from "../lib/proctoring/head-gaze-tracker";
import {
  AUDIO_CALIBRATION_DURATION_MS,
  evaluateSpeechBandGate,
  MOBILE_VOCAL_GATE_SUSTAINED_MS,
  MOBILE_WHISPER_CLIP_DURATION_MS,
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

  check("live quality gate allows up to 26°/24°/18° and motion < 0.055, rejects beyond", () => {
    assert.equal(
      evaluateIdentityQualityGate(
        { ...cleanRef, yawDeg: 26, pitchDeg: 24, rollDeg: 18, centerMotionDelta: 0.054, averageLuma: 35 },
        "live"
      ).passed,
      true
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, yawDeg: 27 }, "live").passed,
      false
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, pitchDeg: 25 }, "live").passed,
      false
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, rollDeg: 19 }, "live").passed,
      false
    );
    assert.equal(
      evaluateIdentityQualityGate({ ...cleanRef, centerMotionDelta: 0.055 }, "live").passed,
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

  check("identity gate fires immediate strike at confidence >= 0.76 on 1st check", () => {
    assert.equal(IDENTITY_RECHECK_DELAY_MS, 150);
    const res = decideIdentityVerificationAction({
      isSamePerson: false,
      confidence: 0.76,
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

  check("identity gate triggers 1 fast re-check for borderline 0.65..0.75", () => {
    const first = decideIdentityVerificationAction({
      isSamePerson: false,
      confidence: 0.7,
      isConfirmationRecheck: false,
    });
    assert.equal(first.action, "recheck");

    const confirmed = decideIdentityVerificationAction({
      isSamePerson: false,
      confidence: 0.66,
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

  check("identity gate passes when confidence < 0.65 or isSamePerson === true", () => {
    assert.equal(
      decideIdentityVerificationAction({ isSamePerson: false, confidence: 0.64 }).action,
      "pass"
    );
    assert.equal(
      decideIdentityVerificationAction({ isSamePerson: true, confidence: 0.95 }).action,
      "pass"
    );
  });

  check("multi-angle local match evaluates minDist across all 5 pose descriptors", () => {
    const makeVec = (val: number) => new Array<number>(128).fill(val);
    const refPoses = [makeVec(0.0), makeVec(0.04), makeVec(0.08)];
    // Distance to 0.08 is 0.0 (match) even though distance to 0.0 is ~0.905
    const matched = evaluateMultiAngleLocalMatch(makeVec(0.08), refPoses);
    assert.equal(matched.action, "match");
    assert.equal(matched.bestIndex, 2);

    // Distance = sqrt(128 * 0.05^2) = 0.5657 => borderline (0.54 <= d < 0.62)
    const borderline = evaluateMultiAngleLocalMatch(makeVec(0.13), refPoses);
    assert.equal(borderline.action, "borderline");

    // Distance = sqrt(128 * 0.06^2) = 0.6788 => clear mismatch (>= 0.62)
    const mismatch = evaluateMultiAngleLocalMatch(makeVec(0.14), refPoses);
    assert.equal(mismatch.action, "mismatch");
  });

  check("multi-face filter accepts >= 2.5% area or >= 4% width, rejects IoU > 0.45 and zero-size boxes", () => {
    const primary = { box: { minX: 0.2, minY: 0.2, maxX: 0.6, maxY: 0.7, area: 0.2 } }; // area 0.20
    const dupHighIou = { box: { minX: 0.22, minY: 0.21, maxX: 0.58, maxY: 0.69, area: 0.1728 } }; // IoU > 0.45
    const peekerArea = { box: { minX: 0.78, minY: 0.2, maxX: 0.85, maxY: 0.29, area: 0.0063 } }; // 3.15% of primary (>=2.5%)
    const peekerWidth = { box: { minX: 0.02, minY: 0.02, maxX: 0.065, maxY: 0.09, area: 0.00315 } }; // width 4.5% (>=4%)
    const zeroBox = { box: { minX: 0.5, minY: 0.5, maxX: 0.5, maxY: 0.6, area: 0 } };
    const tinyNoise = { box: { minX: 0.9, minY: 0.9, maxX: 0.92, maxY: 0.92, area: 0.0004 } };

    const kept = filterDistinctValidFaces([
      primary,
      dupHighIou,
      peekerArea,
      peekerWidth,
      zeroBox,
      tinyNoise,
    ]);
    assert.equal(kept.length, 3);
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

  check("whisper speech-band gate uses max(0.0025, floor * 1.35) and ultra-fast timing", () => {
    assert.equal(VOCAL_GATE_MIN_RMS, 0.0025);
    assert.equal(VOCAL_GATE_FLOOR_MULTIPLIER, 1.35);
    assert.equal(MOBILE_VOCAL_GATE_SUSTAINED_MS, 90);
    assert.equal(AUDIO_CALIBRATION_DURATION_MS, 1500);
    assert.equal(MOBILE_WHISPER_CLIP_DURATION_MS, 3000);

    const lowFloor = evaluateSpeechBandGate(0.0024, 0.001);
    assert.equal(lowFloor.threshold, VOCAL_GATE_MIN_RMS);
    assert.equal(lowFloor.isActive, false);

    const lowFloorActive = evaluateSpeechBandGate(0.0029, 0.001);
    assert.equal(lowFloorActive.isActive, true);

    const higherFloor = evaluateSpeechBandGate(0.013, 0.01);
    assert.ok(Math.abs(higherFloor.threshold - 0.01 * VOCAL_GATE_FLOOR_MULTIPLIER) < 1e-6);
    assert.equal(higherFloor.isActive, false);

    const higherFloorActive = evaluateSpeechBandGate(0.014, 0.01);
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

  check("ignores fillers, stop words, and single short words (< 5 chars)", () => {
    assert.equal(doesSpeechMatchActiveQuestion("hmm uh okay", qText, qOpts).matched, false);
    assert.equal(doesSpeechMatchActiveQuestion("cough sigh wait", qText, qOpts).matched, false);
    assert.equal(doesSpeechMatchActiveQuestion("ball", qText, qOpts).matched, false);
    assert.equal(doesSpeechMatchActiveQuestion("fall", qText, qOpts).matched, false);
  });

  check("triggers on >= 2 distinct meaningful words (>= 3 chars)", () => {
    const res = doesSpeechMatchActiveQuestion("ball fall", qText, qOpts);
    assert.equal(res.matched, true);
  });

  check("triggers on 1 distinctive domain/long word (>= 5 chars)", () => {
    assert.equal(doesSpeechMatchActiveQuestion("force", qText, qOpts).matched, true);
    assert.equal(doesSpeechMatchActiveQuestion("gravity", qText, qOpts).matched, true);
    assert.equal(doesSpeechMatchActiveQuestion("friction", qText, qOpts).matched, true);
  });

  check("triggers on exact numeric/formula option match", () => {
    const res = doesSpeechMatchActiveQuestion("it is 9.8", qText, qOpts);
    assert.equal(res.matched, true);
  });

  check("strictly ignores non-exam wake phrases without active question/option words", () => {
    // Helper remains exported for backward compatibility
    assert.ok(detectCheatingOrAssistantPhrase("hey siri help"));
    // Voice Guard MUST NOT trigger unless spoken audio contains active question/option content
    assert.equal(
      doesSpeechMatchActiveQuestion("hey siri what is this", qText, qOpts).matched,
      false
    );
    assert.equal(
      doesSpeechMatchActiveQuestion("hey google solve this", qText, qOpts).matched,
      false
    );
    assert.equal(
      doesSpeechMatchActiveQuestion("ask chatgpt for help", qText, qOpts).matched,
      false
    );
    // Wake phrase WITH active option/question content MUST still trigger
    assert.equal(
      doesSpeechMatchActiveQuestion("hey siri is it gravity", qText, qOpts).matched,
      true
    );
  });

  console.log(`\nALL ${passed} PROCTORING UPGRADE TESTS PASSED.`);
}

run();
