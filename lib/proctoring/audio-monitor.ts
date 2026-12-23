import { isMobileBrowser } from "@/lib/proctoring/media";

export type MicStreamStatus = "active" | "muted" | "ended" | "missing";

export const AUDIO_SAMPLE_INTERVAL_MS = 50; // 50ms AnalyserNode polling (fftSize=1024, smoothingTimeConstant=0.35)
export const AUDIO_CALIBRATION_DURATION_MS = 1500; // 1.5s ambient vocal-band noise floor calibration
export const AUDIO_AMBIENT_FLOOR_MAX = 0.015; // Clamp ambient calibration low so soft speech is never masked
export const VOCAL_BAND_LOW_HZ = 300; // Human speech formants lower bound (ignores <250Hz fan/AC rumble)
export const VOCAL_BAND_HIGH_HZ = 3400; // Human speech formants upper bound (ignores >4000Hz keyboard clicks)
export const RUMBLE_BAND_HIGH_HZ = 250; // Low-frequency ambient rumble cutoff
export const CLICK_BAND_LOW_HZ = 4000; // High-frequency click/tap cutoff
export const VOCAL_MIN_SPEECH_FLOOR = 12; // 0-255 byte FFT minimum speech energy floor
export const VOCAL_FLOOR_MULTIPLIER = 1.45; // Must exceed noiseFloor * 1.45 + 6
export const VOCAL_FLOOR_MARGIN = 6; // Additive byte-scale safety margin above noise floor
export const VOCAL_NOISE_EMA_ALPHA = 0.02; // Slow ambient adaptation during quiet intervals only
export const VOCAL_ENERGY_RATIO_MIN = 0.36; // Speech band share of total energy (rejects broadband clicks/static)
export const VOCAL_SUSTAIN_MS = 260; // 250-300ms sustained speech trigger (5-6 polls at 50ms)
export const VOCAL_DROPOUT_BRIDGE_MS = 100; // Bridge brief syllable gaps without resetting sustain timer
export const VOCAL_GATE_MIN_RMS = 0.0025; // Ultra-sensitive speech-band RMS for legacy VAD helper
export const BOOSTED_CLIP_MIN_RMS = 0.006; // Boosted AnalyserNode RMS gate for triggering/sending clips
export const VOCAL_GATE_FLOOR_MULTIPLIER = 1.45; // Must exceed 1.45x calibrated ambient noise floor
export const MOBILE_VOCAL_GATE_SUSTAINED_MS = 260; // >= 260ms sustained vocal energy triggers speech event
export const MOBILE_WHISPER_CLIP_DURATION_MS = 2000; // Legacy compatibility constant for 2.0-second clip helper
export const BURST_MIN_SPEECH_MS = 650; // Stop & dispatch burst clip 650ms after speechDetectedAt
export const BURST_SILENCE_STOP_MS = 220; // Or stop early after 220ms of silence following a short word
export const BURST_MAX_CLIP_MS = 1100; // Hard cap for speech-triggered burst clip
export const BURST_AUDIO_BITS_PER_SECOND = 16_000; // Compact 16 kbps opus/mp4 for fastest upload
export const BURST_SUSPENDED_CLIP_MS = 1200; // 1.2s fallback clip when AudioContext is suspended
export const MOBILE_AUDIO_CLIP_COOLDOWN_MS = 4500; // 4.5-second post-violation cooldown between voice strikes
export const AUDIO_CLIP_NON_VIOLATION_GAP_MS = 200; // Brief non-overlapping gap after silent/non-violation clips
export const AUDIO_SUSPENDED_FALLBACK_INTERVAL_MS = 1200; // 1.2s fallback capture interval when AudioContext is suspended/unavailable
export const AUDIO_SUSPENDED_MIN_BLOB_BYTES = 1200; // Minimum blob size to send when AudioContext cannot measure RMS
export const WHISPER_HIGHPASS_HZ = 300;
export const WHISPER_LOWPASS_HZ = 3400;
export const WHISPER_COMPRESSOR_THRESHOLD = -42;
export const WHISPER_COMPRESSOR_KNEE = 18;
export const WHISPER_COMPRESSOR_RATIO = 8;
export const WHISPER_COMPRESSOR_ATTACK = 0.003;
export const WHISPER_COMPRESSOR_RELEASE = 0.15;
export const WHISPER_GAIN_FACTOR = 3.2;

/**
 * Pure helper: determines whether a clip should be sent to `/api/proctoring/check-speech`
 * based on boosted peak RMS (`>= 0.006`) or suspended/unavailable blob size (`> 1200`).
 */
export function shouldSendWhisperClip(
  peakBoostedRms: number,
  isSuspendedOrUnavailable: boolean,
  blobSizeBytes: number
): boolean {
  if (Number.isFinite(peakBoostedRms) && peakBoostedRms >= BOOSTED_CLIP_MIN_RMS) {
    return true;
  }
  return (
    isSuspendedOrUnavailable &&
    Number.isFinite(blobSizeBytes) &&
    blobSizeBytes > AUDIO_SUSPENDED_MIN_BLOB_BYTES
  );
}

export interface AudioSampleMetrics {
  voiceEnergy: number; // 0..1 RMS energy in 300Hz-3400Hz human vocal band
  timeRms: number; // 0..1 time-domain RMS energy
  levelPercent: number; // 0..100 UI visualizer percentage
  vocalBandAvg?: number; // 0..255 byte FFT average in 300Hz-3400Hz vocal band
  vocalBandRatio?: number; // Fraction of total FFT energy inside 300Hz-3400Hz
  noiseFloorByte?: number; // Adaptive 0..255 ambient noise floor in vocal band
  speechThresholdByte?: number; // Dynamic byte threshold used for speech detection
  ambientSpeechFloor?: number;
  audioContextUnavailableOrSuspended?: boolean;
  directLocalSpeech?: boolean; // True when sustained 300-3400Hz local speech detector fired
  speechDurationMs?: number;
}

