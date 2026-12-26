/**
 * Cross-browser Fullscreen API helper & session-persisted 2-strike exit tracking
 * for SecureExamRoom and PreFlightCheck.
 */
import { isIOSWebKitBrowser } from "@/lib/proctoring/mobile-exam-safety";

export const FULLSCREEN_EXIT_MAX_STRIKES = 2;
export const FULLSCREEN_EXIT_DEBOUNCE_MS = 600;
export const FULLSCREEN_TERMINATION_REASON_CODE = "fullscreen_exit_limit";
export const FULLSCREEN_TERMINATED_MESSAGE =
  "Terminated: Exited fullscreen twice";

type VendorDocument = Document & {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  mozFullScreenEnabled?: boolean;
  msFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozCancelFullScreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
};

type VendorElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
};

export function getFullscreenElement(): Element | null {
  if (typeof document === "undefined") return null;
  const doc = document as VendorDocument;
  return (
    doc.fullscreenElement ||
    doc.webkitFullscreenElement ||
    doc.mozFullScreenElement ||
    doc.msFullscreenElement ||
    null
  );
}

export function isDocumentInFullscreen(): boolean {
  return Boolean(getFullscreenElement());
}

/**
 * Returns true only when the browser genuinely supports entering fullscreen
 * (returns false cleanly on iOS Safari where fullscreenEnabled is false).
 */
export function isFullscreenApiSupported(): boolean {
  if (typeof document === "undefined") return false;
  // iPhone / iOS Safari & iOS WebKit browsers do not reliably support document-level fullscreen;
  // cleanly report unsupported so PreFlightCheck and SecureExamRoom use Mobile Secure Mode.
  if (isIOSWebKitBrowser()) return false;
  const doc = document as VendorDocument;
  const el = document.documentElement as VendorElement | null;
  if (!el) return false;

  const hasEnabledFlag =
    typeof doc.fullscreenEnabled === "boolean" ||
    typeof doc.webkitFullscreenEnabled === "boolean" ||
    typeof doc.mozFullScreenEnabled === "boolean" ||
    typeof doc.msFullscreenEnabled === "boolean";

  const isEnabled = Boolean(
    doc.fullscreenEnabled ||
      doc.webkitFullscreenEnabled ||
      doc.mozFullScreenEnabled ||
      doc.msFullscreenEnabled
  );

  const hasRequestMethod = Boolean(
    typeof el.requestFullscreen === "function" ||
      typeof el.webkitRequestFullscreen === "function" ||
      typeof el.mozRequestFullScreen === "function" ||
      typeof el.msRequestFullscreen === "function"
  );

  if (hasEnabledFlag) {
    return isEnabled && hasRequestMethod;
  }
  return hasRequestMethod;
}

export async function requestBrowserFullscreen(
  element?: HTMLElement | null
): Promise<boolean> {
  if (typeof document === "undefined") return false;
  const el = (element ?? document.documentElement) as VendorElement | null;
  if (!el) return false;
  if (isDocumentInFullscreen()) return true;

  try {
    if (typeof el.requestFullscreen === "function") {
      await el.requestFullscreen();
    } else if (typeof el.webkitRequestFullscreen === "function") {
      await el.webkitRequestFullscreen();
    } else if (typeof el.mozRequestFullScreen === "function") {
      await el.mozRequestFullScreen();
    } else if (typeof el.msRequestFullscreen === "function") {
      await el.msRequestFullscreen();
    } else {
      return false;
    }
    return isDocumentInFullscreen();
  } catch {
    return isDocumentInFullscreen();
  }
}

export async function exitBrowserFullscreen(): Promise<void> {
  if (typeof document === "undefined") return;
  if (!isDocumentInFullscreen()) return;
  const doc = document as VendorDocument;
  try {
    if (typeof doc.exitFullscreen === "function") {
      await doc.exitFullscreen();
    } else if (typeof doc.webkitExitFullscreen === "function") {
      await doc.webkitExitFullscreen();
    } else if (typeof doc.mozCancelFullScreen === "function") {
      await doc.mozCancelFullScreen();
    } else if (typeof doc.msExitFullscreen === "function") {
      await doc.msExitFullscreen();
    }
  } catch {
    // Ignore exit rejections
  }
}

export function addFullscreenChangeListener(
  handler: () => void
): () => void {
  if (typeof document === "undefined") return () => {};
  const events = [
    "fullscreenchange",
    "webkitfullscreenchange",
    "mozfullscreenchange",
    "MSFullscreenChange",
  ] as const;
  for (const eventName of events) {
    document.addEventListener(eventName, handler);
  }
  return () => {
    for (const eventName of events) {
      document.removeEventListener(eventName, handler);
    }
  };
}

export function getFullscreenExitStorageKey(attemptId: string): string {
  return `hes_fs_exits_${attemptId}`;
}

export function readStoredFullscreenExits(attemptId: string): number {
  if (typeof window === "undefined" || !attemptId) return 0;
  try {
    const raw = window.sessionStorage.getItem(
      getFullscreenExitStorageKey(attemptId)
    );
    const parsed = raw ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function writeStoredFullscreenExits(
  attemptId: string,
  count: number
): void {
  if (typeof window === "undefined" || !attemptId) return;
  try {
    window.sessionStorage.setItem(
      getFullscreenExitStorageKey(attemptId),
      String(Math.max(0, Math.floor(count)))
    );
  } catch {
    // Ignore storage access errors
  }
}

export function clearStoredFullscreenExits(attemptId: string): void {
  if (typeof window === "undefined" || !attemptId) return;
  try {
    window.sessionStorage.removeItem(getFullscreenExitStorageKey(attemptId));
  } catch {
    // Ignore storage access errors
  }
}
