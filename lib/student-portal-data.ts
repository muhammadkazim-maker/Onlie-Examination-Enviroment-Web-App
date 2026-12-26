"use client";

import * as React from "react";
import {
  deduplicateAttempts,
  getExamAvailabilityView,
  isAttemptFinalized,
  isExamEligibleForStudent,
  sanitizePortalExamForStudent,
  toEpochMs,
} from "@/lib/academic-analytics";
import { getSwrEntry, setSwrEntry } from "@/lib/client-swr-cache";
import {
  subscribePublishedExams,
  subscribeStudentAttempts,
} from "@/lib/firebase-db";
import {
  hydratePortalAttempt,
  mapExamDocToPortalExam,
  readLocalDevStore,
  subscribeLocalDevStore,
} from "@/lib/teacher-portal-repo";
import { resolvePreservedServerScores } from "@/lib/utils/attempt-score-hydration";
import type { ExamAttempt, ExamDoc } from "@/types/exam";
import type {
  PortalAttempt,
  PortalExam,
  PortalNotification,
} from "@/types/teacher-portal";

export interface StudentPortalDataset {
  exams: PortalExam[];
  attempts: PortalAttempt[];
  notifications: PortalNotification[];
  loading: boolean;
  refreshing: boolean;
  refresh: () => void;
  studentClassIds: string[];
  nowMs: number;
  error: string | null;
}

const STUDENT_EXAMS_KEY = "student-exams";
const STUDENT_ATTEMPTS_KEY = "student-attempts";

/**
 * Unified student data hook reading strictly live backend records
 * assigned to or submitted by the signed-in student.
 * Uses UID-scoped SWR memory cache so tab switches render instantly.
 */