/**
 * Pure helper: computes the speech-band activation threshold and whether current
 * vocal-band RMS exceeds `Math.max(0.0025, ambientSpeechFloor * 1.35)`.
 */
export function evaluateSpeechBandGate(
  speechBandRms: number,
  ambientSpeechFloor: number
): { threshold: number; isActive: boolean } {
  const safeFloor = Number.isFinite(ambientSpeechFloor)
    ? Math.max(0, ambientSpeechFloor)
    : 0;
  const threshold = Math.max(
    VOCAL_GATE_MIN_RMS,
    safeFloor * VOCAL_GATE_FLOOR_MULTIPLIER
  );
  const isActive = Number.isFinite(speechBandRms) && speechBandRms > threshold;
  return { threshold, isActive };
}

/**
 * Pure helper: gentle downward-only ambient noise floor adaptation so steady
 * speech or cheating whispers never drift the floor upward.
 */
export function updateAmbientSpeechFloorDownward(
  currentFloor: number,
  observedSpeechBandRms: number
): number {
  if (!Number.isFinite(currentFloor) || currentFloor <= 0) {
    return Math.max(0, observedSpeechBandRms);
  }
  if (
    !Number.isFinite(observedSpeechBandRms) ||
    observedSpeechBandRms >= currentFloor
  ) {
    return currentFloor;
  }
  return currentFloor * 0.96 + observedSpeechBandRms * 0.04;
}

/**
 * Computes time-domain RMS from Float32 or Uint8 time-domain samples.
 */
export function computeTimeDomainRms(
  timeData: Uint8Array,
  floatTimeData?: Float32Array | null
): number {
  if (floatTimeData && floatTimeData.length > 0) {
    let sumSq = 0;
    for (let i = 0; i < floatTimeData.length; i += 1) {
      const sample = floatTimeData[i] ?? 0;
      sumSq += sample * sample;
    }
    return Math.sqrt(sumSq / floatTimeData.length);
  }

  let timeSqSum = 0;
  const len = Math.max(1, timeData.length);
  for (let i = 0; i < timeData.length; i += 1) {
    const centered = ((timeData[i] ?? 128) - 128) / 128;
    timeSqSum += centered * centered;
  }
  return Math.sqrt(timeSqSum / len);
}

/**
 * Computes normalized microphone level and 300Hz–3400Hz vocal-band RMS.
 * Never triggers strikes directly.
 */
export function computeAudioMetrics(
  freqData: Uint8Array,
  timeData: Uint8Array,
  speechLowBin: number,
  speechHighBin: number,
  floatTimeData?: Float32Array | null,
  mobile: boolean = isMobileBrowser()
): AudioSampleMetrics {
  let voiceSqSum = 0;
  const voiceCount = Math.max(1, speechHighBin - speechLowBin + 1);
  for (let i = speechLowBin; i <= speechHighBin; i += 1) {
    const norm = (freqData[i] ?? 0) / 255;
    voiceSqSum += norm * norm;
  }
  const voiceEnergy = Math.sqrt(voiceSqSum / voiceCount);
  const timeRms = computeTimeDomainRms(timeData, floatTimeData);

  const rmsGainPercent = mobile ? timeRms * 320 : timeRms * 340;
  const fftGainPercent = voiceEnergy * 220;
  const levelPercent = Math.min(
    100,
    Math.round(Math.max(rmsGainPercent, fftGainPercent))
  );

  return {
    voiceEnergy,
    timeRms,
    levelPercent,
  };
}

function pickSupportedMobileAudioMimeType(): string {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof MediaRecorder.isTypeSupported !== "function"
  ) {
    return "";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Try next MIME candidate
    }
  }
  return "";
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Failed to encode audio blob."));
      }
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error("FileReader error."));
    reader.readAsDataURL(blob);
  });
}

