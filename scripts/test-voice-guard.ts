import assert from "node:assert/strict";
import {
  AUDIO_SUSPENDED_MIN_BLOB_BYTES,
  MOBILE_AUDIO_CLIP_COOLDOWN_MS,
  MOBILE_WHISPER_CLIP_DURATION_MS,
  VOCAL_GATE_MIN_RMS,
} from "../lib/proctoring/audio-monitor";
import { applyIsolatedCategoryStrike } from "../lib/proctoring/identity-rules";
import { doesSpeechMatchActiveQuestion } from "../lib/proctoring/speech-monitor";
import {
  extractProctoringQuestionContext,
  parseSpeechCheckJson,
  stripAudioDataUrlPrefix,
  stripAudioMimeType,
} from "../lib/proctoring/voice-guard-utils";

let passed = 0;

function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function run() {
  check("audio capture constants match whisper specification", () => {
    assert.equal(MOBILE_WHISPER_CLIP_DURATION_MS, 3000);
    assert.equal(MOBILE_AUDIO_CLIP_COOLDOWN_MS, 7000);
    assert.equal(VOCAL_GATE_MIN_RMS, 0.0025);
    assert.equal(AUDIO_SUSPENDED_MIN_BLOB_BYTES, 2500);
  });

  check("extractProctoringQuestionContext strips HTML and excludes answer keys", () => {
    const extracted = extractProctoringQuestionContext({
      id: "q1",
      questionText: "<p>What is the <b>chemical symbol</b> for&nbsp;sodium?</p>",
      options: [{ label: "<i>Na</i>" }, { text: "Fe" }, "Gold", "Zinc"],
      correctOptionIndex: 0,
      expectedAnswer: "SECRET_KEY_VALUE",
      explanation: "SECRET_EXPLANATION",
    });
    assert.deepEqual(extracted, {
      text: "What is the chemical symbol for sodium?",
      options: ["Na", "Fe", "Gold", "Zinc"],
    });
    assert.equal("correctOptionIndex" in (extracted as object), false);
    assert.equal("expectedAnswer" in (extracted as object), false);
    assert.equal("explanation" in (extracted as object), false);

    const fromPrompt = extractProctoringQuestionContext({
      prompt: "Which gas is released during photosynthesis?",
      optionObjects: [{ text: "Oxygen" }, { text: "CO2" }],
    });
    assert.deepEqual(fromPrompt, {
      text: "Which gas is released during photosynthesis?",
      options: ["Oxygen", "CO2"],
    });
  });

  check("local matcher triggers on >=2 meaningful words, >=5-char keyword, or ANY full option", () => {
    const qText = "What is the chemical symbol for sodium in a cell?";
    const qOpts = ["Na", "Fe", "Gold", "9.8 m/s"];

    // >= 2 meaningful words (>= 3 chars)
    assert.equal(doesSpeechMatchActiveQuestion("cell symbol", qText, qOpts).matched, true);
    // >= 1 distinctive keyword (>= 5 chars)
    assert.equal(doesSpeechMatchActiveQuestion("sodium", qText, qOpts).matched, true);
    // Short full option texts (even 2-4 chars!)
    assert.equal(doesSpeechMatchActiveQuestion("Na", qText, qOpts).matched, true);
    assert.equal(doesSpeechMatchActiveQuestion("gold", qText, qOpts).matched, true);
    assert.equal(doesSpeechMatchActiveQuestion("it is 9.8", qText, qOpts).matched, true);
    // Single short non-option word (< 5 chars) should NOT trigger alone
    assert.equal(doesSpeechMatchActiveQuestion("cell", qText, qOpts).matched, false);
  });

  check("local matcher rejects unrelated household speech and fillers", () => {
    const qText = "Which force causes a ball to fall toward the Earth?";
    const qOpts = ["Magnetic", "Gravity", "Friction", "9.8 m/s"];

    const unrelated = [
      "bring me tea",
      "turn off the fan",
      "hello",
      "okay",
      "wait",
      "hmm uh um",
      "close the door please",
    ];
    for (const phrase of unrelated) {
      assert.equal(
        doesSpeechMatchActiveQuestion(phrase, qText, qOpts).matched,
        false,
        `Expected unrelated phrase to NOT trigger: "${phrase}"`
      );
    }
  });

  check("single-letter or glue options only trigger when spoken as whole option or explicitly", () => {
    const qText = "Is water wet?";
    const qOpts = ["No", "Yes", "All", "None"];
    assert.equal(doesSpeechMatchActiveQuestion("no wait please", qText, qOpts).matched, false);
    assert.equal(doesSpeechMatchActiveQuestion("no", qText, qOpts).matched, true);
    assert.equal(doesSpeechMatchActiveQuestion("option all", qText, qOpts).matched, true);
  });

  check("strips codec params from MIME types and data URLs", () => {
    assert.equal(stripAudioMimeType("audio/webm;codecs=opus"), "audio/webm");
    assert.equal(stripAudioMimeType("audio/mp4; codecs=mp4a.40.2"), "audio/mp4");
    const parsed = stripAudioDataUrlPrefix(
      "data:audio/ogg;codecs=opus;base64,AAAA",
      "audio/webm"
    );
    assert.equal(parsed.mimeType, "audio/ogg");
    assert.equal(parsed.data, "AAAA");
  });

  check("strips markdown fences and normalizes confidence from check-speech JSON", () => {
    const fenced = [
      "```json",
      '{"isViolation":true,"transcript":"gravity","matchedContent":["Gravity"],"confidence":72,"reason":"heard option"}',
      "```",
    ].join("\n");
    const res = parseSpeechCheckJson(fenced);
    assert.equal(res.isViolation, true);
    assert.equal(res.transcript, "gravity");
    assert.deepEqual(res.matchedTerms, ["Gravity"]);
    assert.equal(res.confidence, 0.72);
    assert.equal(res.reason, "heard option");
  });

  check("voice_context tracks an isolated 3/3 counter and terminates independently", () => {
    let strikes = {
      head_pose: 2,
      multiple_people: 2,
      unauthorized_person: 0,
      voice_context: 0,
      screen_security: 0,
      electronic_device: 0,
    };
    let r = applyIsolatedCategoryStrike(strikes, "voice_context", 3);
    strikes = r.nextMap;
    assert.equal(r.nextCount, 1);
    assert.equal(r.isTerminated, false);

    r = applyIsolatedCategoryStrike(strikes, "voice_context", 3);
    strikes = r.nextMap;
    assert.equal(r.nextCount, 2);
    assert.equal(r.isTerminated, false);

    r = applyIsolatedCategoryStrike(strikes, "voice_context", 3);
    strikes = r.nextMap;
    assert.equal(r.nextCount, 3);
    assert.equal(r.isTerminated, true);
    assert.equal(strikes.head_pose, 2);
    assert.equal(strikes.multiple_people, 2);
  });

  console.log(`\nALL ${passed} VOICE GUARD TESTS PASSED.`);
}

run();
