import { isMobileBrowser } from "@/lib/proctoring/media";

export type MicStreamStatus = "active" | "muted" | "ended" | "missing";

export const AUDIO_SAMPLE_INTERVAL_MS = 100; // 100ms visual mic-level & local vocal gate sampling
export const MOBILE_VOCAL_GATE_SUSTAINED_MS = 350; // 350ms sustained vocal energy above noise floor triggers 3s MediaRecorder clip
export const MOBILE_WHISPER_CLIP_DURATION_MS = 3000; // 3-second whisper audio clip for /api/proctoring/check-speech
export const MOBILE_AUDIO_CLIP_COOLDOWN_MS = 6000; // 6-second cooldown between mobile AI speech checks (reset on question change)

export interface AudioSampleMetrics {
  voiceEnergy: number; // 0..1 RMS energy in 300Hz-3400Hz human vocal band
  timeRms: number; // 0..1 time-domain RMS energy
  levelPercent: number; // 0..100 UI visualizer percentage
}

/**
 * Computes time-domain RMS from Float32 or Uint8 time-domain samples and applies
 * a responsive mobile gain curve (`Math.min(100, rms * 320)`) so mobile
 * voice-optimized microphones register normal speech immediately.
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
 * Computes normalized microphone level for the DOM-ref visual indicator bar
 * and Pre-Flight Mic Test using time-domain RMS.
 * Never triggers volume or VAD strikes by itself.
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

/**
 * Selects the best supported compact audio MIME type for mobile `MediaRecorder`:
 * - `audio/webm;codecs=opus` on Android Chrome
 * - `audio/mp4` on iOS Safari
 */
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

/**
 * Records a compact 3-second whisper audio clip (~12-25 KB) directly from the
 * already-open shared microphone `MediaStream` (zero new `getUserMedia` calls).
 */
