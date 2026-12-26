/**
 * Pure, unit-tested iOS / Mobile Safari exam safety helpers:
 * - Detects iPhone/iPad/iOS WebKit browsers where document Fullscreen API is unsupported or unstable.
 * - Activates Mobile Secure Mode gracefully without locking out iPhone students.
 * - Enforces a deterministic 1.5-second permission & mount boot grace window so native iOS
 *   camera/mic banners and synthetic WebKit popstate/pagehide transitions never bounce or strike.
 * - Prevents silent auth/profile auto-redirects on recoverable mobile network or session blips.
 */

export const MOBILE_BOOT_GRACE_MS = 1_500;

export interface BrowserCapabilityHints {
  fullscreenApiSupported: boolean;
  userAgent?: string;
  maxTouchPoints?: number;
  platform?: string;
}

export function isIOSWebKitBrowser(
  userAgent?: string,
  maxTouchPoints?: number,
  platform?: string
): boolean {
  const ua =
    typeof userAgent === "string"
      ? userAgent
      : typeof navigator !== "undefined"
        ? navigator.userAgent || ""
        : "";
  const plat =
    typeof platform === "string"
      ? platform
      : typeof navigator !== "undefined"
        ? navigator.platform || ""
        : "";
  const touchPoints =
    typeof maxTouchPoints === "number"
      ? maxTouchPoints
      : typeof navigator !== "undefined"
        ? navigator.maxTouchPoints || 0
        : 0;

  if (!ua && !plat) return false;

  // Classic iPhone / iPod / iPad UA tokens and iOS third-party WebKit wrappers (CriOS, FxiOS, EdgiOS)
  if (/iPhone|iPod|iPad|CriOS|FxiOS|EdgiOS/i.test(ua)) {
    return true;
  }

  // iPadOS 13+ desktop-mode Safari reports Macintosh with multi-touch support
  if (
    (/Macintosh/i.test(ua) || /MacIntel/i.test(plat)) &&
    touchPoints > 1
  ) {
    return true;
  }

  return false;
}

/**
 * Returns true when the browser should run in Mobile Secure Mode
 * (skipping document Fullscreen API entry/exit gates while keeping live proctoring active).
 */
export function shouldUseMobileSecureMode(
  hints: BrowserCapabilityHints
): boolean {
  if (!hints.fullscreenApiSupported) return true;
  if (
    isIOSWebKitBrowser(
      hints.userAgent,
      hints.maxTouchPoints,
      hints.platform
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true while the exam room is inside its initial permission/mount grace window.
 */
export function isWithinMobileBootGrace(
  mountedAtMs: number,
  nowMs: number,
  graceMs: number = MOBILE_BOOT_GRACE_MS
): boolean {
  if (!Number.isFinite(mountedAtMs) || !Number.isFinite(nowMs)) return false;
  if (nowMs < mountedAtMs) return true;
  return nowMs - mountedAtMs < graceMs;
}

/**
 * Determines whether a popstate / pagehide lifecycle event should be ignored
 * (e.g. during active submission, inside the 1.5s iOS boot/permission grace window,
 * or during a persisted BFCache transition).
 */
export function shouldIgnoreExamLifecycleEvent(params: {
  mountedAtMs: number;
  nowMs: number;
  isSubmitting: boolean;
  eventPersisted?: boolean;
  graceMs?: number;
}): boolean {
  if (params.isSubmitting) return true;
  if (params.eventPersisted === true) return true;
  return isWithinMobileBootGrace(
    params.mountedAtMs,
    params.nowMs,
    params.graceMs ?? MOBILE_BOOT_GRACE_MS
  );
}

export interface ExamPageAuthDecision {
  action: "wait" | "allow" | "recover" | "redirect";
  redirectTo?: string;
  reason?: string;
}

/**
 * Authoritative non-bouncing auth decision for `/student/exam/[examId]`:
 * - Only redirects to `/` when auth is settled AND the user is genuinely signed out
 *   (no Firebase user and no recoverable profile error).
 * - When a Firebase session exists or a transient profile error occurred (common on iPhone
 *   Safari cellular/IndexedDB wake), keeps the student on-screen with Retry & Back controls.
 */
export function evaluateExamPageAuthDecision(params: {
  authLoading: boolean;
  isConfigured: boolean;
  hasProfile: boolean;
  profileRole?: string | null;
  hasFirebaseUser: boolean;
  profileError?: string | null;
  hasActiveAttempt?: boolean;
}): ExamPageAuthDecision {
  if (!params.isConfigured || params.authLoading) {
    return { action: "wait" };
  }

  if (params.hasProfile) {
    if (params.profileRole === "student") {
      return { action: "allow" };
    }
    if (params.profileRole === "admin") {
      return { action: "redirect", redirectTo: "/admin" };
    }
    return { action: "redirect", redirectTo: "/teacher" };
  }

  // Never silently bounce an active exam attempt or a signed-in user hit by a transient profile blip
  if (
    params.hasActiveAttempt ||
    params.hasFirebaseUser ||
    Boolean(params.profileError && params.profileError.trim())
  ) {
    return {
      action: "recover",
      reason:
        params.profileError?.trim() ||
        "We could not finish confirming your student session. Tap Retry to continue without leaving this exam.",
    };
  }

  return { action: "redirect", redirectTo: "/" };
}

/**
 * Forces inline, muted autoplay attributes required by iOS Safari so `<video>`
 * never launches native fullscreen AVPlayer (which triggers blur/pagehide bounces).
 */
export function applyMobileInlineVideoAttributes(
  videoEl: HTMLVideoElement | null
): void {
  if (!videoEl) return;
  try {
    videoEl.muted = true;
    videoEl.defaultMuted = true;
    videoEl.playsInline = true;
    videoEl.autoplay = true;
    videoEl.setAttribute("muted", "true");
    videoEl.setAttribute("playsinline", "true");
    videoEl.setAttribute("webkit-playsinline", "true");
    videoEl.setAttribute("autoplay", "true");
    videoEl.setAttribute("disablePictureInPicture", "true");
  } catch {
    // Ignore read-only attribute errors on non-standard video shims
  }
}
