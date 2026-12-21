import assert from "node:assert/strict";
import {
  FACE_PROFILE_SCHEMA_VERSION,
  FACE_PROFILE_STORAGE_PREFIX,
  FRESH_REGISTRATION_WINDOW_MS,
  getStudentFaceProfile,
  hasStudentFaceProfile,
  isFreshFaceRegistration,
  normalizeFaceProfileKey,
  saveStudentFaceProfile,
  saveStudentFaceProfileSync,
  transitionRegistrationPhase,
} from "../lib/proctoring/face-registration-store";

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  has(key: string): boolean {
    return this.map.has(key);
  }
}

function makeDescriptor(seed: number): number[] {
  return Array.from({ length: 128 }, (_, i) => Number(((i + seed) * 0.001).toFixed(4)));
}

async function main() {
  let passed = 0;

  // Test 1: Strict phase state machine — stopping camera NEVER reverts to "intro"
  {
    let phase = transitionRegistrationPhase("intro", "start_camera", false);
    assert.equal(phase, "capturing");

    phase = transitionRegistrationPhase(phase, "step5_completed", true);
    assert.equal(phase, "saving");

    // Stopping camera tracks during saving or after completion must NOT revert to intro
    assert.equal(transitionRegistrationPhase(phase, "stream_stopped", true), "saving");
    assert.equal(transitionRegistrationPhase(phase, "cancel_camera", true), "saving");
    assert.equal(transitionRegistrationPhase(phase, "detection_tick", true), "saving");

    phase = transitionRegistrationPhase(phase, "save_succeeded", true);
    assert.equal(phase, "completed");

    assert.equal(transitionRegistrationPhase(phase, "stream_stopped", true), "completed");
    assert.equal(transitionRegistrationPhase(phase, "cancel_camera", true), "completed");
    assert.equal(transitionRegistrationPhase(phase, "detection_tick", true), "completed");
    assert.equal(transitionRegistrationPhase(phase, "start_camera", true), "completed");
    assert.equal(transitionRegistrationPhase(phase, "camera_started", true), "completed");

    // Only explicit redo_setup resets back to intro
    assert.equal(transitionRegistrationPhase(phase, "redo_setup", true), "intro");
    passed += 1;
    console.log("PASS Test 1: Phase state machine locks completed/saving against stream_stopped");
  }

  // Test 2: Save 5-pose bundle locally first + schema-error fallback on remote DB
  {
    const local = new MemoryStorage();
    const session = new MemoryStorage();
    const storages = [local, session];
    const now = 1_760_000_000_000;
    const rawUid = "  student-uid-42  ";
    const cleanUid = normalizeFaceProfileKey(rawUid);
    assert.equal(cleanUid, "student-uid-42");

    let primaryCalled = false;
    let fallbackCalled = false;

    const result = await saveStudentFaceProfile(
      rawUid,
      {
        photoDataUrl: "data:image/jpeg;base64,straight",
        faceDescriptor: makeDescriptor(1),
        confidence: 0.94,
        registeredAt: now,
        poses: {
          straight: { photoDataUrl: "data:image/jpeg;base64,straight", descriptor: makeDescriptor(1) },
          left: { photoDataUrl: "data:image/jpeg;base64,left", descriptor: makeDescriptor(2) },
          right: { photoDataUrl: "data:image/jpeg;base64,right", descriptor: makeDescriptor(3) },
          up: { photoDataUrl: "data:image/jpeg;base64,up", descriptor: makeDescriptor(4) },
          down: { photoDataUrl: "data:image/jpeg;base64,down", descriptor: makeDescriptor(5) },
        },
        neutralBaseline: { yawDeg: 0.2, pitchDeg: -0.4, ratio: 0.5, verticalRatio: 0.5 },
      },
      {
        storages,
        persistRemote: async () => {
          primaryCalled = true;
          const err = Object.assign(new Error("Could not find column face_poses in schema cache"), {
            code: "PGRST204",
          });
          throw err;
        },
        persistRemoteFallback: async (bundle) => {
          fallbackCalled = true;
          assert.equal(bundle.userId, cleanUid);
          assert.equal(bundle.version, FACE_PROFILE_SCHEMA_VERSION);
        },
      }
    );

    assert.equal(primaryCalled, true);
    assert.equal(fallbackCalled, true);
    assert.equal(result.savedLocal, true);
    assert.equal(result.savedRemote, true);
    assert.equal(result.usedRemoteFallback, true);
    assert.equal(result.remoteError, null);
    assert.ok(local.has(`${FACE_PROFILE_STORAGE_PREFIX}${cleanUid}`));
    assert.ok(session.has(`${FACE_PROFILE_STORAGE_PREFIX}${cleanUid}`));

    // Immediate lookup with whitespace-padded or clean uid returns true & full 5-pose bundle
    assert.equal(hasStudentFaceProfile(cleanUid, { uid: cleanUid, faceDescriptor: [], photoUrl: null }, storages), true);
    assert.equal(hasStudentFaceProfile(rawUid, null, storages), true);

    const loaded = getStudentFaceProfile(cleanUid, null, storages);
    assert.ok(loaded);
    assert.equal(loaded.version, FACE_PROFILE_SCHEMA_VERSION);
    assert.equal(loaded.registeredAt, now);
    assert.equal(Object.keys(loaded.poses).length, 5);
    assert.equal(Object.keys(loaded.descriptors).length, 5);
    assert.equal(loaded.referenceFacePhoto, "data:image/jpeg;base64,straight");
    assert.deepEqual(loaded.neutralBaseline, { yawDeg: 0.2, pitchDeg: -0.4, ratio: 0.5, verticalRatio: 0.5 });
    passed += 1;
    console.log("PASS Test 2: 5-pose local-first persistence and PGRST204 schema fallback");
  }

  // Test 3: Photo-only local profile unlocks Student Dashboard even when remote descriptor is empty
  {
    const local = new MemoryStorage();
    const session = new MemoryStorage();
    const storages = [local, session];
    const uid = "older-device-student";

    const bundle = saveStudentFaceProfileSync(
      ` ${uid} `,
      {
        photoDataUrl: "data:image/jpeg;base64,front-only",
        faceDescriptor: null,
        confidence: 0.88,
      },
      storages
    );
    assert.ok(bundle);
    assert.equal(hasStudentFaceProfile(uid, { uid, faceDescriptor: [], photoUrl: "" }, storages), true);
    assert.equal(hasStudentFaceProfile(uid, { uid, faceDescriptor: [], photoUrl: "data:image/jpeg;base64,remote" }, []), true);
    assert.equal(hasStudentFaceProfile("unregistered-user", { uid: "unregistered-user", faceDescriptor: [], photoUrl: null }, storages), false);
    passed += 1;
    console.log("PASS Test 3: Photo-only and local-only enrollment check with key parity");
  }

  // Test 4: Exam-entry fresh registration window (< 120,000 ms)
  {
    const now = 1_760_000_500_000;
    assert.equal(FRESH_REGISTRATION_WINDOW_MS, 120_000);
    assert.equal(isFreshFaceRegistration(now, now), true);
    assert.equal(isFreshFaceRegistration(now - 119_999, now), true);
    assert.equal(isFreshFaceRegistration(now - 120_000, now), false);
    assert.equal(isFreshFaceRegistration(now + 1_000, now), false);
    assert.equal(isFreshFaceRegistration(0, now), false);
    assert.equal(isFreshFaceRegistration(null, now), false);
    assert.equal(isFreshFaceRegistration(undefined, now), false);
    passed += 1;
    console.log("PASS Test 4: Exam-entry fresh registration handoff (<120s window)");
  }

  console.log(`\nALL ${passed} FACE REGISTRATION TESTS PASSED`);
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