export async function captureMobileThreeSecondWhisperClip(
  sharedStream: MediaStream,
  durationMs: number = MOBILE_WHISPER_CLIP_DURATION_MS,
  signal?: AbortSignal,
  cloneTracks = true
): Promise<{
  audioBase64: string;
  mimeType: string;
  blobSizeBytes: number;
} | null> {
  if (
    typeof window === "undefined" ||
    typeof MediaRecorder === "undefined" ||
    signal?.aborted
  ) {
    return null;
  }

  const liveAudioTracks = sharedStream
    .getAudioTracks()
    .filter((t) => t.readyState === "live" && t.enabled);
  if (liveAudioTracks.length === 0) {
    return null;
  }

  const clonedTracks: MediaStreamTrack[] = [];
  const recorderTracks = cloneTracks
    ? liveAudioTracks.map((t) => {
        try {
          const cloned = t.clone();
          clonedTracks.push(cloned);
          return cloned;
        } catch {
          return t;
        }
      })
    : liveAudioTracks;
  const audioOnlyStream = new MediaStream(recorderTracks);
  const preferredMime = pickSupportedMobileAudioMimeType();

  return new Promise((resolve) => {
    let recorder: MediaRecorder | null = null;
    let stopTimer: number | null = null;
    let settled = false;
    const chunks: BlobPart[] = [];

    const finish = (
      res: {
        audioBase64: string;
        mimeType: string;
        blobSizeBytes: number;
      } | null
    ) => {
      if (settled) return;
      settled = true;
      if (stopTimer !== null) {
        window.clearTimeout(stopTimer);
        stopTimer = null;
      }
      for (const ct of clonedTracks) {
        try {
          ct.stop();
        } catch {
          // Ignore track stop errors
        }
      }
      resolve(res);
    };

    try {
      recorder = preferredMime
        ? new MediaRecorder(audioOnlyStream, {
            mimeType: preferredMime,
            audioBitsPerSecond: BURST_AUDIO_BITS_PER_SECOND,
          })
        : new MediaRecorder(audioOnlyStream);
    } catch {
      try {
        recorder = new MediaRecorder(audioOnlyStream);
      } catch {
        finish(null);
        return;
      }
    }

    const onAbort = () => {
      try {
        if (recorder && recorder.state !== "inactive") {
          recorder.stop();
        }
      } catch {
        // Ignore stop error
      }
      finish(null);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        chunks.push(e.data);
      }
    };

    recorder.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      finish(null);
    };

    recorder.onstop = () => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted || chunks.length === 0) {
        finish(null);
        return;
      }
      const rawMime = recorder?.mimeType || preferredMime || "audio/webm";
      const cleanMime = rawMime.split(";")[0].trim().toLowerCase() || "audio/webm";
      const blob = new Blob(chunks, { type: rawMime });
      const blobSizeBytes = blob.size;
      if (blobSizeBytes < 256) {
        finish(null);
        return;
      }
      void blobToBase64(blob)
        .then((dataUrl) => {
          finish({
            audioBase64: dataUrl,
            mimeType: cleanMime,
            blobSizeBytes,
          });
        })
        .catch(() => {
          finish(null);
        });
    };

    try {
      recorder.start();
      stopTimer = window.setTimeout(() => {
        stopTimer = null;
        try {
          if (recorder && recorder.state !== "inactive") {
            recorder.stop();
          }
        } catch {
          finish(null);
        }
      }, durationMs);
    } catch {
      signal?.removeEventListener("abort", onAbort);
      finish(null);
    }
  });
}

export interface SpeechBurstClipResult {
  audioBase64: string;
  mimeType: string;
  blobSizeBytes: number;
  peakBoostedRms: number;
  durationMs: number;
  stopReason: "speech_650ms" | "silence_220ms" | "max_cap" | "suspended_1200ms";
}

/**
 * Speech-triggered burst clip capture (`audioBitsPerSecond: 16_000`) for sub-0.5s detection:
 * - Monitors boosted RMS every `40ms` (`AUDIO_SAMPLE_INTERVAL_MS`).
 * - When boosted RMS >= `0.006` (`BOOSTED_CLIP_MIN_RMS`), marks `speechDetectedAt = performance.now()`.
 * - Stops and returns standalone clip as soon as `650ms` elapses since `speechDetectedAt`,
 *   OR after `220ms` of silence following a short spoken word,
 *   OR at the `1100ms` hard cap (`1200ms` when AudioContext is suspended/unavailable).
 */
