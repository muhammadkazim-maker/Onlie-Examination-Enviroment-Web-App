import assert from "node:assert/strict";
import { getSecuritySettingsFromExam } from "../lib/exam-grading";
import {
  VOCAL_GATE_FLOOR_MULTIPLIER,
  VOCAL_GATE_MIN_RMS,
  MOBILE_VOCAL_GATE_SUSTAINED_MS,
  evaluateSpeechBandGate,
} from "../lib/proctoring/audio-monitor";
import { purgeExamFromLocalStore } from "../lib/teacher-portal-repo";
import type { LocalDevStoreData } from "../types/teacher-portal";

function run() {
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  check("getSecuritySettingsFromExam defaults voice detection to true for legacy exams", () => {
    assert.equal(getSecuritySettingsFromExam(null).enableVoiceDetection, true);
    assert.equal(getSecuritySettingsFromExam({}).enableVoiceDetection, true);
    assert.equal(getSecuritySettingsFromExam({ securitySettings: {} }).enableVoiceDetection, true);
  });

  check("getSecuritySettingsFromExam respects legacy voice aliases and explicit false", () => {
    assert.equal(
      getSecuritySettingsFromExam({
        securitySettings: { voiceViolationDetection: false },
      }).enableVoiceDetection,
      false
    );
    assert.equal(
      getSecuritySettingsFromExam({
        securitySettings: { voiceMonitoring: false },
      }).enableVoiceDetection,
      false
    );
    assert.equal(
      getSecuritySettingsFromExam({
        securitySettings: { enableVoiceDetection: false, voiceMonitoring: true },
      }).enableVoiceDetection,
      false
    );
    assert.equal(
      getSecuritySettingsFromExam({
        securitySettings: { enableVoiceDetection: true },
      }).enableVoiceDetection,
      true
    );
  });

  check("voice VAD gate uses tightened whisper constants (0.0025, 1.35x, 90ms)", () => {
    assert.equal(VOCAL_GATE_MIN_RMS, 0.0025);
    assert.equal(VOCAL_GATE_FLOOR_MULTIPLIER, 1.35);
    assert.equal(MOBILE_VOCAL_GATE_SUSTAINED_MS, 90);
    assert.equal(evaluateSpeechBandGate(0.0026, 0.001).isActive, true);
    assert.equal(evaluateSpeechBandGate(0.002, 0.001).isActive, false);
  });

  check("purgeExamFromLocalStore cleanly removes exam, attempts, violations, grades, finalizations, and notifications without affecting other exams", () => {
    const store: LocalDevStoreData = {
      classes: [],
      students: [],
      demoExams: [
        { id: "exam_drop", title: "Drop Me" } as LocalDevStoreData["demoExams"][number],
        { id: "exam_keep", title: "Keep Me" } as LocalDevStoreData["demoExams"][number],
      ],
      demoAttempts: [
        { id: "att_drop_1", examId: "exam_drop" } as LocalDevStoreData["demoAttempts"][number],
        { id: "att_keep_1", examId: "exam_keep" } as LocalDevStoreData["demoAttempts"][number],
      ],
      demoViolations: [
        { id: "vio_drop_1", examId: "exam_drop" } as LocalDevStoreData["demoViolations"][number],
        { id: "vio_keep_1", examId: "exam_keep" } as LocalDevStoreData["demoViolations"][number],
      ],
      writtenGradesByAttempt: {
        att_drop_1: {},
        att_remote_drop: {},
        att_keep_1: {},
      },
      attemptFinalizations: {
        att_drop_1: {
          gradingStatus: "finalized",
          resultReleaseStatus: "released",
          finalScore: 0,
          finalPercentage: 0,
          finalPassed: false,
          finalizedAt: "2026-01-01T00:00:00Z",
          finalizedBy: "t1",
          mcqScore: 0,
          mcqMaxMarks: 0,
          mcqPercentage: 0,
          writtenMarksAwarded: 0,
          writtenMaxMarks: 0,
        },
        att_remote_drop: {
          gradingStatus: "finalized",
          resultReleaseStatus: "released",
          finalScore: 0,
          finalPercentage: 0,
          finalPassed: false,
          finalizedAt: "2026-01-01T00:00:00Z",
          finalizedBy: "t1",
          mcqScore: 0,
          mcqMaxMarks: 0,
          mcqPercentage: 0,
          writtenMarksAwarded: 0,
          writtenMaxMarks: 0,
        },
        att_keep_1: {
          gradingStatus: "finalized",
          resultReleaseStatus: "released",
          finalScore: 0,
          finalPercentage: 0,
          finalPassed: false,
          finalizedAt: "2026-01-01T00:00:00Z",
          finalizedBy: "t1",
          mcqScore: 0,
          mcqMaxMarks: 0,
          mcqPercentage: 0,
          writtenMarksAwarded: 0,
          writtenMaxMarks: 0,
        },
      },
      notifications: [
        {
          id: "n1",
          title: "Old",
          message: "Old",
          type: "system",
          read: false,
          createdAt: "2026-01-01T00:00:00Z",
          href: "/teacher/exams/exam_drop/attempts/att_drop_1",
        },
        {
          id: "n2",
          title: "Student Old",
          message: "Old",
          type: "system",
          read: false,
          createdAt: "2026-01-01T00:00:00Z",
          href: "/student/exam/exam_drop",
        },
        {
          id: "n3",
          title: "Keep",
          message: "Keep",
          type: "system",
          read: false,
          createdAt: "2026-01-01T00:00:00Z",
          href: "/teacher/exams/exam_keep",
        },
      ],
      demoLoaded: true,
      updatedAt: "2026-01-01T00:00:00Z",
    };

    const next = purgeExamFromLocalStore(store, "exam_drop", ["att_remote_drop"]);
    assert.deepEqual(next.demoExams.map((e) => e.id), ["exam_keep"]);
    assert.deepEqual(next.demoAttempts.map((a) => a.id), ["att_keep_1"]);
    assert.deepEqual(next.demoViolations.map((v) => v.id), ["vio_keep_1"]);
    assert.deepEqual(Object.keys(next.writtenGradesByAttempt), ["att_keep_1"]);
    assert.deepEqual(Object.keys(next.attemptFinalizations), ["att_keep_1"]);
    assert.deepEqual(next.notifications.map((n) => n.id), ["n3"]);
  });

  console.log(`\nALL ${passed} TARGETED FIX TESTS PASSED.`);
}

run();
