"use client";

import * as React from "react";
import {
  LocalAudioTrack,
  LocalVideoTrack,
  Room,
  RoomEvent,
  Track,
} from "livekit-client";
import { syncAttemptProgress } from "@/lib/firebase-db";
import { captureVideoFrameDataUrl } from "@/lib/proctoring/face-recognition";

interface UseLiveKitPublisherOptions {
  enabled: boolean;
  examId: string;
  attemptId: string;
  studentId: string;
  studentName: string;
  stream: MediaStream | null;
}

const LIVE_FRAME_SYNC_INTERVAL_MS = 2500;

export function useLiveKitPublisher(options: UseLiveKitPublisherOptions) {
  const { enabled, examId, attemptId, studentId, studentName, stream } = options;
  const [status, setStatus] = React.useState<
    "idle" | "connecting" | "connected" | "unavailable" | "error"
  >("idle");
  const [statusMessage, setStatusMessage] = React.useState<string>("");

  // Continuous lightweight 320x240 live-frame publisher so Teacher War Room always
  // displays real-time student video even before WebRTC connects or when LiveKit is unconfigured.
  React.useEffect(() => {
    if (!enabled || !stream || !attemptId || typeof document === "undefined") {
      return;
    }

    const sourceVideoTrack = stream.getVideoTracks()[0];
    if (!sourceVideoTrack || sourceVideoTrack.readyState !== "live") return;

    let cancelled = false;
    let syncInFlight = false;
    const clonedForSnapshot = sourceVideoTrack.clone();
    const previewStream = new MediaStream([clonedForSnapshot]);
    const hiddenVideo = document.createElement("video");
    hiddenVideo.muted = true;
    hiddenVideo.playsInline = true;
    hiddenVideo.autoplay = true;
    hiddenVideo.srcObject = previewStream;
    void hiddenVideo.play().catch(() => {});

    const canvas = document.createElement("canvas");

    const pushFrame = () => {
      if (cancelled || syncInFlight) return;
      if (
        hiddenVideo.readyState < 2 ||
        hiddenVideo.videoWidth <= 0 ||
        hiddenVideo.videoHeight <= 0
      ) {
        return;
      }
      const dataUrl = captureVideoFrameDataUrl(hiddenVideo, 320, 0.52, canvas);
      if (!dataUrl) return;
      syncInFlight = true;
      void syncAttemptProgress(attemptId, {
        liveFrameDataUrl: dataUrl,
        liveFrameUpdatedAt: Date.now(),
      })
        .catch(() => {})
        .finally(() => {
          syncInFlight = false;
        });
    };

    const initialTimer = window.setTimeout(pushFrame, 900);
    const intervalId = window.setInterval(pushFrame, LIVE_FRAME_SYNC_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
      try {
        hiddenVideo.pause();
        hiddenVideo.srcObject = null;
      } catch {
        // Ignore cleanup errors
      }
      try {
        clonedForSnapshot.stop();
      } catch {
        // Ignore track stop errors
      }
    };
  }, [attemptId, enabled, stream]);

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

    (async () => {
      setStatus("connecting");
      try {
        const res = await fetch("/api/livekit/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomName: `exam-${examId}`,
            participantIdentity: `student_${studentId}_${attemptId}`,
            participantName: studentName,
            role: "student",
            metadata: JSON.stringify({ studentId, studentName, attemptId }),
          }),
        });

        const data = await res.json();
        if (cancelled) return;

        if (!data.configured || !data.token || !data.url) {
          setStatus("unavailable");
          setStatusMessage(
            data.error ||
              "LiveKit WebRTC not configured; streaming live frames via Firestore."
          );
          return;
        }

        room = new Room({
          adaptiveStream: true,
          dynacast: true,
        });

        room.on(RoomEvent.Disconnected, () => {
          if (!cancelled) setStatus("idle");
        });

        await room.connect(data.url, data.token);
        if (cancelled) {
          await room.disconnect();
          return;
        }

        // Clone the camera track so LiveKit never locks, mutes, or stops MediaPipe's stream
        if (sourceVideoTrack && sourceVideoTrack.readyState === "live") {
          clonedVideoTrack = sourceVideoTrack.clone();
          try {
            await clonedVideoTrack.applyConstraints({
              width: { ideal: 320 },
              height: { ideal: 240 },
              frameRate: { ideal: 12, max: 15 },
            });
          } catch {
            // Ignore if browser rejects constraint change on cloned track
          }
          localVideoTrack = new LocalVideoTrack(
            clonedVideoTrack,
            undefined,
            false
          );
          await room.localParticipant.publishTrack(localVideoTrack, {
            source: Track.Source.Camera,
            simulcast: true,
            videoEncoding: {
              maxBitrate: 250_000,
              maxFramerate: 15,
            },
          });
        }

        if (sourceAudioTrack && sourceAudioTrack.readyState === "live") {
          clonedAudioTrack = sourceAudioTrack.clone();
          localAudioTrack = new LocalAudioTrack(
            clonedAudioTrack,
            undefined,
            false
          );
          await room.localParticipant.publishTrack(localAudioTrack, {
            source: Track.Source.Microphone,
          });
        }

        if (!cancelled) {
          setStatus("connected");
          setStatusMessage("Live video & audio streaming to War Room");
        }
      } catch (err) {
        console.warn("LiveKit publisher warning:", err);
        if (!cancelled) {
          setStatus("error");
          setStatusMessage(
            "LiveKit unreachable; streaming live frames via Firestore"
          );
        }
      }
    })();

    return () => {
      cancelled = true;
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
