import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isPrivateOrLocalHost,
  shouldUpgradeToHttps,
} from "./https-upgrade";
import {
  computeScaledDimensions,
  resolveFaceCaptureUiMode,
  runWithTimeout,
} from "./camera-fallback";

test("isPrivateOrLocalHost identifies localhost and private LAN ranges", () => {
  assert.equal(isPrivateOrLocalHost("localhost"), true);
  assert.equal(isPrivateOrLocalHost("127.0.0.1"), true);
  assert.equal(isPrivateOrLocalHost("[::1]"), true);
  assert.equal(isPrivateOrLocalHost("192.168.1.42"), true);
  assert.equal(isPrivateOrLocalHost("10.0.0.15"), true);
  assert.equal(isPrivateOrLocalHost("172.16.0.1"), true);
  assert.equal(isPrivateOrLocalHost("172.31.255.255"), true);
  assert.equal(isPrivateOrLocalHost("172.32.0.1"), false);
  assert.equal(isPrivateOrLocalHost("examnova.dev"), false);
  assert.equal(isPrivateOrLocalHost("hes.school.edu"), false);
});

test("shouldUpgradeToHttps upgrades public http URLs preserving path, query, and hash", () => {
  const result = shouldUpgradeToHttps(
    {
      protocol: "http:",
      hostname: "examnova.dev",
      host: "examnova.dev",
      pathname: "/register",
      search: "?tab=student",
      hash: "#face-setup",
    },
    false
  );
  assert.equal(result.shouldRedirect, true);
  assert.equal(
    result.targetUrl,
    "https://examnova.dev/register?tab=student#face-setup"
  );
});

test("shouldUpgradeToHttps skips localhost, private IPs, https, and repeat attempts", () => {
  assert.equal(
    shouldUpgradeToHttps(
      {
        protocol: "http:",
        hostname: "localhost",
        host: "localhost:3000",
        pathname: "/",
        search: "",
        hash: "",
      },
      false
    ).shouldRedirect,
    false
  );

  assert.equal(
    shouldUpgradeToHttps(
      {
        protocol: "http:",
        hostname: "192.168.0.10",
        host: "192.168.0.10:3000",
        pathname: "/",
        search: "",
        hash: "",
      },
      false
    ).shouldRedirect,
    false
  );

  assert.equal(
    shouldUpgradeToHttps(
      {
        protocol: "https:",
        hostname: "examnova.dev",
        host: "examnova.dev",
        pathname: "/",
        search: "",
        hash: "",
      },
      false
    ).shouldRedirect,
    false
  );

  assert.equal(
    shouldUpgradeToHttps(
      {
        protocol: "http:",
        hostname: "examnova.dev",
        host: "examnova.dev",
        pathname: "/",
        search: "",
        hash: "",
      },
      true
    ).shouldRedirect,
    false
  );
});

test("resolveFaceCaptureUiMode enters Quick Selfie Mode without Retry Camera when insecure or missing getUserMedia", () => {
  const insecure = resolveFaceCaptureUiMode({
    isInAppBrowser: false,
    isSecureContext: false,
    hasGetUserMedia: true,
    cameraErrorKind: "none",
  });
  assert.equal(insecure.mode, "quick_selfie");
  assert.equal(insecure.reason, "insecure");
  assert.equal(insecure.showRetryCamera, false);
  assert.equal(insecure.showPoseStrip, false);
  assert.equal(insecure.showSwitchToLiveCamera, false);

  const missingApi = resolveFaceCaptureUiMode({
    isInAppBrowser: false,
    isSecureContext: true,
    hasGetUserMedia: false,
    cameraErrorKind: "none",
  });
  assert.equal(missingApi.mode, "quick_selfie");
  assert.equal(missingApi.reason, "insecure");
  assert.equal(missingApi.showRetryCamera, false);
  assert.equal(missingApi.showPoseStrip, false);
  assert.equal(missingApi.showSwitchToLiveCamera, false);
});

test("resolveFaceCaptureUiMode allows switching back to Live Camera only when supported", () => {
  const permissionError = resolveFaceCaptureUiMode({
    isInAppBrowser: false,
    isSecureContext: true,
    hasGetUserMedia: true,
    cameraErrorKind: "permission_browser",
  });
  assert.equal(permissionError.mode, "quick_selfie");
  assert.equal(permissionError.showRetryCamera, true);
  assert.equal(permissionError.showSwitchToLiveCamera, true);
  assert.equal(permissionError.showPoseStrip, false);

  const inApp = resolveFaceCaptureUiMode({
    isInAppBrowser: true,
    isSecureContext: true,
    hasGetUserMedia: true,
    cameraErrorKind: "none",
  });
  assert.equal(inApp.mode, "quick_selfie");
  assert.equal(inApp.reason, "in_app");
  assert.equal(inApp.showRetryCamera, false);
  assert.equal(inApp.showSwitchToLiveCamera, false);

  const live = resolveFaceCaptureUiMode({
    isInAppBrowser: false,
    isSecureContext: true,
    hasGetUserMedia: true,
    cameraErrorKind: "none",
  });
  assert.equal(live.mode, "live");
  assert.equal(live.showPoseStrip, true);
});

test("computeScaledDimensions caps longest edge at 640px preserving aspect ratio", () => {
  assert.deepEqual(computeScaledDimensions(1920, 1080, 640), {
    width: 640,
    height: 360,
  });
  assert.deepEqual(computeScaledDimensions(480, 640, 640), {
    width: 480,
    height: 640,
  });
  assert.deepEqual(computeScaledDimensions(300, 200, 640), {
    width: 300,
    height: 200,
  });
});

test("runWithTimeout resolves values and catches slow promises cleanly", async () => {
  const fast = await runWithTimeout(Promise.resolve("ok"), 200);
  assert.deepEqual(fast, { timedOut: false, value: "ok" });

  const slow = await runWithTimeout(
    new Promise<string>((resolve) => {
      const t = setTimeout(() => resolve("late"), 200);
      t.unref?.();
    }),
    25
  );
  assert.deepEqual(slow, { timedOut: true });
});
