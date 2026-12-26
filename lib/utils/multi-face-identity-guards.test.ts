import assert from "node:assert/strict";
import test from "node:test";

import {
  computeBoxCenterDistance,
  computeBoxContainment,
  computeBoxIoU,
  createMultiFaceConfirmationState,
  filterGenuineDistinctFaces,
  hasValidSecondaryLandmarks,
  MULTI_FACE_BURST_RECHECK_MS,
  MULTI_FACE_CONFIRMATION_FRAMES,
  MULTI_FACE_CONFIRMATION_MAX_MS,
  stepMultiFaceConfirmation,
  type MultiFaceCandidateBox,
  type MultiFaceLandmarkPoint,
} from "@/lib/proctoring/multi-face-guard";
import {
  classifyIdentityMatchBand,
  computeEuclideanDistance128,
  computeMouthAspectRatio,
  createIdentityConfirmationState,
  createSessionBaselineState,
  evaluateIdentitySampleValidity,
  IDENTITY_BORDERLINE_MAX_DIST,
  IDENTITY_COUGH_MAR_THRESHOLD,
  IDENTITY_IMPOSTER_MIN_REG_DIST,
  IDENTITY_IMPOSTER_MIN_SESSION_DIST,
  IDENTITY_MATCH_MAX_DIST,
  stepIdentityMismatchConfirmation,
  updateSessionBaselineDescriptor,
} from "@/lib/proctoring/identity-match-guard";
import {
  evaluateMultiAngleLocalMatch,
  IDENTITY_LOCAL_BORDERLINE_MIN_DIST,
  IDENTITY_LOCAL_CLEAR_MISMATCH_DIST,
} from "@/lib/proctoring/identity-rules";

/** Helper to build a synthetic 468-point MediaPipe-style landmark mesh inside a box. */
function makeSyntheticMediaPipeLandmarks(
  box: { x: number; y: number; width: number; height: number },
  options?: { mar?: number; collapseLowerFace?: boolean; corrupted?: boolean }
): MultiFaceLandmarkPoint[] {
  const pts: MultiFaceLandmarkPoint[] = new Array(468);
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;

  for (let i = 0; i < 468; i += 1) {
    const angle = (i / 468) * Math.PI * 2;
    pts[i] = {
      x: cx + Math.cos(angle) * box.width * 0.35,
      y: cy + Math.sin(angle) * box.height * 0.35,
    };
  }

  // Eyes (33 left outer, 263 right outer)
  pts[33] = { x: box.x + box.width * 0.28, y: box.y + box.height * 0.38 };
  pts[263] = { x: box.x + box.width * 0.72, y: box.y + box.height * 0.38 };
  // Forehead (10), Nose tip (1), Chin (152)
  pts[10] = { x: cx, y: box.y + box.height * 0.1 };
  pts[1] = {
    x: cx,
    y: options?.collapseLowerFace ? box.y + box.height * 0.85 : box.y + box.height * 0.56,
  };
  pts[152] = { x: cx, y: box.y + box.height * 0.92 };

  // Mouth outer/inner corners (61, 291, 78, 308) and lips (13 upper, 14 lower)
  const mouthY = box.y + box.height * 0.72;
  const mouthW = box.width * 0.32;
  const mar = options?.mar ?? 0.12;
  const mouthGap = mouthW * mar;
  pts[61] = { x: cx - mouthW * 0.5, y: mouthY };
  pts[291] = { x: cx + mouthW * 0.5, y: mouthY };
  pts[78] = { x: cx - mouthW * 0.44, y: mouthY };
  pts[308] = { x: cx + mouthW * 0.44, y: mouthY };
  pts[13] = { x: cx, y: mouthY - mouthGap * 0.5 };
  pts[14] = { x: cx, y: mouthY + mouthGap * 0.5 };

  if (options?.corrupted) {
    // Push eyes together and scatter landmarks outside bounds
    pts[33] = { x: cx - box.width * 0.01, y: box.y + box.height * 0.38 };
    pts[263] = { x: cx + box.width * 0.01, y: box.y + box.height * 0.38 };
    pts[1] = { x: cx, y: box.y - box.height * 0.4 };
  }

  return pts;
}

/** Creates a 128-D vector at an exact L2 Euclidean distance from `origin`. */
function vectorAtDistance(origin: number[], distance: number, axisIndex = 0): number[] {
  const out = origin.slice();
  out[axisIndex] = (out[axisIndex] ?? 0) + distance;
  return out;
}

