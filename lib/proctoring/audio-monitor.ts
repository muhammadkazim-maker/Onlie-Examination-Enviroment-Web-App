export type MicStreamStatus = "active" | "muted" | "ended" | "missing";

export const AUDIO_SAMPLE_INTERVAL_MS = 100; // 100ms human-voice VAD ticks
export const AUDIO_CALIBRATION_MS = 2500; // 2.5s adaptive ambient noise floor calibration
export const AUDIO_CLICK_REJECT_MIN_FRAMES = 3; // Ignore isolated < 300ms spikes (keystrokes, clicks, pen drops)
export const AUDIO_VIOLATION_CONTINUOUS_MS = 800; // >= 800ms continuous human voice triggers immediately
export const AUDIO_ROLLING_WINDOW_MS = 2000; // Rolling 2000ms speech activity window
export const AUDIO_ROLLING_FRAMES_REQUIRED = 10; // >= 10 active 100ms frames in 2000ms triggers immediately
export const AUDIO_QUIET_RESET_MS = 250; // Reset continuous timer after 250ms of quiet
export const AUDIO_MIN_VOICE_ENERGY_FLOOR = 0.012; // Sensitive absolute floor for soft whispers
export const AUDIO_VOICE_NOISE_MULTIPLIER = 1.85; // Sensitive ratio above adaptive noise floor

export interface AudioCalibrationState {
  startedAt: number;
  noiseFloor: number;
  calibrationSamples: number;
  calibrated: boolean;
  speechStartAt: number | null;
  lastConfirmedVoiceAt: number | null;
  pendingBurstTimestamps: number[];
  activeFrameTimestamps: number[];
  cooldownUntil: number;
  paused: boolean;
}

export interface AudioSampleMetrics {
  voiceEnergy: number; // 0..1 RMS energy in 300Hz-3400Hz human vocal band
  lowFreqEnergy: number; // 0..1 RMS energy in < 220Hz low-frequency fan/AC rumble band
  voicePeak: number; // 0..1 peak vocal bin magnitude
  levelPercent: number; // 0..100 UI visualizer percentage
}

export interface AudioEvaluationResult {
  calibrating: boolean;
  isVoiceActive: boolean;
  triggered: boolean;
  durationMs: number;
  activeFramesInWindow: number;
  voiceEnergy: number;
  noiseFloor: number;
}

export function createInitialAudioState(
  startedAt = Date.now()
): AudioCalibrationState {
  return {
    startedAt,
    noiseFloor: 0.008,
    calibrationSamples: 0,
    calibrated: false,
    speechStartAt: null,
    lastConfirmedVoiceAt: null,
    pendingBurstTimestamps: [],
    activeFrameTimestamps: [],
    cooldownUntil: 0,
    paused: false,
  };
}

/**
 * Computes RMS energy specifically inside the human vocal band (300 Hz - 3400 Hz)
 * and compares it against low-frequency fan/AC rumble (< 220 Hz).
 */
export function computeAudioMetrics(
  freqData: Uint8Array,
  timeData: Uint8Array,
  lowRumbleLowBin: number,
  lowRumbleHighBin: number,
  speechLowBin: number,
  speechHighBin: number
): AudioSampleMetrics {
  let voiceSqSum = 0;
  let voicePeak = 0;
  const voiceCount = Math.max(1, speechHighBin - speechLowBin + 1);
  for (let i = speechLowBin; i <= speechHighBin; i += 1) {
    const norm = (freqData[i] ?? 0) / 255;
    voiceSqSum += norm * norm;
    if (norm > voicePeak) voicePeak = norm;
  }
  const voiceEnergy = Math.sqrt(voiceSqSum / voiceCount);

  let lowSqSum = 0;
  const lowCount = Math.max(1, lowRumbleHighBin - lowRumbleLowBin + 1);
  for (let i = lowRumbleLowBin; i <= lowRumbleHighBin; i += 1) {
    const norm = (freqData[i] ?? 0) / 255;
    lowSqSum += norm * norm;
  }
  const lowFreqEnergy = Math.sqrt(lowSqSum / lowCount);

  let timeSqSum = 0;
  const len = Math.max(1, timeData.length);
  for (let i = 0; i < timeData.length; i += 1) {
    const centered = ((timeData[i] ?? 128) - 128) / 128;
    timeSqSum += centered * centered;
  }
  const timeRms = Math.sqrt(timeSqSum / len);

  const levelPercent = Math.min(
    100,
    Math.round(Math.max(voiceEnergy * 2.2, timeRms * 3.4) * 100)
  );

  return {
    voiceEnergy,
    lowFreqEnergy,
    voicePeak,
    levelPercent,
  };
}

