export type CameraPermissionState = "granted" | "denied" | "prompt" | "unknown";

export function getMediaSupportError(): string | null {
  if (typeof window === "undefined") return null;
  if (!window.isSecureContext) {
    return "Camera & microphone require HTTPS. Open the https:// link directly on your phone.";
  }
  if (
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    return "Camera API is unavailable in this browser. If you opened this link inside WhatsApp or an in-app viewer, open it in Chrome or Safari.";
  }
  return null;
}

export async function getCameraPermissionStatus(): Promise<CameraPermissionState> {
  if (typeof navigator === "undefined" || !navigator.permissions?.query) {
    return "unknown";
  }
  try {
    const status = await navigator.permissions.query({
      name: "camera" as PermissionName,
    });
    if (
      status.state === "granted" ||
      status.state === "denied" ||
      status.state === "prompt"
    ) {
      return status.state;
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

function isPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name?: unknown }).name) : "";
  return (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    name === "SecurityError"
  );
}

export async function requestCameraStream(): Promise<MediaStream> {
  const supportError = getMediaSupportError();
  if (supportError) {
    throw new Error(supportError);
  }

  const attempts: MediaStreamConstraints[] = [
    {
      video: {
        facingMode: "user",
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    },
    { video: { facingMode: "user" }, audio: false },
    { video: true, audio: false },
  ];

  let lastError: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastError = err;
      if (isPermissionDeniedError(err)) {
        throw new Error(
          "Camera permission denied. Allow camera access in your browser prompt or site settings and tap Allow Camera again."
        );
      }
    }
  }

  throw new Error(
    lastError instanceof Error
      ? lastError.message
      : "Unable to access camera. Check browser permissions and ensure no other app is using it."
  );
}

export function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/Android|iPhone|iPad|iPod|Mobile|IEMobile|Opera Mini/i.test(ua)) {
    return true;
  }
  // iPadOS 13+ requests desktop site with MacIntel + multi-touch
  if (
    navigator.platform === "MacIntel" &&
    (navigator.maxTouchPoints ?? 0) > 1
  ) {
    return true;
  }
  // Coarse pointer + no hover (excludes Windows touchscreen laptops which have fine trackpad/mouse hover)
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse) and (hover: none)").matches
  ) {
    return true;
  }
  return false;
}

/**
 * Creates or resumes a Web Audio `AudioContext` directly inside a user tap/click
 * gesture handler so Android Chrome and iOS Safari never leave the AudioContext
 * suspended at 0% volume.
 */
export async function createOrResumeGestureAudioContext(
  existing?: AudioContext | null
): Promise<AudioContext | null> {
  if (typeof window === "undefined") return null;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx =
      existing && existing.state !== "closed" ? existing : new AudioCtx();
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => {});
    }
    return ctx;
  } catch {
    return existing && existing.state !== "closed" ? existing : null;
  }
}

/**
 * Requests microphone access with mobile-safe and whisper-grade capture settings:
 * - On mobile: `{ echoCancellation: true, autoGainControl: true, noiseSuppression: false }`
 *   with automatic fallback to `{ audio: true }` if OverconstrainedError occurs.
 * - On desktop: `{ autoGainControl: true, noiseSuppression: false, echoCancellation: false }`
 *   with automatic fallback to `{ audio: true }`.
 */
export async function requestMicrophoneStream(
  existingStream?: MediaStream | null
): Promise<MediaStream> {
  if (existingStream) {
    const liveTracks = existingStream
      .getAudioTracks()
      .filter((t) => t.readyState === "live");
    if (liveTracks.length > 0) {
      liveTracks.forEach((t) => {
        t.enabled = true;
      });
      return existingStream;
    }
  }

  const supportError = getMediaSupportError();
  if (supportError) {
    throw new Error(supportError);
  }

  const mobile = isMobileBrowser();
  const attempts: MediaStreamConstraints[] = mobile
    ? [
        {
          audio: {
            echoCancellation: true,
            autoGainControl: true,
            noiseSuppression: false,
          },
          video: false,
        },
        {
          audio: {
            autoGainControl: true,
            noiseSuppression: false,
          },
          video: false,
        },
        { audio: true, video: false },
      ]
    : [
        {
          audio: {
            autoGainControl: true,
            noiseSuppression: false,
            echoCancellation: false,
          },
          video: false,
        },
        { audio: true, video: false },
      ];

  let lastError: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastError = err;
      if (isPermissionDeniedError(err)) {
        throw new Error(
          "Microphone permission denied. Allow microphone access in your browser settings and try again."
        );
      }
    }
  }

  throw new Error(
    lastError instanceof Error
      ? lastError.message
      : "Microphone permission is required and stays active during the exam."
  );
}
