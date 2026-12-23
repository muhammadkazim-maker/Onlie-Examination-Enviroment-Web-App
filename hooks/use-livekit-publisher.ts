"use client";

import * as React from "react";
import {
  LocalAudioTrack,
  LocalVideoTrack,
  Room,
  RoomEvent,
  Track,
} from "livekit-client";
import { isMobileBrowser } from "@/lib/proctoring/media";
import { isQuestionSpeechRecognitionSupported } from "@/lib/proctoring/question-speech-guard";

interface UseLiveKitPublisherOptions {
  enabled: boolean;
  examId: string;
  attemptId: string;
  studentId: string;
  studentName: string;
  stream: MediaStream | null;
}

export function useLiveKitPublisher(options: UseLiveKitPublisherOptions) {
  const { enabled, examId, attemptId, studentId, studentName, stream } = options;
  const [status, setStatus] = React.useState<
    "idle" | "connecting" | "connected" | "unavailable" | "error"
  >("idle");
  const [statusMessage, setStatusMessage] = React.useState<string>("");

  React.useEffect(() => {
    if (!enabled || !stream || !examId || !studentId || !attemptId) return;

    let cancelled = false;
    let room: Room | null = null;
    let clonedVideoTrack: MediaStreamTrack | null = null;
    let clonedAudioTrack: MediaStreamTrack | null = null;
    let localVideoTrack: LocalVideoTrack | null = null;
    let localAudioTrack: LocalAudioTrack | null = null;

    const sourceVideoTrack = stream.getVideoTracks()[0];
    const sourceAudioTrack = stream.getAudioTracks()[0];
    const abortController = new AbortController();
    const fetchTimeout = window.setTimeout(() => {
      abortController.abort();
    }, 8000);

    (async () => {
      setStatus("connecting");
      try {
        const res = await fetch("/api/livekit/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: abortController.signal,
          body: JSON.stringify({
            roomName: `exam-${examId}`,
            participantIdentity: `student_${studentId}_${attemptId}`,
            participantName: studentName,
            role: "student",
            metadata: JSON.stringify({ studentId, studentName, attemptId }),
          }),
        });
        window.clearTimeout(fetchTimeout);

        const data = (await res.json().catch(() => ({}))) as {
          configured?: boolean;
          token?: string;
          url?: string;
          error?: string;
        };
        if (cancelled) return;

        if (!res.ok || !data.configured || !data.token || !data.url) {
          setStatus("unavailable");
          setStatusMessage(
            data.error ||
              "LiveKit WebRTC unavailable — local AI proctoring continues."
          );
          return;
        }

        // Disable dynacast & adaptiveStream on publisher so the student encoder
        // transmits a continuous live video stream without pausing keyframes,
        // and set stopLocalTrackOnUnpublish: false so MediaPipe's camera is never touched.
        room = new Room({
          adaptiveStream: false,
          dynacast: false,
          stopLocalTrackOnUnpublish: false,
        });

        room.on(RoomEvent.Disconnected, () => {
          if (!cancelled) {
            setStatus("unavailable");
            setStatusMessage(
              "LiveKit stream paused — local AI proctoring continues."
            );
          }
        });

        await room.connect(data.url, data.token, {
          autoSubscribe: false,
        });
        if (cancelled) {
          await room.disconnect();
          return;
        }

        // Clone the camera track without calling applyConstraints() (which stalls
        // Chromium cloned tracks); let WebRTC's encoder handle 15fps/bitrate scaling.
        if (sourceVideoTrack && sourceVideoTrack.readyState === "live") {
          clonedVideoTrack = sourceVideoTrack.clone();
          clonedVideoTrack.enabled = true;
          localVideoTrack = new LocalVideoTrack(
            clonedVideoTrack,
            undefined,
            true
          );
          await room.localParticipant.publishTrack(localVideoTrack, {
            name: "camera",
            source: Track.Source.Camera,
            simulcast: true,
            videoEncoding: {
              maxBitrate: 450_000,
              maxFramerate: 15,
            },
          });
        }

        const skipAudioForSpeechRec =
          isMobileBrowser() && isQuestionSpeechRecognitionSupported();
        if (
          !skipAudioForSpeechRec &&
          sourceAudioTrack &&
          sourceAudioTrack.readyState === "live"
        ) {
          clonedAudioTrack = sourceAudioTrack.clone();
          clonedAudioTrack.enabled = true;
          localAudioTrack = new LocalAudioTrack(
            clonedAudioTrack,
            undefined,
            true
          );
          await room.localParticipant.publishTrack(localAudioTrack, {
            name: "microphone",
            source: Track.Source.Microphone,
          });
        }

        if (!cancelled) {
          setStatus("connected");
          setStatusMessage("LIVE • WebRTC streaming to Teacher War Room");
        }
      } catch (err) {
        window.clearTimeout(fetchTimeout);
        console.warn("LiveKit publisher degraded cleanly:", err);
        if (!cancelled) {
          const msg =
            err instanceof Error ? err.message : "LiveKit WebRTC connection failed";
          const isLimitOrNetwork =
            msg.toLowerCase().includes("limit") ||
            msg.toLowerCase().includes("quota") ||
            msg.toLowerCase().includes("abort");
          setStatus(isLimitOrNetwork ? "unavailable" : "error");
          setStatusMessage(
            isLimitOrNetwork
              ? "LiveKit stream fallback active — local AI proctoring continues."
              : `LiveKit degraded (${msg}) — local AI proctoring continues.`
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(fetchTimeout);
      abortController.abort();
      if (room) {
        if (localVideoTrack) {
          room.localParticipant
            .unpublishTrack(localVideoTrack, false)
            .catch(() => {});
        }
        if (localAudioTrack) {
          room.localParticipant
            .unpublishTrack(localAudioTrack, false)
            .catch(() => {});
        }
        room.disconnect().catch(() => {});
      }
      try {
        clonedVideoTrack?.stop();
      } catch {
        // Ignore stop error
      }
      try {
        clonedAudioTrack?.stop();
      } catch {
        // Ignore stop error
      }
    };
  }, [attemptId, enabled, examId, stream, studentId, studentName]);

  return { status, statusMessage };
}
