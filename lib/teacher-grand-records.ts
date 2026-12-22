"use client";

import * as React from "react";
import { useAuth } from "@/components/providers/auth-provider";
import { isExamOwnedByTeacher } from "@/lib/exam-scheduling";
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
  SchoolClass,
  StudentRecord,
} from "@/types/teacher-portal";

export interface TeacherGrandRecordsDataset {
  classes: SchoolClass[];
  students: StudentRecord[];
  exams: PortalExam[];
  attempts: PortalAttempt[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/**
 * Fetches live authorized Grand Records from /api/teacher/grand-records.
 * Preserves server-persisted scores on cross-teacher exams where answer keys
 * are sanitized, while hydrating owned exams with local grading state.
 */
export function useTeacherGrandRecords(): TeacherGrandRecordsDataset {
  const { profile, isConfigured, getIdToken } = useAuth();
  const [classes, setClasses] = React.useState<SchoolClass[]>([]);
  const [students, setStudents] = React.useState<StudentRecord[]>([]);
  const [rawExams, setRawExams] = React.useState<ExamDoc[]>([]);
  const [rawAttempts, setRawAttempts] = React.useState<ExamAttempt[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [localStore, setLocalStore] = React.useState(() => readLocalDevStore());

  React.useEffect(() => {
    const sync = () => setLocalStore(readLocalDevStore());
    sync();
    return subscribeLocalDevStore(sync);
  }, []);

  const fetchRecordsSnapshot = React.useCallback(async () => {
    if (!isConfigured || !profile) {
      return null;
    }
    const token = await getIdToken();
    if (!token) {
      throw new Error("Authentication session missing.");
    }
    const res = await fetch("/api/teacher/grand-records", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const body = (await res.json().catch(() => ({}))) as {
      classes?: SchoolClass[];
      students?: StudentRecord[];
      exams?: ExamDoc[];
      attempts?: ExamAttempt[];
      error?: string;
    };
    if (!res.ok) {
      throw new Error(body.error || "Failed to load grand records.");
    }
    return {
      classes: Array.isArray(body.classes) ? body.classes : [],
      students: Array.isArray(body.students) ? body.students : [],
      rawExams: Array.isArray(body.exams) ? body.exams : [],
      rawAttempts: Array.isArray(body.attempts) ? body.attempts : [],
    };
  }, [isConfigured, profile, getIdToken]);

  const refresh = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const snap = await fetchRecordsSnapshot();
      if (!snap) return;
      setClasses(snap.classes);
      setStudents(snap.students);
      setRawExams(snap.rawExams);
      setRawAttempts(snap.rawAttempts);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load grand records."
      );
    } finally {
      setLoading(false);
    }
  }, [fetchRecordsSnapshot]);

  React.useEffect(() => {
    let active = true;
    fetchRecordsSnapshot()
      .then((snap) => {
        if (!active || !snap) return;
        setClasses(snap.classes);
        setStudents(snap.students);
        setRawExams(snap.rawExams);
        setRawAttempts(snap.rawAttempts);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error ? err.message : "Failed to load grand records."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchRecordsSnapshot]);

  const hydrated = React.useMemo(() => {
    const exams = rawExams.map(mapExamDocToPortalExam);
    const examMap = new Map<string, PortalExam>();
    for (const ex of exams) examMap.set(ex.id, ex);

    const studentMap = new Map<string, StudentRecord>();
    for (const stu of students) studentMap.set(stu.id, stu);

    const isAdmin = profile?.role === "admin";
    const uid = profile?.uid ?? null;

    const attempts: PortalAttempt[] = rawAttempts.map((att) => {
      const exam = examMap.get(att.examId);
      const stu = studentMap.get(att.studentId);
      const canReevaluateMcq =
        Boolean(exam) &&
        (isAdmin || (exam ? isExamOwnedByTeacher(exam, uid) : false));

      if (exam && canReevaluateMcq) {
        const portalAtt = hydratePortalAttempt(att, exam, [], localStore);
        return {
          ...portalAtt,
          studentCode: stu?.studentCode ?? portalAtt.studentCode,
          classId: stu?.classId ?? portalAtt.classId,
          className: stu?.className ?? portalAtt.className,
        };
      }

      // Cross-teacher sanitized exam: preserve authoritative server scores
      const savedFin = localStore.attemptFinalizations[att.id];
      const mcqMax = att.mcqMaxMarks ?? exam?.mcqCount ?? att.totalQuestions ?? 0;
      const writtenMax = att.writtenMaxMarks ?? 0;
      return {
        ...att,
        studentCode: stu?.studentCode ?? att.studentId.slice(0, 8).toUpperCase(),
        classId: stu?.classId,
        className: stu?.className ?? "Unassigned",
        answersByOptionId: att.answersByOptionId ?? {},
        writtenAnswers: att.writtenAnswers ?? {},
        writtenGrades: (att.writtenGrades ?? {}) as PortalAttempt["writtenGrades"],
        mcqScore: savedFin?.mcqScore ?? att.mcqScore ?? att.score ?? 0,
        mcqMaxMarks: savedFin?.mcqMaxMarks ?? mcqMax,
        mcqPercentage: savedFin?.mcqPercentage ?? att.mcqPercentage ?? 0,
        mcqCorrectCount: att.mcqCorrectCount ?? att.correctCount ?? 0,
        mcqIncorrectCount: att.mcqIncorrectCount ?? 0,
        unansweredMcqCount: att.unansweredMcqCount ?? 0,
        writtenMarksAwarded:
          savedFin?.writtenMarksAwarded ?? att.writtenMarksAwarded ?? 0,
        writtenMaxMarks: savedFin?.writtenMaxMarks ?? writtenMax,
        gradingStatus:
          savedFin?.gradingStatus ?? att.gradingStatus ?? "mcq_available",
        resultReleaseStatus:
          savedFin?.resultReleaseStatus ?? att.resultReleaseStatus ?? "pending",
        finalScore: savedFin?.finalScore ?? att.finalScore ?? null,
        finalPercentage: savedFin?.finalPercentage ?? att.finalPercentage ?? null,
        finalPassed: savedFin?.finalPassed ?? att.finalPassed ?? null,
        finalizedBy: savedFin?.finalizedBy ?? att.finalizedBy ?? null,
        finalizedByName:
          savedFin?.finalizedByName ?? att.finalizedByName ?? null,
        finalizedAt: savedFin?.finalizedAt ?? att.finalizedAt ?? null,
        securityEvents: (att.violationLog ?? []).map((entry, idx) => ({
          id: `${att.id}_log_${idx}`,
          examId: att.examId,
          attemptId: att.id,
          studentId: att.studentId,
          category: entry.type,
          label: entry.type.replace(/_/g, " "),
          timestamp: entry.timestamp,
          description: entry.reason,
          severity:
            entry.strikeNumber >= 3
              ? "critical"
              : entry.strikeNumber === 2
                ? "high"
                : "medium",
          snapshotUrl: null,
          reviewStatus:
            entry.strikeNumber >= 2 ? "confirmed" : "needs_review",
        })),
      };
    });

    return { exams, attempts };
  }, [rawExams, rawAttempts, students, localStore, profile?.role, profile?.uid]);

  return {
    classes,
    students,
    exams: hydrated.exams,
    attempts: hydrated.attempts,
    loading,
    error,
    refresh,
  };
}
