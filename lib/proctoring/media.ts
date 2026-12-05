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

/**
 * Requests microphone access with whisper-grade capture settings:
 * - autoGainControl: true (boosts soft whispers & low voices)
 * - noiseSuppression: false (prevents browser DSP from clipping quiet whispers)
 * - echoCancellation: false
 * Falls back gracefully to `{ audio: true }` if unsupported by the device/browser.
 */
export async function requestMicrophoneStream(): Promise<MediaStream> {
  const supportError = getMediaSupportError();
  if (supportError) {
    throw new Error(supportError);
  }

  const attempts: MediaStreamConstraints[] = [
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