export function useStudentPortalData(
  studentUid: string | null | undefined,
  isConfigured: boolean,
  profileClassId?: string | null
): StudentPortalDataset {
  const initialExams = studentUid
    ? getSwrEntry<ExamDoc[]>(studentUid, STUDENT_EXAMS_KEY)
    : undefined;
  const initialAttempts = studentUid
    ? getSwrEntry<ExamAttempt[]>(studentUid, STUDENT_ATTEMPTS_KEY)
    : undefined;
  const hasInitialCache = Boolean(
    studentUid && initialExams !== undefined && initialAttempts !== undefined
  );

  const [remoteExams, setRemoteExams] = React.useState<ExamDoc[]>(
    () => initialExams ?? []
  );
  const [remoteAttempts, setRemoteAttempts] = React.useState<ExamAttempt[]>(
    () => initialAttempts ?? []
  );
  const [readyKey, setReadyKey] = React.useState<string>(() =>
    hasInitialCache && studentUid ? studentUid : ""
  );
  const [localStore, setLocalStore] = React.useState(() => readLocalDevStore());
  const [error, setError] = React.useState<string | null>(null);
  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());
  const [refreshTick, setRefreshTick] = React.useState(0);
  const [refreshing, setRefreshing] = React.useState(false);

  const refresh = React.useCallback(() => {
    if (!studentUid || !isConfigured) return;
    setError(null);
    setRefreshing(true);
    setRefreshTick((t) => t + 1);
  }, [studentUid, isConfigured]);

  React.useEffect(() => {
    const sync = () => setLocalStore(readLocalDevStore());
    sync();
    return subscribeLocalDevStore(sync);
  }, []);

  React.useEffect(() => {
    const id = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNowMs(Date.now());
    }, 60_000);
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        setNowMs(Date.now());
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      window.clearInterval(id);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, []);

  const activeKey = studentUid && isConfigured ? studentUid : "";

  React.useEffect(() => {
    if (!studentUid || !isConfigured) {
      return;
    }

    const isForced = refreshTick > 0;
    const cachedExams = isForced
      ? undefined
      : getSwrEntry<ExamDoc[]>(studentUid, STUDENT_EXAMS_KEY);
    const cachedAttempts = isForced
      ? undefined
      : getSwrEntry<ExamAttempt[]>(studentUid, STUDENT_ATTEMPTS_KEY);
    let active = true;
    if (cachedExams !== undefined && cachedAttempts !== undefined) {
      queueMicrotask(() => {
        if (!active) return;
        setRemoteExams(cachedExams);
        setRemoteAttempts(cachedAttempts);
        setReadyKey(studentUid);
      });
    }

    let gotExams = false;
    let gotAttempts = false;
    const checkDone = () => {
      if (gotExams && gotAttempts) {
        setReadyKey(studentUid);
        setRefreshing(false);
      }
    };

    const unsubExams = subscribePublishedExams(
      (list) => {
        setSwrEntry(studentUid, STUDENT_EXAMS_KEY, list);
        setRemoteExams(list);
        gotExams = true;
        checkDone();
      },
      (err) => {
        setError(err?.message || "Unable to load published examinations.");
        gotExams = true;
        checkDone();
      },
      { force: isForced }
    );

    const unsubAttempts = subscribeStudentAttempts(
      studentUid,
      (list) => {
        setSwrEntry(studentUid, STUDENT_ATTEMPTS_KEY, list);
        setRemoteAttempts(list);
        gotAttempts = true;
        checkDone();
      },
      () => {
        gotAttempts = true;
        checkDone();
      },
      { force: isForced }
    );

    return () => {
      active = false;
      unsubExams();
      unsubAttempts();
    };
  }, [studentUid, isConfigured, refreshTick]);

  const loading = Boolean(activeKey && readyKey !== activeKey);

  return React.useMemo(() => {
    if (!studentUid) {
      return {
        exams: [],
        attempts: [],
        notifications: [],
        loading: false,
        refreshing: false,
        refresh,
        studentClassIds: [],
        nowMs,
        error,
      };
    }

    const classSet = new Set<string>();
    if (profileClassId && profileClassId.trim()) {
      classSet.add(profileClassId.trim());
    }
    for (const c of localStore.classes) {
      if (c.studentIds.includes(studentUid)) classSet.add(c.id);
    }
    const matchingRecord = localStore.students.find((s) => s.id === studentUid);
    if (matchingRecord?.classId) {
      classSet.add(matchingRecord.classId);
    }
    const studentClassIds = Array.from(classSet);

    const examMap = new Map<string, PortalExam>();
    for (const doc of remoteExams) {
      const mapped = mapExamDocToPortalExam(doc);
      examMap.set(mapped.id, mapped);
    }

    const eligibleExams = Array.from(examMap.values()).filter((exam) =>
      isExamEligibleForStudent(exam, studentUid, studentClassIds)
    );
    const eligibleExamMap = new Map<string, PortalExam>();
    for (const e of eligibleExams) eligibleExamMap.set(e.id, e);

    // Hydrate strictly this student's own attempts (never another student's)
    const hydrated: PortalAttempt[] = [];
    for (const att of remoteAttempts) {
      if (att.studentId !== studentUid) continue;
      const exam = examMap.get(att.examId);
      if (!exam) {
        const preserved = resolvePreservedServerScores({ attempt: att, exam: null });
        hydrated.push({
          ...att,
          answersByOptionId: att.answersByOptionId ?? {},
          writtenAnswers: att.writtenAnswers ?? {},
          writtenGrades: (att.writtenGrades ?? {}) as PortalAttempt["writtenGrades"],
          mcqScore: preserved.mcqScore,
          mcqMaxMarks: preserved.mcqMaxMarks,
          mcqPercentage: preserved.mcqPercentage,
          mcqCorrectCount: preserved.mcqCorrectCount,
          mcqIncorrectCount: preserved.mcqIncorrectCount,
          unansweredMcqCount: preserved.unansweredMcqCount,
          writtenMarksAwarded: preserved.writtenMarksAwarded,
          writtenMaxMarks: preserved.writtenMaxMarks,
          gradingStatus: preserved.gradingStatus,
          resultReleaseStatus: preserved.resultReleaseStatus,
          finalScore: preserved.finalScore,
          finalPercentage: preserved.finalPercentage,
          finalPassed: preserved.finalPassed,
          securityEvents: [],
        });
        continue;
      }
      hydrated.push(hydratePortalAttempt(att, exam, [], localStore));
    }

    const attempts = deduplicateAttempts(hydrated).sort((a, b) => {
      const ta = toEpochMs(a.submittedAt ?? a.startedAt) ?? 0;
      const tb = toEpochMs(b.submittedAt ?? b.startedAt) ?? 0;
      return tb - ta;
    });

    const notifications: PortalNotification[] = [];
    for (const exam of eligibleExams) {
      const view = getExamAvailabilityView(exam, attempts, nowMs);
      if (view.state === "available") {
        notifications.push({
          id: `notif_avail_${exam.id}`,
          title: "Examination Available",
          message: `${exam.title} (${exam.subject || "General"}) is open for you.`,
          type: "system",
          href: `/student/exams/${exam.id}`,
          createdAt:
            exam.publishedAt || new Date(toEpochMs(exam.createdAt) ?? nowMs).toISOString(),
          read: false,
        });
      } else if (view.state === "in_progress") {
        notifications.push({
          id: `notif_prog_${exam.id}`,
          title: "Exam In Progress",
          message: `Resume your active attempt for ${exam.title}.`,
          type: "system",
          href: `/student/exam/${exam.id}`,
          createdAt: new Date(
            toEpochMs(view.inProgressAttempt?.startedAt) ?? nowMs
          ).toISOString(),
          read: false,
        });
      }
    }

    for (const att of attempts.slice(0, 6)) {
      const exam = eligibleExamMap.get(att.examId) ?? examMap.get(att.examId);
      if (isAttemptFinalized(att)) {
        notifications.push({
          id: `notif_res_${att.id}`,
          title: "Final Result Released",
          message: `${exam?.title || att.examTitle || "Examination"} — Final score: ${Math.round(att.finalPercentage ?? 0)}%.`,
          type: "result_released",
          href: `/student/records/attempts/${att.id}`,
          createdAt:
            att.finalizedAt || new Date(toEpochMs(att.submittedAt) ?? nowMs).toISOString(),
          read: true,
        });
      }
    }

    notifications.sort(
      (a, b) => (toEpochMs(b.createdAt) ?? 0) - (toEpochMs(a.createdAt) ?? 0)
    );

    const sanitizedEligibleExams = eligibleExams.map((e) =>
      sanitizePortalExamForStudent(e)
    );

    return {
      exams: sanitizedEligibleExams,
      attempts,
      notifications: notifications.slice(0, 10),
      loading,
      refreshing,
      refresh,
      studentClassIds,
      nowMs,
      error,
    };
  }, [
    studentUid,
    profileClassId,
    remoteExams,
    remoteAttempts,
    localStore,
    loading,
    refreshing,
    refresh,
    nowMs,
    error,
  ]);
}