export async function captureSpeechTriggeredBurstClip(
  sharedStream: MediaStream,
  options?: {
    signal?: AbortSignal;
    cloneTracks?: boolean;
    initialBoostedRms?: number;
    getBoostedRms?: () => number;
    isSuspendedOrUnavailable?: boolean;
    minSpeechMs?: number;
    silenceStopMs?: number;
    maxClipMs?: number;
    suspendedClipMs?: number;
    pollIntervalMs?: number;
  }
): Promise<SpeechBurstClipResult | null> {
  const signal = options?.signal;
  if (
    typeof window === "undefined" ||
    typeof MediaRecorder === "undefined" ||
    signal?.aborted
  ) {
    return null;
  }

  const liveAudioTracks = sharedStream
    .getAudioTracks()
    .filter((t) => t.readyState === "live" && t.enabled);
  if (liveAudioTracks.length === 0) {
    return null;
  }

  const cloneTracks = options?.cloneTracks ?? true;
  const clonedTracks: MediaStreamTrack[] = [];
  const recorderTracks = cloneTracks
    ? liveAudioTracks.map((t) => {
        try {
          const cloned = t.clone();
          clonedTracks.push(cloned);
          return cloned;
        } catch {
          return t;
        }
      })
    : liveAudioTracks;
  const audioOnlyStream = new MediaStream(recorderTracks);
  const preferredMime = pickSupportedMobileAudioMimeType();

  const isSuspended = Boolean(options?.isSuspendedOrUnavailable);
  const minSpeechMs = options?.minSpeechMs ?? BURST_MIN_SPEECH_MS;
  const silenceStopMs = options?.silenceStopMs ?? BURST_SILENCE_STOP_MS;
  const maxClipMs = isSuspended
    ? options?.suspendedClipMs ?? BURST_SUSPENDED_CLIP_MS
    : options?.maxClipMs ?? BURST_MAX_CLIP_MS;
  const pollIntervalMs = options?.pollIntervalMs ?? AUDIO_SAMPLE_INTERVAL_MS;

  const nowPerf = () =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

  const startedAtPerf = nowPerf();
  let peakBoostedRms = Math.max(0, options?.initialBoostedRms ?? 0);
  let speechDetectedAtPerf: number | null =
    peakBoostedRms >= BOOSTED_CLIP_MIN_RMS ? startedAtPerf : null;
  let lastSpeechActiveAtPerf: number | null = speechDetectedAtPerf;
  let stopReason: SpeechBurstClipResult["stopReason"] = isSuspended
    ? "suspended_1200ms"
    : "max_cap";

  return new Promise((resolve) => {
    let recorder: MediaRecorder | null = null;
    let pollTimer: number | null = null;
    let capTimer: number | null = null;
    let settled = false;
    let stopRequested = false;
    const chunks: BlobPart[] = [];

    const clearTimers = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      if (capTimer !== null) {
        window.clearTimeout(capTimer);
        capTimer = null;
      }
    };

    const finish = (res: SpeechBurstClipResult | null) => {
      if (settled) return;
      settled = true;
      clearTimers();
      for (const ct of clonedTracks) {
        try {
          ct.stop();
        } catch {
          // Ignore track stop errors
        }
      }
      resolve(res);
    };

    const requestStop = (reason: SpeechBurstClipResult["stopReason"]) => {
      if (stopRequested) return;
      stopRequested = true;
      stopReason = reason;
      clearTimers();
      try {
        if (recorder && recorder.state !== "inactive") {
          recorder.stop();
        } else {
          finish(null);
        }
      } catch {
        finish(null);
      }
    };

    try {
      recorder = preferredMime
        ? new MediaRecorder(audioOnlyStream, {
            mimeType: preferredMime,
            audioBitsPerSecond: BURST_AUDIO_BITS_PER_SECOND,
          })
        : new MediaRecorder(audioOnlyStream);
    } catch {
      try {
        recorder = new MediaRecorder(audioOnlyStream);
      } catch {
        finish(null);
        return;
      }
    }

    const onAbort = () => {
      try {
        if (recorder && recorder.state !== "inactive") {
          recorder.stop();
        }
      } catch {
        // Ignore abort stop error
      }
      finish(null);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        chunks.push(e.data);
      }
    };

    recorder.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      finish(null);
    };

    recorder.onstop = () => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted || chunks.length === 0) {
        finish(null);
        return;
      }
      const rawMime = recorder?.mimeType || preferredMime || "audio/webm";
      const cleanMime = rawMime.split(";")[0].trim().toLowerCase() || "audio/webm";
      const blob = new Blob(chunks, { type: rawMime });
      const blobSizeBytes = blob.size;
      if (blobSizeBytes < 256) {
        finish(null);
        return;
      }
      const durationMs = Math.max(0, Math.round(nowPerf() - startedAtPerf));
      void blobToBase64(blob)
        .then((dataUrl) => {
          finish({
            audioBase64: dataUrl,
            mimeType: cleanMime,
            blobSizeBytes,
            peakBoostedRms,
            durationMs,
            stopReason,
          });
        })
        .catch(() => {
          finish(null);
        });
    };

    try {
      recorder.start();

      if (!isSuspended && typeof options?.getBoostedRms === "function") {
        pollTimer = window.setInterval(() => {
          if (stopRequested || signal?.aborted) return;
          const rms = options.getBoostedRms?.() ?? 0;
          const t = nowPerf();
          if (Number.isFinite(rms) && rms > peakBoostedRms) {
            peakBoostedRms = rms;
          }
          if (Number.isFinite(rms) && rms >= BOOSTED_CLIP_MIN_RMS) {
            if (speechDetectedAtPerf === null) {
              speechDetectedAtPerf = t;
            }
            lastSpeechActiveAtPerf = t;
          }
          if (speechDetectedAtPerf !== null) {
            const elapsedSinceSpeech = t - speechDetectedAtPerf;
            const silenceMs =
              lastSpeechActiveAtPerf !== null ? t - lastSpeechActiveAtPerf : 0;
            if (elapsedSinceSpeech >= minSpeechMs) {
              requestStop("speech_650ms");
              return;
            }
            if (elapsedSinceSpeech >= 180 && silenceMs >= silenceStopMs) {
              requestStop("silence_220ms");
              return;
            }
          }
          if (t - startedAtPerf >= maxClipMs) {
            requestStop("max_cap");
          }
        }, pollIntervalMs);
      }

      capTimer = window.setTimeout(() => {
        requestStop(isSuspended ? "suspended_1200ms" : "max_cap");
      }, maxClipMs);
    } catch {
      signal?.removeEventListener("abort", onAbort);
      finish(null);
    }
  });
}

export interface AudioMonitorController {
  stop: (closeAudioContext?: boolean) => void;
  tick: (nowMs?: number) => void;
  getLevel: () => number;
  getAmbientFloor: () => number;
  getRawTimeRms: () => number;
  getBoostedStream: () => { stream: MediaStream; isBoosted: boolean };
  getAudioContextState: () => AudioContextState | "unavailable";
  isSpeechGateOpen: () => boolean;
  resumeContext: () => void;
  setPaused: (paused: boolean) => void;
}

/**
 * Single shared Web Audio whisper-boost pipeline (`fftSize: 1024`, `smoothingTimeConstant: 0.7`):
 * - Processes mic audio through:
 *   `100 Hz` high-pass -> `4500 Hz` low-pass -> `DynamicsCompressor(-42, 18, 8, 0.003, 0.15)` -> `GainNode(3.2)`
 * - Feeds output into BOTH `AnalyserNode` (VAD) AND `MediaStreamAudioDestinationNode` (for `MediaRecorder`),
 *   falling back cleanly to raw mic stream if `createMediaStreamDestination` is unavailable or fails.
 */
