export type MicStreamStatus = "active" | "muted" | "ended" | "missing";

export interface AudioCalibrationState {
  startedAt: number;
  ambientSpeechBaseline: number;
  ambientRmsBaseline: number;
  calibrationSamples: number;
  calibrated: boolean;
  speechStartAt: number | null;
  lastVoiceActiveAt: number | null;
  cooldownUntil: number;
  paused: boolean;
}

export interface AudioSampleMetrics {
  speechAvg: number; // 0..255 average energy inside 300Hz-3400Hz voice band
  rmsScore: number; // 0..255 normalized time-domain RMS level
  levelPercent: number; // 0..100 UI visualizer percentage
}

export interface AudioEvaluationResult {
  calibrating: boolean;
  isVoiceActive: boolean;
  triggered: boolean;
  durationMs: number;
}

export const AUDIO_SAMPLE_INTERVAL_MS = 120;
export const AUDIO_CALIBRATION_MS = 2000;
export const AUDIO_VIOLATION_CONTINUOUS_MS = 1000;
export const AUDIO_QUIET_RESET_MS = 250;

export function createInitialAudioState(startedAt = Date.now()): AudioCalibrationState {
  return {
    startedAt,
    ambientSpeechBaseline: 12,
    ambientRmsBaseline: 6,
    calibrationSamples: 0,
    calibrated: false,
    speechStartAt: null,
    lastVoiceActiveAt: null,
    cooldownUntil: 0,
    paused: false,
  };
}

/**
 * Computes time-domain RMS and 300Hz-3400Hz voice-band energy from analyser buffers.
 */
export function computeAudioMetrics(
  freqData: Uint8Array,
  timeData: Uint8Array,
  speechLowBin: number,
  speechHighBin: number
): AudioSampleMetrics {
  let speechSum = 0;
  let peakBin = 0;
  const binCount = Math.max(1, speechHighBin - speechLowBin + 1);
  for (let i = speechLowBin; i <= speechHighBin; i++) {
    const val = freqData[i] ?? 0;
    speechSum += val;
    if (val > peakBin) peakBin = val;
  }
  const speechMean = speechSum / binCount;
  // Blend mean & peak slightly so resonant speech harmonics stand out against flat static
  const speechAvg = speechMean * 0.75 + peakBin * 0.25;

  let sqSum = 0;
  const len = Math.max(1, timeData.length);
  for (let i = 0; i < timeData.length; i++) {
    const centered = ((timeData[i] ?? 128) - 128) / 128;
    sqSum += centered * centered;
  }
  const rms = Math.sqrt(sqSum / len);
  const rmsScore = Math.min(255, rms * 255);
  const levelPercent = Math.min(
    100,
    Math.round(Math.max(speechMean / 125, rms * 3.2) * 100)
  );

  return { speechAvg, rmsScore, levelPercent };
}

/**
 * Pure state transition evaluated every ~100ms.
 * Calibrates room noise floor during the first 2 seconds, requires continuous
 * voice-band + RMS energy for 1000ms, and resets if quiet for >= 250ms.
 */
export function evaluateAudioSample(
  state: AudioCalibrationState,
  metrics: AudioSampleMetrics,
  nowMs: number
): AudioEvaluationResult {
  if (state.paused) {
    state.speechStartAt = null;
    state.lastVoiceActiveAt = null;
    return {
      calibrating: !state.calibrated,
      isVoiceActive: false,
      triggered: false,
      durationMs: 0,
    };
  }

  // First 2 seconds: calibrate room ambient noise baseline without triggering violations
  if (!state.calibrated) {
    if (nowMs - state.startedAt < AUDIO_CALIBRATION_MS) {
      state.calibrationSamples += 1;
      const n = state.calibrationSamples;
      state.ambientSpeechBaseline =
        n === 1
          ? metrics.speechAvg
          : (state.ambientSpeechBaseline * (n - 1) + metrics.speechAvg) / n;
      state.ambientRmsBaseline =
        n === 1
          ? metrics.rmsScore
          : (state.ambientRmsBaseline * (n - 1) + metrics.rmsScore) / n;
      return {
        calibrating: true,
        isVoiceActive: false,
        triggered: false,
        durationMs: 0,
      };
    }
    state.calibrated = true;
  }

  if (nowMs < state.cooldownUntil) {
    state.speechStartAt = null;
    state.lastVoiceActiveAt = null;
    return {
      calibrating: false,
      isVoiceActive: false,
      triggered: false,
      durationMs: 0,
    };
  }

  const speechThreshold = Math.max(28, state.ambientSpeechBaseline + 16);
  const rmsThreshold = Math.max(10, state.ambientRmsBaseline + 6);

  const isVoiceActive =
    (metrics.speechAvg > speechThreshold && metrics.rmsScore > rmsThreshold) ||
    (metrics.speechAvg > speechThreshold + 12 && metrics.rmsScore > 6);

  if (isVoiceActive) {
    if (state.speechStartAt === null) {
      state.speechStartAt = nowMs;
    }
    state.lastVoiceActiveAt = nowMs;
    const durationMs = nowMs - state.speechStartAt;

    if (durationMs >= AUDIO_VIOLATION_CONTINUOUS_MS) {
      state.speechStartAt = null;
      state.lastVoiceActiveAt = null;
      return {
        calibrating: false,
        isVoiceActive: true,
        triggered: true,
        durationMs,
      };
    }

    return {
      calibrating: false,
      isVoiceActive: true,
      triggered: false,
      durationMs,
    };
  }

  // Quiet frame: slowly adapt baseline if genuinely quiet & reset timer after 250ms quiet
  if (
    state.lastVoiceActiveAt !== null &&
    nowMs - state.lastVoiceActiveAt >= AUDIO_QUIET_RESET_MS
  ) {
    state.speechStartAt = null;
    state.lastVoiceActiveAt = null;
  }

  if (
    state.speechStartAt === null &&
    metrics.speechAvg < state.ambientSpeechBaseline + 6
  ) {
    state.ambientSpeechBaseline =
      state.ambientSpeechBaseline * 0.97 + metrics.speechAvg * 0.03;
    state.ambientRmsBaseline =
      state.ambientRmsBaseline * 0.97 + metrics.rmsScore * 0.03;
  }

  return {
    calibrating: false,
    isVoiceActive: false,
    triggered: false,
    durationMs: 0,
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
  onSustainedSpeech: (details: { peakPercent: number; durationMs: number }) => void;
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
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.65;
  source.connect(analyser);

  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const timeData = new Uint8Array(analyser.fftSize);
  const sampleRate = audioCtx.sampleRate || 48000;
  const binHz = sampleRate / analyser.fftSize;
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
    if (stopped || state.paused) return;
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
      });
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
        state.lastVoiceActiveAt = null;
        peakDuringEpisode = 0;
        currentPercent = 0;
        params.onVolumeChange?.(0);
      }
    },
    applyCooldown: (cooldownMs: number) => {
      state.speechStartAt = null;
      state.lastVoiceActiveAt = null;
      state.cooldownUntil = Date.now() + cooldownMs;
      peakDuringEpisode = 0;
    },
  };
}
