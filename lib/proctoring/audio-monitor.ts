export interface AudioMonitorController {
  stop: () => void;
  getLevel: () => number;
}

export function startVoiceActivityMonitor(params: {
  stream: MediaStream;
  onVolumeChange?: (percent: number) => void;
  onSustainedSpeech: (details: { peakPercent: number; durationMs: number }) => void;
}): AudioMonitorController {
  const audioTracks = params.stream.getAudioTracks();
  if (audioTracks.length === 0 || typeof window === "undefined") {
    return {
      stop: () => {},
      getLevel: () => 0,
    };
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;

  const audioCtx = new AudioCtx();
  const source = audioCtx.createMediaStreamSource(params.stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.65;
  source.connect(analyser);

  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const sampleRate = audioCtx.sampleRate || 48000;
  const binHz = sampleRate / analyser.fftSize;
  const speechLowBin = Math.max(1, Math.floor(300 / binHz));
  const speechHighBin = Math.min(
    freqData.length - 1,
    Math.ceil(3400 / binHz)
  );

  let ambientBaseline = 14;
  let sampleCount = 0;
  let speechStartAt: number | null = null;
  let lastTriggerAt = 0;
  let currentPercent = 0;
  let stopped = false;

  const intervalId = window.setInterval(() => {
    if (stopped) return;
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }

    analyser.getByteFrequencyData(freqData);

    let speechSum = 0;
    for (let i = speechLowBin; i <= speechHighBin; i++) {
      speechSum += freqData[i];
    }
    const speechAvg = speechSum / Math.max(1, speechHighBin - speechLowBin + 1);

    // Calibrate adaptive noise floor slowly during non-speech intervals
    sampleCount += 1;
    if (sampleCount < 15) {
      ambientBaseline = ambientBaseline * 0.7 + speechAvg * 0.3;
    } else if (speechAvg < ambientBaseline + 8) {
      ambientBaseline = ambientBaseline * 0.96 + speechAvg * 0.04;
    }

    const relativeEnergy = Math.max(0, speechAvg - ambientBaseline);
    currentPercent = Math.min(100, Math.round((speechAvg / 140) * 100));
    params.onVolumeChange?.(currentPercent);

    const isSpeechActive = relativeEnergy > 18 && speechAvg > 28;
    const now = Date.now();

    if (isSpeechActive) {
      if (speechStartAt === null) {
        speechStartAt = now;
      } else {
        const durationMs = now - speechStartAt;
        if (durationMs >= 1400 && now - lastTriggerAt > 10_000) {
          lastTriggerAt = now;
          speechStartAt = null;
          params.onSustainedSpeech({
            peakPercent: currentPercent,
            durationMs,
          });
        }
      }
    } else {
      speechStartAt = null;
    }
  }, 200);

  return {
    stop: () => {
      stopped = true;
      window.clearInterval(intervalId);
      try {
        source.disconnect();
        analyser.disconnect();
        audioCtx.close().catch(() => {});
      } catch {
        // Ignore cleanup error
      }
    },
    getLevel: () => currentPercent,
  };
}