export function startVoiceActivityMonitor(params: {
  stream: MediaStream;
  existingAudioContext?: AudioContext | null;
  useExternalScheduler?: boolean;
  onVolumeChange?: (percent: number) => void;
  onCalibrationChange?: (calibrating: boolean) => void;
  onMicStatusChange?: (status: MicStreamStatus, reason?: string) => void;
  onSustainedVocalActivity?: (metrics: AudioSampleMetrics) => void;
  onSpeechGateChange?: (active: boolean) => void;
}): AudioMonitorController {
  const audioTracks = params.stream.getAudioTracks();
  if (audioTracks.length === 0 || typeof window === "undefined") {
    params.onMicStatusChange?.(
      "missing",
      "No active microphone track found. Re-enable your microphone."
    );
    return {
      stop: () => {},
      tick: () => {},
      getLevel: () => 0,
      getAmbientFloor: () => 0,
      getRawTimeRms: () => 0,
      getBoostedStream: () => ({ stream: params.stream, isBoosted: false }),
      getAudioContextState: () => "unavailable",
      isSpeechGateOpen: () => false,
      resumeContext: () => {},
      setPaused: () => {},
    };
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;

  let audioCtx: AudioContext | null = null;
  let ownsContext = false;
  if (params.existingAudioContext && params.existingAudioContext.state !== "closed") {
    audioCtx = params.existingAudioContext;
    ownsContext = false;
  } else if (AudioCtx) {
    try {
      audioCtx = new AudioCtx();
      ownsContext = true;
    } catch (err) {
      console.warn(
        "[VoiceGuard] AudioContext unavailable — falling back to blob-size clip checks:",
        err instanceof Error ? err.message : String(err)
      );
      audioCtx = null;
    }
  }

  if (audioCtx && audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }

  // Persistent pointerdown + keydown gesture listeners so Android/iOS always unlock a suspended AudioContext
  const handleGestureUnlock = () => {
    try {
      if (audioCtx && audioCtx.state === "suspended") {
        void audioCtx.resume().catch(() => {});
      }
    } catch {
      // Ignore resume errors
    }
  };
  document.addEventListener("pointerdown", handleGestureUnlock, { passive: true });
  document.addEventListener("keydown", handleGestureUnlock, { passive: true });

  console.info("[VoiceGuard] Audio monitor initialized", {
    audioCtxState: audioCtx?.state ?? "unavailable",
    sampleRate: audioCtx?.sampleRate ?? 0,
    trackLabel: audioTracks[0]?.label || "microphone",
    trackEnabled: audioTracks[0]?.enabled,
    trackMuted: audioTracks[0]?.muted,
    mobile: isMobileBrowser(),
  });

  if (!audioCtx) {
    // Fallback mode when AudioContext cannot be constructed (e.g. restricted mobile WebView).
    let stoppedFallback = false;
    let pausedFallback = false;
    let lastFallbackTriggerAtMs = 0;
    const inspectFallbackTracks = () => {
      const tracks = params.stream.getAudioTracks();
      if (tracks.length === 0) {
        params.onMicStatusChange?.("missing", "No microphone input connected.");
        return false;
      }
      const primary = tracks[0];
      if (primary.readyState === "ended") {
        params.onMicStatusChange?.(
          "ended",
          "Microphone was disconnected. Re-enable your microphone to continue."
        );
        return false;
      }
      if (!primary.enabled || primary.muted) {
        params.onMicStatusChange?.(
          "muted",
          "Microphone is muted. Unmute your microphone so audio proctoring stays active."
        );
        return false;
      }
      params.onMicStatusChange?.("active");
      return true;
    };
    inspectFallbackTracks();
    params.onCalibrationChange?.(false);
    const fallbackTick = (nowMs: number = Date.now()) => {
      if (stoppedFallback || pausedFallback) return;
      if (typeof document !== "undefined" && document.hidden) return;
      if (!inspectFallbackTracks()) return;
      if (nowMs - lastFallbackTriggerAtMs >= AUDIO_SUSPENDED_FALLBACK_INTERVAL_MS) {
        lastFallbackTriggerAtMs = nowMs;
        params.onSustainedVocalActivity?.({
          voiceEnergy: 0,
          timeRms: 0,
          levelPercent: 0,
          ambientSpeechFloor: 0,
          audioContextUnavailableOrSuspended: true,
        });
      }
    };
    const fallbackIntervalId = params.useExternalScheduler
      ? null
      : window.setInterval(() => fallbackTick(), AUDIO_SAMPLE_INTERVAL_MS);
    return {
      stop: () => {
        stoppedFallback = true;
        if (fallbackIntervalId !== null) window.clearInterval(fallbackIntervalId);
        document.removeEventListener("pointerdown", handleGestureUnlock);
        document.removeEventListener("keydown", handleGestureUnlock);
      },
      tick: fallbackTick,
      getLevel: () => 0,
      getAmbientFloor: () => 0,
      getRawTimeRms: () => 0,
      getBoostedStream: () => ({ stream: params.stream, isBoosted: false }),
      getAudioContextState: () => "unavailable",
      isSpeechGateOpen: () => false,
      resumeContext: () => {},
      setPaused: (nextPaused: boolean) => {
        pausedFallback = nextPaused;
      },
    };
  }

  // Clone the active audio track so LiveKit/MediaRecorder can never mute or block local PCM monitoring
  const primaryOriginalTrack = audioTracks[0];
  let clonedMonitorTrack: MediaStreamTrack | null = null;
  let monitorStream: MediaStream = params.stream;
  if (primaryOriginalTrack && typeof primaryOriginalTrack.clone === "function") {
    try {
      const cloned = primaryOriginalTrack.clone();
      cloned.enabled = true;
      clonedMonitorTrack = cloned;
      monitorStream = new MediaStream([cloned]);
    } catch {
      clonedMonitorTrack = null;
      monitorStream = params.stream;
    }
  }

  const source = audioCtx.createMediaStreamSource(monitorStream);
  const highpass =
    typeof audioCtx.createBiquadFilter === "function"
      ? audioCtx.createBiquadFilter()
      : null;
  const lowpass =
    typeof audioCtx.createBiquadFilter === "function"
      ? audioCtx.createBiquadFilter()
      : null;
  const compressor =
    typeof audioCtx.createDynamicsCompressor === "function"
      ? audioCtx.createDynamicsCompressor()
      : null;
  const gainNode =
    typeof audioCtx.createGain === "function" ? audioCtx.createGain() : null;
  let destination: MediaStreamAudioDestinationNode | null = null;
  if (typeof audioCtx.createMediaStreamDestination === "function") {
    try {
      destination = audioCtx.createMediaStreamDestination();
    } catch (err) {
      console.warn(
        "[VoiceGuard] MediaStreamAudioDestinationNode unavailable — falling back to raw mic:",
        err instanceof Error ? err.message : String(err)
      );
      destination = null;
    }
  }

  // Dedicated unfiltered analyser gives exact 300-3400Hz vs <250Hz rumble vs >4000Hz click FFT bins
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.35;
  source.connect(analyser);

  // Boosted destination branch kept for any auxiliary clip helper consumers
  if (highpass && lowpass && gainNode) {
    highpass.type = "highpass";
    highpass.frequency.value = WHISPER_HIGHPASS_HZ;
    highpass.Q.value = 0.7;

    lowpass.type = "lowpass";
    lowpass.frequency.value = WHISPER_LOWPASS_HZ;
    lowpass.Q.value = 0.7;

    gainNode.gain.value = WHISPER_GAIN_FACTOR;

    source.connect(highpass);
    highpass.connect(lowpass);

    if (compressor) {
      compressor.threshold.value = WHISPER_COMPRESSOR_THRESHOLD;
      compressor.knee.value = WHISPER_COMPRESSOR_KNEE;
      compressor.ratio.value = WHISPER_COMPRESSOR_RATIO;
      compressor.attack.value = WHISPER_COMPRESSOR_ATTACK;
      compressor.release.value = WHISPER_COMPRESSOR_RELEASE;
      lowpass.connect(compressor);
      compressor.connect(gainNode);
    } else {
      lowpass.connect(gainNode);
    }

    if (destination) {
      try {
        gainNode.connect(destination);
      } catch {
        destination = null;
      }
    }
  } else if (destination) {
    try {
      source.connect(destination);
    } catch {
      destination = null;
    }
  }

  console.info("[VoiceGuard] Direct vocal-band speech engine ready", {
    vocalBandHz: `${VOCAL_BAND_LOW_HZ}-${VOCAL_BAND_HIGH_HZ}`,
    fftSize: analyser.fftSize,
    smoothing: analyser.smoothingTimeConstant,
    pollIntervalMs: AUDIO_SAMPLE_INTERVAL_MS,
    sustainMs: VOCAL_SUSTAIN_MS,
    dropoutBridgeMs: VOCAL_DROPOUT_BRIDGE_MS,
    clonedTrack: Boolean(clonedMonitorTrack),
  });

  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const timeData = new Uint8Array(analyser.fftSize);
  const floatTimeData =
    typeof analyser.getFloatTimeDomainData === "function"
      ? new Float32Array(analyser.fftSize)
      : null;
  const sampleRate = audioCtx.sampleRate || 48000;
  const binHz = sampleRate / analyser.fftSize;
  const mobile = isMobileBrowser();

  const speechLowBin = Math.max(1, Math.floor(VOCAL_BAND_LOW_HZ / binHz));
  const speechHighBin = Math.min(
    freqData.length - 1,
    Math.ceil(VOCAL_BAND_HIGH_HZ / binHz)
  );
  const rumbleHighBin = Math.min(
    Math.max(1, speechLowBin - 1),
    Math.ceil(RUMBLE_BAND_HIGH_HZ / binHz)
  );
  const clickLowBin = Math.min(
    freqData.length - 1,
    Math.max(speechHighBin + 1, Math.floor(CLICK_BAND_LOW_HZ / binHz))
  );

  let currentPercent = 0;
  let currentRawTimeRms = 0;
  let stopped = false;
  let paused = false;
  let lastTrackStatus: MicStreamStatus | null = null;

  const calibrationStartedAtMs = Date.now();
  let isCalibrating = true;
  const calibrationSamples: number[] = [];
  let ambientSpeechFloor = 0.002;
  let noiseFloorByte = 4;
  let speechStartedAtMs: number | null = null;
  let lastSpeechFrameAtMs: number | null = null;
  let speechGateOpen = false;
  let lastSpeechGateActiveAtMs = 0;
  let lastVoiceDebugAtMs = 0;
  let lastSuspendedTriggerAtMs = 0;

  const reportTrackStatus = (status: MicStreamStatus, reason?: string) => {
    if (lastTrackStatus !== status) {
      lastTrackStatus = status;
      params.onMicStatusChange?.(status, reason);
    }
  };

  const inspectTracks = () => {
    const tracks = params.stream.getAudioTracks();
    if (tracks.length === 0) {
      reportTrackStatus("missing", "No microphone input connected.");
      return false;
    }
    const primary = tracks[0];
    const monitorTrack = clonedMonitorTrack ?? primary;
    if (primary.readyState !== "live" || monitorTrack.readyState !== "live") {
      reportTrackStatus(
        "ended",
        "Microphone was disconnected or revoked. Re-enable your microphone to continue."
      );
      return false;
    }
    if (!primary.enabled || primary.muted || !monitorTrack.enabled || monitorTrack.muted) {
      reportTrackStatus(
        "muted",
        "Microphone is muted. Unmute your microphone so audio proctoring stays active."
      );
      return false;
    }
    reportTrackStatus("active");
    return true;
  };

  inspectTracks();

  const cleanupListeners: Array<() => void> = [];
  const watchedTracks: MediaStreamTrack[] = clonedMonitorTrack
    ? [...audioTracks, clonedMonitorTrack]
    : [...audioTracks];
  for (const track of watchedTracks) {
    const onEnded = () => {
      if (!stopped) inspectTracks();
    };
    const onMute = () => {
      if (!stopped) inspectTracks();
    };
    const onUnmute = () => {
      if (!stopped) inspectTracks();
    };
    track.addEventListener("ended", onEnded);
    track.addEventListener("mute", onMute);
    track.addEventListener("unmute", onUnmute);
    cleanupListeners.push(() => {
      track.removeEventListener("ended", onEnded);
      track.removeEventListener("mute", onMute);
      track.removeEventListener("unmute", onUnmute);
    });
  }

  params.onCalibrationChange?.(true);

  const setGateState = (open: boolean) => {
    if (speechGateOpen !== open) {
      speechGateOpen = open;
      params.onSpeechGateChange?.(open);
    }
  };

  const tick = (nowMs: number = Date.now()) => {
    try {
      if (stopped || paused) return;
      if (typeof document !== "undefined" && document.hidden) return;

      if (audioCtx.state === "suspended") {
        void audioCtx.resume().catch(() => {});
      }

      const trackOk = inspectTracks();
      if (!trackOk) {
        currentPercent = 0;
        currentRawTimeRms = 0;
        speechStartedAtMs = null;
        lastSpeechFrameAtMs = null;
        setGateState(false);
        params.onVolumeChange?.(0);
        return;
      }

      if (audioCtx.state === "suspended") {
        if (isCalibrating && nowMs - calibrationStartedAtMs >= AUDIO_CALIBRATION_DURATION_MS) {
          isCalibrating = false;
          params.onCalibrationChange?.(false);
        }
        if (nowMs - lastSuspendedTriggerAtMs >= AUDIO_SUSPENDED_FALLBACK_INTERVAL_MS) {
          lastSuspendedTriggerAtMs = nowMs;
          params.onSustainedVocalActivity?.({
            voiceEnergy: 0,
            timeRms: 0,
            levelPercent: 0,
            ambientSpeechFloor,
            audioContextUnavailableOrSuspended: true,
          });
        }
        return;
      }

      analyser.getByteFrequencyData(freqData);
      analyser.getByteTimeDomainData(timeData);
      if (floatTimeData) {
        analyser.getFloatTimeDomainData(floatTimeData);
      }

      const metrics = computeAudioMetrics(
        freqData,
        timeData,
        speechLowBin,
        speechHighBin,
        floatTimeData,
        mobile
      );

      // Compute 300-3400Hz speech band vs <250Hz rumble vs >4000Hz click averages on 0..255 byte FFT
      let vocalSum = 0;
      const vocalCount = Math.max(1, speechHighBin - speechLowBin + 1);
      for (let i = speechLowBin; i <= speechHighBin; i += 1) {
        vocalSum += freqData[i] ?? 0;
      }
      const vocalAvg = vocalSum / vocalCount;

      let totalSum = 0;
      for (let i = 1; i < freqData.length; i += 1) {
        totalSum += freqData[i] ?? 0;
      }
      const vocalBandRatio = vocalSum / Math.max(1, totalSum);

      let rumbleSum = 0;
      let rumbleCount = 0;
      for (let i = 1; i <= rumbleHighBin; i += 1) {
        rumbleSum += freqData[i] ?? 0;
        rumbleCount += 1;
      }
      const rumbleAvg = rumbleCount > 0 ? rumbleSum / rumbleCount : 0;

      let clickSum = 0;
      let clickCount = 0;
      for (let i = clickLowBin; i < freqData.length; i += 1) {
        clickSum += freqData[i] ?? 0;
        clickCount += 1;
      }
      const clickAvg = clickCount > 0 ? clickSum / clickCount : 0;

      // Live meter reflects vocal-band sensitivity cleanly
      const vocalMeterPct = Math.min(100, Math.round((vocalAvg / 90) * 100));
      currentPercent = Math.max(metrics.levelPercent, vocalMeterPct);
      currentRawTimeRms = metrics.timeRms;
      params.onVolumeChange?.(currentPercent);

      // Phase 1: 1.5s adaptive ambient room noise floor calibration
      if (isCalibrating) {
        calibrationSamples.push(vocalAvg);
        if (nowMs - calibrationStartedAtMs >= AUDIO_CALIBRATION_DURATION_MS) {
          if (calibrationSamples.length > 0) {
            const sorted = [...calibrationSamples].sort((a, b) => a - b);
            const medianIdx = Math.floor(sorted.length * 0.5);
            const medianByte = sorted[medianIdx] ?? 4;
            noiseFloorByte = Math.min(28, Math.max(1, medianByte));
            ambientSpeechFloor = Math.min(
              AUDIO_AMBIENT_FLOOR_MAX,
              Math.max(0.001, noiseFloorByte / 255)
            );
          }
          isCalibrating = false;
          console.debug("[VoiceGuard] Ambient noise floor calibrated", {
            noiseFloorByte: Number(noiseFloorByte.toFixed(2)),
            thresholdByte: Number(
              Math.max(
                noiseFloorByte * VOCAL_FLOOR_MULTIPLIER + VOCAL_FLOOR_MARGIN,
                VOCAL_MIN_SPEECH_FLOOR
              ).toFixed(2)
            ),
            sustainMs: VOCAL_SUSTAIN_MS,
            dropoutBridgeMs: VOCAL_DROPOUT_BRIDGE_MS,
          });
          params.onCalibrationChange?.(false);
        }
        return;
      }

      const speechThresholdByte = Math.max(
        noiseFloorByte * VOCAL_FLOOR_MULTIPLIER + VOCAL_FLOOR_MARGIN,
        VOCAL_MIN_SPEECH_FLOOR
      );

      // Reject pure high-frequency clicks (>4kHz) and low-frequency fan/AC rumble (<250Hz)
      const isNotClick = vocalAvg >= clickAvg * 1.25 || clickAvg < 10;
      const isNotPureRumble = vocalAvg >= rumbleAvg * 0.72 || vocalAvg >= speechThresholdByte * 1.5;
      const hasSpeechRatio = vocalBandRatio >= VOCAL_ENERGY_RATIO_MIN;
      const isSpeechFrame =
        vocalAvg > speechThresholdByte &&
        hasSpeechRatio &&
        isNotClick &&
        isNotPureRumble;

      if (isSpeechFrame) {
        if (speechStartedAtMs === null) {
          speechStartedAtMs = nowMs;
        }
        lastSpeechFrameAtMs = nowMs;
        const speechDurationMs = Math.max(0, nowMs - speechStartedAtMs);

        if (speechDurationMs >= VOCAL_SUSTAIN_MS) {
          lastSpeechGateActiveAtMs = nowMs;
          setGateState(true);
          speechStartedAtMs = null;
          lastSpeechFrameAtMs = null;
          if (nowMs - lastVoiceDebugAtMs > 1200) {
            lastVoiceDebugAtMs = nowMs;
            console.debug("[VoiceGuard] Direct local speech detected", {
              vocalAvg: Number(vocalAvg.toFixed(1)),
              thresholdByte: Number(speechThresholdByte.toFixed(1)),
              noiseFloorByte: Number(noiseFloorByte.toFixed(1)),
              vocalBandRatio: Number(vocalBandRatio.toFixed(2)),
              speechDurationMs,
            });
          }
          params.onSustainedVocalActivity?.({
            ...metrics,
            vocalBandAvg: Number(vocalAvg.toFixed(1)),
            vocalBandRatio: Number(vocalBandRatio.toFixed(3)),
            noiseFloorByte: Number(noiseFloorByte.toFixed(1)),
            speechThresholdByte: Number(speechThresholdByte.toFixed(1)),
            ambientSpeechFloor,
            directLocalSpeech: true,
            speechDurationMs,
          });
        }
      } else {
        // Bridge natural short pauses (<= 100ms) inside spoken syllables/words
        const withinBridge =
          lastSpeechFrameAtMs !== null &&
          nowMs - lastSpeechFrameAtMs <= VOCAL_DROPOUT_BRIDGE_MS;
        if (!withinBridge) {
          speechStartedAtMs = null;
          lastSpeechFrameAtMs = null;
          // Slow adaptive EMA (alpha = 0.02) during quiet intervals only
          noiseFloorByte = Math.min(
            28,
            Math.max(
              1,
              noiseFloorByte * (1 - VOCAL_NOISE_EMA_ALPHA) +
                Math.min(vocalAvg, noiseFloorByte * 1.4 + 4) * VOCAL_NOISE_EMA_ALPHA
            )
          );
          ambientSpeechFloor = updateAmbientSpeechFloorDownward(
            ambientSpeechFloor,
            metrics.voiceEnergy
          );
        }
        if (speechGateOpen && nowMs - lastSpeechGateActiveAtMs > 1400) {
          setGateState(false);
        }
      }
    } catch {
      // Never block or crash exam on transient audio buffer issues
    }
  };

  const intervalId = params.useExternalScheduler
    ? null
    : window.setInterval(() => {
        tick();
      }, AUDIO_SAMPLE_INTERVAL_MS);

  return {
    stop: (closeAudioContext: boolean = ownsContext) => {
      stopped = true;
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
      for (const unsub of cleanupListeners) unsub();
      document.removeEventListener("pointerdown", handleGestureUnlock);
      document.removeEventListener("keydown", handleGestureUnlock);
      setGateState(false);
      try {
        source.disconnect();
        highpass?.disconnect();
        lowpass?.disconnect();
        compressor?.disconnect();
        gainNode?.disconnect();
        analyser.disconnect();
        if (destination) {
          destination.disconnect();
          for (const track of destination.stream.getTracks()) {
            try {
              track.stop();
            } catch {
              // Ignore destination track stop errors
            }
          }
          destination = null;
        }
        if (clonedMonitorTrack) {
          try {
            clonedMonitorTrack.stop();
          } catch {
            // Ignore cloned track stop errors
          }
          clonedMonitorTrack = null;
        }
        if (closeAudioContext && audioCtx.state !== "closed") {
          void audioCtx.close().catch(() => {});
        }
      } catch {
        // Ignore cleanup errors
      }
    },
    tick,
    getLevel: () => currentPercent,
    getAmbientFloor: () => ambientSpeechFloor,
    getRawTimeRms: () => currentRawTimeRms,
    getBoostedStream: () => {
      const destTracks = destination?.stream
        .getAudioTracks()
        .filter((t) => t.readyState === "live" && t.enabled);
      if (
        destination &&
        audioCtx.state === "running" &&
        destTracks &&
        destTracks.length > 0
      ) {
        return { stream: destination.stream, isBoosted: true };
      }
      return { stream: params.stream, isBoosted: false };
    },
    getAudioContextState: () => audioCtx.state,
    isSpeechGateOpen: () => speechGateOpen,
    resumeContext: () => {
      try {
        if (audioCtx.state === "suspended") {
          void audioCtx.resume().catch(() => {});
        }
      } catch {
        // Ignore resume errors
      }
    },
    setPaused: (nextPaused: boolean) => {
      paused = nextPaused;
      if (paused) {
        currentPercent = 0;
        speechStartedAtMs = null;
        lastSpeechFrameAtMs = null;
        setGateState(false);
        params.onVolumeChange?.(0);
      }
    },
  };
}