test("multi-face NMS suppresses overlapping duplicate boxes on the same student head", () => {
  const primary: MultiFaceCandidateBox = {
    x: 200,
    y: 100,
    width: 180,
    height: 220,
    score: 0.96,
  };
  // Overlapping shifted duplicate (IoU ~ 0.412 — would have passed old 0.45 threshold!)
  const duplicateIoU: MultiFaceCandidateBox = {
    x: 270,
    y: 120,
    width: 170,
    height: 210,
    score: 0.84,
  };
  // Nested sub-box inside the primary face (containment = 1.0)
  const nestedSubBox: MultiFaceCandidateBox = {
    x: 245,
    y: 145,
    width: 75,
    height: 90,
    score: 0.88,
  };

  assert.ok(computeBoxIoU(primary, duplicateIoU) >= 0.25);
  assert.ok(computeBoxIoU(primary, duplicateIoU) < 0.45);
  assert.equal(computeBoxContainment(primary, nestedSubBox), 1);
  assert.ok(computeBoxCenterDistance(primary, duplicateIoU) < 0.55 * 180);

  const result = filterGenuineDistinctFaces([primary, duplicateIoU, nestedSubBox], {
    frameWidth: 640,
    frameHeight: 480,
    normalized: false,
  });

  assert.equal(result.genuineFaces.length, 1);
  assert.equal(result.secondaryFaces.length, 0);
  assert.equal(result.suppressedDuplicates, 2);
});

test("multi-face secondary gate rejects curtain ghost (score 0.45) and small wall poster (15% width)", () => {
  const primary: MultiFaceCandidateBox = {
    x: 200,
    y: 140,
    width: 180,
    height: 220,
    score: 0.95,
  };
  // Placed in four non-overlapping regions so Step 2 tests every single gate independently
  const curtainGhost: MultiFaceCandidateBox = {
    x: 470,
    y: 300,
    width: 110,
    height: 140,
    score: 0.45,
  };
  // Width 27px = 15% of primary (180px) and < 48px and < 7% of 640px
  const wallPosterTiny: MultiFaceCandidateBox = {
    x: 560,
    y: 30,
    width: 27,
    height: 36,
    score: 0.91,
  };
  // Width 46px (still < 48px minimum)
  const distantPhoto: MultiFaceCandidateBox = {
    x: 30,
    y: 30,
    width: 46,
    height: 60,
    score: 0.9,
  };
  // Weird thin aspect ratio (hoodie fold / edge)
  const extremeAspect: MultiFaceCandidateBox = {
    x: 25,
    y: 260,
    width: 60,
    height: 180,
    score: 0.89,
  };

  const result = filterGenuineDistinctFaces(
    [primary, curtainGhost, wallPosterTiny, distantPhoto, extremeAspect],
    {
      frameWidth: 640,
      frameHeight: 480,
      normalized: false,
    }
  );

  assert.equal(result.genuineFaces.length, 1);
  assert.equal(result.secondaryFaces.length, 0);
  assert.ok(result.rejectedReasons.includes("secondary_low_confidence"));
  assert.ok(result.rejectedReasons.includes("secondary_too_small_in_frame"));
  assert.ok(result.rejectedReasons.includes("secondary_bad_aspect_ratio"));
});

test("multi-face secondary gate rejects corrupted landmarks and accepts valid human landmarks", () => {
  const box = { x: 430, y: 120, width: 130, height: 160 };
  const badLandmarks = makeSyntheticMediaPipeLandmarks(box, { corrupted: true });
  const goodLandmarks = makeSyntheticMediaPipeLandmarks(box);

  assert.equal(hasValidSecondaryLandmarks(box, badLandmarks, 640, 480, false), false);
  assert.equal(hasValidSecondaryLandmarks(box, goodLandmarks, 640, 480, false), true);
});

