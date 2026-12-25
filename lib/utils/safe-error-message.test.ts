import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isUnsafeTechnicalError,
  sanitizeUserError,
} from "./safe-error-message";

const FACE_FALLBACK =
  "Face verification could not be completed. Please move to a well-lit area where your face is clearly visible and try again.";
const EXAM_FALLBACK =
  "We could not load this step right now. Please check your connection and tap Retry.";
const AUTH_FALLBACK =
  "Unable to verify your account right now. Please check your details and try again.";
const GENERAL_FALLBACK = "Something went wrong. Please try again in a moment.";

describe("sanitizeUserError", () => {
  it("replaces Gemini quota / RESOURCE_EXHAUSTED JSON payloads with face fallback", () => {
    const raw =
      'Gemini identity verification failed across all models (gemini-3.5-flash-lite: {"error":{"code":429,"message":"You exceeded your current quota","status":"RESOURCE_EXHAUSTED"}})';
    assert.equal(sanitizeUserError(raw, "face"), FACE_FALLBACK);
    assert.equal(isUnsafeTechnicalError(raw), true);
  });

  it("replaces errors containing URLs, braces, vendor names, or model labels", () => {
    assert.equal(
      sanitizeUserError("See https://ai.google.dev/gemini-api/docs/rate-limits", "exam"),
      EXAM_FALLBACK
    );
    assert.equal(
      sanitizeUserError("http://internal.local/db error", "general"),
      GENERAL_FALLBACK
    );
    assert.equal(
      sanitizeUserError("Supabase connection reset by peer", "exam"),
      EXAM_FALLBACK
    );
    assert.equal(
      sanitizeUserError("Firebase auth token invalid", "auth"),
      AUTH_FALLBACK
    );
    assert.equal(
      sanitizeUserError("Postgres syntax error at or near SELECT", "general"),
      GENERAL_FALLBACK
    );
    assert.equal(
      sanitizeUserError("GEMINI_API_KEY is not configured on the server.", "face"),
      FACE_FALLBACK
    );
    assert.equal(
      sanitizeUserError("aistudio quota exceeded", "exam"),
      EXAM_FALLBACK
    );
    assert.equal(
      sanitizeUserError("model: flash returned empty", "face"),
      FACE_FALLBACK
    );
    assert.equal(
      sanitizeUserError("Request blocked due to rate-limit policy", "general"),
      GENERAL_FALLBACK
    );
    assert.equal(
      sanitizeUserError("Unexpected token { in JSON", "general"),
      GENERAL_FALLBACK
    );
  });

  it("replaces overly long error messages (> 180 chars)", () => {
    const longMsg = "A".repeat(181);
    assert.equal(sanitizeUserError(longMsg, "face"), FACE_FALLBACK);
  });

  it("preserves short, clean, human-readable English errors", () => {
    const msg =
      "Your lighting is too dark. Please move to a well-lit area where your face is clearly visible.";
    assert.equal(sanitizeUserError(new Error(msg), "face"), msg);
    assert.equal(isUnsafeTechnicalError(msg), false);
  });

  it("extracts messages from Error and plain error objects", () => {
    assert.equal(
      sanitizeUserError(new Error("Please allow camera permission to continue."), "face"),
      "Please allow camera permission to continue."
    );
    assert.equal(
      sanitizeUserError({ error: "RESOURCE_EXHAUSTED on upstream" }, "exam"),
      EXAM_FALLBACK
    );
    assert.equal(sanitizeUserError(null, "auth"), AUTH_FALLBACK);
    assert.equal(sanitizeUserError("", "general"), GENERAL_FALLBACK);
  });
});
