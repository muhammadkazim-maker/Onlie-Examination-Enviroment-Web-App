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
  Eye,
  MessageSquareWarning,
  OctagonX,
  Radio,
  ShieldAlert,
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  forceTerminateAttempt,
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

function StudentLiveVideo({
  videoTrack,
  liveFrameDataUrl,
  isLiveFrameFresh,
  fallbackPhoto,
  latestSnapshot,
  studentName,
  feedStatus,
}: {
  videoTrack?: RemoteVideoTrack;
  liveFrameDataUrl?: string | null;
  isLiveFrameFresh?: boolean;
  fallbackPhoto?: string | null;
  latestSnapshot?: string | null;
  studentName: string;
  feedStatus: "Live" | "Connecting..." | "Camera Off";
}) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);

  React.useEffect(() => {
    const el = videoRef.current;
    if (!el || !videoTrack) return;
    videoTrack.attach(el);
    el.muted = true;
    void el.play().catch(() => {});
    return () => {
      videoTrack.detach(el);
    };
  }, [videoTrack]);

  if (videoTrack) {
    return (
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="h-full w-full object-cover"
      />
    );
  }

  if (liveFrameDataUrl && isLiveFrameFresh) {
    return (
      <div className="relative h-full w-full">
        <Image
          src={liveFrameDataUrl}
          alt={studentName}
          fill
          unoptimized
          className="object-cover"
        />
      </div>
    );
  }

  const previewImg = liveFrameDataUrl || latestSnapshot || fallbackPhoto;
  if (previewImg) {
    return (
      <div className="relative h-full w-full">
        <Image
          src={previewImg}
          alt={studentName}
          fill
          unoptimized
          className="object-cover opacity-80"
        />
        <span className="absolute bottom-2 left-2 rounded-md bg-slate-950/75 px-2 py-0.5 text-[10px] text-slate-200">
          {latestSnapshot ? "Latest Violation Snapshot" : "Registered Photo"}
        </span>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-1.5 text-slate-400">
      <Camera className="h-7 w-7" />
      <span className="text-[11px]">
        {feedStatus === "Connecting..."
          ? "Connecting student camera..."
          : "Camera Off"}
      </span>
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

  React.useEffect(() => {
    const el = audioRef.current;
    if (!el || !audioTrack) return;
    audioTrack.attach(el);
    return () => {
      audioTrack.detach(el);
    };
  }, [audioTrack]);

  React.useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.muted = !listening;
    if (listening) {
      el.play().catch(() => {});
    }
  }, [listening]);

  return <audio ref={audioRef} autoPlay className="hidden" />;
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

