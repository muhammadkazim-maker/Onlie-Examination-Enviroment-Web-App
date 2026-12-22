import assert from "node:assert/strict";
import {
  AUDIO_SAMPLE_INTERVAL_MS,
  AUDIO_SUSPENDED_FALLBACK_INTERVAL_MS,
  AUDIO_SUSPENDED_MIN_BLOB_BYTES,
  BOOSTED_CLIP_MIN_RMS,
  BURST_AUDIO_BITS_PER_SECOND,
  BURST_MAX_CLIP_MS,
  BURST_MIN_SPEECH_MS,
  BURST_SILENCE_STOP_MS,
  BURST_SUSPENDED_CLIP_MS,
} from "@/lib/proctoring/audio-monitor";
import {
  createFaceAbsenceTracker,
  evaluateFaceAbsenceTick,
  FACE_ABSENCE_RESUME_GRACE_MS,
  FACE_ABSENCE_STARTUP_GRACE_MS,
  FACE_FRAME_BLACK_LUMA_THRESHOLD,
  FACE_OUT_OF_FRAME_COOLDOWN_MS,
  FACE_OUT_OF_FRAME_MESSAGE,
  FACE_OUT_OF_FRAME_MIN_MS,
  FACE_OUT_OF_FRAME_MIN_TICKS,
  FACE_OUT_OF_FRAME_TITLE,
  matchInterimSpeechInstant,
} from "@/lib/proctoring/face-absence-guard";
import {
  FACE_DESKTOP_INTERVAL_MS,
  FACE_MOBILE_INTERVAL_MS,
} from "@/lib/proctoring/head-gaze-tracker";
import { applyIsolatedCategoryStrike } from "@/lib/proctoring/identity-rules";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test("1. face_out_of_frame ignores 1-2 dropped frames (<240ms) and fires at >=3 ticks & >=240ms", () => {
  let state = createFaceAbsenceTracker();

  const t1 = evaluateFaceAbsenceTick(state, {
    faceCount: 0,
    meanFrameLuma: 85,
    nowPerfMs: 1000,
  });
  assert.equal(t1.isAbsent, true);
  assert.equal(t1.shouldTrigger, false);
  assert.equal(t1.absentTicks, 1);
  assert.equal(t1.absentMs, 0);
  state = t1.nextState;

  const t2 = evaluateFaceAbsenceTick(state, {
    faceCount: 0,
    meanFrameLuma: 85,
    nowPerfMs: 1120,
  });
  assert.equal(t2.isAbsent, true);
  assert.equal(t2.shouldTrigger, false);
  assert.equal(t2.absentTicks, 2);
  assert.equal(t2.absentMs, 120);
  state = t2.nextState;

  // 3rd tick too early (<240ms) must NOT fire yet
  const t3Early = evaluateFaceAbsenceTick(state, {
    faceCount: 0,
    meanFrameLuma: 85,
    nowPerfMs: 1200,
  });
  assert.equal(t3Early.isAbsent, true);
  assert.equal(t3Early.shouldTrigger, false);
  assert.equal(t3Early.absentTicks, 3);
  assert.equal(t3Early.absentMs, 200);
  state = t3Early.nextState;

  // Next tick crosses >= 240ms -> triggers sub-0.5s!
  const t4Fire = evaluateFaceAbsenceTick(state, {
    faceCount: 0,
    meanFrameLuma: 85,
    nowPerfMs: 1260,
  });
  assert.equal(t4Fire.isAbsent, true);
  assert.equal(t4Fire.shouldTrigger, true);
  assert.ok(t4Fire.absentTicks >= FACE_OUT_OF_FRAME_MIN_TICKS);
  assert.ok(t4Fire.absentMs >= FACE_OUT_OF_FRAME_MIN_MS);
  assert.ok(t4Fire.absentMs < 500);
});

test("2. face_out_of_frame triggers on covered/black camera frame (meanLuma < 10)", () => {
  let state = createFaceAbsenceTracker();

  for (const nowPerfMs of [2000, 2090, 2180, 2260]) {
    const res = evaluateFaceAbsenceTick(state, {
      faceCount: 1, // stale face box shouldn't mask covered/black lens
      meanFrameLuma: FACE_FRAME_BLACK_LUMA_THRESHOLD - 1,
      nowPerfMs,
    });
    assert.equal(res.isFrameBlackOrCovered, true);
    assert.equal(res.isAbsent, true);
    state = res.nextState;
    if (nowPerfMs === 2260) {
      assert.equal(res.shouldTrigger, true);
    } else {
      assert.equal(res.shouldTrigger, false);
    }
  }
});