/**
 * Pure human-voice VAD state transition evaluated every 100ms:
 * 1. Calibrates room noise floor during the first 2.5 seconds.
 * 2. Detects human voice when 300-3400Hz energy exceeds max(noiseFloor * 1.85, 0.012)
 *    AND vocal harmonics exceed pure < 220Hz fan/AC rumble.
 * 3. Rejects isolated < 300ms spikes (keyboard clicks, mouse clicks, pen drops).
 * 4. Triggers when speech persists >= 800ms continuously OR >= 10 active 100ms frames
 *    inside a rolling 2000ms window.
 */
export function evaluateAudioSample(
  state: AudioCalibrationState,
  metrics: AudioSampleMetrics,
  nowMs: number
): AudioEvaluationResult {
  if (state.paused) {
    state.speechStartAt = null;
    state.lastConfirmedVoiceAt = null;
    state.pendingBurstTimestamps = [];
    state.activeFrameTimestamps = [];
    return {
      calibrating: !state.calibrated,
      isVoiceActive: false,
      triggered: false,
      durationMs: 0,
      activeFramesInWindow: 0,
      voiceEnergy: metrics.voiceEnergy,
      noiseFloor: state.noiseFloor,
    };
  }

  // First 2.5 seconds: calibrate room ambient noise floor without triggering strikes
  if (!state.calibrated) {
    if (nowMs - state.startedAt < AUDIO_CALIBRATION_MS) {
      state.calibrationSamples += 1;
      const n = state.calibrationSamples;
      state.noiseFloor =
        n === 1
          ? metrics.voiceEnergy
          : (state.noiseFloor * (n - 1) + metrics.voiceEnergy) / n;
      // Clamp noise floor to sane ambient bounds so loud startup talking doesn't blind VAD
      state.noiseFloor = Math.min(0.08, Math.max(0.002, state.noiseFloor));
      return {
        calibrating: true,
        isVoiceActive: false,
        triggered: false,
        durationMs: 0,
        activeFramesInWindow: 0,
        voiceEnergy: metrics.voiceEnergy,
        noiseFloor: state.noiseFloor,
      };
    }
    state.calibrated = true;
  }

  // Always prune rolling 2000ms window
  state.activeFrameTimestamps = state.activeFrameTimestamps.filter(
    (ts) => nowMs - ts <= AUDIO_ROLLING_WINDOW_MS
  );

  if (nowMs < state.cooldownUntil) {
    state.speechStartAt = null;
    state.lastConfirmedVoiceAt = null;
    state.pendingBurstTimestamps = [];
    state.activeFrameTimestamps = [];
    return {
      calibrating: false,
      isVoiceActive: false,
      triggered: false,
      durationMs: 0,
      activeFramesInWindow: 0,
      voiceEnergy: metrics.voiceEnergy,
      noiseFloor: state.noiseFloor,
    };
  }

  const voiceThreshold = Math.max(
    state.noiseFloor * AUDIO_VOICE_NOISE_MULTIPLIER,
    AUDIO_MIN_VOICE_ENERGY_FLOOR
  );

  // Separate human vocal harmonics (300-3400Hz) from pure low-frequency fan/AC hum (<220Hz)
  const hasVocalSpectralProfile =
    metrics.lowFreqEnergy < 0.025 ||
    metrics.voiceEnergy >= metrics.lowFreqEnergy * 0.35 ||
    metrics.voicePeak >= metrics.lowFreqEnergy * 0.72 ||
    metrics.voiceEnergy > state.noiseFloor * 2.5;

  const isRawVoiceFrame =
    metrics.voiceEnergy > voiceThreshold && hasVocalSpectralProfile;

  if (isRawVoiceFrame) {
    if (state.speechStartAt !== null) {
      // Already in a confirmed (>= 300ms) speech burst
      state.lastConfirmedVoiceAt = nowMs;
      state.activeFrameTimestamps.push(nowMs);
    } else {
      // Accumulate pending burst frames to reject < 300ms clicks/typing
      state.pendingBurstTimestamps.push(nowMs);
      if (state.pendingBurstTimestamps.length >= AUDIO_CLICK_REJECT_MIN_FRAMES) {
        const burstStart = state.pendingBurstTimestamps[0];
        state.speechStartAt = burstStart;
        state.lastConfirmedVoiceAt = nowMs;
        for (const ts of state.pendingBurstTimestamps) {
          state.activeFrameTimestamps.push(ts);
        }
        state.pendingBurstTimestamps = [];
      }
    }

    const durationMs =
      state.speechStartAt !== null ? nowMs - state.speechStartAt : 0;
    const activeFramesInWindow = state.activeFrameTimestamps.length;

    const triggered =
      durationMs >= AUDIO_VIOLATION_CONTINUOUS_MS ||
      activeFramesInWindow >= AUDIO_ROLLING_FRAMES_REQUIRED;

    if (triggered) {
      state.speechStartAt = null;
      state.lastConfirmedVoiceAt = null;
      state.pendingBurstTimestamps = [];
      state.activeFrameTimestamps = [];
      return {
        calibrating: false,
        isVoiceActive: true,
        triggered: true,
        durationMs,
        activeFramesInWindow,
        voiceEnergy: metrics.voiceEnergy,
        noiseFloor: state.noiseFloor,
      };
    }

    return {
      calibrating: false,
      isVoiceActive: state.speechStartAt !== null,
      triggered: false,
      durationMs,
      activeFramesInWindow,
      voiceEnergy: metrics.voiceEnergy,
      noiseFloor: state.noiseFloor,
    };
  }

  // Quiet frame: discard any < 300ms transient click/keystroke immediately
  state.pendingBurstTimestamps = [];

  if (
    state.lastConfirmedVoiceAt !== null &&
    nowMs - state.lastConfirmedVoiceAt >= AUDIO_QUIET_RESET_MS
  ) {
    state.speechStartAt = null;
    state.lastConfirmedVoiceAt = null;
  }

  // Gently adapt ambient noise floor during quiet frames:
  // Faster downward adaptation when the room gets quieter; very slow upward adaptation for steady fans/AC.
  if (state.speechStartAt === null) {
    if (metrics.voiceEnergy < state.noiseFloor) {
      state.noiseFloor =
        state.noiseFloor * 0.94 + metrics.voiceEnergy * 0.06;
    } else if (metrics.voiceEnergy < state.noiseFloor * 1.35) {
      state.noiseFloor =
        state.noiseFloor * 0.992 + metrics.voiceEnergy * 0.008;
    }
    state.noiseFloor = Math.min(0.08, Math.max(0.002, state.noiseFloor));
  }

  return {
    calibrating: false,
    isVoiceActive: false,
    triggered: false,
    durationMs: 0,
    activeFramesInWindow: state.activeFrameTimestamps.length,
    voiceEnergy: metrics.voiceEnergy,
    noiseFloor: state.noiseFloor,
  };
}