export function LiveWarRoomContent() {
  const searchParams = useSearchParams();
  const initialExamId = searchParams.get("examId") ?? "";
  const { profile, isConfigured } = useAuth();

  const [exams, setExams] = React.useState<ExamDoc[]>([]);
  const [selectedExamId, setSelectedExamId] = React.useState(initialExamId);
  const [attempts, setAttempts] = React.useState<ExamAttempt[]>([]);
  const [violations, setViolations] = React.useState<ViolationDoc[]>([]);
  const [livekitStatus, setLivekitStatus] = React.useState<string>(
    "Checking LiveKit WebRTC..."
  );
  const [tracksByAttempt, setTracksByAttempt] = React.useState<{
    examId: string;
    map: Record<string, RemoteMediaTracks>;
  }>({ examId: "", map: {} });
  const [listeningAttemptId, setListeningAttemptId] = React.useState<
    string | null
  >(null);

  const [warnTarget, setWarnTarget] = React.useState<ExamAttempt | null>(null);
  const [warnMessage, setWarnMessage] = React.useState(
    "Please look directly at your screen and keep your hands visible."
  );
  const [sendingWarn, setSendingWarn] = React.useState(false);
  const [snapshotPreview, setSnapshotPreview] =
    React.useState<ViolationDoc | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());

  React.useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 3000);
    return () => window.clearInterval(id);
  }, []);

  // Load teacher's exams
  React.useEffect(() => {
    if (!profile || !isConfigured) return;
    const unsub = subscribeTeacherExams(
      profile.uid,
      (list) => {
        setExams(list);
        setSelectedExamId((prev) => {
          if (prev && list.some((e) => e.id === prev)) return prev;
          const pub = list.find((e) => e.status === "published");
          return pub?.id ?? list[0]?.id ?? "";
        });
      },
      (err) => setActionError(err.message)
    );
    return () => unsub();
  }, [profile, isConfigured]);

  // Subscribe to real-time attempts & violations for selected exam
  React.useEffect(() => {
    if (!selectedExamId || !isConfigured) {
      return;
    }
    const unsubAttempts = subscribeExamAttempts(
      selectedExamId,
      setAttempts,
      (err) => setActionError(err.message)
    );
    const unsubViolations = subscribeExamViolations(
      selectedExamId,
      setViolations,
      (err) => setActionError(err.message)
    );
    return () => {
      unsubAttempts();
      unsubViolations();
    };
  }, [selectedExamId, isConfigured]);

  // Connect Teacher LiveKit Room subscriber for active exam
  React.useEffect(() => {
    if (!selectedExamId || !profile) return;
    let cancelled = false;
    let room: Room | null = null;

    (async () => {
      setLivekitStatus("Connecting to LiveKit War Room...");
      try {
        const res = await fetch("/api/livekit/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomName: `exam-${selectedExamId}`,
            participantIdentity: `teacher_${profile.uid}`,
            participantName: profile.name,
            role: "teacher",
          }),
        });
        const data = await res.json();
        if (cancelled) return;

        if (!data.configured || !data.token || !data.url) {
          setLivekitStatus(
            "LiveKit keys not configured — streaming live student camera frames via Firestore"
          );
          return;
        }

        room = new Room({ adaptiveStream: true });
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

        const syncParticipantPublications = (
          participant: RemoteParticipant
        ) => {
          participant.trackPublications.forEach((pub) => {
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
          });
        };

        room.on(
          RoomEvent.TrackSubscribed,
          (
            track: RemoteTrack,
            _pub: RemoteTrackPublication,
            participant: RemoteParticipant
          ) => {
            upsertTrack(track, participant, true);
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

        await room.connect(data.url, data.token);
        if (cancelled) {
          await room.disconnect();
          return;
        }

        // Attach tracks for students who were already in the room before the teacher joined
        room.remoteParticipants.forEach((participant) => {
          syncParticipantPublications(participant);
        });

        setLivekitStatus("LiveKit WebRTC War Room Connected");
      } catch (err) {
        console.warn("War Room LiveKit connection error:", err);
        if (!cancelled) {
          setLivekitStatus(
            "LiveKit unreachable — streaming live student camera frames via Firestore"
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      room?.disconnect().catch(() => {});
    };
  }, [profile, selectedExamId]);

  const activeTrackMap =
    tracksByAttempt.examId === selectedExamId ? tracksByAttempt.map : {};
  const displayedAttempts = React.useMemo(
    () => (selectedExamId && isConfigured ? attempts : []),
    [attempts, isConfigured, selectedExamId]
  );
  const displayedViolations = React.useMemo(
    () => (selectedExamId && isConfigured ? violations : []),
    [isConfigured, selectedExamId, violations]
  );
  const selectedExam = exams.find((e) => e.id === selectedExamId);
  const activeAttempts = displayedAttempts.filter(
    (a) => a.status === "in_progress"
  );
  const totalQuestions = selectedExam?.questions.length ?? 0;

  const latestSnapshotByAttempt = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const v of displayedViolations) {
      if (v.snapshotUrl && !map.has(v.attemptId)) {
        map.set(v.attemptId, v.snapshotUrl);
      }
    }
    return map;
  }, [displayedViolations]);

  const handleSendWarning = async () => {
    if (!warnTarget || !warnMessage.trim()) return;
    setSendingWarn(true);
    setActionError(null);
    try {
      await sendTeacherWarning(warnTarget.id, warnMessage.trim());
      setWarnTarget(null);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to send proctor warning."
      );
    } finally {
      setSendingWarn(false);
    }
  };

  const handleForceTerminate = async (attempt: ExamAttempt) => {
    if (
      !window.confirm(
        `Force submit & terminate exam for ${attempt.studentName || "this student"}?`
      )
    ) {
      return;
    }
    setActionError(null);
    try {
      await forceTerminateAttempt(
        attempt,
        selectedExam,
        "Terminated remotely by instructor from Live War Room."
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to terminate attempt."
      );
    }
  };

  return (
    <TeacherShell
      title="Live Proctoring War Room"
      subtitle="Monitor live WebRTC video/audio feeds, AI strikes, and send instant commands"
      actions={
        <div className="w-48 sm:w-64">
          <Select value={selectedExamId} onValueChange={setSelectedExamId}>
            <SelectTrigger className="h-9 text-xs sm:text-sm">
              <SelectValue placeholder="Select an exam..." />
            </SelectTrigger>
            <SelectContent>
              {exams.map((exam) => (
                <SelectItem key={exam.id} value={exam.id}>
                  {exam.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      }
    >
      {/* Status Bar */}
      {actionError && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2.5 text-xs sm:text-sm">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              livekitStatus.includes("Connected")
                ? "bg-emerald-500 animate-pulse"
                : "bg-amber-500"
            }`}
          />
          <span className="font-medium text-slate-700 dark:text-slate-300">
            {livekitStatus}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="default">
            <Radio className="h-3.5 w-3.5" />
            {activeAttempts.length} Active Students
          </Badge>
          <Badge variant={displayedViolations.length > 0 ? "destructive" : "secondary"}>
            <ShieldAlert className="h-3.5 w-3.5" />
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
                <Radio className="h-10 w-10 text-slate-400" />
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
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {activeAttempts.map((attempt) => {
                const tracks =
                  activeTrackMap[attempt.id] ||
                  activeTrackMap[attempt.studentId] ||
                  {};
                const isListening = listeningAttemptId === attempt.id;
                const status = attempt.proctoringStatus ?? "safe";
                const maxStrikes = selectedExam?.maxStrikes ?? 3;
                const qProgress = Math.min(
                  totalQuestions,
                  (attempt.currentQuestionIndex ?? 0) + 1
                );
                const isLiveFrameFresh = Boolean(
                  attempt.liveFrameDataUrl &&
                    attempt.liveFrameUpdatedAt &&
                    nowMs - attempt.liveFrameUpdatedAt < 18_000
                );
                const feedStatus: "Live" | "Connecting..." | "Camera Off" =
                  tracks.videoTrack || isLiveFrameFresh
                    ? "Live"
                    : livekitStatus.includes("Connecting") ||
                        Boolean(attempt.liveFrameDataUrl)
                      ? "Connecting..."
                      : "Camera Off";

                return (
                  <Card
                    key={attempt.id}
                    className={`overflow-hidden transition-all ${
                      status === "violation"
                        ? "border-red-400 ring-1 ring-red-400/50 dark:border-red-700"
                        : status === "warning"
                          ? "border-amber-400 dark:border-amber-700"
                          : ""
                    }`}
                  >
                    <div className="relative aspect-video w-full bg-slate-950">
                      <StudentLiveVideo
                        videoTrack={tracks.videoTrack}
                        liveFrameDataUrl={attempt.liveFrameDataUrl}
                        isLiveFrameFresh={isLiveFrameFresh}
                        fallbackPhoto={attempt.studentPhotoUrl}
                        latestSnapshot={latestSnapshotByAttempt.get(attempt.id)}
                        studentName={attempt.studentName || "Student"}
                        feedStatus={feedStatus}
                      />
                      <StudentRemoteAudio
                        audioTrack={tracks.audioTrack}
                        listening={isListening}
                      />

                      <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
                        <Badge
                          variant={
                            status === "violation"
                              ? "destructive"
                              : status === "warning"
                                ? "warning"
                                : "success"
                          }
                        >
                          {status === "violation"
                            ? "Violation"
                            : status === "warning"
                              ? "Warning"
                              : "Safe"}
                        </Badge>
                        <Badge
                          variant={
                            feedStatus === "Live"
                              ? "success"
                              : feedStatus === "Connecting..."
                                ? "warning"
                                : "secondary"
                          }
                          className="gap-1 bg-slate-950/80 text-white"
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              feedStatus === "Live"
                                ? "bg-emerald-400 animate-pulse"
                                : feedStatus === "Connecting..."
                                  ? "bg-amber-400 animate-pulse"
                                  : "bg-slate-400"
                            }`}
                          />
                          {feedStatus}
                        </Badge>
                      </div>

                      <div className="absolute right-2.5 top-2.5">
                        <Badge
                          variant={
                            attempt.strikeCount >= maxStrikes - 1
                              ? "destructive"
                              : "secondary"
                          }
                          className="bg-slate-950/80 text-white"
                        >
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
                            Q {qProgress}/{totalQuestions} •{" "}
                            {Object.keys(attempt.answers ?? {}).length} answered
                          </p>
                        </div>

                        <Button
                          type="button"
                          size="sm"
                          variant={isListening ? "default" : "outline"}
                          onClick={() =>
                            setListeningAttemptId(
                              isListening ? null : attempt.id
                            )
                          }
                          title={
                            tracks.audioTrack
                              ? "Listen to student microphone"
                              : "Audio stream not yet published"
                          }
                        >
                          {isListening ? (
                            <>
                              <Volume2 className="h-3.5 w-3.5 animate-pulse" />
                              Listening
                            </>
                          ) : (
                            <>
                              <VolumeX className="h-3.5 w-3.5" />
                              Listen
                            </>
                          )}
                        </Button>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setWarnTarget(attempt)}
                        >
                          <MessageSquareWarning className="h-3.5 w-3.5 text-amber-500" />
                          Send Warning
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          onClick={() => handleForceTerminate(attempt)}
                        >
                          <OctagonX className="h-3.5 w-3.5" />
                          Force Submit
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </section>

        {/* Live Violation Evidence Feed */}
        <aside className="xl:col-span-4">
          <Card className="h-full">
            <CardHeader className="border-b border-slate-100 pb-3 dark:border-slate-800">
              <CardTitle className="flex items-center gap-2 text-base">
                <AlertTriangle className="h-4.5 w-4.5 text-red-500" />
                Live Violation Feed
              </CardTitle>
              <CardDescription className="text-xs">
                Real-time alerts with webcam evidence snapshots
              </CardDescription>
            </CardHeader>
            <CardContent className="max-h-[640px] space-y-3 overflow-y-auto pt-4">
              {displayedViolations.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center text-slate-400">
                  <CheckCircle2 className="h-8 w-8 text-emerald-500" />
                  <p className="mt-2 text-xs font-medium text-slate-500">
                    All monitored sessions look clean so far.
                  </p>
                </div>
              ) : (
                displayedViolations.map((v) => (
                  <div
                    key={v.id}
                    className="flex gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60"
                  >
                    {v.snapshotUrl && (
                      <button
                        type="button"
                        onClick={() => setSnapshotPreview(v)}
                        className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg border border-slate-300 bg-slate-900 cursor-pointer dark:border-slate-700"
                        title="View snapshot"
                      >
                        <Image
                          src={v.snapshotUrl}
                          alt={v.type}
                          width={80}
                          height={64}
                          unoptimized
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute inset-0 flex items-center justify-center bg-slate-950/30 opacity-0 transition-opacity hover:opacity-100">
                          <Eye className="h-4 w-4 text-white" />
                        </span>
                      </button>
                    )}

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <Badge
                          variant={
                            v.severity === "critical" || v.severity === "high"
                              ? "destructive"
                              : "warning"
                          }
                          className="text-[10px]"
                        >
                          {VIOLATION_LABELS[v.type] ?? v.type}
                        </Badge>
                        <span className="text-[10px] text-slate-400">
                          {formatDateTime(v.timestamp)}
                        </span>
                      </div>
                      <p className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                        {v.studentName || v.studentId}
                      </p>
                      {v.description && (
                        <p className="line-clamp-2 text-[11px] text-slate-500 dark:text-slate-400">
                          {v.description}
                        </p>
                      )}
                    </div>
                  </div>
                ))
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
              placeholder="Type your warning message..."
            />
            <div className="flex flex-wrap gap-1.5">
              {[
                "Look directly at your camera.",
                "Clear books/notes from desk immediately.",
                "Maintain silence during exam.",
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setWarnMessage(preset)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 cursor-pointer"
                >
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
        onOpenChange={(open) => !open && setSnapshotPreview(null)}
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
          {snapshotPreview?.snapshotUrl && (
            <Image
              src={snapshotPreview.snapshotUrl}
              alt="Violation evidence snapshot"
              width={480}
              height={360}
              unoptimized
              className="w-full rounded-xl border border-slate-200 object-contain dark:border-slate-800"
            />
          )}
          <p className="text-xs text-slate-600 dark:text-slate-300">
            {snapshotPreview?.description}
          </p>
        </DialogContent>
      </Dialog>
    </TeacherShell>
  );
}