test("3. face_out_of_frame resets immediately when face reappears", () => {
  let state = createFaceAbsenceTracker();
  state = evaluateFaceAbsenceTick(state, {
    faceCount: 0,
    meanFrameLuma: 90,
    nowPerfMs: 3000,
  }).nextState;
  state = evaluateFaceAbsenceTick(state, {
    faceCount: 0,
    meanFrameLuma: 90,
    nowPerfMs: 3100,
  }).nextState;
  assert.equal(state.absentTicks, 2);

  const back = evaluateFaceAbsenceTick(state, {
    faceCount: 1,
    meanFrameLuma: 90,
    nowPerfMs: 3175,
  });
  assert.equal(back.isAbsent, false);
  assert.equal(back.shouldTrigger, false);
  assert.equal(back.nextState.absentTicks, 0);
  assert.equal(back.nextState.absentSincePerfMs, null);
});

test("4. face_out_of_frame uses strictly isolated 3/3 counter (no cross-category termination)", () => {
  let map = {
    head_pose: 2,
    face_out_of_frame: 0,
    multiple_people: 2,
    unauthorized_person: 2,
    voice_context: 2,
    screen_security: 0,
    electronic_device: 0,
  };

  const s1 = applyIsolatedCategoryStrike(map, "face_out_of_frame", 3);
  assert.equal(s1.nextCount, 1);
  assert.equal(s1.isTerminated, false);
  assert.equal(s1.nextMap.head_pose, 2);
  assert.equal(s1.nextMap.multiple_people, 2);
  assert.equal(s1.nextMap.unauthorized_person, 2);
  assert.equal(s1.nextMap.voice_context, 2);
  map = s1.nextMap;

  const s2 = applyIsolatedCategoryStrike(map, "face_out_of_frame", 3);
  assert.equal(s2.nextCount, 2);
  assert.equal(s2.isTerminated, false);
  map = s2.nextMap;

  // All 5 visual/voice categories at 2/3 must NOT terminate!
  assert.equal(map.head_pose, 2);
  assert.equal(map.face_out_of_frame, 2);
  assert.equal(map.multiple_people, 2);
  assert.equal(map.unauthorized_person, 2);
  assert.equal(map.voice_context, 2);

  // Only the 3rd strike of face_out_of_frame terminates
  const s3 = applyIsolatedCategoryStrike(map, "face_out_of_frame", 3);
  assert.equal(s3.nextCount, 3);
  assert.equal(s3.isTerminated, true);
  assert.equal(s3.nextMap.head_pose, 2);
});

test("5. interim SpeechRecognition single-word match triggers synchronously (zero await/debounce)", () => {
  let triggeredWord = "";
  let triggeredCount = 0;

  // Call and assert IMMEDIATELY in same synchronous stack frame!
  const result = matchInterimSpeechInstant(
    "mitochondria",
    "Which organelle is the powerhouse of the cell?",
    ["Ribosome", "Mitochondria", "Nucleus", "Golgi apparatus"],
    (word) => {
      triggeredWord = word;
      triggeredCount += 1;
    }
  );

  assert.equal(result.matched, true);
  assert.equal(result.triggeredSynchronously, true);
  assert.equal(triggeredCount, 1);
  assert.ok(triggeredWord.toLowerCase().includes("mitochondria"));
});

test("6. ultra-fast timing, copy, and burst audio constants match specification", () => {
  assert.equal(FACE_DESKTOP_INTERVAL_MS, 75);
  assert.equal(FACE_MOBILE_INTERVAL_MS, 85);
  assert.equal(FACE_OUT_OF_FRAME_MIN_TICKS, 3);
  assert.equal(FACE_OUT_OF_FRAME_MIN_MS, 240);
  assert.equal(FACE_OUT_OF_FRAME_COOLDOWN_MS, 4000);
  assert.equal(FACE_ABSENCE_STARTUP_GRACE_MS, 1500);
  assert.equal(FACE_ABSENCE_RESUME_GRACE_MS, 800);
  assert.equal(FACE_FRAME_BLACK_LUMA_THRESHOLD, 10);
  assert.equal(FACE_OUT_OF_FRAME_TITLE, "Face Out of Frame Detected");
  assert.equal(
    FACE_OUT_OF_FRAME_MESSAGE,
    "Your face disappeared from the camera frame. Stay clearly visible in front of the camera throughout the exam."
  );

  assert.equal(AUDIO_SAMPLE_INTERVAL_MS, 40);
  assert.equal(BOOSTED_CLIP_MIN_RMS, 0.006);
  assert.equal(BURST_MIN_SPEECH_MS, 650);
  assert.equal(BURST_SILENCE_STOP_MS, 220);
  assert.equal(BURST_MAX_CLIP_MS, 1100);
  assert.equal(BURST_AUDIO_BITS_PER_SECOND, 16_000);
  assert.equal(BURST_SUSPENDED_CLIP_MS, 1200);
  assert.equal(AUDIO_SUSPENDED_FALLBACK_INTERVAL_MS, 1200);
  assert.equal(AUDIO_SUSPENDED_MIN_BLOB_BYTES, 1200);
});

console.log(`\nALL ${passed} ULTRA-FAST PROCTORING TESTS PASSED.`);
