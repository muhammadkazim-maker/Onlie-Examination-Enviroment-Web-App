"use client";

import * as React from "react";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import {
  Room,
  RoomEvent,
  Track,
  type RemoteAudioTrack,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type RemoteVideoTrack,
} from "livekit-client";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  Loader2,
  MessageSquareWarning,
  OctagonX,
  Radio,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AnimatedSelect } from "@/components/ui/animated-select";
import { Input } from "@/components/ui/input";
import {
  forceTerminateAttempt,
  getViolationSnapshot,
  sendTeacherWarning,
  subscribeExamAttempts,
  subscribeExamViolations,
  subscribeTeacherExams,
} from "@/lib/firebase-db";
import { formatDateTime } from "@/lib/utils";
import {
  VIOLATION_LABELS,
  type ExamAttempt,
  type ExamDoc,
  type ViolationDoc,
} from "@/types/exam";

interface RemoteMediaTracks {
  videoTrack?: RemoteVideoTrack;
  audioTrack?: RemoteAudioTrack;
}

const WAR_ROOM_PAGE_SIZE = 12;

function renderViolationTypeIcon(type: ViolationDoc["type"]) {
  if (
    type === "mobile_phone_detected" ||
    type === "electronic_device_detected" ||
    type === "phone_detected" ||
    type === "device_detected") {
    return <Smartphone className="h-3 w-3 shrink-0"/>;
  }
  if (type === "screenshot_attempt" || type === "shortcut_blocked") {
    return <Camera className="h-3 w-3 shrink-0"/>;
  }
  if (type === "tampering_detected") {
    return <ShieldAlert className="h-3 w-3 shrink-0"/>;
  }
  if (type === "spoken_question_detected" || type === "voice_detected") {
    return <Volume2 className="h-3 w-3 shrink-0"/>;
  }
  return <AlertTriangle className="h-3 w-3 shrink-0"/>;
}

function formatViolationBadgeLabel(v: ViolationDoc): string {
  if (v.type === "electronic_device_detected") {
    const desc = (v.description || "").toLowerCase();
    if (desc.includes("smartwatch")) {
      return "Prohibited Electronic: Smartwatch";
    }
    if (desc.includes("camera")) {
      return "Prohibited Electronic: Camera";
    }
    if (desc.includes("tablet")) {
      return "Prohibited Electronic: Tablet";
    }
    if (desc.includes("laptop")) {
      return "Prohibited Electronic: Secondary Laptop";
    }
    if (desc.includes("earbuds") || desc.includes("smart_glasses")) {
      return "Prohibited Electronic: Smart Glasses / Earbuds";
    }
    return "Prohibited Electronic Device";
  }
  return VIOLATION_LABELS[v.type] ?? v.type;
}

