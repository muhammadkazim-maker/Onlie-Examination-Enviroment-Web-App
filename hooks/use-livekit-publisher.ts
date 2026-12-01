"use client";

import * as React from "react";
import { Room, RoomEvent } from "livekit-client";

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
    if (!enabled || !stream || !examId || !studentId) return;

    let cancelled = false;
    let room: Room | null = null;
    const videoMediaTrack = stream.getVideoTracks()[0];
    const audioMediaTrack = stream.getAudioTracks()[0];

    (async () => {
      setStatus("connecting");
      try {
        const res = await fetch("/api/livekit/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomName: `exam_${examId}`,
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
            data.error || "LiveKit WebRTC not configured; using Firestore telemetry."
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

        if (videoMediaTrack) {
          await room.localParticipant.publishTrack(videoMediaTrack);
        }
        if (audioMediaTrack) {
          await room.localParticipant.publishTrack(audioMediaTrack);
        }

        if (!cancelled) {
          setStatus("connected");
          setStatusMessage("Live video & audio streaming to War Room");
        }
      } catch (err) {
        console.warn("LiveKit publisher warning:", err);
        if (!cancelled) {
          setStatus("error");
          setStatusMessage("LiveKit unavailable; proctoring via AI + snapshots");
        }
      }
    })();

    return () => {
      cancelled = true;
      if (room) {
        if (videoMediaTrack) {
          room.localParticipant.unpublishTrack(videoMediaTrack, false).catch(() => {});
        }
        if (audioMediaTrack) {
          room.localParticipant.unpublishTrack(audioMediaTrack, false).catch(() => {});
        }
        room.disconnect().catch(() => {});
      }
    };
  }, [attemptId, enabled, examId, stream, studentId, studentName]);

  return { status, statusMessage };
}
