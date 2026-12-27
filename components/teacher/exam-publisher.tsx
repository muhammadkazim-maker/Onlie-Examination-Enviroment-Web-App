"use client";

import { resilientFetch } from "@/lib/utils/resilient-fetch";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Eye,
  FileText,
  FileUp,
  Loader2,
  Plus,
  Save,
  ShieldCheck,
  Shuffle,
  Trash2,
  Upload,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import {
  buildRetakePolicyValue,
  RetakePolicyControl,
  type RetakePolicyValue,
} from "@/components/teacher/retake-policy-control";
import { SharedContextEditor } from "@/components/teacher/shared-context-editor";
import { AnimatedSelect } from "@/components/ui/animated-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { normalizeExamRetakePolicy } from "@/lib/academic-analytics";
import {
  calculateExamTotals,
  formatDurationReadable,
  makeStableOptionId,
  normalizeQuestionToPortal,
  resolveExamReminderSettings,
  validateExamForPublish,
} from "@/lib/exam-grading";
import { partitionQuestionsTwoPhase } from "@/lib/mcq-randomizer";
import {
  extractMcqsFromPdfClientChunked,
  type PdfExtractionProgress,
} from "@/lib/pdf-client-chunker";
import { CalendarClock, UserCheck } from "lucide-react";
import {
  INSTITUTION_TIMEZONE_LABEL,
  formatPktDateTime,
  fromPktDatetimeInputValue,
  getExamAvailabilityBadge,
  toPktDatetimeInputValue,
  validateExamScheduleRange,
} from "@/lib/exam-availability";
import { savePortalExam } from "@/lib/teacher-portal-repo";
import { generateId } from "@/lib/utils";
import { sortSchoolClasses } from "@/lib/utils/class-order";
import { sanitizeDbString, sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";
import type { UserProfile } from "@/types/exam";
import type {
  ExamReminderSettings,
  ExamSecuritySettings,
  PortalExam,
  PortalQuestion,
  QuestionType,
  SchoolClass,
  SourcePdfMeta,
  StudentRecord,
} from "@/types/teacher-portal";
import { DEFAULT_SECURITY_SETTINGS } from "@/types/teacher-portal";

const STEPS = [
  { id: 1, title: "Upload Exam PDF", short: "PDF"},
  { id: 2, title: "Exam Details", short: "Details"},
  { id: 3, title: "Exam Security & Proctoring", short: "Security"},
  { id: 4, title: "Review & Publish", short: "Review"},
] as const;

const SECURITY_OPTIONS: Array<{
  key: keyof ExamSecuritySettings;
  label: string;
  description: string;
}> = [
  {
    key: "enableVoiceDetection",
    label: "Enable Voice Violation Detection",
    description:
    "Enable the supported voice-related monitoring and violation detection features during the examination.",
  },
  {
    key: "enableInFrameFace",
    label: "Enable In-Frame Face Detection",
    description:
    "Detect whether a face is visible in the examination frame, where supported.",
  },
  {
    key: "enableFaceTurn",
    label: "Enable Face-Turn Detection",
    description:
    "Detect configured face-turn or looking-away events using the supported monitoring service.",
  },
  {
    key: "enableMultiplePeople",
    label: "Enable Multiple People Detection",
    description:
    "Detect when more than one person appears in the examination frame, where supported.",
  },
  {
    key: "enableUnauthorizedAccess",
    label: "Enable Unauthorized Access Detection",
    description:
    "Monitor the supported signals for prohibited access, attempts to leave the exam environment, or other configured unauthorized actions.",
  },
];

const REMINDER_SUB_OPTIONS: Array<{
  key: Exclude<keyof ExamReminderSettings, "enableReminders">;
  label: string;
  description: string;
}> = [
  {
    key: "lightingReminder",
    label: "Lighting & Face Clarity Reminder",
    description:
      "Remind students to stay in clear light when visibility is uncertain due to dim light, backlight, or glare.",
  },
  {
    key: "headTurnReminder",
    label: "Moderate Head-Turn Reminder",
    description:
      "Remind students to look straight when turning moderately (extreme profile turns still trigger immediate 0.3s violations).",
  },
  {
    key: "frameCenterReminder",
    label: "Camera Centering / Frame-Edge Reminder",
    description:
      "Remind students to center their face when touching any frame border (>60% out of frame still triggers immediate 0.3s violations).",
  },
];

const SUGGESTED_SUBJECTS = [
 "Mathematics",
 "Physics",
 "Chemistry",
 "Biology",
 "Computer Science",
 "English Literature",
 "History",
 "Geography",
 "Economics",
];

const MAX_PDF_BYTES = 25 * 1024 * 1024;

function createEmptyMcq(): PortalQuestion {
  const id = generateId("q");
  return {
    id,
    type: "mcq",
    order: 1,
    text: "",
    marks: 1,
    options: ["", "", "", ""],
    optionObjects: [0, 1, 2, 3].map((i) => ({
      id: makeStableOptionId(id, i),
      text: "",
    })),
    correctOptionIndex: -1,
    correctOptionId: null,
    explanation: "",
    reviewStatus: "needs_review",
    reviewNotes: "Enter question, options, and select the verified answer key.",
  };
}

function createEmptyWritten(): PortalQuestion {
  const id = generateId("q");
  return {
    id,
    type: "written",
    order: 1,
    text: "",
    marks: 5,
    options: [],
    optionObjects: [],
    correctOptionIndex: -1,
    correctOptionId: null,
    markingRubric: "",
    expectedAnswer: "",
    reviewStatus: "verified",
  };
}

export function ExamPublisher({
  initialExam,
  adminDelegationMode = false,
  initialOwnerTeacherId,
  redirectBasePath = "/teacher/exams",
  onSaved,
}: {
  initialExam?: PortalExam | null;
  adminDelegationMode?: boolean;
  initialOwnerTeacherId?: string;
  redirectBasePath?: string;
  onSaved?: (examId: string) => void;
}) {
  const router = useRouter();
  const { profile, getIdToken } = useAuth();
  const isAdminEditingExisting = Boolean(adminDelegationMode && initialExam?.id);
  const originalOwnerTeacherId =
    initialExam?.ownerTeacherId?.trim() || initialExam?.createdBy?.trim() || "";
  const originalOwnerTeacherName =
    initialExam?.ownerTeacherName?.trim() ||
    initialExam?.createdByName?.trim() ||
    "Original Teacher";

  const [step, setStep] = React.useState<1 | 2 | 3 | 4>(1);
  const [title, setTitle] = React.useState(initialExam?.title ?? "");
  const [subject, setSubject] = React.useState(initialExam?.subject ?? "");
  const [syllabus, setSyllabus] = React.useState(initialExam?.syllabus ?? "");
  const [durationHours, setDurationHours] = React.useState(
    Math.floor((initialExam?.durationMinutes ?? 60) / 60)
  );
  const [durationMins, setDurationMins] = React.useState(
    (initialExam?.durationMinutes ?? 60) % 60
  );
  const [passingScorePercent, setPassingScorePercent] = React.useState(
    initialExam?.passingScorePercent ?? 50
  );
  const [scheduledAtInput, setScheduledAtInput] = React.useState(() =>
    toPktDatetimeInputValue(initialExam?.scheduledAt)
  );
  const [scheduledEndAtInput, setScheduledEndAtInput] = React.useState(() =>
    toPktDatetimeInputValue(initialExam?.scheduledEndAt)
  );
  const [ownerTeacherId, setOwnerTeacherId] = React.useState(
    initialExam?.ownerTeacherId ||
      initialExam?.createdBy ||
      initialOwnerTeacherId ||
      (adminDelegationMode ? "" : profile?.uid ?? "")
  );
  const [approvedTeachers, setApprovedTeachers] = React.useState<UserProfile[]>([]);

  const [shuffleQuestions, setShuffleQuestions] = React.useState(
    initialExam?.shuffleQuestions ?? false
  );
  const [shuffleOptions, setShuffleOptions] = React.useState(
    initialExam?.shuffleOptions ?? false
  );
  const [retakePolicy, setRetakePolicy] = React.useState<RetakePolicyValue>(() =>
    buildRetakePolicyValue({
      completionRetakesAllowed: initialExam?.completionRetakesAllowed,
      terminationRetakesAllowed: initialExam?.terminationRetakesAllowed,
      resumeFromTerminatedQuestion: initialExam?.resumeFromTerminatedQuestion,
      allowRetake: initialExam?.allowRetake,
      allowRetakes: initialExam?.allowRetakes,
      maxAttempts: initialExam?.maxAttempts,
    })
  );
  const [securitySettings, setSecuritySettings] =
    React.useState<ExamSecuritySettings>(
      initialExam?.securitySettings ?? { ...DEFAULT_SECURITY_SETTINGS }
    );
  const [reminderSettings, setReminderSettings] =
    React.useState<ExamReminderSettings>(() =>
      resolveExamReminderSettings(initialExam)
    );
  const [questions, setQuestions] = React.useState<PortalQuestion[]>(
    initialExam?.questions ?? []
  );
  const [assignedClassIds, setAssignedClassIds] = React.useState<string[]>(
    () =>
      Array.isArray(initialExam?.targetClassIds) && initialExam.targetClassIds.length > 0
        ? initialExam.targetClassIds
        : (initialExam?.assignedClassIds ?? [])
  );
  const [excludedStudentIds, setExcludedStudentIds] = React.useState<string[]>([]);
  const [sourcePdfMeta, setSourcePdfMeta] = React.useState<SourcePdfMeta | null>(
    initialExam?.sourcePdfMeta ?? null
  );

  // Class/student rosters from live backend
  const [classes, setClasses] = React.useState<Array<SchoolClass & { isAssigned?: boolean }>>([]);
  const [classesLoading, setClassesLoading] = React.useState(true);
  const [classesError, setClassesError] = React.useState<string | null>(null);
  const [rosterReloadTick, setRosterReloadTick] = React.useState(0);
  const [students, setStudents] = React.useState<StudentRecord[]>([]);

  // PDF extraction state
  const [isDragging, setIsDragging] = React.useState(false);
  const [extracting, setExtracting] = React.useState(false);
  const [pdfProgress, setPdfProgress] = React.useState<PdfExtractionProgress | null>(null);
  const [pdfError, setPdfError] = React.useState<string | null>(null);
  const [pdfNotice, setPdfNotice] = React.useState<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  // Preview & submit state
  const [previewMode, setPreviewMode] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [toastMsg, setToastMsg] = React.useState<string | null>(null);
  const submitLockRef = React.useRef(false);
  const [keyboardOpen, setKeyboardOpen] = React.useState(false);
  const [previewNowMs, setPreviewNowMs] = React.useState<number | null>(null);

  React.useEffect(() => {
    const t = window.setTimeout(() => setPreviewNowMs(Date.now()), 0);
    const id = window.setInterval(() => setPreviewNowMs(Date.now()), 30_000);
    return () => {
      window.clearTimeout(t);
      window.clearInterval(id);
    };
  }, []);

  React.useEffect(() => {
    let active = true;
    async function loadRosters() {
      setClassesLoading(true);
      setClassesError(null);
      try {
        const token = await getIdToken();
        const headers: HeadersInit = token
          ? { Authorization: `Bearer ${token}` }
          : {};

        const classEndpoint = token ? "/api/teacher/classes" : "/api/classes";
        const [clsRes, grRes, tRes] = await Promise.all([
          resilientFetch(classEndpoint, { headers, cache: "no-store" }),
          token
            ? resilientFetch("/api/teacher/grand-records", { headers, cache: "no-store" })
            : Promise.resolve(null),
          adminDelegationMode && token
            ? resilientFetch("/api/admin/users?role=teacher&status=approved", {
                headers,
                cache: "no-store",
              })
            : Promise.resolve(null),
        ]);

        if (!active) return;

        if (clsRes.ok) {
          const clsJson = (await clsRes.json()) as {
            classes?: Array<SchoolClass & { isAssigned?: boolean }>;
          };
          const allCls = (clsJson.classes ?? []).filter(
            (c) => c.isActive !== false
          );
          // Never lock out teachers with an empty list: display ALL active HES classes
          // (already sorted with assigned classes first in HES grade order by the server).
          setClasses(allCls);
        } else {
          // Graceful fallback to /api/classes if teacher endpoint returned an error
          const fallbackRes = await resilientFetch("/api/classes", { headers, cache: "no-store" }).catch(() => null);
          if (!active) return;
          if (fallbackRes && fallbackRes.ok) {
            const fbJson = (await fallbackRes.json()) as {
              classes?: Array<SchoolClass & { isAssigned?: boolean }>;
            };
            setClasses((fbJson.classes ?? []).filter((c) => c.isActive !== false));
          } else {
            setClassesError("Unable to load active classes right now. Please retry.");
          }
        }

        if (grRes && grRes.ok) {
          const grJson = (await grRes.json()) as { students?: StudentRecord[] };
          setStudents(grJson.students ?? []);
        }

        if (tRes && tRes.ok) {
          const tJson = (await tRes.json()) as { users?: UserProfile[] };
          setApprovedTeachers(tJson.users ?? []);
        }
      } catch {
        if (active) {
          setClassesError("Unable to load active classes right now. Please retry.");
        }
      } finally {
        if (active) {
          setClassesLoading(false);
        }
      }
    }
    void loadRosters();
    return () => {
      active = false;
    };
  }, [adminDelegationMode, getIdToken, profile, rosterReloadTick]);

  React.useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;
    const vv = window.visualViewport;
    const check = () => {
      setKeyboardOpen(window.innerHeight - vv.height > 150);
    };
    vv.addEventListener("resize", check);
    return () => vv.removeEventListener("resize", check);
  }, []);

  const totals = React.useMemo(() => calculateExamTotals(questions), [questions]);
  const totalDurationMinutes = Math.max(0, durationHours * 60 + durationMins);

  const validation = React.useMemo(
    () =>
      validateExamForPublish({
        title,
        subject,
        durationMinutes: totalDurationMinutes,
        passingScorePercent,
        questions,
      }),
    [title, subject, totalDurationMinutes, passingScorePercent, questions]
  );

  const eligibleStudents = React.useMemo(() => {
    const selectedSet = new Set(assignedClassIds);
    return students.filter((s) => selectedSet.has(s.classId));
  }, [students, assignedClassIds]);

  const finalAssignedStudentIds = React.useMemo(() => {
    const excluded = new Set(excludedStudentIds);
    return eligibleStudents.filter((s) => !excluded.has(s.id)).map((s) => s.id);
  }, [eligibleStudents, excludedStudentIds]);

  const handleProcessPdf = async (file: File) => {
    setPdfError(null);
    setPdfNotice(null);

    if (
      file.type !== "application/pdf" &&
      !file.name.toLowerCase().endsWith(".pdf")
    ) {
      setPdfError("Only valid PDF documents (.pdf) are supported.");
      return;
    }
    if (file.size === 0) {
      setPdfError("The selected PDF file is empty.");
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      setPdfError("PDF file exceeds the 25 MB upload limit.");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setExtracting(true);
    setPdfProgress({
      percent: 2,
      stageLabel: "Validating and reading PDF...",
      extractedCount: 0,
      completedChunks: 0,
      totalChunks: 0,
      pagesRead: 0,
      totalPages: 0,
    });

    try {
      const result = await extractMcqsFromPdfClientChunked({
        file,
        signal: controller.signal,
        onProgress: (p) => setPdfProgress(p),
      });

      const normalized = sanitizeForPostgres(
        result.questions.map((q, idx) => normalizeQuestionToPortal(q, idx))
      );

      setQuestions((prev) => [
        ...prev,
        ...normalized.map((q, i) => ({ ...q, order: prev.length + i + 1 })),
      ]);

      if (!title.trim() && result.examTitle) {
        setTitle(sanitizeDbString(result.examTitle));
      }

      setSourcePdfMeta({
        fileName: sanitizeDbString(file.name),
        sizeBytes: file.size,
        pageCount: result.totalPages,
        extractedAt: new Date().toISOString(),
        model: result.model,
        ocrFallbackUsed: result.scannedPagesCount > 0,
        needsReviewCount: result.needsReviewCount,
        autoSolvedCount: result.autoSolvedCount,
        pdfKeyCount: result.pdfKeyCount,
        mcqCount: result.mcqCount,
        writtenCount: result.writtenCount,
      });

      if (normalized.length === 0) {
        setPdfNotice(
        "No structured questions could be detected in this PDF. You can add MCQ or Written Response questions manually below.");
      } else {
        const solvedSummary =
          result.mcqCount > 0
            ? `${result.mcqCount} MCQ (${result.autoSolvedCount} auto-solved${result.pdfKeyCount > 0 ? `, ${result.pdfKeyCount} from PDF key` : ""})`
            : "0 MCQ";
        setPdfNotice(
          `Extracted ${normalized.length} question(s): ${solvedSummary} · ${result.writtenCount} Written Answer${result.needsReviewCount > 0 ? ` · ${result.needsReviewCount} flagged for review` : ""}.` +
            (result.scannedPagesCount > 0
              ? ` (${result.scannedPagesCount} scanned page(s) processed via OCR vision path.)`
              : "")
        );
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setPdfNotice("PDF processing was cancelled. Your existing questions and form data were kept.");
      } else {
        const msg =
          err instanceof Error
            ? err.message
            : "Could not process this PDF file.";
        setPdfError(
          `${msg} Your existing form fields were preserved — you can retry or add questions manually below.`
        );
      }
    } finally {
      setExtracting(false);
    }
  };

  const updateQuestion = (
    id: string,
    updater: (q: PortalQuestion) => PortalQuestion
  ) => {
    setQuestions((prev) => prev.map((q) => (q.id === id ? updater(q) : q)));
  };

  const contextGroupCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const q of questions) {
      if (q.contextGroupId && q.sharedContext?.trim()) {
        counts.set(q.contextGroupId, (counts.get(q.contextGroupId) ?? 0) + 1);
      }
    }
    return counts;
  }, [questions]);

  const handleSharedContextChange = (
    questionId: string,
    next: { sharedContext?: string; contextTitle?: string; contextGroupId?: string },
    syncGroup: boolean
  ) => {
    setQuestions((prev) => {
      const target = prev.find((item) => item.id === questionId);
      const targetGroupId = target?.contextGroupId;
      return prev.map((item) => {
        if (
          item.id === questionId ||
          (syncGroup && targetGroupId && item.contextGroupId === targetGroupId)
        ) {
          return {
            ...item,
            sharedContext: next.sharedContext,
            contextTitle: next.contextTitle,
            contextGroupId: next.contextGroupId,
          };
        }
        return item;
      });
    });
  };

  const handleApplySharedContextToNext = (
    startIndex: number,
    count: number,
    payload: { sharedContext: string; contextTitle: string; contextGroupId: string }
  ) => {
    setQuestions((prev) =>
      prev.map((item, idx) => {
        if (idx >= startIndex && idx <= startIndex + count) {
          return {
            ...item,
            sharedContext: payload.sharedContext,
            contextTitle: payload.contextTitle,
            contextGroupId: payload.contextGroupId,
          };
        }
        return item;
      })
    );
  };

  const handleClearSharedContext = (questionId: string, syncGroup: boolean) => {
    setQuestions((prev) => {
      const target = prev.find((item) => item.id === questionId);
      const targetGroupId = target?.contextGroupId;
      return prev.map((item) => {
        if (
          item.id === questionId ||
          (syncGroup && targetGroupId && item.contextGroupId === targetGroupId)
        ) {
          return {
            ...item,
            sharedContext: undefined,
            contextTitle: undefined,
            contextGroupId: undefined,
          };
        }
        return item;
      });
    });
  };

  const handleToggleType = (q: PortalQuestion, nextType: QuestionType) => {
    if (q.type === nextType) return;
    updateQuestion(q.id, (cur) => {
      if (nextType === "written") {
        return {
          ...cur,
          type: "written",
          options: [],
          optionObjects: [],
          correctOptionId: null,
          correctOptionIndex: -1,
          answerSource: undefined,
          needsReview: false,
          reviewStatus: cur.text.trim() ? "verified" : "needs_review",
          reviewNotes: undefined,
        };
      }
      const opts = [0, 1, 2, 3].map((i) => ({
        id: makeStableOptionId(cur.id, i),
        text: "",
      }));
      return {
        ...cur,
        type: "mcq",
        options: opts.map((o) => o.text),
        optionObjects: opts,
        correctOptionId: null,
        correctOptionIndex: -1,
        answerSource: "manual",
        needsReview: false,
        reviewStatus: "needs_review",
        reviewNotes: "Fill in options and select the correct answer.",
      };
    });
  };

  const handleMoveQuestion = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= questions.length) return;
    setQuestions((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item);
      return copy.map((q, i) => ({ ...q, order: i + 1 }));
    });
  };

  const scheduleRangeValidation = React.useMemo(
    () =>
      validateExamScheduleRange({
        scheduledAt: fromPktDatetimeInputValue(scheduledAtInput),
        scheduledEndAt: fromPktDatetimeInputValue(scheduledEndAtInput),
      }),
    [scheduledAtInput, scheduledEndAtInput]
  );

  const schedulePreviewBadge = React.useMemo(() => {
    if (previewNowMs === null) {
      return { windowState: "available" as const, label: "Available", variant: "success" as const };
    }
    const startIso = scheduleRangeValidation.scheduledAtIso;
    const endIso = scheduleRangeValidation.scheduledEndAtIso;
    const projectedStatus =
      startIso && Date.parse(startIso) > previewNowMs ? "scheduled" : "published";
    return getExamAvailabilityBadge(
      {
        status: projectedStatus,
        scheduledAt: startIso,
        scheduledEndAt: endIso,
      },
      previewNowMs
    );
  }, [
    previewNowMs,
    scheduleRangeValidation.scheduledAtIso,
    scheduleRangeValidation.scheduledEndAtIso,
  ]);

  const selectedOwnerTeacher = React.useMemo(
    () => approvedTeachers.find((t) => t.uid === ownerTeacherId) ?? null,
    [approvedTeachers, ownerTeacherId]
  );

  const handleSave = async (targetStatus: "draft"| "published") => {
    if (submitLockRef.current) return;
    setSubmitError(null);
    setToastMsg(null);

    if (adminDelegationMode && !isAdminEditingExisting && !ownerTeacherId.trim()) {
      setSubmitError(
      "Select the responsible approved teacher in Step 2 (Exam Details) before saving.");
      return;
    }

    if (!scheduleRangeValidation.valid) {
      setSubmitError(
        scheduleRangeValidation.error ||
        "Expiry date & time must be after the scheduled start date & time.");
      return;
    }

    if (targetStatus === "published" && assignedClassIds.length === 0) {
      setSubmitError("Please select at least one class before publishing");
      return;
    }

    if (targetStatus === "published" && !validation.valid) {
      setSubmitError(
        `Cannot publish yet: ${validation.blockingErrors[0]} (${validation.blockingErrors.length} blocking issue${validation.blockingErrors.length === 1 ? "" : "s"}).`
      );
      return;
    }

    if (targetStatus === "draft" && !title.trim()) {
      setSubmitError("Enter at least an Exam Title before saving a draft.");
      return;
    }

    const scheduledAtIso = scheduleRangeValidation.scheduledAtIso;
    const scheduledEndAtIso = scheduleRangeValidation.scheduledEndAtIso;
    const resolvedStatus: PortalExam["status"] =
      targetStatus === "published" &&
      scheduledAtIso &&
      Date.parse(scheduledAtIso) > Date.now()
        ? "scheduled" : targetStatus;

    submitLockRef.current = true;
    setSaving(true);
    try {
      const resolvedOwnerId = adminDelegationMode
        ? ownerTeacherId
        : initialExam?.ownerTeacherId || profile?.uid || "";
      const resolvedOwnerName = adminDelegationMode
        ? selectedOwnerTeacher?.name ||
          initialExam?.ownerTeacherName ||
        "Faculty Member": initialExam?.ownerTeacherName || profile?.name || "Faculty Member";

      const payload: Omit<PortalExam, "createdAt"| "updatedAt"> = {
        id: initialExam?.id || generateId("exam"),
        title: title.trim(),
        subject: subject.trim() || "General",
        syllabus: syllabus.trim(),
        description: syllabus.trim() || `${subject.trim() || "General"} examination`,
        assignedClassIds,
        targetClassIds: assignedClassIds,
        assignedStudentIds: finalAssignedStudentIds,
        durationMinutes: Math.max(1, totalDurationMinutes || 30),
        passingScorePercent: Math.min(100, Math.max(0, Number(passingScorePercent) || 0)),
        maxStrikes: 3,
        gracePeriodSec: 12,
        status: resolvedStatus,
        shuffleQuestions,
        shuffleOptions,
        allowRetake: retakePolicy.allowRetakes,
        allowRetakes: retakePolicy.allowRetakes,
        maxAttempts: retakePolicy.maxAttempts,
        completionRetakesAllowed: retakePolicy.completionRetakesAllowed,
        terminationRetakesAllowed: retakePolicy.terminationRetakesAllowed,
        resumeFromTerminatedQuestion: retakePolicy.resumeFromTerminatedQuestion,
        answerReviewPolicy: "scores_only",
        securitySettings,
        reminderSettings,
        resultReleasePolicy: "mcq_immediate_final_manual",
        totalMarks: totals.totalMarks,
        mcqCount: totals.mcqCount,
        writtenCount: totals.writtenCount,
        needsReviewCount: totals.needsReviewCount,
        publishedAt: targetStatus === "published" ? new Date().toISOString() : null,
        scheduledAt: scheduledAtIso,
        scheduledEndAt: scheduledEndAtIso,
        ownerTeacherId: resolvedOwnerId,
        ownerTeacherName: resolvedOwnerName,
        createdByAdminId: adminDelegationMode
          ? profile?.uid ?? null
          : initialExam?.createdByAdminId ?? null,
        publishedByAdminId:
          adminDelegationMode && targetStatus === "published" ? profile?.uid ?? null
            : initialExam?.publishedByAdminId ?? null,
        publishedOnBehalfOfTeacher:
          adminDelegationMode || Boolean(initialExam?.publishedOnBehalfOfTeacher),
        sourcePdfMeta,
        createdBy: resolvedOwnerId,
        createdByName: resolvedOwnerName,
        questions: questions.map((q, idx) => ({ ...q, order: idx + 1 })),
      };

      const safePayload = sanitizeForPostgres(payload);

      if (adminDelegationMode) {
        const token = await getIdToken();
        if (!token) throw new Error("Administrator session expired. Please sign in again.");
        const res = await fetch("/api/admin/exams", {
          method: isAdminEditingExisting ? "PATCH" : "POST",
          headers: {
          "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ exam: safePayload }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          id?: string;
          ownerTeacherName?: string;
          reassigned?: boolean;
          error?: string;
        };
        if (!res.ok || !body.id) {
          throw new Error(body.error || "Failed to save examination.");
        }
        const finalOwnerLabel = body.ownerTeacherName || resolvedOwnerName;
        setToastMsg(
          isAdminEditingExisting
            ? body.reassigned
              ? `Exam updated and reassigned to ${finalOwnerLabel}.`
              : `Exam updated cleanly (original teacher ${finalOwnerLabel} preserved).`
            : targetStatus === "published"
              ? `Exam published on behalf of ${finalOwnerLabel}.`
              : `Draft saved for ${finalOwnerLabel}.`
        );
        if (onSaved) {
          onSaved(body.id);
        } else {
          router.push(`${redirectBasePath}/${body.id}`);
        }
        return;
      }

      const saved = await savePortalExam(safePayload, !initialExam);

      setToastMsg(
        targetStatus === "published" ? resolvedStatus === "scheduled" ? "Exam scheduled successfully." : "Exam published successfully." : "Draft saved.");

      router.push(`${redirectBasePath}/${saved.id}`);
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? `${err.message} Your form state has been kept safely.`
          : "Failed to save exam. Your form state has been kept safely.");
    } finally {
      submitLockRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {adminDelegationMode && (
        <div
          role="region" aria-label="Delegated teacher publishing context" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary/10 px-4 py-3 text-sm">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-white">
              <UserCheck className="h-4.5 w-4.5"/>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-primary">
                {isAdminEditingExisting
                  ? ownerTeacherId && ownerTeacherId !== originalOwnerTeacherId && selectedOwnerTeacher
                    ? `Reassigning teacher to: ${selectedOwnerTeacher.name}`
                    : `Editing exam · Original teacher preserved: ${selectedOwnerTeacher?.name || originalOwnerTeacherName}`
                  : selectedOwnerTeacher
                    ? `Publishing on behalf of: ${selectedOwnerTeacher.name}`
                    : "Delegated Admin Publishing"}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                {isAdminEditingExisting
                  ? ownerTeacherId && ownerTeacherId !== originalOwnerTeacherId && selectedOwnerTeacher
                    ? `Will transfer ownership from ${originalOwnerTeacherName} to ${selectedOwnerTeacher.name} when saved.`
                    : "Teacher keeps full visibility of this exam. Optional reassignment is available in Step 2."
                  : selectedOwnerTeacher
                    ? `${selectedOwnerTeacher.email} · Appears in this teacher's Published Exams & shows their name to students.`
                    : "Select the responsible teacher below or in Step 2 (Exam Details)."}
              </p>
            </div>
          </div>
          {step !== 2 && (
            <Button
              type="button" size="sm" variant="outline" onClick={() => {
                setPreviewMode(false);
                setStep(2);
              }}
              className="shrink-0">
              {isAdminEditingExisting
                ? "Reassign Teacher"
                : selectedOwnerTeacher
                  ? "Change Teacher"
                  : "Select Teacher"}
            </Button>
          )}
        </div>
      )}

      {/* 4-Step Progress Stepper */}
      <nav
        aria-label="Exam publishing steps" className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 sm:gap-2 rounded-2xl border border-slate-200/80 bg-white p-1.5 sm:p-2 dark:border-slate-800 dark:bg-slate-900">
        {STEPS.map((s) => {
          const active = step === s.id;
          const completed = step > s.id;
          return (
            <button
              key={s.id}
              type="button" aria-current={active ? "step" : undefined}
              onClick={() => {
                setPreviewMode(false);
                setStep(s.id);
              }}
              className={`min-h-[44px] flex items-center gap-2 rounded-xl px-2.5 sm:px-3 py-2 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                active
                  ? "bg-primary text-white" : completed
                    ? "bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300" : "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"}`}
            >
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-xs font-bold tabular-nums ${
                  active
                    ? "bg-white/20 text-white" : completed
                      ? "bg-emerald-600/15 text-emerald-700 dark:text-emerald-300" : "bg-slate-200/80 text-slate-700 dark:bg-slate-800 dark:text-slate-300"}`}
              >
                {completed ? "✓" : s.id}
              </span>
              <span className="text-xs font-semibold leading-tight">
                <span className="hidden md:inline">{s.title}</span>
                <span className="md:hidden">{s.short}</span>
              </span>
            </button>
          );
        })}
      </nav>

      {/* Live Summary Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-200/80 bg-white px-3.5 sm:px-4 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 tabular-nums">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span>
            <strong className="text-slate-900 dark:text-white">{totals.totalQuestions}</strong> Qs
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <strong className="text-primary">{totals.mcqCount}</strong> MCQ
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <strong className="text-sky-600 dark:text-sky-400">{totals.writtenCount}</strong> Written
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <strong className="text-slate-900 dark:text-white">{totals.totalMarks}</strong> Marks
          </span>
          {totals.needsReviewCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-amber-700 dark:text-amber-400">
                {totals.needsReviewCount} Needs Review
              </span>
            </>
          )}
        </div>
        <button
          type="button" onClick={() => setPreviewMode((p) => !p)}
          className="inline-flex min-h-[44px] sm:min-h-[38px] items-center gap-1.5 rounded-lg px-2.5 font-semibold text-primary hover:bg-primary/10 cursor-pointer touch-manipulation">
          <Eye className="h-3.5 w-3.5"/>
          {previewMode ? "Back to Editor" : "Preview"}
        </button>
      </div>

      {toastMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0"/>
          {toastMsg}
        </div>
      )}

      {submitError && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5"/>
          <span>{submitError}</span>
        </div>
      )}

      {/* Student-Facing Preview Overlay Panel */}
      {previewMode ? (
        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 space-y-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
            <div>
              <p className="text-xs font-semibold text-primary">
                Student-Facing Preview
              </p>
              <h2 className="portal-display text-xl font-bold text-slate-900 dark:text-white">
                {title || "Untitled Examination"}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {subject || "General"} · {formatDurationReadable(totalDurationMinutes)} · Pass: {passingScorePercent}% · {totals.totalMarks} marks
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => setPreviewMode(false)}>
              Back to Edit
            </Button>
          </div>

          {questions.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500">
              No questions added yet.
            </p>
          ) : (() => {
            const previewPhases = partitionQuestionsTwoPhase(questions);
            const renderPreviewCard = (q: PortalQuestion, displayNumber: number) => (
              <div
                key={q.id}
                className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-4 space-y-3 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-500 tabular-nums">
                      Question {displayNumber}
                    </span>
                    <Badge variant={q.type === "written" ? "warning" : "default"}>
                      {q.type === "written" ? "Written Response" : "MCQ"}
                    </Badge>
                  </div>
                  <span className="text-xs font-medium text-slate-500 tabular-nums">
                    {q.marks} mark{q.marks === 1 ? "" : "s"}
                  </span>
                </div>
                <p className="text-sm font-medium text-slate-900 dark:text-white whitespace-pre-wrap">
                  {q.text || "(Empty question text)"}
                </p>
                {q.type === "mcq" ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {q.optionObjects.map((opt, optIdx) => (
                      <div
                        key={opt.id}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                        <span className="font-bold mr-1.5">
                          {String.fromCharCode(65 + optIdx)}.
                        </span>
                        {opt.text || "(Empty option)"}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-slate-300 bg-white px-3 py-4 text-xs text-slate-400 dark:border-slate-700 dark:bg-slate-900">
                    Student types their written answer here...
                  </div>
                )}
              </div>
            );

            return (
              <div className="space-y-6">
                {previewPhases.hasMcqs && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2 border-b border-primary/25 pb-2">
                      <span className="inline-flex items-center rounded-lg border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                        {previewPhases.isMixed
                          ? "Phase 1 of 2 • Multiple Choice Questions (MCQs)" : "Phase 1 • Multiple Choice Questions (MCQs)"}
                      </span>
                      <span className="text-xs text-slate-500 tabular-nums">
                        {previewPhases.mcqs.length} question{previewPhases.mcqs.length === 1 ? "" : "s"}
                      </span>
                    </div>
                    <div className="space-y-4">
                      {previewPhases.mcqs.map((q, idx) => renderPreviewCard(q, idx + 1))}
                    </div>
                  </div>
                )}

                {previewPhases.hasWritten && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2 border-b border-amber-100 pb-2 dark:border-amber-900/50">
                      <span className="inline-flex items-center rounded-lg border border-amber-200/80 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/50 dark:text-amber-200">
                        {previewPhases.isMixed
                          ? "Phase 2 of 2 • Written Response Questions" : "Phase 2 • Written Response Questions"}
                      </span>
                      <span className="text-xs text-slate-500 tabular-nums">
                        {previewPhases.written.length} question{previewPhases.written.length === 1 ? "" : "s"}
                      </span>
                    </div>
                    <div className="space-y-4">
                      {previewPhases.written.map((q, idx) =>
                        renderPreviewCard(q, previewPhases.mcqs.length + idx + 1)
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      ) : (
        <>
          {/* SECTION 1 — UPLOAD EXAM PDF & QUESTION EDITOR */}
          {step === 1 && (
            <div className="space-y-6">
              <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-start gap-3 mb-4">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <FileUp className="h-5 w-5"/>
                  </div>
                  <div>
                    <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
                      Upload Exam PDF
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Supports digital and scanned PDFs up to 25 MB. Strictly separates MCQs from Written questions and automatically detects or solves every MCQ answer.
                    </p>
                  </div>
                </div>

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) void handleProcessPdf(file);
                  }}
                  className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-8 sm:px-6 sm:py-10 text-center transition-colors ${
                    isDragging
                      ? "border-primary bg-primary/10 " : "border-slate-300 bg-slate-50/60 hover:border-primary/45 dark:border-slate-700 dark:bg-slate-950/50"}`}
                >
                  <Upload className="h-8 w-8 text-primary mb-3"/>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Drag & drop your examination PDF here
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Accepted: .pdf · Max size: 25 MB · Uses chunked processing for large question banks
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleProcessPdf(file);
                      e.target.value = "";
                    }}
                  />
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <Button
                      type="button" disabled={extracting}
                      onClick={() => fileInputRef.current?.click()}
                      className="bg-primary hover:bg-primary-hover text-white">
                      {extracting ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin"/>
                          Processing PDF...
                        </>
                      ) : (
                        <>
                          <FileText className="h-4 w-4"/>
                          Browse Files
                        </>
                      )}
                    </Button>
                    {extracting && (
                      <Button
                        type="button" variant="outline" onClick={() => abortRef.current?.abort()}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                </div>

                {pdfProgress && extracting && (
                  <div className="mt-4 space-y-2 rounded-xl border border-primary/25 bg-primary/10 p-3.5 sm:p-4">
                    <div className="flex items-center justify-between gap-2 text-xs font-medium text-primary tabular-nums">
                      <span className="min-w-0 break-words">{pdfProgress.stageLabel}</span>
                      <span className="shrink-0">{pdfProgress.percent}%</span>
                    </div>
                    <Progress value={pdfProgress.percent} />
                  </div>
                )}

                {pdfNotice && (
                  <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-3 text-xs leading-relaxed break-words text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
                    {pdfNotice}
                  </div>
                )}

                {pdfError && (
                  <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs leading-relaxed break-words text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
                    {pdfError}
                  </div>
                )}
              </section>

              {/* Editable Question List */}
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="portal-display text-base font-bold text-slate-900 dark:text-white">
                      Question Review & Editor
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Verify every extracted answer key, adjust marks, switch question types, or add questions manually.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2 w-full sm:w-auto sm:flex sm:flex-wrap sm:items-center">
                    <Button
                      type="button" variant="outline" className="min-h-[44px] sm:h-9 sm:min-h-0 sm:px-3 sm:text-xs" onClick={() =>
                        setQuestions((prev) => [
                          ...prev,
                          { ...createEmptyMcq(), order: prev.length + 1 },
                        ])
                      }
                    >
                      <Plus className="h-3.5 w-3.5"/>
                      Add MCQ
                    </Button>
                    <Button
                      type="button" variant="outline" className="min-h-[44px] sm:h-9 sm:min-h-0 sm:px-3 sm:text-xs" onClick={() =>
                        setQuestions((prev) => [
                          ...prev,
                          { ...createEmptyWritten(), order: prev.length + 1 },
                        ])
                      }
                    >
                      <Plus className="h-3.5 w-3.5"/>
                      Add Written
                    </Button>
                  </div>
                </div>

                {/* Responsive Extraction Summary Pills */}
                {questions.length > 0 && (
                  <div className="flex flex-wrap gap-2 tabular-nums">
                    <div className="inline-flex min-w-0 items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
                      <span className="text-slate-500 dark:text-slate-400">Total Extracted:</span>
                      <span className="text-slate-900 dark:text-white">{totals.totalQuestions}</span>
                    </div>
                    <div className="inline-flex min-w-0 items-center gap-1.5 rounded-xl border border-primary/25 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary">
                      <span>MCQs (Auto-Solved):</span>
                      <span>
                        {
                          questions.filter(
                            (q) =>
                              q.type === "mcq" &&
                              Boolean(q.correctOptionId) &&
                              (q.answerSource === "ai_solved" || q.answerSource === "pdf_key")
                          ).length
                        }
                        /{totals.mcqCount}
                      </span>
                    </div>
                    <div className="inline-flex min-w-0 items-center gap-1.5 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3 py-1.5 text-xs font-semibold text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                      <span>Written Questions (Manual Grading):</span>
                      <span>{totals.writtenCount}</span>
                    </div>
                  </div>
                )}

                {questions.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-900">
                    Upload a PDF above or click <strong>Add MCQ</strong> / <strong>Add Written Response</strong> to build your exam.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {questions.map((q, idx) => {
                      const qErrors = validation.questionErrors[q.id] ?? [];
                      return (
                        <div
                          key={q.id}
                          className={`rounded-2xl border bg-white p-4 sm:p-5 space-y-4 dark:bg-slate-900 ${
                            q.reviewStatus === "needs_review" || qErrors.length > 0
                              ? "border-amber-300 dark:border-amber-800" : "border-slate-200/80 dark:border-slate-800"}`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-bold text-slate-500 tabular-nums">
                                Q{idx + 1}
                              </span>
                              <div className="flex items-center rounded-xl bg-slate-100 p-0.5 dark:bg-slate-800">
                                <button
                                  type="button" onClick={() => handleToggleType(q, "mcq")}
                                  className={`min-h-[44px] sm:min-h-[30px] rounded-lg px-3.5 sm:px-3 py-1.5 sm:py-1 text-xs sm:text-xs font-semibold cursor-pointer touch-manipulation ${
                                    q.type === "mcq" ? "bg-white text-primary shadow-xs dark:bg-slate-900 " : "text-slate-600 dark:text-slate-400"}`}
                                >
                                  MCQ
                                </button>
                                <button
                                  type="button" onClick={() => handleToggleType(q, "written")}
                                  className={`min-h-[44px] sm:min-h-[30px] rounded-lg px-3.5 sm:px-3 py-1.5 sm:py-1 text-xs sm:text-xs font-semibold cursor-pointer touch-manipulation ${
                                    q.type === "written" ? "bg-white text-sky-700 shadow-xs dark:bg-slate-900 dark:text-sky-300" : "text-slate-600 dark:text-slate-400"}`}
                                >
                                  Written
                                </button>
                              </div>
                              {q.type === "mcq" ? (
                                <>
                                  <Badge variant="default">MCQ</Badge>
                                  {q.correctOptionId && q.answerSource === "ai_solved" && (
                                    <Badge variant="success">Auto-Solved</Badge>
                                  )}
                                  {q.correctOptionId && q.answerSource === "pdf_key" && (
                                    <Badge variant="success">Answer Key</Badge>
                                  )}
                                </>
                              ) : (
                                <Badge variant="warning">Written Answer</Badge>
                              )}
                              {q.reviewStatus === "needs_review" && (
                                <Badge variant="warning">Needs Review</Badge>
                              )}
                            </div>

                            <div className="flex items-center gap-1">
                              <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 mr-1">
                                <span>Marks</span>
                                <input
                                  type="number" inputMode="decimal" min="0.5" step="0.5" value={q.marks}
                                  onChange={(e) => {
                                    const val = Math.max(0.5, Number(e.target.value) || 0.5);
                                    updateQuestion(q.id, (cur) => ({ ...cur, marks: val }));
                                  }}
                                  className="h-10 sm:h-8 w-16 rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-semibold tabular-nums dark:border-slate-700 dark:bg-slate-950"/>
                              </label>
                              <button
                                type="button" onClick={() => handleMoveQuestion(idx, -1)}
                                disabled={idx === 0}
                                aria-label="Move question up" className="flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800 cursor-pointer">
                                <ArrowUp className="h-4 w-4 sm:h-3.5 sm:w-3.5"/>
                              </button>
                              <button
                                type="button" onClick={() => handleMoveQuestion(idx, 1)}
                                disabled={idx === questions.length - 1}
                                aria-label="Move question down" className="flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800 cursor-pointer">
                                <ArrowDown className="h-4 w-4 sm:h-3.5 sm:w-3.5"/>
                              </button>
                              <button
                                type="button" onClick={() =>
                                  setQuestions((prev) =>
                                    prev
                                      .filter((item) => item.id !== q.id)
                                      .map((item, i) => ({ ...item, order: i + 1 }))
                                  )
                                }
                                aria-label="Delete question" className="flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-xl text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer">
                                <Trash2 className="h-4 w-4 sm:h-3.5 sm:w-3.5"/>
                              </button>
                            </div>
                          </div>

                          {q.reviewNotes && q.reviewStatus === "needs_review" && (
                            <p className="text-xs text-amber-800 dark:text-amber-300">
                              {q.reviewNotes}
                            </p>
                          )}

                          <Input
                            value={q.topic ?? ""}
                            onChange={(e) =>
                              updateQuestion(q.id, (cur) => ({
                                ...cur,
                                topic: e.target.value,
                              }))
                            }
                            placeholder="Optional Topic / Chapter tag (e.g., Thermodynamics, Algebra)" className="h-9 text-xs"/>

                          <SharedContextEditor
                            contextTitle={q.contextTitle}
                            sharedContext={q.sharedContext}
                            contextGroupId={q.contextGroupId}
                            groupSize={
                              q.contextGroupId
                                ? (contextGroupCounts.get(q.contextGroupId) ?? 1)
                                : 1
                            }
                            remainingCount={Math.max(0, questions.length - 1 - idx)}
                            onChange={(next, syncGroup) =>
                              handleSharedContextChange(q.id, next, syncGroup)
                            }
                            onApplyToNext={(count, payload) =>
                              handleApplySharedContextToNext(idx, count, payload)
                            }
                            onClear={(syncGroup) =>
                              handleClearSharedContext(q.id, syncGroup)
                            }
                          />

                          <Textarea
                            value={q.text}
                            onChange={(e) =>
                              updateQuestion(q.id, (cur) => ({ ...cur, text: e.target.value }))
                            }
                            placeholder="Enter question text..." rows={2}
                          />

                          {q.type === "mcq" ? (
                            <div className="space-y-2">
                              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                                {q.correctOptionId && q.answerSource === "ai_solved" ? "Auto-solved answer highlighted in green — tap any option to override:" : q.correctOptionId && q.answerSource === "pdf_key" ? "Answer key detected from PDF — tap any option to override:" : "Select the radio button next to the correct answer:"}
                              </p>
                              {q.optionObjects.map((opt, optIdx) => {
                                const isCorrect = q.correctOptionId === opt.id;
                                return (
                                  <div
                                    key={opt.id}
                                    className={`flex items-center gap-1.5 sm:gap-2 rounded-xl border p-1.5 transition-colors ${
                                      isCorrect
                                        ? "border-emerald-300 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/30" : "border-transparent"}`}
                                  >
                                    <label className="flex h-10 w-10 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                                      <input
                                        type="radio" name={`correct_${q.id}`}
                                        checked={isCorrect}
                                        onChange={() =>
                                          updateQuestion(q.id, (cur) => ({
                                            ...cur,
                                            correctOptionId: opt.id,
                                            correctOptionIndex: optIdx,
                                            answerSource: "manual",
                                            needsReview: false,
                                            reviewStatus: "verified",
                                            reviewNotes: undefined,
                                          }))
                                        }
                                        aria-label={`Mark option ${String.fromCharCode(65 + optIdx)} as correct`}
                                        className="h-4.5 w-4.5 accent-emerald-600 cursor-pointer"/>
                                    </label>
                                    <span
                                      className={`w-4 shrink-0 text-xs font-bold ${
                                        isCorrect
                                          ? "text-emerald-700 dark:text-emerald-400" : "text-slate-500"}`}
                                    >
                                      {String.fromCharCode(65 + optIdx)}.
                                    </span>
                                    <Input
                                      value={opt.text}
                                      onChange={(e) =>
                                        updateQuestion(q.id, (cur) => {
                                          const nextObjs = cur.optionObjects.map((o) =>
                                            o.id === opt.id
                                              ? { ...o, text: e.target.value }
                                              : o
                                          );
                                          return {
                                            ...cur,
                                            optionObjects: nextObjs,
                                            options: nextObjs.map((o) => o.text),
                                          };
                                        })
                                      }
                                      placeholder={`Option ${String.fromCharCode(65 + optIdx)}`}
                                      className={`flex-1 min-w-0 h-11 sm:h-9 text-xs ${
                                        isCorrect
                                          ? "border-emerald-300 bg-white font-semibold text-emerald-950 dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-100" : ""}`}
                                    />
                                    {q.optionObjects.length > 2 && (
                                      <button
                                        type="button" aria-label={`Delete option ${String.fromCharCode(65 + optIdx)}`}
                                        onClick={() =>
                                          updateQuestion(q.id, (cur) => {
                                            const filtered = cur.optionObjects.filter(
                                              (o) => o.id !== opt.id
                                            );
                                            const newCorrectIdx = filtered.findIndex(
                                              (o) => o.id === cur.correctOptionId
                                            );
                                            return {
                                              ...cur,
                                              optionObjects: filtered,
                                              options: filtered.map((o) => o.text),
                                              correctOptionId:
                                                newCorrectIdx >= 0 ? cur.correctOptionId : null,
                                              correctOptionIndex: newCorrectIdx,
                                              reviewStatus:
                                                newCorrectIdx >= 0 ? cur.reviewStatus : "needs_review",
                                            };
                                          })
                                        }
                                        className="flex h-10 w-10 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 cursor-pointer">
                                        <Trash2 className="h-4 w-4 sm:h-3.5 sm:w-3.5"/>
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                              {q.optionObjects.length < 6 && (
                                <button
                                  type="button" onClick={() =>
                                    updateQuestion(q.id, (cur) => {
                                      const nextObj = {
                                        id: makeStableOptionId(cur.id, cur.optionObjects.length),
                                        text: "",
                                      };
                                      const nextObjs = [...cur.optionObjects, nextObj];
                                      return {
                                        ...cur,
                                        optionObjects: nextObjs,
                                        options: nextObjs.map((o) => o.text),
                                      };
                                    })
                                  }
                                  className="inline-flex min-h-[40px] items-center rounded-lg px-2.5 text-xs font-semibold text-primary hover:bg-primary/10 cursor-pointer">
                                  + Add Option
                                </button>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-3">
                              <div className="rounded-xl border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                                Graded manually by teacher — students will type their written response directly on the exam screen.
                              </div>
                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div className="space-y-1">
                                  <Label className="text-xs">Marking Rubric (optional)</Label>
                                  <Textarea
                                    value={q.markingRubric ?? ""}
                                    onChange={(e) =>
                                      updateQuestion(q.id, (cur) => ({
                                        ...cur,
                                        markingRubric: e.target.value,
                                      }))
                                    }
                                    placeholder="e.g., 2 marks for formula, 3 marks for explanation..." rows={2}
                                    className="text-xs"/>
                                </div>
                                <div className="space-y-1">
                                  <Label className="text-xs">Expected Key / Guidance (optional)</Label>
                                  <Textarea
                                    value={q.expectedAnswer ?? ""}
                                    onChange={(e) =>
                                      updateQuestion(q.id, (cur) => ({
                                        ...cur,
                                        expectedAnswer: e.target.value,
                                      }))
                                    }
                                    placeholder="Model answer visible only to teachers during grading" rows={2}
                                    className="text-xs"/>
                                </div>
                              </div>
                            </div>
                          )}

                          {q.reviewStatus === "needs_review" && (
                            <div className="flex justify-end">
                              <Button
                                type="button" size="sm" variant="outline" onClick={() => {
                                  if (q.type === "mcq" && !q.correctOptionId) {
                                    setSubmitError(
                                      `Select a correct answer key for Q${idx + 1} before marking it verified.`
                                    );
                                    return;
                                  }
                                  updateQuestion(q.id, (cur) => ({
                                    ...cur,
                                    reviewStatus: "verified",
                                    reviewNotes: undefined,
                                  }));
                                }}
                              >
                                Mark Verified
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* SECTION 2 — EXAM DETAILS */}
          {step === 2 && (
            <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-6 space-y-5 sm:space-y-6 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
                Exam Details
              </h2>

              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                {adminDelegationMode && (
                  <div className="space-y-1.5 rounded-xl border border-primary/25 bg-primary/10 p-4 md:col-span-2">
                    <Label htmlFor="exam-owner-teacher" className="flex items-center gap-1.5 font-semibold">
                      <UserCheck className="h-4 w-4 text-primary"/>
                      {isAdminEditingExisting
                        ? "Responsible Teacher (Original Preserved by Default)"
                        : "Responsible Approved Teacher *"}
                    </Label>
                    <AnimatedSelect
                      id="exam-owner-teacher"
                      value={ownerTeacherId}
                      onChange={setOwnerTeacherId}
                      ariaLabel="Responsible Approved Teacher"
                      placeholder="Select responsible teacher..."
                      fullWidth
                      options={[
                        ...(isAdminEditingExisting &&
                        originalOwnerTeacherId &&
                        !approvedTeachers.some((t) => t.uid === originalOwnerTeacherId)
                          ? [
                              {
                                value: originalOwnerTeacherId,
                                label: `${originalOwnerTeacherName} (Original — Default)`,
                                description: "Preserves existing exam ownership",
                              },
                            ]
                          : []),
                        ...(!isAdminEditingExisting
                          ? [{ value: "", label: "Select responsible teacher..." }]
                          : []),
                        ...approvedTeachers.map((t) => ({
                          value: t.uid,
                          label:
                            isAdminEditingExisting && t.uid === originalOwnerTeacherId
                              ? `${t.name} (Original — Default)`
                              : t.name,
                          description:
                            t.subjects && t.subjects.length > 0
                              ? `${t.email} — ${t.subjects.join(", ")}`
                              : t.email,
                        })),
                      ]}
                    />
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {isAdminEditingExisting
                        ? "Original teacher attribution is preserved automatically so the teacher retains visibility. Select another approved teacher only if you want to reassign this exam."
                        : "This exam will appear exclusively in the selected teacher's Published Exams portal with a \"Published by Admin\" attribution badge."}
                    </p>
                  </div>
                )}

                <div className="space-y-1.5 md:col-span-2">
                  <Label htmlFor="exam-title">Exam Title *</Label>
                  <Input
                    id="exam-title" value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Enter examination title"/>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="exam-subject">Subject</Label>
                  <Input
                    id="exam-subject" list="suggested-subjects" value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="e.g., Computer Science, Physics"/>
                  <datalist id="suggested-subjects">
                    {SUGGESTED_SUBJECTS.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="exam-pass">Passing Score (%)</Label>
                  <Input
                    id="exam-pass" type="number" inputMode="numeric" min={0}
                    max={100}
                    value={passingScorePercent}
                    onChange={(e) =>
                      setPassingScorePercent(Number(e.target.value))
                    }
                    className="h-11 sm:h-10 tabular-nums"/>
                </div>

                <div className="space-y-1.5 md:col-span-2">
                  <Label htmlFor="exam-syllabus">Syllabus & Covered Topics</Label>
                  <Textarea
                    id="exam-syllabus" value={syllabus}
                    onChange={(e) => setSyllabus(e.target.value)}
                    placeholder="List chapters, topics, or units covered in this exam..." rows={3}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>Duration (Hours & Minutes)</Label>
                  <div className="flex items-center gap-2">
                    <div className="flex flex-1 min-w-0 items-center gap-1.5">
                      <Input
                        type="number" inputMode="numeric" min={0}
                        max={10}
                        value={durationHours}
                        onChange={(e) =>
                          setDurationHours(Math.max(0, Math.min(10, Number(e.target.value) || 0)))
                        }
                        aria-label="Duration hours" className="h-11 sm:h-10 min-w-0 max-w-[110px] tabular-nums"/>
                      <span className="shrink-0 text-xs text-slate-500">hrs</span>
                    </div>
                    <div className="flex flex-1 min-w-0 items-center gap-1.5">
                      <Input
                        type="number" inputMode="numeric" min={0}
                        max={59}
                        value={durationMins}
                        onChange={(e) =>
                          setDurationMins(Math.max(0, Math.min(59, Number(e.target.value) || 0)))
                        }
                        aria-label="Duration minutes" className="h-11 sm:h-10 min-w-0 max-w-[110px] tabular-nums"/>
                      <span className="shrink-0 text-xs text-slate-500">mins</span>
                    </div>
                  </div>
                  <p className="text-xs text-slate-500 tabular-nums">
                    Formatted: <strong>{formatDurationReadable(totalDurationMinutes)}</strong>
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60 tabular-nums">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 mb-2">
                    Auto-Calculated Summary
                  </p>
                  <div className="grid grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-400">
                    <span>Total Questions: <strong className="text-slate-900 dark:text-white">{totals.totalQuestions}</strong></span>
                    <span>Total Marks: <strong className="text-slate-900 dark:text-white">{totals.totalMarks}</strong></span>
                    <span>MCQs: <strong className="text-primary">{totals.mcqCount}</strong></span>
                    <span>Written: <strong className="text-sky-600 dark:text-sky-400">{totals.writtenCount}</strong></span>
                    <span>Needs Review: <strong className="text-amber-600 dark:text-amber-400">{totals.needsReviewCount}</strong></span>
                  </div>
                </div>

                {/* Scheduled Start & Expiry Window */}
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4 md:col-span-2 dark:border-slate-800 dark:bg-slate-950/40">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                      <CalendarClock className="h-4 w-4 text-primary"/>
                      Schedule Window &amp; Automatic Expiry (Optional)
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary">{INSTITUTION_TIMEZONE_LABEL}</Badge>
                      <Badge variant={schedulePreviewBadge.variant}>
                        {schedulePreviewBadge.label}
                      </Badge>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="exam-scheduled-at" className="text-xs font-semibold">
                        Scheduled Start Date &amp; Time (PKT)
                      </Label>
                      <Input
                        id="exam-scheduled-at" type="datetime-local" value={scheduledAtInput}
                        onChange={(e) => setScheduledAtInput(e.target.value)}
                      />
                      <p className="text-xs text-slate-500">
                        Leave blank to open immediately upon publishing. Interpreted in {INSTITUTION_TIMEZONE_LABEL}.
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="exam-scheduled-end-at" className="text-xs font-semibold">
                        Expiry Date &amp; Time (PKT)
                      </Label>
                      <Input
                        id="exam-scheduled-end-at" type="datetime-local" value={scheduledEndAtInput}
                        onChange={(e) => setScheduledEndAtInput(e.target.value)}
                      />
                      <p className="text-xs text-slate-500">
                        Active attempts receive a 1-minute warning and auto-submit immediately at expiry.
                      </p>
                    </div>
                  </div>
                  {!scheduleRangeValidation.valid && (
                    <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                      {scheduleRangeValidation.error}
                    </p>
                  )}
                </div>
              </div>

              {/* Class & Student Assignment */}
              <div className="space-y-3 border-t border-slate-100 pt-5 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      Target Classes (Multi-Class Selection)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Select one or multiple classes to assign this exam. Students in unselected classes will never see this exam.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary" className="tabular-nums">
                      {assignedClassIds.length} class{assignedClassIds.length === 1 ? "" : "es"} selected
                    </Badge>
                    <button
                      type="button"
                      onClick={() => setAssignedClassIds(classes.map((c) => c.id))}
                      className="text-xs font-semibold text-primary hover:underline"
                    >
                      Select All
                    </button>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <button
                      type="button"
                      onClick={() => setAssignedClassIds([])}
                      className="text-xs font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                {classesLoading ? (
                  <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                    <span>Loading active HES classes...</span>
                  </div>
                ) : classesError ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                    <span>{classesError}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setRosterReloadTick((t) => t + 1)}
                      className="h-7 px-2.5 text-xs"
                    >
                      Retry
                    </Button>
                  </div>
                ) : classes.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No active classes found yet. An administrator can create classes in Admin → Classes.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {sortSchoolClasses(classes).map((cls) => {
                      const checked = assignedClassIds.includes(cls.id);
                      const studentCount = Array.isArray(cls.studentIds)
                        ? cls.studentIds.length
                        : 0;
                      return (
                        <label
                          key={cls.id}
                          className={`flex items-start gap-3 rounded-xl border p-3 text-xs cursor-pointer transition-colors ${
                            checked
                              ? "border-primary/45 bg-primary/10"
                              : "border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setAssignedClassIds((prev) =>
                                e.target.checked
                                  ? Array.from(new Set([...prev, cls.id]))
                                  : prev.filter((id) => id !== cls.id)
                              );
                            }}
                            className="mt-0.5 h-4 w-4 accent-primary"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="font-semibold text-slate-900 dark:text-white">
                                {cls.name}
                              </p>
                              {cls.isAssigned && (
                                <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                                  Assigned
                                </Badge>
                              )}
                            </div>
                            <p className="text-slate-500 tabular-nums">
                              {studentCount} student{studentCount === 1 ? "" : "s"}
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}

                {eligibleStudents.length > 0 && (
                  <div className="pt-2">
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">
                      Optional: uncheck individual students to exclude them from this exam:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {eligibleStudents.map((s) => {
                        const included = !excludedStudentIds.includes(s.id);
                        return (
                          <button
                            key={s.id}
                            type="button" onClick={() =>
                              setExcludedStudentIds((prev) =>
                                included
                                  ? [...prev, s.id]
                                  : prev.filter((id) => id !== s.id)
                              )
                            }
                            className={`min-h-[40px] rounded-xl border px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                              included
                                ? "border-primary/25 bg-primary/10 text-primary  " : "border-slate-200 bg-slate-100 text-slate-400 line-through dark:border-slate-700 dark:bg-slate-800"}`}
                          >
                            {s.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Shuffle Settings */}
              <div className="space-y-3 border-t border-slate-100 pt-5 dark:border-slate-800">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                  <Shuffle className="h-4 w-4 text-primary"/>
                  Randomization Settings
                </div>

                <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-4 cursor-pointer hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40">
                  <input
                    type="checkbox" checked={shuffleQuestions}
                    onChange={(e) => setShuffleQuestions(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-primary"/>
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      Shuffle Question Order Per Student
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Each student attempt receives and persists an independently randomized question order.
                    </p>
                  </div>
                </label>

                <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-4 cursor-pointer hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40">
                  <input
                    type="checkbox" checked={shuffleOptions}
                    onChange={(e) => setShuffleOptions(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-primary"/>
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      Shuffle Option Order Per Student
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Randomizes MCQ choices per student using stable option IDs so auto-grading remains 100% accurate.
                    </p>
                  </div>
                </label>
              </div>

              <RetakePolicyControl
                value={retakePolicy}
                onChange={setRetakePolicy}
              />
            </section>
          )}

          {/* SECTION 3 — EXAM SECURITY & PROCTORING */}
          {step === 3 && (
            <section className="rounded-2xl border border-primary/25 bg-white p-4 sm:p-6 space-y-5 dark:bg-slate-900">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <ShieldCheck className="h-5 w-5"/>
                </div>
                <div>
                  <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
                    Exam Security & Proctoring
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Each toggle persists independently and directly controls its corresponding monitoring subsystem during the student exam. Disabling one feature never affects the others.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                {SECURITY_OPTIONS.map((opt) => {
                  const checked = securitySettings[opt.key];
                  return (
                    <label
                      key={opt.key}
                      className={`flex items-start gap-3.5 rounded-xl border p-4 cursor-pointer transition-colors ${
                        checked
                          ? "border-primary/25 bg-primary/10 " : "border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/40"}`}
                    >
                      <input
                        type="checkbox" checked={checked}
                        onChange={(e) =>
                          setSecuritySettings((prev) => ({
                            ...prev,
                            [opt.key]: e.target.checked,
                          }))
                        }
                        className="mt-1 h-4.5 w-4.5 accent-primary"/>
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">
                            {opt.label}
                          </span>
                          <Badge variant={checked ? "success" : "secondary"}>
                            {checked ? "Enabled" : "Disabled"}
                          </Badge>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                          {opt.description}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>

              <div className="border-t border-slate-200/80 pt-5 space-y-3 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Proctoring Reminders
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Reminders give students a chance to correct posture, centering, or lighting before issuing a strike. Hard violations (extreme head turn, &gt;60% out of frame, covered lens) remain active regardless of these toggles.
                  </p>
                </div>

                <label
                  className={`flex items-start gap-3.5 rounded-xl border p-4 cursor-pointer transition-colors ${
                    reminderSettings.enableReminders
                      ? "border-primary/25 bg-primary/10"
                      : "border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/40"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={reminderSettings.enableReminders}
                    onChange={(e) =>
                      setReminderSettings((prev) => ({
                        ...prev,
                        enableReminders: e.target.checked,
                      }))
                    }
                    className="mt-1 h-4.5 w-4.5 accent-primary"
                  />
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-white">
                        Enable Proctoring Reminders (Violations remain active)
                      </span>
                      <Badge
                        variant={
                          reminderSettings.enableReminders ? "success" : "secondary"
                        }
                      >
                        {reminderSettings.enableReminders ? "Enabled" : "Disabled"}
                      </Badge>
                    </div>
                    <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                      Show students non-strike reminders before escalating to a violation after 5 continuous minutes.
                    </p>
                  </div>
                </label>

                <div className="grid grid-cols-1 gap-2.5 pl-0 sm:pl-6">
                  {REMINDER_SUB_OPTIONS.map((opt) => {
                    const masterEnabled = reminderSettings.enableReminders;
                    const checked = reminderSettings[opt.key];
                    const active = masterEnabled && checked;
                    return (
                      <label
                        key={opt.key}
                        className={`flex items-start gap-3 rounded-xl border p-3.5 transition-colors ${
                          !masterEnabled
                            ? "cursor-not-allowed border-slate-200/70 bg-slate-50/70 opacity-60 dark:border-slate-800/70 dark:bg-slate-950/60"
                            : checked
                              ? "cursor-pointer border-primary/20 bg-primary/5 dark:border-primary/30 dark:bg-primary/10"
                              : "cursor-pointer border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/40"
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={!masterEnabled}
                          checked={checked}
                          onChange={(e) =>
                            setReminderSettings((prev) => ({
                              ...prev,
                              [opt.key]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 h-4 w-4 accent-primary disabled:cursor-not-allowed"
                        />
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-slate-900 dark:text-white">
                              {opt.label}
                            </span>
                            <Badge variant={active ? "success" : "secondary"}>
                              {!masterEnabled ? "Paused" : checked ? "Enabled" : "Disabled"}
                            </Badge>
                          </div>
                          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                            {opt.description}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            </section>
          )}

          {/* SECTION 4 — REVIEW & PUBLISH */}
          {step === 4 && (
            <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-6 space-y-5 sm:space-y-6 dark:border-slate-800 dark:bg-slate-900">
              <div>
                <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
                  Review & Publish
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Confirm all details, shuffle settings, and proctoring toggles before making this exam available to students.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 text-sm tabular-nums">
                <div className="rounded-xl border border-slate-200 p-4 space-y-2 dark:border-slate-800">
                  <p className="text-xs font-semibold text-slate-500">Exam Overview</p>
                  <p className="font-bold text-slate-900 dark:text-white break-words">{title || "(Missing Title)"}</p>
                  <p className="text-xs text-slate-600 dark:text-slate-300 break-words">
                    Subject: {subject || "General"} · Duration: {formatDurationReadable(totalDurationMinutes)} · Pass: {passingScorePercent}%
                  </p>
                  {adminDelegationMode && (
                    <p className="text-xs font-medium text-primary">
                      Responsible Teacher: {selectedOwnerTeacher?.name || "Not selected"}
                    </p>
                  )}
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Window:{" "}
                    {scheduleRangeValidation.scheduledAtIso
                      ? `Opens ${formatPktDateTime(scheduleRangeValidation.scheduledAtIso)}`
                      : "Opens immediately"}
                    {" · "}
                    {scheduleRangeValidation.scheduledEndAtIso
                      ? `Expires ${formatPktDateTime(scheduleRangeValidation.scheduledEndAtIso)}`
                      : "No expiry date"}
                  </p>
                  {syllabus && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 break-words">{syllabus}</p>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 p-4 space-y-2 dark:border-slate-800">
                  <p className="text-xs font-semibold text-slate-500">Questions & Marks</p>
                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    <strong>{totals.totalQuestions}</strong> Total ·{" "}
                    <strong>{totals.mcqCount}</strong> MCQ ·{" "}
                    <strong>{totals.writtenCount}</strong> Written Response ·{" "}
                    <strong>{totals.totalMarks}</strong> Total Marks
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Assigned: {finalAssignedStudentIds.length} student(s) across {assignedClassIds.length} class(es)
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Shuffle Questions: <strong>{shuffleQuestions ? "On" : "Off"}</strong> · Shuffle Options: <strong>{shuffleOptions ? "On" : "Off"}</strong>
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Retake Policy:{" "}
                    <strong>
                      {normalizeExamRetakePolicy(retakePolicy).shortBadge}
                    </strong>{" "}
                    — {normalizeExamRetakePolicy(retakePolicy).summaryText}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 p-4 space-y-2 md:col-span-2 dark:border-slate-800">
                  <p className="text-xs font-semibold text-slate-500">Configured Security Settings</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                    {SECURITY_OPTIONS.map((opt) => (
                      <div key={opt.key} className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                        <span className="text-slate-700 dark:text-slate-300 leading-snug">
                          {opt.label.replace("Enable", "")}
                        </span>
                        <span className={`shrink-0 ${securitySettings[opt.key] ? "font-semibold text-emerald-700 dark:text-emerald-400" : "font-medium text-slate-400"}`}>
                          {securitySettings[opt.key] ? "On" : "Off"}
                        </span>
                      </div>
                    ))}
                  </div>
                  <p className="pt-2 text-xs font-semibold text-slate-500">Proctoring Reminders</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
                    <div className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                      <span className="text-slate-700 dark:text-slate-300 leading-snug">
                        Master Reminders
                      </span>
                      <span className={`shrink-0 ${reminderSettings.enableReminders ? "font-semibold text-emerald-700 dark:text-emerald-400" : "font-medium text-slate-400"}`}>
                        {reminderSettings.enableReminders ? "On" : "Off"}
                      </span>
                    </div>
                    {REMINDER_SUB_OPTIONS.map((opt) => {
                      const active = reminderSettings.enableReminders && reminderSettings[opt.key];
                      return (
                        <div key={opt.key} className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                          <span className="text-slate-700 dark:text-slate-300 leading-snug">
                            {opt.label.replace(" Reminder", "")}
                          </span>
                          <span className={`shrink-0 ${active ? "font-semibold text-emerald-700 dark:text-emerald-400" : "font-medium text-slate-400"}`}>
                            {active ? "On" : "Off"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {validation.blockingErrors.length > 0 && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 space-y-1.5 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                  <p className="font-bold">Resolve these items before publishing:</p>
                  <ul className="list-disc pl-5 space-y-0.5 break-words">
                    {validation.blockingErrors.slice(0, 8).map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                    {validation.blockingErrors.length > 8 && (
                      <li>...and {validation.blockingErrors.length - 8} more issue(s).</li>
                    )}
                  </ul>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                <Button
                  type="button" variant="outline" onClick={() => setStep(1)}
                  className="min-h-[44px] sm:h-9 sm:min-h-0">
                  <ArrowLeft className="h-4 w-4"/>
                  Back to Questions
                </Button>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Use the bar below to save, preview, or publish
                </span>
              </div>
            </section>
          )}
        </>
      )}

      {/* Single-Source Compact Safe-Area Sticky Footer Bar */}
      {!keyboardOpen && (
        <div
          role="region" aria-label="Exam builder actions" className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))] z-30 border-t border-slate-200/85 bg-white/90 px-3 py-2.5 glass-chrome shadow-[0_-4px_18px_-8px_rgba(15,23,42,0.14)] dark:border-slate-800/85 dark:bg-slate-950/90 lg:sticky lg:bottom-0 lg:inset-x-auto lg:mt-6 lg:rounded-2xl lg:border lg:px-5 lg:py-3.5 lg:shadow-[0_10px_28px_-14px_rgba(15,23,42,0.16)]">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-2">
            {previewMode ? (
              <>
                <Button
                  type="button" variant="outline" onClick={() => setPreviewMode(false)}
                  className="min-h-[44px] px-3 sm:px-4">
                  <ArrowLeft className="h-4 w-4"/>
                  <span>Back to Edit</span>
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    type="button" variant="secondary" disabled={saving}
                    onClick={() => void handleSave("draft")}
                    className="min-h-[44px] px-3 sm:px-4">
                    <Save className="h-4 w-4"/>
                    <span className="hidden sm:inline">Save Draft</span>
                    <span className="sm:hidden">Draft</span>
                  </Button>
                  <Button
                    type="button" disabled={saving || !validation.valid}
                    onClick={() => void handleSave("published")}
                    className="min-h-[44px] px-3.5 sm:px-5 bg-primary hover:bg-primary-hover text-white">
                    {saving ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin"/>
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-4 w-4"/>
                        <span>Publish</span>
                      </>
                    )}
                  </Button>
                </div>
              </>
            ) : step < 4 ? (
              <>
                <Button
                  type="button" variant="outline" disabled={step === 1}
                  onClick={() => setStep((s) => Math.max(1, s - 1) as 1 | 2 | 3 | 4)}
                  className="min-h-[44px] px-3 sm:px-4">
                  <ArrowLeft className="h-4 w-4"/>
                  <span className="hidden sm:inline">Previous Step</span>
                  <span className="sm:hidden">Back</span>
                </Button>

                <div className="flex items-center gap-2">
                  <Button
                    type="button" variant="secondary" disabled={saving}
                    onClick={() => void handleSave("draft")}
                    className="min-h-[44px] px-3 sm:px-4">
                    <Save className="h-4 w-4"/>
                    <span className="hidden sm:inline">Save Draft</span>
                    <span className="sm:hidden">Draft</span>
                  </Button>
                  <Button
                    type="button" onClick={() => setStep((s) => Math.min(4, s + 1) as 1 | 2 | 3 | 4)}
                    className="min-h-[44px] px-3.5 sm:px-5 bg-primary hover:bg-primary-hover text-white">
                    <span className="hidden sm:inline">Next Step</span>
                    <span className="sm:hidden">Next</span>
                    <ArrowRight className="h-4 w-4"/>
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <Button
                    type="button" variant="secondary" disabled={saving}
                    onClick={() => void handleSave("draft")}
                    className="min-h-[44px] px-3 sm:px-4">
                    <Save className="h-4 w-4"/>
                    <span className="hidden sm:inline">Save Draft</span>
                    <span className="sm:hidden">Draft</span>
                  </Button>
                  <Button
                    type="button" variant="outline" onClick={() => setPreviewMode(true)}
                    className="min-h-[44px] px-3 sm:px-4">
                    <Eye className="h-4 w-4"/>
                    <span className="hidden sm:inline">Preview Exam</span>
                    <span className="sm:hidden">Preview</span>
                  </Button>
                </div>

                <Button
                  type="button" disabled={saving || !validation.valid}
                  onClick={() => void handleSave("published")}
                  className="min-h-[44px] px-3.5 sm:px-5 bg-primary hover:bg-primary-hover text-white">
                  {saving ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin"/>
                      <span>Publishing...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      <span>Publish Exam</span>
                    </>
                  )}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