export interface AudioMonitorController {
  stop: (closeAudioContext?: boolean) => void;
  tick: (nowMs?: number) => void;
  getLevel: () => number;
  setPaused: (paused: boolean) => void;
  applyCooldown: (cooldownMs: number) => void;
}

export function startVoiceActivityMonitor(params: {
  stream: MediaStream;
  existingAudioContext?: AudioContext | null;
  useExternalScheduler?: boolean;
  onVolumeChange?: (percent: number) => void;
  onCalibrationChange?: (calibrating: boolean) => void;
  onMicStatusChange?: (status: MicStreamStatus, reason?: string) => void;
  onSustainedSpeech: (details: {
    peakPercent: number;
    durationMs: number;
    activeFramesInWindow: number;
    voiceEnergy: number;
    noiseFloor: number;
  }) => void;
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
      setPaused: () => {},
      applyCooldown: () => {},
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
    params.existingAudioContext && params.existingAudioContext.state !== "closed"
      ? params.existingAudioContext
      : new AudioCtx();

  if (audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }

  const source = audioCtx.createMediaStreamSource(params.stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.5;
  source.connect(analyser);

  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const timeData = new Uint8Array(analyser.fftSize);
  const sampleRate = audioCtx.sampleRate || 48000;
  const binHz = sampleRate / analyser.fftSize;

  const lowRumbleLowBin = Math.max(1, Math.floor(20 / binHz));
  const lowRumbleHighBin = Math.max(
    lowRumbleLowBin,
    Math.min(freqData.length - 1, Math.floor(220 / binHz))
  );
  const speechLowBin = Math.max(1, Math.floor(300 / binHz));
  const speechHighBin = Math.min(
    freqData.length - 1,
    Math.ceil(3400 / binHz)
  );

  const state = createInitialAudioState(Date.now());
  let currentPercent = 0;
  let peakDuringEpisode = 0;
  let stopped = false;
  let wasCalibrating = true;
  let lastTrackStatus: MicStreamStatus | null = null;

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

  params.onCalibrationChange?.(true);

  const tick = (nowMs: number = Date.now()) => {
    try {
      if (stopped || state.paused) return;
      if (typeof document !== "undefined" && document.hidden) return;

      if (audioCtx.state === "suspended") {
        void audioCtx.resume().catch(() => {});
      }

      const trackOk = inspectTracks();
      if (!trackOk) {
        currentPercent = 0;
        params.onVolumeChange?.(0);
        return;
      }

      analyser.getByteFrequencyData(freqData);
      analyser.getByteTimeDomainData(timeData);

      const metrics = computeAudioMetrics(
        freqData,
        timeData,
        lowRumbleLowBin,
        lowRumbleHighBin,
        speechLowBin,
        speechHighBin
      );
      currentPercent = metrics.levelPercent;
      params.onVolumeChange?.(currentPercent);

      const res = evaluateAudioSample(state, metrics, nowMs);
      if (wasCalibrating !== res.calibrating) {
        wasCalibrating = res.calibrating;
        params.onCalibrationChange?.(res.calibrating);
      }

      if (res.isVoiceActive) {
        peakDuringEpisode = Math.max(peakDuringEpisode, currentPercent);
      } else if (state.speechStartAt === null) {
        peakDuringEpisode = 0;
      }

      if (res.triggered) {
        const peak = Math.max(peakDuringEpisode, currentPercent);
        peakDuringEpisode = 0;
        params.onSustainedSpeech({
          peakPercent: peak,
          durationMs: res.durationMs,
          activeFramesInWindow: res.activeFramesInWindow,
          voiceEnergy: res.voiceEnergy,
          noiseFloor: res.noiseFloor,
        });
      }
    } catch {
      // Never block or crash exam on transient audio buffer issues
    }
  };

  const intervalId = params.useExternalScheduler
    ? null
    : window.setInterval(() => {
        tick(Date.now());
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
    setPaused: (paused: boolean) => {
      state.paused = paused;
      if (paused) {
        state.speechStartAt = null;
        state.lastConfirmedVoiceAt = null;
        state.pendingBurstTimestamps = [];
        state.activeFrameTimestamps = [];
        peakDuringEpisode = 0;
        currentPercent = 0;
        params.onVolumeChange?.(0);
      }
    },
    applyCooldown: (cooldownMs: number) => {
      state.speechStartAt = null;
      state.lastConfirmedVoiceAt = null;
      state.pendingBurstTimestamps = [];
      state.activeFrameTimestamps = [];
      state.cooldownUntil = Date.now() + cooldownMs;
      peakDuringEpisode = 0;
    },
  };
}
