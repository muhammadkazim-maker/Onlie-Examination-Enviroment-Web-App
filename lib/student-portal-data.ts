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
  demoLoaded: boolean;
  studentClassIds: string[];
  hasLocalDemoData: boolean;
  nowMs: number;
  error: string | null;
}

/**
 * Unified student data hook merging live backend records (Firebase/Supabase)
 * with Local Development Mode overrides so teacher grading & finalizations
 * immediately appear in the authenticated student's portal.
 *
 * Strictly enforces:
 * - Only exams eligible for the signed-in student (no drafts, no other classes)
 * - Only attempts owned by the signed-in student (attempt.studentId === uid)
 * - Zero fabricated exams, attempts, scores, or notifications
 */
export function useStudentPortalData(
  studentUid: string | null | undefined,
  isConfigured: boolean
): StudentPortalDataset {
  const [remoteExams, setRemoteExams] = React.useState<ExamDoc[]>([]);
  const [remoteAttempts, setRemoteAttempts] = React.useState<ExamAttempt[]>([]);
  const [readyKey, setReadyKey] = React.useState<string>("");
  const [localStore, setLocalStore] = React.useState(() => readLocalDevStore());
  const [error, setError] = React.useState<string | null>(null);
  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());

  React.useEffect(() => {
    const sync = () => setLocalStore(readLocalDevStore());
    sync();
    return subscribeLocalDevStore(sync);
  }, []);

  React.useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);

  const activeKey = studentUid && isConfigured ? studentUid : "";

  React.useEffect(() => {
    if (!studentUid || !isConfigured) {
      return;
    }

    let gotExams = false;
    let gotAttempts = false;
    const checkDone = () => {
      if (gotExams && gotAttempts) setReadyKey(studentUid);
    };

    const unsubExams = subscribePublishedExams(
      (list) => {
        setRemoteExams(list);
        gotExams = true;
        checkDone();
      },
      (err) => {
        setError(err?.message || "Unable to load published examinations.");
        gotExams = true;
        checkDone();
      }
    );

    const unsubAttempts = subscribeStudentAttempts(studentUid, (list) => {
      setRemoteAttempts(list);
      gotAttempts = true;
      checkDone();
    });

    return () => {
      unsubExams();
      unsubAttempts();
    };
  }, [studentUid, isConfigured]);

  const loading = Boolean(activeKey && readyKey !== activeKey);

  return React.useMemo(() => {
    if (!studentUid) {
      return {
        exams: [],
        attempts: [],
        notifications: [],
        loading: false,
        demoLoaded: localStore.demoLoaded,
        studentClassIds: [],
        hasLocalDemoData: false,
        nowMs,
        error,
      };
    }

    // Identify student's enrolled classes from Local Dev Store if provisioned
    const studentClassIds = localStore.classes
      .filter((c) => c.studentIds.includes(studentUid))
      .map((c) => c.id);
    const matchingRecord = localStore.students.find((s) => s.id === studentUid);
    if (matchingRecord?.classId && !studentClassIds.includes(matchingRecord.classId)) {
      studentClassIds.push(matchingRecord.classId);
    }

    // Merge remote published exams + local demo exams (deduplicated by id)
    const examMap = new Map<string, PortalExam>();
    for (const doc of remoteExams) {
      const mapped = mapExamDocToPortalExam(doc);
      examMap.set(mapped.id, mapped);
    }
    for (const demoExam of localStore.demoExams) {
      if (!examMap.has(demoExam.id)) {
        examMap.set(demoExam.id, demoExam);
      }
    }

    const eligibleExams = Array.from(examMap.values()).filter((exam) =>
      isExamEligibleForStudent(exam, studentUid, studentClassIds)
    );
    const eligibleExamMap = new Map<string, PortalExam>();
    for (const e of eligibleExams) eligibleExamMap.set(e.id, e);

    // Hydrate strictly this student's own attempts (never another student's!)
    const hydrated: PortalAttempt[] = [];
    for (const att of remoteAttempts) {
      if (att.studentId !== studentUid) continue;
      const exam = examMap.get(att.examId);
      if (!exam) {
        // Keep attempt even if exam was later unlisted, with safe defaults
        hydrated.push({
          ...att,
          answersByOptionId: att.answersByOptionId ?? {},
          writtenAnswers: att.writtenAnswers ?? {},
          writtenGrades: (att.writtenGrades ?? {}) as PortalAttempt["writtenGrades"],
          mcqScore: att.mcqScore ?? att.score ?? 0,
          mcqMaxMarks: att.mcqMaxMarks ?? att.totalQuestions ?? 0,
          mcqPercentage: att.mcqPercentage ?? 0,
          mcqCorrectCount: att.mcqCorrectCount ?? att.correctCount ?? 0,
          mcqIncorrectCount: att.mcqIncorrectCount ?? 0,
          unansweredMcqCount: att.unansweredMcqCount ?? 0,
          writtenMarksAwarded: att.writtenMarksAwarded ?? 0,
          writtenMaxMarks: att.writtenMaxMarks ?? 0,
          gradingStatus: att.gradingStatus ?? "mcq_available",
          resultReleaseStatus: att.resultReleaseStatus ?? "pending",
          finalScore: att.finalScore ?? null,
          finalPercentage: att.finalPercentage ?? null,
          finalPassed: att.finalPassed ?? null,
          securityEvents: [],
        });
        continue;
      }
      hydrated.push(hydratePortalAttempt(att, exam, [], localStore));
    }

    // Include any Local Dev Store demo attempts owned strictly by this studentUid
    for (const demoAtt of localStore.demoAttempts) {
      if (demoAtt.studentId !== studentUid) continue;
      const exam = examMap.get(demoAtt.examId);
      if (!exam) continue;
      hydrated.push(hydratePortalAttempt(demoAtt, exam, [], localStore));
    }

    const attempts = deduplicateAttempts(hydrated).sort((a, b) => {
      const ta = toEpochMs(a.submittedAt ?? a.startedAt) ?? 0;
      const tb = toEpochMs(b.submittedAt ?? b.startedAt) ?? 0;
      return tb - ta;
    });

    // Derive honest real-time notifications from actual exams & attempts (never fake!)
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
          createdAt: exam.publishedAt || new Date(toEpochMs(exam.createdAt) ?? nowMs).toISOString(),
          read: false,
          isDemo: exam.isDemo,
        });
      } else if (view.state === "in_progress") {
        notifications.push({
          id: `notif_prog_${exam.id}`,
          title: "Exam In Progress",
          message: `Resume your active attempt for ${exam.title}.`,
          type: "system",
          href: `/student/exam/${exam.id}`,
          createdAt: new Date(toEpochMs(view.inProgressAttempt?.startedAt) ?? nowMs).toISOString(),
          read: false,
          isDemo: exam.isDemo,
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
            att.finalizedAt ||
            new Date(toEpochMs(att.submittedAt) ?? nowMs).toISOString(),
          read: true,
          isDemo: att.isDemo,
        });
      }
    }

    notifications.sort(
      (a, b) => (toEpochMs(b.createdAt) ?? 0) - (toEpochMs(a.createdAt) ?? 0)
    );

    const hasLocalDemoData =
      eligibleExams.some((e) => e.isDemo) || attempts.some((a) => a.isDemo);

    const sanitizedEligibleExams = eligibleExams.map((e) =>
      sanitizePortalExamForStudent(e)
    );

    return {
      exams: sanitizedEligibleExams,
      attempts,
      notifications: notifications.slice(0, 10),
      loading,
      demoLoaded: localStore.demoLoaded,
      studentClassIds,
      hasLocalDemoData,
      nowMs,
      error,
    };
  }, [studentUid, remoteExams, remoteAttempts, localStore, loading, nowMs, error]);
}
