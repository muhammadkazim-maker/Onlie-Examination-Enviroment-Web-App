export type MicStreamStatus = "active" | "muted" | "ended" | "missing";

export const AUDIO_SAMPLE_INTERVAL_MS = 100; // 100ms visual mic-level sampling (DOM-ref only, zero strikes)

export interface AudioSampleMetrics {
  voiceEnergy: number; // 0..1 RMS energy in 300Hz-3400Hz human vocal band
  levelPercent: number; // 0..100 UI visualizer percentage
}

/**
 * Computes normalized microphone level for the DOM-ref visual indicator bar only.
 * Never triggers volume or VAD strikes.
 */
export function computeAudioMetrics(
  freqData: Uint8Array,
  timeData: Uint8Array,
  speechLowBin: number,
  speechHighBin: number
): AudioSampleMetrics {
  let voiceSqSum = 0;
  const voiceCount = Math.max(1, speechHighBin - speechLowBin + 1);
  for (let i = speechLowBin; i <= speechHighBin; i += 1) {
    const norm = (freqData[i] ?? 0) / 255;
    voiceSqSum += norm * norm;
  }
  const voiceEnergy = Math.sqrt(voiceSqSum / voiceCount);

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
    levelPercent,
  };
}

export interface AudioMonitorController {
  stop: (closeAudioContext?: boolean) => void;
  tick: (nowMs?: number) => void;
  getLevel: () => number;
  setPaused: (paused: boolean) => void;
}

/**
 * Web Audio AnalyserNode monitor used strictly for the live DOM-ref microphone
 * health and level bar indicator. General room noise, background conversations,
 * or volume spikes NEVER trigger any warnings or strikes.
 */
export function startVoiceActivityMonitor(params: {
  stream: MediaStream;
  existingAudioContext?: AudioContext | null;
  useExternalScheduler?: boolean;
  onVolumeChange?: (percent: number) => void;
  onCalibrationChange?: (calibrating: boolean) => void;
  onMicStatusChange?: (status: MicStreamStatus, reason?: string) => void;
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
  analyser.smoothingTimeConstant = 0.55;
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

  let currentPercent = 0;
  let stopped = false;
  let paused = false;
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

  params.onCalibrationChange?.(false);

  const tick = () => {
    try {
      if (stopped || paused) return;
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
        speechLowBin,
        speechHighBin
      );
      currentPercent = metrics.levelPercent;
      params.onVolumeChange?.(currentPercent);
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
    setPaused: (nextPaused: boolean) => {
      paused = nextPaused;
      if (paused) {
        currentPercent = 0;
        params.onVolumeChange?.(0);
      }
    },
  };
}