function StudentLiveVideo({
  videoTrack,
  fallbackPhoto,
  latestSnapshot,
  studentName,
  livekitConnected,
  disconnectReason,
}: {
  videoTrack?: RemoteVideoTrack;
  fallbackPhoto?: string | null;
  latestSnapshot?: string | null;
  studentName: string;
  livekitConnected: boolean;
  disconnectReason: string;
}) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const attachedSidRef = React.useRef<string>("");
  const attachedTrackRef = React.useRef<RemoteVideoTrack | null>(null);
  const trackSid = videoTrack?.sid ?? "";

  React.useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    if (!videoTrack || !trackSid) {
      if (attachedTrackRef.current) {
        attachedTrackRef.current.detach(el);
        attachedTrackRef.current = null;
        attachedSidRef.current = "";
      }
      return;
    }

    if (attachedSidRef.current === trackSid && attachedTrackRef.current === videoTrack) {
      if (el.paused) {
        void el.play().catch(() => {});
      }
      return;
    }

    if (attachedTrackRef.current) {
      attachedTrackRef.current.detach(el);
    }

    videoTrack.attach(el);
    attachedTrackRef.current = videoTrack;
    attachedSidRef.current = trackSid;
    el.muted = true;
    el.playsInline = true;
    el.autoplay = true;
    void el.play().catch(() => {});
  }, [trackSid, videoTrack]);

  React.useEffect(() => {
    const el = videoRef.current;
    return () => {
      if (attachedTrackRef.current && el) {
        attachedTrackRef.current.detach(el);
      }
      attachedTrackRef.current = null;
      attachedSidRef.current = "";
    };
  }, []);

  const previewImg = latestSnapshot || fallbackPhoto;
  const hasLiveWebRTC = Boolean(trackSid);

  return (
    <div className="relative h-full w-full bg-slate-950">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        onLoadedMetadata={(e) => {
          void e.currentTarget.play().catch(() => {});
        }}
        onCanPlay={(e) => {
          void e.currentTarget.play().catch(() => {});
        }}
        className={hasLiveWebRTC ? "h-full w-full object-cover" : "hidden"}
      />

      {!hasLiveWebRTC && previewImg && (
        <div className="relative h-full w-full">
          <Image
            src={previewImg}
            alt={studentName}
            fill
            unoptimized
            className="object-cover opacity-45"/>
          <div className="absolute inset-x-2 bottom-2 flex flex-col gap-0.5 rounded-[8px] border border-white/15 bg-nav/90 px-2.5 py-1.5 text-xs text-nav-foreground">
            <span className="font-semibold text-accent">
              {livekitConnected
                ? "Waiting for Student WebRTC Track..." : "Static Snapshot Fallback (LiveKit Offline)"}
            </span>
            <span className="truncate text-nav-foreground/80">
              {livekitConnected
                ? latestSnapshot
                  ? "Showing latest violation snapshot until student stream arrives" : "Showing registered ID photo until student stream arrives" : disconnectReason}
            </span>
          </div>
        </div>
      )}

      {!hasLiveWebRTC && !previewImg && (
        <div className="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center text-nav-foreground/75">
          <Camera className="h-7 w-7"/>
          <span className="text-xs font-medium text-nav-foreground">
            {livekitConnected
              ? "Waiting for student camera track..." : "LiveKit Disconnected"}
          </span>
          {!livekitConnected && (
            <span className="max-w-xs text-xs text-nav-foreground/75">
              {disconnectReason}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function StudentRemoteAudio({
  audioTrack,
  listening,
}: {
  audioTrack?: RemoteAudioTrack;
  listening: boolean;
}) {
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const attachedSidRef = React.useRef<string>("");
  const attachedTrackRef = React.useRef<RemoteAudioTrack | null>(null);
  const audioSid = audioTrack?.sid ?? "";

  React.useEffect(() => {
    const el = audioRef.current;
    if (!el) return;

    if (!audioTrack || !audioSid) {
      if (attachedTrackRef.current) {
        attachedTrackRef.current.detach(el);
        attachedTrackRef.current = null;
        attachedSidRef.current = "";
      }
      return;
    }

    if (attachedSidRef.current === audioSid && attachedTrackRef.current === audioTrack) {
      return;
    }

    if (attachedTrackRef.current) {
      attachedTrackRef.current.detach(el);
    }

    audioTrack.attach(el);
    attachedTrackRef.current = audioTrack;
    attachedSidRef.current = audioSid;
  }, [audioSid, audioTrack]);

  React.useEffect(() => {
    const el = audioRef.current;
    return () => {
      if (attachedTrackRef.current && el) {
        attachedTrackRef.current.detach(el);
      }
      attachedTrackRef.current = null;
      attachedSidRef.current = "";
    };
  }, []);

  React.useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.muted = !listening;
    if (listening) {
      el.play().catch(() => {});
    }
  }, [listening]);

  return <audio ref={audioRef} autoPlay className="hidden"/>;
}

function parseParticipantAttemptKeys(participant: RemoteParticipant): string[] {
  const keys = new Set<string>();
  try {
    if (participant.metadata) {
      const meta = JSON.parse(participant.metadata) as {
        attemptId?: string;
        studentId?: string;
      };
      if (meta.attemptId) keys.add(meta.attemptId);
      if (meta.studentId) keys.add(meta.studentId);
    }
  } catch {
    // fallback to identity parsing
  }
  const parts = participant.identity.split("_");
  if (parts.length >= 3) {
    keys.add(parts[1] ?? "");
    keys.add(parts.slice(2).join("_"));
  }
  keys.add(participant.identity);
  return Array.from(keys).filter(Boolean);
}

function resolveTracksForAttempt(
  attempt: ExamAttempt,
  activeTrackMap: Record<string, RemoteMediaTracks>
): RemoteMediaTracks {
  const direct =
    activeTrackMap[attempt.id] ||
    activeTrackMap[attempt.studentId] ||
    activeTrackMap[`student_${attempt.studentId}_${attempt.id}`];
  if (direct?.videoTrack || direct?.audioTrack) {
    return direct;
  }
  for (const [key, media] of Object.entries(activeTrackMap)) {
    if (
      (attempt.id && key.includes(attempt.id)) ||
      (attempt.studentId && key.includes(attempt.studentId))
    ) {
      if (media.videoTrack || media.audioTrack) {
        return media;
      }
    }
  }
  return {};
}

export function LiveWarRoomContent() {
  const searchParams = useSearchParams();
  const initialExamId = searchParams.get("examId") ?? "";
  const { profile, isConfigured, getIdToken } = useAuth();

  const [exams, setExams] = React.useState<ExamDoc[]>([]);
  const [selectedExamId, setSelectedExamId] = React.useState(initialExamId);
  const [attempts, setAttempts] = React.useState<ExamAttempt[]>([]);
  const [violations, setViolations] = React.useState<ViolationDoc[]>([]);
  const [livekitStatus, setLivekitStatus] = React.useState<string>(
  "Checking LiveKit WebRTC...");
  const [livekitConnected, setLivekitConnected] =
    React.useState<boolean>(false);
  const [livekitDisconnectReason, setLivekitDisconnectReason] =
    React.useState<string>("Connecting to LiveKit WebRTC room...");
  const [tracksByAttempt, setTracksByAttempt] = React.useState<{
    examId: string;
    map: Record<string, RemoteMediaTracks>;
  }>({ examId: "", map: {} });
  const [listeningAttemptId, setListeningAttemptId] = React.useState<
    string | null
  >(null);
  const [currentPage, setCurrentPage] = React.useState<number>(1);
  const livekitRoomRef = React.useRef<Room | null>(null);
  const visibleKeysRef = React.useRef<Set<string>>(new Set());

  const [warnTarget, setWarnTarget] = React.useState<ExamAttempt | null>(null);
  const [warnMessage, setWarnMessage] = React.useState(
  "Please look directly at your screen and keep your hands visible.");
  const [sendingWarn, setSendingWarn] = React.useState(false);
  const [terminateTarget, setTerminateTarget] =
    React.useState<ExamAttempt | null>(null);
  const [terminatingAttempt, setTerminatingAttempt] = React.useState(false);
  const [snapshotPreview, setSnapshotPreview] =
    React.useState<ViolationDoc | null>(null);
  const [snapshotCache, setSnapshotCache] = React.useState<
    Record<string, string | null>
  >({});
  const [loadingSnapshotId, setLoadingSnapshotId] = React.useState<
    string | null
  >(null);
  const [snapshotLoadError, setSnapshotLoadError] = React.useState<
    string | null
  >(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [refreshTick, setRefreshTick] = React.useState(0);
  const [refreshing, setRefreshing] = React.useState(false);
  const profileUid = profile?.uid ?? "";

  const handleManualRefresh = React.useCallback(() => {
    if (!profileUid || !isConfigured) return;
    setActionError(null);
    setRefreshing(true);
    setRefreshTick((t) => t + 1);
  }, [profileUid, isConfigured]);

  // Load teacher's exams once (manual Refresh passes { force: true })
  React.useEffect(() => {
    if (!profileUid || !isConfigured) return;
    const force = refreshTick > 0;
    const unsub = subscribeTeacherExams(
      profileUid,
      (list) => {
        setExams(list);
        setSelectedExamId((prev) => {
          if (prev && list.some((e) => e.id === prev)) return prev;
          const pub = list.find((e) => e.status === "published");
          return pub?.id ?? list[0]?.id ?? "";
        });
        if (!list.length) setRefreshing(false);
      },
      (err) => {
        setActionError(err.message);
        setRefreshing(false);
      },
      { force }
    );
    return () => unsub();
  }, [profileUid, isConfigured, refreshTick]);

  // Poll attempts & violations every 45s strictly inside the active Live War Room (paused when hidden)
  React.useEffect(() => {
    if (!selectedExamId || !isConfigured) {
      return;
    }
    const force = refreshTick > 0;
    let gotAttempts = false;
    let gotViolations = false;
    const checkRefreshDone = () => {
      if (gotAttempts && gotViolations) setRefreshing(false);
    };
    const unsubAttempts = subscribeExamAttempts(
      selectedExamId,
      (nextAttempts) => {
        setAttempts(nextAttempts);
        setActionError((prev) =>
          prev?.includes("War Room attempts") ? null : prev
        );
        gotAttempts = true;
        checkRefreshDone();
      },
      (err) => {
        setActionError(err.message);
        gotAttempts = true;
        checkRefreshDone();
      },
      { pollIntervalMs: 45_000, force }
    );
    const unsubViolations = subscribeExamViolations(
      selectedExamId,
      (nextViolations) => {
        setViolations(nextViolations);
        setActionError((prev) =>
          prev?.includes("War Room violations") ? null : prev
        );
        gotViolations = true;
        checkRefreshDone();
      },
      (err) => {
        setActionError(err.message);
        gotViolations = true;
        checkRefreshDone();
      },
      { pollIntervalMs: 45_000, force }
    );
    return () => {
      unsubAttempts();
      unsubViolations();
    };
  }, [selectedExamId, isConfigured, refreshTick]);

  const displayedAttempts = React.useMemo(
    () => (selectedExamId && isConfigured ? attempts : []),
    [attempts, isConfigured, selectedExamId]
  );
  const displayedViolations = React.useMemo(
    () => (selectedExamId && isConfigured ? violations : []),
    [isConfigured, selectedExamId, violations]
  );
  const selectedExam = exams.find((e) => e.id === selectedExamId);
  const activeAttempts = React.useMemo(
    () => displayedAttempts.filter((a) => a.status === "in_progress"),
    [displayedAttempts]
  );
  const totalPages = Math.max(
    1,
    Math.ceil(activeAttempts.length / WAR_ROOM_PAGE_SIZE)
  );
  const safePage = Math.max(1, Math.min(currentPage, totalPages));
  const paginatedAttempts = React.useMemo(() => {
    const startIdx = (safePage - 1) * WAR_ROOM_PAGE_SIZE;
    return activeAttempts.slice(startIdx, startIdx + WAR_ROOM_PAGE_SIZE);
  }, [activeAttempts, safePage]);

  const visibleAttemptKeys = React.useMemo(() => {
    const set = new Set<string>();
    for (const att of paginatedAttempts) {
      if (att.id) set.add(att.id);
      if (att.studentId) set.add(att.studentId);
      if (att.studentId && att.id) {
        set.add(`student_${att.studentId}_${att.id}`);
      }
    }
    return set;
  }, [paginatedAttempts]);

  React.useEffect(() => {
    visibleKeysRef.current = visibleAttemptKeys;
  }, [visibleAttemptKeys]);

  // Connect Teacher LiveKit Room subscriber for active exam (autoSubscribe: false for 200-student scale)
  React.useEffect(() => {
    if (!selectedExamId || !profile) return;
    let cancelled = false;
    let room: Room | null = null;
    const abortController = new AbortController();
    const fetchTimeout = window.setTimeout(() => abortController.abort(), 8000);

    (async () => {
      setLivekitConnected(false);
      setLivekitDisconnectReason("Connecting to LiveKit WebRTC room...");
      setLivekitStatus("Connecting to LiveKit War Room...");
      try {
        const res = await fetch("/api/livekit/token", {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          signal: abortController.signal,
          body: JSON.stringify({
            roomName: `exam-${selectedExamId}`,
            participantIdentity: `teacher_${profile.uid}`,
            participantName: profile.name,
            role: "teacher",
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
          const reason =
            data.error ||
          "LiveKit keys (LIVEKIT_API_KEY / LIVEKIT_API_SECRET / NEXT_PUBLIC_LIVEKIT_URL) not configured";
          setLivekitConnected(false);
          setLivekitDisconnectReason(reason);
          setLivekitStatus(`LiveKit Offline (${reason})`);
          return;
        }

        // adaptiveStream: false prevents LiveKit from pausing remote video frames
        room = new Room({ adaptiveStream: false });
        livekitRoomRef.current = room;
        setTracksByAttempt({ examId: selectedExamId, map: {} });

        const upsertTrack = (
          track: RemoteTrack,
          participant: RemoteParticipant,
          attach: boolean
        ) => {
          const keys = parseParticipantAttemptKeys(participant);
          setTracksByAttempt((prev) => {
            const baseMap = prev.examId === selectedExamId ? prev.map : {};
            const nextMap = { ...baseMap };
            for (const key of keys) {
              const current = nextMap[key] ?? {};
              const next: RemoteMediaTracks = { ...current };
              if (track.kind === Track.Kind.Video) {
                next.videoTrack = attach
                  ? (track as RemoteVideoTrack)
                  : undefined;
              } else if (track.kind === Track.Kind.Audio) {
                next.audioTrack = attach
                  ? (track as RemoteAudioTrack)
                  : undefined;
              }
              nextMap[key] = next;
            }
            return {
              examId: selectedExamId,
              map: nextMap,
            };
          });
        };

        const isParticipantOnVisiblePage = (participant: RemoteParticipant) => {
          const keys = parseParticipantAttemptKeys(participant);
          return keys.some((k) => visibleKeysRef.current.has(k));
        };

        const syncParticipantPublications = (
          participant: RemoteParticipant
        ) => {
          const shouldSubscribe = isParticipantOnVisiblePage(participant);
          participant.trackPublications.forEach((pub) => {
            if (shouldSubscribe && !pub.isSubscribed) {
              try {
                pub.setSubscribed(true);
              } catch {
                // Ignore subscription errors
              }
            } else if (!shouldSubscribe && pub.isSubscribed) {
              try {
                pub.setSubscribed(false);
              } catch {
                // Ignore unsubscribe errors
              }
              if (pub.track) {
                upsertTrack(pub.track as RemoteTrack, participant, false);
              }
            }
            if (shouldSubscribe && pub.track) {
              upsertTrack(pub.track as RemoteTrack, participant, true);
            }
          });
        };

        room.on(
          RoomEvent.TrackSubscribed,
          (
            track: RemoteTrack,
            _pub: RemoteTrackPublication,
            participant: RemoteParticipant
          ) => {
            if (isParticipantOnVisiblePage(participant)) {
              upsertTrack(track, participant, true);
            }
          }
        );

        room.on(
          RoomEvent.TrackUnsubscribed,
          (
            track: RemoteTrack,
            _pub: RemoteTrackPublication,
            participant: RemoteParticipant
          ) => {
            upsertTrack(track, participant, false);
          }
        );

        room.on(
          RoomEvent.TrackPublished,
          (pub: RemoteTrackPublication, participant: RemoteParticipant) => {
            if (!isParticipantOnVisiblePage(participant)) {
              if (pub.isSubscribed) {
                try {
                  pub.setSubscribed(false);
                } catch {
                  // Ignore
                }
              }
              return;
            }
            if (!pub.isSubscribed) {
              try {
                pub.setSubscribed(true);
              } catch {
                // Ignore subscription errors
              }
            }
            if (pub.track) {
              upsertTrack(pub.track as RemoteTrack, participant, true);
            }
          }
        );

        room.on(
          RoomEvent.ParticipantConnected,
          (participant: RemoteParticipant) => {
            syncParticipantPublications(participant);
          }
        );

        room.on(
          RoomEvent.ParticipantDisconnected,
          (participant: RemoteParticipant) => {
            const keys = parseParticipantAttemptKeys(participant);
            setTracksByAttempt((prev) => {
              if (prev.examId !== selectedExamId) return prev;
              const copy = { ...prev.map };
              for (const k of keys) {
                delete copy[k];
              }
              return { examId: selectedExamId, map: copy };
            });
          }
        );

        room.on(RoomEvent.Disconnected, () => {
          if (!cancelled) {
            setLivekitConnected(false);
            setLivekitDisconnectReason("LiveKit WebRTC room disconnected");
            setLivekitStatus("LiveKit Disconnected");
          }
        });

        await room.connect(data.url, data.token, { autoSubscribe: false });
        if (cancelled) {
          await room.disconnect();
          return;
        }

        // Subscribe ONLY for students currently shown on the active War Room page
        room.remoteParticipants.forEach((participant) => {
          syncParticipantPublications(participant);
        });

        setLivekitConnected(true);
        setLivekitDisconnectReason("");
        setLivekitStatus(
        "LiveKit WebRTC Connected (Page-Scoped 12-Stream Mode)");
      } catch (err) {
        window.clearTimeout(fetchTimeout);
        const reason =
          err instanceof Error ? err.message : "LiveKit server unreachable";
        console.warn("War Room LiveKit connection error:", err);
        if (!cancelled) {
          setLivekitConnected(false);
          setLivekitDisconnectReason(reason);
          setLivekitStatus(`LiveKit Disconnected (${reason})`);
        }
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(fetchTimeout);
      abortController.abort();
      if (livekitRoomRef.current === room) {
        livekitRoomRef.current = null;
      }
      room?.disconnect().catch(() => {});
    };
  }, [profile, selectedExamId]);

  // Dynamically toggle LiveKit subscriptions whenever the teacher flips War Room pages
  React.useEffect(() => {
    const room = livekitRoomRef.current;
    if (!room || !livekitConnected) return;

    room.remoteParticipants.forEach((participant) => {
      const keys = parseParticipantAttemptKeys(participant);
      const shouldSubscribe = keys.some((k) => visibleAttemptKeys.has(k));

      participant.trackPublications.forEach((pub) => {
        if (shouldSubscribe && !pub.isSubscribed) {
          try {
            pub.setSubscribed(true);
          } catch {
            // Ignore subscribe errors
          }
        } else if (!shouldSubscribe && pub.isSubscribed) {
          try {
            pub.setSubscribed(false);
          } catch {
            // Ignore unsubscribe errors
          }
        }
      });

      if (!shouldSubscribe) {
        setTracksByAttempt((prev) => {
          if (prev.examId !== selectedExamId) return prev;
          const copy = { ...prev.map };
          let changed = false;
          for (const k of keys) {
            if (copy[k]) {
              delete copy[k];
              changed = true;
            }
          }
          return changed ? { examId: selectedExamId, map: copy } : prev;
        });
      }
    });
  }, [livekitConnected, selectedExamId, visibleAttemptKeys]);

  const activeTrackMap =
    tracksByAttempt.examId === selectedExamId ? tracksByAttempt.map : {};
  const totalQuestions =
    selectedExam?.questionCount ?? selectedExam?.questions.length ?? 0;

  const latestSnapshotByAttempt = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const v of displayedViolations) {
      const url = v.snapshotUrl ?? snapshotCache[v.id] ?? null;
      if (url && !map.has(v.attemptId)) {
        map.set(v.attemptId, url);
      }
    }
    return map;
  }, [displayedViolations, snapshotCache]);

  const handleViewSnapshot = React.useCallback(
    async (violation: ViolationDoc) => {
      setSnapshotLoadError(null);
      const cachedUrl =
        violation.snapshotUrl ??
        (violation.id in snapshotCache ? snapshotCache[violation.id] : undefined);

      if (cachedUrl !== undefined) {
        setSnapshotPreview({ ...violation, snapshotUrl: cachedUrl });
        return;
      }

      setSnapshotPreview(violation);
      setLoadingSnapshotId(violation.id);
      try {
        const token = await getIdToken().catch(() => null);
        const fetchedUrl = await getViolationSnapshot(violation.id, token);
        setSnapshotCache((prev) => ({ ...prev, [violation.id]: fetchedUrl }));
        setSnapshotPreview((prev) =>
          prev && prev.id === violation.id
            ? { ...prev, snapshotUrl: fetchedUrl }
            : prev
        );
      } catch (err) {
        setSnapshotLoadError(
          err instanceof Error
            ? err.message
            : "Unable to load evidence snapshot right now.");
      } finally {
        setLoadingSnapshotId((curr) =>
          curr === violation.id ? null : curr
        );
      }
    },
    [snapshotCache, getIdToken]
  );

  const handleSendWarning = async () => {
    if (!warnTarget || !warnMessage.trim()) return;
    setSendingWarn(true);
    setActionError(null);
    try {
      await sendTeacherWarning(warnTarget.id, warnMessage.trim());
      setWarnTarget(null);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to send proctor warning.");
    } finally {
      setSendingWarn(false);
    }
  };

  const handleForceTerminate = (attempt: ExamAttempt) => {
    setTerminateTarget(attempt);
  };

  const confirmForceTerminate = async () => {
    if (!terminateTarget) return;
    setTerminatingAttempt(true);
    setActionError(null);
    try {
      await forceTerminateAttempt(
        terminateTarget,
        selectedExam,
      "Terminated remotely by instructor from Live War Room.");
      setTerminateTarget(null);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to terminate attempt.");
    } finally {
      setTerminatingAttempt(false);
    }
  };

  return (
    <TeacherShell
      title="Live Proctoring War Room" subtitle="Monitor live WebRTC video/audio feeds, AI strikes, and send instant commands" actions={
        <div className="flex items-center gap-2">
          <div className="w-52 sm:w-64">
            <AnimatedSelect
              value={selectedExamId}
              onChange={(nextExamId) => {
                setSelectedExamId(nextExamId);
                setCurrentPage(1);
              }}
              ariaLabel="Select exam to monitor"
              placeholder="Select an exam..."
              size="sm"
              align="right"
              fullWidth
              options={exams.map((exam) => ({
                value: exam.id,
                label: exam.title,
              }))}
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={refreshing || !profileUid}
            onClick={handleManualRefresh}
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
        </div>
      }
    >
      {/* Status Bar */}
      {actionError && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
          <span>{actionError}</span>
          <button
            type="button" onClick={() => setActionError(null)}
            className="font-semibold underline">
            Dismiss
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2.5 text-xs sm:text-sm">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              livekitStatus.includes("Connected")
                ? "bg-emerald-500 animate-pulse" : "bg-amber-500"}`}
          />
          <span className="font-medium text-slate-700 dark:text-slate-300">
            {livekitStatus}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="default">
            <Radio className="h-3.5 w-3.5"/>
            {activeAttempts.length} Active Students
          </Badge>
          <Badge variant={displayedViolations.length > 0 ? "destructive" : "secondary"}>
            <ShieldAlert className="h-3.5 w-3.5"/>
            {displayedViolations.length} Violations
          </Badge>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Live Student Grid */}
        <section className="space-y-4 xl:col-span-8">
          {activeAttempts.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-16 text-center">
                <Radio className="h-10 w-10 text-slate-400"/>
                <h2 className="mt-3 text-base font-semibold text-slate-900 dark:text-white">
                  No students currently active in this exam
                </h2>
                <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
                  Live webcam cards will appear here automatically as soon as
                  students complete the 4-step Pre-Flight Check.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
                <span className="font-medium text-slate-600 dark:text-slate-300">
                  Showing{" "}
                  <span className="font-bold text-slate-900 dark:text-white">
                    {(safePage - 1) * WAR_ROOM_PAGE_SIZE + 1}–
                    {Math.min(
                      safePage * WAR_ROOM_PAGE_SIZE,
                      activeAttempts.length
                    )}
                  </span>{" "}
                  of{" "}
                  <span className="font-bold text-slate-900 dark:text-white">
                    {activeAttempts.length}
                  </span>{" "}
                  active students (12 WebRTC streams/page)
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button" size="sm" variant="outline" disabled={safePage <= 1}
                    onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
                  >
                    <ChevronLeft className="h-3.5 w-3.5"/>
                    Previous
                  </Button>
                  <span className="px-2 font-mono text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Page {safePage} of {totalPages}
                  </span>
                  <Button
                    type="button" size="sm" variant="outline" disabled={safePage >= totalPages}
                    onClick={() =>
                      setCurrentPage(Math.min(totalPages, safePage + 1))
                    }
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5"/>
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {paginatedAttempts.map((attempt) => {
                const tracks = resolveTracksForAttempt(attempt, activeTrackMap);
                const hasLiveWebRTC = Boolean(tracks.videoTrack);
                const isListening = listeningAttemptId === attempt.id;
                const status = attempt.proctoringStatus ?? "safe";
                const maxStrikes = selectedExam?.maxStrikes ?? 3;
                const qProgress = Math.min(
                  totalQuestions,
                  (attempt.currentQuestionIndex ?? 0) + 1
                );

                return (
                  <Card
                    key={attempt.id}
                    className={`overflow-hidden transition-[transform,opacity,background-color,border-color] ${
                      status === "violation" ? "border-red-400 ring-1 ring-red-400/50 dark:border-red-700" : status === "warning" ? "border-amber-400 dark:border-amber-700" : ""}`}
                  >
                    <div className="relative aspect-video w-full bg-slate-950">
                      <StudentLiveVideo
                        videoTrack={tracks.videoTrack}
                        fallbackPhoto={attempt.studentPhotoUrl}
                        latestSnapshot={latestSnapshotByAttempt.get(attempt.id)}
                        studentName={attempt.studentName || "Student"}
                        livekitConnected={livekitConnected}
                        disconnectReason={
                          livekitDisconnectReason || "LiveKit Disconnected"}
                      />
                      <StudentRemoteAudio
                        audioTrack={tracks.audioTrack}
                        listening={isListening}
                      />

                      <div className="absolute left-2.5 top-2.5 flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant={
                            status === "violation" ? "destructive" : status === "warning" ? "warning" : "success"}
                        >
                          {status === "violation" ? "Violation" : status === "warning" ? "Warning" : "Safe"}
                        </Badge>
                        <Badge
                          variant={
                            hasLiveWebRTC
                              ? "success" : livekitConnected
                                ? "warning" : "destructive"}
                          className="gap-1 bg-slate-950/85 text-white" title={
                            hasLiveWebRTC
                              ? "Streaming continuous live WebRTC video" : livekitConnected
                                ? "LiveKit room connected; awaiting student camera track" : livekitDisconnectReason
                          }
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              hasLiveWebRTC
                                ? "bg-emerald-400 animate-pulse" : livekitConnected
                                  ? "bg-amber-400 animate-pulse" : "bg-red-400"}`}
                          />
                          {hasLiveWebRTC
                            ? "LIVE • WebRTC" : livekitConnected
                              ? "WebRTC Connecting..." : "LiveKit Disconnected"}
                        </Badge>
                      </div>

                      <div className="absolute right-2.5 top-2.5">
                        <Badge
                          variant={
                            attempt.strikeCount >= maxStrikes - 1
                              ? "destructive" : "secondary"}
                          className="bg-slate-950/80 text-white">
                          Strikes {attempt.strikeCount}/{maxStrikes}
                        </Badge>
                      </div>
                    </div>

                    <CardContent className="space-y-3 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-bold text-slate-900 dark:text-white">
                            {attempt.studentName || attempt.studentId}
                          </h3>
                          <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                            {Object.keys(attempt.answers ?? {}).length > 0
                              ? `Q ${qProgress}/${totalQuestions} • ${Object.keys(attempt.answers ?? {}).length} answered`
                              : `${totalQuestions} Q • Live session`}
                          </p>
                        </div>

                        <Button
                          type="button" size="sm" variant={isListening ? "default" : "outline"}
                          onClick={() =>
                            setListeningAttemptId(
                              isListening ? null : attempt.id
                            )
                          }
                          title={
                            tracks.audioTrack
                              ? "Listen to student microphone" : "Audio stream not yet published"}
                        >
                          {isListening ? (
                            <>
                              <Volume2 className="h-3.5 w-3.5 animate-pulse"/>
                              Listening
                            </>
                          ) : (
                            <>
                              <VolumeX className="h-3.5 w-3.5"/>
                              Listen
                            </>
                          )}
                        </Button>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button" size="sm" variant="outline" onClick={() => setWarnTarget(attempt)}
                        >
                          <MessageSquareWarning className="h-3.5 w-3.5 text-amber-500"/>
                          Send Warning
                        </Button>
                        <Button
                          type="button" size="sm" variant="destructive" onClick={() => handleForceTerminate(attempt)}
                        >
                          <OctagonX className="h-3.5 w-3.5"/>
                          Force Submit
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
                })}
              </div>
            </div>
          )}
        </section>

        {/* Live Violation Evidence Feed */}
        <aside className="xl:col-span-4">
          <Card className="h-full">
            <CardHeader className="border-b border-slate-100 pb-3 dark:border-slate-800">
              <CardTitle className="flex items-center gap-2 text-base">
                <AlertTriangle className="h-4.5 w-4.5 text-red-500"/>
                Live Violation Feed
              </CardTitle>
              <CardDescription className="text-xs">
                Real-time alerts with webcam evidence snapshots
              </CardDescription>
            </CardHeader>
            <CardContent className="max-h-[640px] space-y-3 overflow-y-auto pt-4">
              {displayedViolations.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center text-slate-400">
                  <CheckCircle2 className="h-8 w-8 text-emerald-500"/>
                  <p className="mt-2 text-xs font-medium text-slate-500">
                    All monitored sessions look clean so far.
                  </p>
                </div>
              ) : (
                displayedViolations.map((v) => {
                  const cachedSnap =
                    v.snapshotUrl ??
                    (v.id in snapshotCache ? snapshotCache[v.id] : undefined);

                  return (
                    <div
                      key={v.id}
                      className="flex gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                      {cachedSnap && (
                        <button
                          type="button" onClick={() => void handleViewSnapshot(v)}
                          className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg border border-slate-300 bg-slate-900 cursor-pointer dark:border-slate-700" title="View snapshot">
                          <Image
                            src={cachedSnap}
                            alt={v.type}
                            width={80}
                            height={64}
                            unoptimized
                            className="h-full w-full object-cover"/>
                          <span className="absolute inset-0 flex items-center justify-center bg-slate-950/30 opacity-0 transition-opacity hover:opacity-100">
                            <Eye className="h-4 w-4 text-white"/>
                          </span>
                        </button>
                      )}

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <Badge
                            variant={
                              v.severity === "critical" || v.severity === "high" ? "destructive" : "warning"}
                            className="inline-flex items-center gap-1">
                            {renderViolationTypeIcon(v.type)}
                            <span>{formatViolationBadgeLabel(v)}</span>
                          </Badge>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {formatDateTime(v.timestamp)}
                          </span>
                        </div>
                        <p className="truncate text-xs font-semibold text-foreground">
                          {v.studentName || v.studentId}
                        </p>
                        {v.description && (
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {v.description}
                          </p>
                        )}
                        <div className="pt-1">
                          <button
                            type="button" onClick={() => void handleViewSnapshot(v)}
                            className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[8px] border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors duration-160 hover:bg-muted cursor-pointer">
                            <Camera className="h-3.5 w-3.5 text-primary"/>
                            View Snapshot
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </aside>
      </div>

      {/* Warning Message Dialog */}
      <Dialog
        open={Boolean(warnTarget)}
        onOpenChange={(open) => !open && setWarnTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Send Warning to {warnTarget?.studentName || "Student"}
            </DialogTitle>
            <DialogDescription>
              This message appears immediately on the student&apos;s locked exam
              screen.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={warnMessage}
              onChange={(e) => setWarnMessage(e.target.value)}
              placeholder="Type your warning message..."/>
            <div className="flex flex-wrap gap-1.5">
              {[
              "Look directly at your camera.",
              "Remove mobile phones and notes from your desk immediately.",
              "Do not attempt screenshots or screen captures.",
              "Maintain silence during exam.",
              ].map((preset) => (
                <button
                  key={preset}
                  type="button" onClick={() => setWarnMessage(preset)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 cursor-pointer">
                  {preset}
                </button>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setWarnTarget(null)}>
              Cancel
            </Button>
            <Button onClick={handleSendWarning} disabled={sendingWarn}>
              Send Instant Alert
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Evidence Snapshot Lightbox */}
      <Dialog
        open={Boolean(snapshotPreview)}
        onOpenChange={(open) => {
          if (!open) {
            setSnapshotPreview(null);
            setSnapshotLoadError(null);
          }
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {snapshotPreview
                ? VIOLATION_LABELS[snapshotPreview.type]
                : "Evidence Snapshot"}
            </DialogTitle>
            <DialogDescription>
              {snapshotPreview?.studentName} •{" "}
              {formatDateTime(snapshotPreview?.timestamp)}
            </DialogDescription>
          </DialogHeader>
          {snapshotPreview && loadingSnapshotId === snapshotPreview.id ? (
            <div className="flex h-56 flex-col items-center justify-center gap-2 rounded-[14px] border border-border bg-muted text-xs text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin text-primary"/>
              <span>Loading webcam evidence snapshot...</span>
            </div>
          ) : snapshotLoadError ? (
            <div className="rounded-[14px] border border-danger-border bg-danger-soft p-4 text-xs text-danger-text">
              {snapshotLoadError}
            </div>
          ) : snapshotPreview?.snapshotUrl ? (
            <Image
              src={snapshotPreview.snapshotUrl}
              alt="Violation evidence snapshot" width={480}
              height={360}
              unoptimized
              className="w-full rounded-[14px] border border-border object-contain"/>
          ) : (
            <div className="flex h-40 flex-col items-center justify-center gap-1.5 rounded-[14px] border border-dashed border-border bg-muted text-xs text-muted-foreground">
              <Camera className="h-6 w-6 text-muted-foreground"/>
              <span>No webcam snapshot was attached to this violation.</span>
            </div>
          )}
          <p className="text-xs text-foreground">
            {snapshotPreview?.description}
          </p>
        </DialogContent>
      </Dialog>

      {/* Force Terminate Confirmation Dialog */}
      <Dialog
        open={Boolean(terminateTarget)}
        onOpenChange={(open) => {
          if (!open && !terminatingAttempt) setTerminateTarget(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-danger-text">
              <OctagonX className="h-5 w-5 shrink-0"/>
              Force Submit &amp; Terminate Exam
            </DialogTitle>
            <DialogDescription>
              Force submit and terminate the exam for{" "}
              <span className="font-semibold text-foreground">
                {terminateTarget?.studentName || "this student"}
              </span>
              ? Their current answers will be submitted immediately and they will be locked out of this attempt.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline" disabled={terminatingAttempt}
              onClick={() => setTerminateTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive" disabled={terminatingAttempt}
              onClick={() => void confirmForceTerminate()}
            >
              {terminatingAttempt ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin"/>
                  Terminating...
                </>
              ) : (
                <>
                  <OctagonX className="h-4 w-4" />
                  Terminate Exam
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </TeacherShell>
  );
}