export async function captureMobileThreeSecondWhisperClip(
  sharedStream: MediaStream,
  durationMs: number = MOBILE_WHISPER_CLIP_DURATION_MS,
  signal?: AbortSignal
): Promise<{ audioBase64: string; mimeType: string } | null> {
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

  // Wrap existing live audio track in an audio-only MediaStream container (does NOT open a new hardware stream)
  const audioOnlyStream = new MediaStream(liveAudioTracks);
  const preferredMime = pickSupportedMobileAudioMimeType();

  return new Promise((resolve) => {
    let recorder: MediaRecorder | null = null;
    let stopTimer: number | null = null;
    let settled = false;
    const chunks: BlobPart[] = [];

    const finish = (res: { audioBase64: string; mimeType: string } | null) => {
      if (settled) return;
      settled = true;
      if (stopTimer !== null) {
        window.clearTimeout(stopTimer);
        stopTimer = null;
      }
      resolve(res);
    };

    try {
      recorder = preferredMime
        ? new MediaRecorder(audioOnlyStream, {
            mimeType: preferredMime,
            audioBitsPerSecond: 32_000,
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
      const effectiveMime =
        recorder?.mimeType || preferredMime || "audio/webm";
      const blob = new Blob(chunks, { type: effectiveMime });
      if (blob.size < 256) {
        finish(null);
        return;
      }
      void blobToBase64(blob)
        .then((dataUrl) => {
          finish({
            audioBase64: dataUrl,
            mimeType: effectiveMime,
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

export interface AudioMonitorController {
  stop: (closeAudioContext?: boolean) => void;
  tick: (nowMs?: number) => void;
  getLevel: () => number;
  resumeContext: () => void;
  setPaused: (paused: boolean) => void;
}

/**
 * Web Audio AnalyserNode monitor used for:
 * 1. Live DOM-ref microphone health and level bar indicator (desktop + mobile).
 * 2. Local Speech Gate on Mobile (`300 Hz – 3400 Hz` vocal-band RMS vs adaptive ambient noise floor):
 *    Never fires a violation by itself; only notifies `onSustainedVocalActivity` when human
 *    vocal energy persists for `>= 350ms` above the adaptive room noise floor so mobile can
 *    capture a 3-second whisper clip for `/api/proctoring/check-speech`.
 */
export function startVoiceActivityMonitor(params: {
  stream: MediaStream;
  existingAudioContext?: AudioContext | null;
  useExternalScheduler?: boolean;
  onVolumeChange?: (percent: number) => void;
  onCalibrationChange?: (calibrating: boolean) => void;
  onMicStatusChange?: (status: MicStreamStatus, reason?: string) => void;
  onSustainedVocalActivity?: (metrics: AudioSampleMetrics) => void;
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
      resumeContext: () => {},
      setPaused: () => {},
    };
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;

  const ownsContext =
    !params.existingAudioContext ||
    params.existingAudioContext.state === "closed";
  const audioCtx =
    params.existingAudioContext &&
    params.existingAudioContext.state !== "closed"
      ? params.existingAudioContext
      : new AudioCtx();

  if (audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }

  const source = audioCtx.createMediaStreamSource(params.stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.5;
  source.connect(analyser);

  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const timeData = new Uint8Array(analyser.fftSize);
  const floatTimeData =
    typeof analyser.getFloatTimeDomainData === "function"
      ? new Float32Array(analyser.fftSize)
      : null;
  const sampleRate = audioCtx.sampleRate || 48000;
  const binHz = sampleRate / analyser.fftSize;
  const mobile = isMobileBrowser();

  const speechLowBin = Math.max(1, Math.floor(300 / binHz));
  const speechHighBin = Math.min(
    freqData.length - 1,
    Math.ceil(3400 / binHz)
  );

  let currentPercent = 0;
  let stopped = false;
  let paused = false;
  let lastTrackStatus: MicStreamStatus | null = null;

  // Adaptive ambient noise floor & sustained vocal-band speech gate (for mobile AI context-word check)
  let ambientVoiceFloorEma = 0.015;
  let ambientPercentFloorEma = 4;
  let sustainedVocalMs = 0;
  let lastTickAtMs = Date.now();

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
    if (primary.readyState === "ended") {
      reportTrackStatus(
        "ended",
        "Microphone was disconnected. Re-enable your microphone to continue."
      );
      return false;
    }
    if (!primary.enabled || primary.muted) {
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
  for (const track of audioTracks) {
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

  params.onCalibrationChange?.(false);

  const tick = (nowMs: number = Date.now()) => {
    try {
      if (stopped || paused) return;
      if (typeof document !== "undefined" && document.hidden) return;

      const dtMs = Math.min(250, Math.max(40, nowMs - lastTickAtMs));
      lastTickAtMs = nowMs;

      if (audioCtx.state === "suspended") {
        void audioCtx.resume().catch(() => {});
      }

      const trackOk = inspectTracks();
      if (!trackOk) {
        currentPercent = 0;
        sustainedVocalMs = 0;
        params.onVolumeChange?.(0);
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
      currentPercent = metrics.levelPercent;
      params.onVolumeChange?.(currentPercent);

      // Local 300Hz-3400Hz Vocal Gate vs Adaptive Ambient Noise Floor (never triggers strikes directly)
      if (params.onSustainedVocalActivity) {
        const vocalThreshold = Math.max(0.022, ambientVoiceFloorEma * 1.45);
        const percentThreshold = Math.max(8, ambientPercentFloorEma + 5);
        const isVocalActive =
          metrics.voiceEnergy >= vocalThreshold ||
          metrics.levelPercent >= percentThreshold;

        if (isVocalActive) {
          sustainedVocalMs += dtMs;
          if (sustainedVocalMs >= MOBILE_VOCAL_GATE_SUSTAINED_MS) {
            sustainedVocalMs = 0;
            params.onSustainedVocalActivity(metrics);
          }
        } else {
          // Decay sustained vocal counter gently and update ambient room noise floor EMA
          sustainedVocalMs = Math.max(0, sustainedVocalMs - dtMs * 0.6);
          ambientVoiceFloorEma =
            ambientVoiceFloorEma * 0.92 + metrics.voiceEnergy * 0.08;
          ambientPercentFloorEma =
            ambientPercentFloorEma * 0.92 + metrics.levelPercent * 0.08;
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
      try {
        source.disconnect();
        analyser.disconnect();
        if (closeAudioContext && audioCtx.state !== "closed") {
          void audioCtx.close().catch(() => {});
        }
      } catch {
        // Ignore cleanup errors
      }
    },
    tick,
    getLevel: () => currentPercent,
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
        sustainedVocalMs = 0;
        params.onVolumeChange?.(0);
      }
    },
  };
}
