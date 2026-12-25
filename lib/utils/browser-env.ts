/**
 * Zero-dependency, SSR-safe browser and in-app WebView detection utilities
 * for smart camera permission recovery during Face Registration.
 *
 * Pure functions (`detectCameraEnvironment`, `buildAndroidChromeIntentUrl`,
 * `classifyCameraRecoveryError`) never access browser globals and can be
 * unit-tested directly in Node.
 */

export interface CameraEnvironment {
  isInAppBrowser: boolean;
  inAppName: string | null;
  isAndroid: boolean;
  isIOS: boolean;
  isStandalonePwa: boolean;
}

export type CameraRecoveryErrorKind =
  | "none"
  | "in_app"
  | "busy"
  | "permission_pwa"
  | "permission_browser"
  | "not_found"
  | "insecure"
  | "generic";

export const DEFAULT_CAMERA_ENVIRONMENT: CameraEnvironment = {
  isInAppBrowser: false,
  inAppName: null,
  isAndroid: false,
  isIOS: false,
  isStandalonePwa: false,
};

function detectInAppBrowserName(ua: string): string | null {
  if (!ua) return null;
  if (/\bWhatsApp\b/i.test(ua)) return "WhatsApp";
  if (/\bInstagram\b/i.test(ua)) return "Instagram";
  if (/\bMessenger\b|\bOrca-Android\b/i.test(ua) || (/\bFB_IAB\b/i.test(ua) && /\bMessenger\b/i.test(ua))) {
    return "Messenger";
  }
  if (/\b(FBAN|FBAV|FB_IAB|FBIOS|FB4A)\b/i.test(ua)) return "Facebook";
  if (/\bLine\//i.test(ua)) return "Line";
  if (/\bSnapchat\b/i.test(ua)) return "Snapchat";
  if (/\b(BytedanceWebview|TikTok|musical_ly)\b/i.test(ua)) return "TikTok";
  if (/\bMicroMessenger\b/i.test(ua)) return "WeChat";
  // Android embedded WebView marker (normal Android Chrome & Custom Tabs omit "; wv)")
  if (/;\s*wv\)/i.test(ua)) return "In-App Browser";
  return null;
}

/**
 * Pure detector for genuine in-app WebViews, OS family, and installed PWA mode.
 * Returns `isInAppBrowser: false` for standard Android Chrome and iOS Safari.
 */
export function detectCameraEnvironment(
  userAgent: string,
  isStandalonePwa = false
): CameraEnvironment {
  const ua = typeof userAgent === "string" ? userAgent : "";
  const inAppName = detectInAppBrowserName(ua);
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);

  return {
    isInAppBrowser: Boolean(inAppName),
    inAppName,
    isAndroid,
    isIOS,
    isStandalonePwa: Boolean(isStandalonePwa),
  };
}

/**
 * Safely builds an Android Chrome intent URL from an `https://` URL so users
 * trapped inside WhatsApp / Facebook / Instagram can jump straight to Chrome.
 * Returns `null` on invalid or non-HTTPS URLs.
 */
export function buildAndroidChromeIntentUrl(currentHref: string): string | null {
  if (typeof currentHref !== "string" || !currentHref.trim()) return null;
  try {
    const parsed = new URL(currentHref.trim());
    if (parsed.protocol !== "https:" || !parsed.host) {
      return null;
    }
    const fallback = encodeURIComponent(currentHref.trim());
    return `intent://${parsed.host}${parsed.pathname}${parsed.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${fallback};end`;
  } catch {
    return null;
  }
}

/**
 * Classifies a raw `getUserMedia` error into exactly one recovery card state.
 * Never falsely classifies a standard browser as an in-app WebView.
 */
export function classifyCameraRecoveryError(
  err: unknown,
  env: CameraEnvironment
): CameraRecoveryErrorKind {
  if (env.isInAppBrowser) {
    return "in_app";
  }

  const errObj = err && typeof err === "object" ? (err as { name?: unknown; code?: unknown; message?: unknown }) : null;
  const errName = typeof errObj?.name === "string" ? errObj.name : "";
  const errCode = typeof errObj?.code === "string" ? errObj.code : "";
  const rawMessage = err instanceof Error ? err.message : typeof errObj?.message === "string" ? errObj.message : String(err ?? "");
  const lower = rawMessage.toLowerCase();

  if (
    errCode === "INSECURE_CONTEXT" ||
    (errName === "SecurityError" && lower.includes("secure"))
  ) {
    return "insecure";
  }

  if (
    errName === "NotReadableError" ||
    errName === "AbortError" ||
    errName === "TrackStartError" ||
    lower.includes("could not start video source") ||
    lower.includes("device in use")
  ) {
    return "busy";
  }

  if (
    errName === "NotAllowedError" ||
    errName === "PermissionDeniedError" ||
    errCode === "PERMISSION_DENIED"
  ) {
    return env.isStandalonePwa ? "permission_pwa" : "permission_browser";
  }

  if (
    errName === "NotFoundError" ||
    errName === "DevicesNotFoundError"
  ) {
    return "not_found";
  }

  return "generic";
}

/**
 * Client-only reader to be called strictly inside `useEffect` or click handlers
 * (never during SSR or initial React render).
 */
export function readClientCameraEnvironment(): CameraEnvironment {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return DEFAULT_CAMERA_ENVIRONMENT;
  }

  let isStandalone = false;
  try {
    const matchStandalone =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)").matches;
    const iosStandalone =
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
    isStandalone = matchStandalone || iosStandalone;
  } catch {
    isStandalone = false;
  }

  return detectCameraEnvironment(navigator.userAgent || "", isStandalone);
}