test("multi-face confirmation ignores single-frame phantom and triggers on 3 genuine frames < 500ms", () => {
  const primary: MultiFaceCandidateBox = {
    x: 110,
    y: 110,
    width: 170,
    height: 210,
    score: 0.95,
    landmarks: makeSyntheticMediaPipeLandmarks({ x: 110, y: 110, width: 170, height: 210 }),
  };
  const realSecondPerson: MultiFaceCandidateBox = {
    x: 380,
    y: 125,
    width: 140,
    height: 175,
    score: 0.82,
    landmarks: makeSyntheticMediaPipeLandmarks({ x: 380, y: 125, width: 140, height: 175 }),
  };

  const filtered = filterGenuineDistinctFaces([primary, realSecondPerson], {
    frameWidth: 640,
    frameHeight: 480,
    normalized: false,
  });
  assert.equal(filtered.genuineFaces.length, 2);

  // Single-frame phantom -> resets cleanly on next frame
  let state = createMultiFaceConfirmationState();
  const s1 = stepMultiFaceConfirmation(state, { distinctFaceCount: 2, nowMs: 1000 });
  assert.equal(s1.triggered, false);
  assert.equal(s1.state.streak, 1);
  const resetStep = stepMultiFaceConfirmation(s1.state, { distinctFaceCount: 1, nowMs: 1130 });
  assert.equal(resetStep.triggered, false);
  assert.equal(resetStep.state.streak, 0);

  // Genuine 2nd person across 3 consecutive burst frames (~260ms elapsed, strictly < 500ms)
  state = createMultiFaceConfirmationState();
  const f1 = stepMultiFaceConfirmation(state, {
    distinctFaceCount: filtered.genuineFaces.length,
    nowMs: 2000,
  });
  const f2 = stepMultiFaceConfirmation(f1.state, {
    distinctFaceCount: filtered.genuineFaces.length,
    nowMs: 2000 + MULTI_FACE_BURST_RECHECK_MS,
  });
  const f3 = stepMultiFaceConfirmation(f2.state, {
    distinctFaceCount: filtered.genuineFaces.length,
    nowMs: 2000 + MULTI_FACE_BURST_RECHECK_MS * 2,
  });

  assert.equal(f1.triggered, false);
  assert.equal(f2.triggered, false);
  assert.equal(f3.triggered, true);
  assert.equal(f3.state.streak, MULTI_FACE_CONFIRMATION_FRAMES);
  assert.ok(f3.elapsedMs < MULTI_FACE_CONFIRMATION_MAX_MS);
});

test("smart identity gate skips coughing (MAR > 0.55), hand occlusion, and rapid head motion", () => {
  const box = { x: 200, y: 120, width: 160, height: 200 };
  const coughLandmarks = makeSyntheticMediaPipeLandmarks(box, { mar: 0.72 });
  const computedMar = computeMouthAspectRatio(coughLandmarks);
  assert.ok(computedMar !== null && computedMar > IDENTITY_COUGH_MAR_THRESHOLD);

  const coughValidity = evaluateIdentitySampleValidity({
    detectionScore: 0.92,
    isFaceClearlyVisible: true,
    farCheekRatio: 0.48,
    landmarks: coughLandmarks,
  });
  assert.equal(coughValidity.valid, false);
  assert.equal(coughValidity.reason, "cough_or_yawn");

  const occludedLandmarks = makeSyntheticMediaPipeLandmarks(box, {
    collapseLowerFace: true,
  });
  const occludedValidity = evaluateIdentitySampleValidity({
    detectionScore: 0.92,
    isFaceClearlyVisible: true,
    farCheekRatio: 0.48,
    landmarks: occludedLandmarks,
  });
  assert.equal(occludedValidity.valid, false);
  assert.equal(occludedValidity.reason, "lower_face_occluded");

  const motionValidity = evaluateIdentitySampleValidity({
    detectionScore: 0.95,
    isFaceClearlyVisible: true,
    farCheekRatio: 0.46,
    currentBox: { centerX: 0.59, centerY: 0.5, width: 0.28, height: 0.36 },
    previousBox: { centerX: 0.5, centerY: 0.5, width: 0.28, height: 0.36 },
  });
  assert.equal(motionValidity.valid, false);
  assert.equal(motionValidity.reason, "high_motion");

  const sidePoseValidity = evaluateIdentitySampleValidity({
    detectionScore: 0.95,
    isFaceClearlyVisible: true,
    farCheekRatio: 0.22,
  });
  assert.equal(sidePoseValidity.valid, false);
  assert.equal(sidePoseValidity.reason, "non_frontal_pose");
});

test("smart identity gate routes dark/backlit frames strictly to Lighting Reminder (0 strikes)", () => {
  const validity = evaluateIdentitySampleValidity({
    detectionScore: 0.91,
    isFaceClearlyVisible: false,
    farCheekRatio: 0.47,
  });
  assert.equal(validity.valid, false);
  assert.equal(validity.reason, "poor_lighting");
  assert.equal(validity.routeToLightingReminder, true);

  const step = stepIdentityMismatchConfirmation(createIdentityConfirmationState(), {
    nowMs: 1000,
    sampleValidity: validity,
    distToRegistered: 0.85,
    distToSession: 0.82,
  });
  assert.equal(step.action, "lighting_reminder");
  assert.equal(step.triggered, false);
  assert.equal(step.state.streak, 0);
});

test("smart identity 3-tier band handles borderline 0.62 and glasses session baseline without poisoning", () => {
  assert.equal(IDENTITY_MATCH_MAX_DIST, 0.56);
  assert.equal(IDENTITY_BORDERLINE_MAX_DIST, 0.68);
  assert.equal(IDENTITY_LOCAL_BORDERLINE_MIN_DIST, 0.56);
  assert.equal(IDENTITY_LOCAL_CLEAR_MISMATCH_DIST, 0.68);

  // Borderline 0.62 -> 0 violation
  assert.equal(
    classifyIdentityMatchBand({ distToRegistered: 0.62, distToSession: null }),
    "BORDERLINE_UNCERTAIN"
  );

  // Glasses / slight lighting shift matching poison-proof session baseline -> VERIFIED_SAME_STUDENT
  assert.equal(
    classifyIdentityMatchBand({ distToRegistered: 0.6, distToSession: 0.44 }),
    "VERIFIED_SAME_STUDENT"
  );

  // Poison-proof session baseline refuses imposter / borderline vectors
  const enrolled = new Array<number>(128).fill(0);
  const cleanSelf = vectorAtDistance(enrolled, 0.35);
  const imposter = vectorAtDistance(enrolled, 0.82);

  let baseline = createSessionBaselineState();
  baseline = updateSessionBaselineDescriptor(baseline, cleanSelf, computeEuclideanDistance128(cleanSelf, enrolled), true);
  assert.ok(baseline.descriptor !== null);
  const afterImposter = updateSessionBaselineDescriptor(
    baseline,
    imposter,
    computeEuclideanDistance128(imposter, enrolled),
    true
  );
  // Must stay identical — never poisoned by imposter!
  assert.deepEqual(afterImposter.descriptor, baseline.descriptor);

  // Also confirm evaluateMultiAngleLocalMatch aligns with new 0.56 / 0.68 bands
  assert.equal(evaluateMultiAngleLocalMatch(vectorAtDistance(enrolled, 0.62), [enrolled]).action, "borderline");
  assert.equal(evaluateMultiAngleLocalMatch(vectorAtDistance(enrolled, 0.72), [enrolled]).action, "mismatch");
});

test("smart identity confirmation resets after cough recovery and strictly catches genuine imposter across 3 clean frames", () => {
  const cleanValidity = evaluateIdentitySampleValidity({
    detectionScore: 0.94,
    isFaceClearlyVisible: true,
    farCheekRatio: 0.49,
    mouthAspectRatio: 0.14,
  });
  const coughValidity = evaluateIdentitySampleValidity({
    detectionScore: 0.94,
    isFaceClearlyVisible: true,
    farCheekRatio: 0.49,
    mouthAspectRatio: 0.7,
  });

  // Cough -> normal recovery: 0 strikes
  let state = createIdentityConfirmationState();
  const c1 = stepIdentityMismatchConfirmation(state, {
    nowMs: 1000,
    sampleValidity: coughValidity,
    distToRegistered: 0.85,
    distToSession: 0.83,
  });
  assert.equal(c1.action, "skip");
  assert.equal(c1.state.streak, 0);
  const c2 = stepIdentityMismatchConfirmation(c1.state, {
    nowMs: 1150,
    sampleValidity: cleanValidity,
    distToRegistered: 0.42,
    distToSession: 0.39,
  });
  assert.equal(c2.band, "VERIFIED_SAME_STUDENT");
  assert.equal(c2.triggered, false);

  // Genuine imposter (reg = 0.82, session = 0.80) across 3 clean consecutive frames -> STRICT STRIKE
  state = createIdentityConfirmationState();
  const i1 = stepIdentityMismatchConfirmation(state, {
    nowMs: 5000,
    sampleValidity: cleanValidity,
    distToRegistered: 0.82,
    distToSession: 0.8,
  });
  assert.equal(i1.triggered, false);
  assert.equal(i1.action, "confirming");
  assert.equal(i1.shouldRapidRecheck, true);

  const i2 = stepIdentityMismatchConfirmation(i1.state, {
    nowMs: 5150,
    sampleValidity: cleanValidity,
    distToRegistered: 0.81,
    distToSession: 0.79,
  });
  assert.equal(i2.triggered, false);
  assert.equal(i2.action, "confirming");

  const i3 = stepIdentityMismatchConfirmation(i2.state, {
    nowMs: 5300,
    sampleValidity: cleanValidity,
    distToRegistered: 0.83,
    distToSession: 0.81,
  });
  assert.equal(i3.triggered, true);
  assert.equal(i3.action, "trigger_imposter");
  assert.ok((i3.meanRegisteredDistance ?? 0) > IDENTITY_IMPOSTER_MIN_REG_DIST);
  assert.ok((i3.meanSessionDistance ?? 0) > IDENTITY_IMPOSTER_MIN_SESSION_DIST);

  // Clean recovery on frame 3 immediately resets streak -> 0 strikes
  const aborted = stepIdentityMismatchConfirmation(i2.state, {
    nowMs: 5300,
    sampleValidity: cleanValidity,
    distToRegistered: 0.62,
    distToSession: 0.6,
  });
  assert.equal(aborted.triggered, false);
  assert.equal(aborted.state.streak, 0);
});
