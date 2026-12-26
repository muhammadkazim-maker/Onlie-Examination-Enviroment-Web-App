"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  FileUp,
  Loader2,
  Plus,
  Save,
  Search,
  Send,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import {
  buildRetakePolicyValue,
  RetakePolicyControl,
  type RetakePolicyValue,
} from "@/components/teacher/retake-policy-control";
import { SharedContextEditor } from "@/components/teacher/shared-context-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { createOrUpdateExam } from "@/lib/firebase-db";
import {
  deduplicateExamQuestions,
  extractMcqsFromPdfClientChunked,
  type PdfExtractionProgress,
} from "@/lib/pdf-client-chunker";
import { generateId } from "@/lib/utils";
import { sanitizeDbString, sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";
import { sanitizeUserError } from "@/lib/utils/safe-error-message";
import type { ExamDoc, ExamQuestion } from "@/types/exam";

interface PdfExamEditorProps {
  initialExam?: ExamDoc | null;
}

const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F"];
const QUESTIONS_PER_PAGE = 25;

interface CircularProgressRingProps {
  percent: number;
  stageLabel: string;
  extractedCount: number;
  elapsedSeconds: number;
  fileName: string | null;
  onCancel: () => void;
}

function CircularProgressRing({
  percent,
  stageLabel,
  extractedCount,
  elapsedSeconds,
  fileName,
  onCancel,
}: CircularProgressRingProps) {
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  const size = 128;
  const strokeWidth = 10;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (clamped / 100) * circumference;

  const formatElapsed = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="flex flex-col items-center justify-center gap-4 py-3 cursor-default">
      <div className="relative flex items-center justify-center">
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className=" -rotate-90 transform" aria-label={`PDF extraction progress ${clamped}%`}
        >
          <defs>
            <linearGradient
              id="sentinelRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="var(--primary)"/>
              <stop offset="100%" stopColor="var(--success)"/>
            </linearGradient>
          </defs>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="transparent" stroke="currentColor" strokeWidth={strokeWidth}
            className="text-slate-200 dark:text-slate-800"/>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="transparent" stroke="url(#sentinelRingGrad)" strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round" className="transition-[stroke-dashoffset] duration-300 ease-out"/>
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-mono text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            {clamped}%
          </span>
          <span className="text-xs font-semibold uppercase tracking-wider text-primary">
            Extracting
          </span>
        </div>
      </div>

      <div className="max-w-md space-y-1.5 text-center">
        <p className="text-sm font-semibold text-slate-900 dark:text-white">
          {stageLabel}
        </p>
        <p className="font-mono text-xs text-slate-500 dark:text-slate-400">
          {extractedCount.toLocaleString()} MCQs extracted • Elapsed{" "}
          {formatElapsed(elapsedSeconds)}
          {fileName ? ` • ${fileName}` : ""}
        </p>
      </div>

      <Button
        type="button" variant="outline" size="sm" onClick={onCancel}
        className="border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40">
        <XCircle className="h-4 w-4"/>
        Cancel Upload
      </Button>
    </div>
  );
}

export function PdfExamEditor({ initialExam }: PdfExamEditorProps) {
  const router = useRouter();
  const { profile } = useAuth();
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const uploadAbortRef = React.useRef<AbortController | null>(null);
  const elapsedTimerRef = React.useRef<number | null>(null);

  const [examId] = React.useState(() => initialExam?.id ?? generateId("exam"));
  const [title, setTitle] = React.useState(initialExam?.title ?? "");
  const [description, setDescription] = React.useState(
    initialExam?.description ?? "");
  const [durationMinutes, setDurationMinutes] = React.useState(
    initialExam?.durationMinutes ?? 45
  );
  const [passingScorePercent, setPassingScorePercent] = React.useState(
    initialExam?.passingScorePercent ?? 60
  );
  const [maxStrikes, setMaxStrikes] = React.useState(
    initialExam?.maxStrikes ?? 3
  );
  const [gracePeriodSec, setGracePeriodSec] = React.useState(
    initialExam?.gracePeriodSec ?? 2
  );
  const [shuffleQuestions, setShuffleQuestions] = React.useState(
    initialExam?.shuffleQuestions ?? true
  );
  const [shuffleOptions, setShuffleOptions] = React.useState(
    initialExam?.shuffleOptions ?? true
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
  const [questions, setQuestions] = React.useState<ExamQuestion[]>(
    initialExam?.questions ?? []
  );

  // Pagination & Search State (25 questions per page for 60fps performance with 2,000+ MCQs)
  const [currentPage, setCurrentPage] = React.useState(1);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [jumpPageInput, setJumpPageInput] = React.useState("1");

  const [dragging, setDragging] = React.useState(false);
  const [extracting, setExtracting] = React.useState(false);
  const [progress, setProgress] = React.useState<PdfExtractionProgress>({
    percent: 0,
    stageLabel: "Preparing PDF...",
    extractedCount: 0,
    completedChunks: 0,
    totalChunks: 0,
    pagesRead: 0,
    totalPages: 0,
  });
  const [elapsedSeconds, setElapsedSeconds] = React.useState(0);
  const [saving, setSaving] = React.useState(false);
  const [pdfFileName, setPdfFileName] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [publishError, setPublishError] = React.useState<string | null>(null);
  const [successMsg, setSuccessMsg] = React.useState<string | null>(null);

  const stopElapsedTimer = React.useCallback(() => {
    if (elapsedTimerRef.current !== null) {
      window.clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    return () => {
      stopElapsedTimer();
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
    };
  }, [stopElapsedTimer]);

  const handleCancelUpload = React.useCallback(() => {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    stopElapsedTimer();
    setExtracting(false);
    setError("PDF extraction was cancelled.");
  }, [stopElapsedTimer]);

  const handlePdfUpload = async (file: File) => {
    setError(null);
    setPublishError(null);
    setSuccessMsg(null);

    if (
      file.type !== "application/pdf" &&
      !file.name.toLowerCase().endsWith(".pdf")
    ) {
      setError("Only PDF documents (.pdf) are supported.");
      return;
    }

    uploadAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    uploadAbortRef.current = abortCtrl;

    setPdfFileName(file.name);
    setExtracting(true);
    setElapsedSeconds(0);
    setProgress({
      percent: 1,
      stageLabel: "Reading PDF pages...",
      extractedCount: 0,
      completedChunks: 0,
      totalChunks: 0,
      pagesRead: 0,
      totalPages: 0,
    });

    stopElapsedTimer();
    const startedAt = Date.now();
    elapsedTimerRef.current = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 500);

    try {
      const result = await extractMcqsFromPdfClientChunked({
        file,
        signal: abortCtrl.signal,
        onProgress: (nextProgress) => {
          setProgress(nextProgress);
        },
      });

      if (result.examTitle && !title.trim()) {
        setTitle(sanitizeDbString(result.examTitle));
      }

      if (result.questions.length > 0) {
        const safeQuestions = sanitizeForPostgres(result.questions);
        let finalCombinedCount = 0;
        setQuestions((prev) => {
          const combined = deduplicateExamQuestions([
            ...prev,
            ...safeQuestions,
          ]);
          finalCombinedCount = combined.length;
          return combined;
        });
        setCurrentPage(1);
        setJumpPageInput("1");
        setSuccessMsg(
          `Extracted ${result.questions.length.toLocaleString()} MCQs across ${result.totalChunks} chunks (${result.totalPages} pages) from ${file.name}. Total unique questions ready: ${(finalCombinedCount || result.questions.length).toLocaleString()}.`
        );
      } else {
        setError("No MCQ items were detected in this PDF. Please check the document clarity and try again.");
      }
    } catch (err) {
      if (
        err instanceof DOMException &&
        (err.name === "AbortError" || abortCtrl.signal.aborted)
      ) {
        setError("PDF extraction was cancelled.");
      } else {
        setError(sanitizeUserError(err, "general"));
      }
    } finally {
      stopElapsedTimer();
      if (uploadAbortRef.current === abortCtrl) {
        uploadAbortRef.current = null;
      }
      setExtracting(false);
    }
  };

  // Filtered & paginated view of questions (maintaining original index for mutations)
  const filteredQuestionEntries = React.useMemo(() => {
    const qTrim = searchQuery.trim().toLowerCase();
    if (!qTrim) {
      return questions.map((q, index) => ({ q, index }));
    }
    return questions
      .map((q, index) => ({ q, index }))
      .filter(({ q, index }) => {
        if (`#${index + 1}` === qTrim || `${index + 1}` === qTrim) return true;
        if (q.text.toLowerCase().includes(qTrim)) return true;
        return q.options.some((o) => o.toLowerCase().includes(qTrim));
      });
  }, [questions, searchQuery]);

  const totalPages = Math.max(
    1,
    Math.ceil(filteredQuestionEntries.length / QUESTIONS_PER_PAGE)
  );
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const pageStartIdx = (safePage - 1) * QUESTIONS_PER_PAGE;
  const visibleEntries = filteredQuestionEntries.slice(
    pageStartIdx,
    pageStartIdx + QUESTIONS_PER_PAGE
  );

  const goToPage = (pageNum: number) => {
    const clamped = Math.min(Math.max(1, pageNum), totalPages);
    setCurrentPage(clamped);
    setJumpPageInput(String(clamped));
  };

  const addBlankQuestion = () => {
    setQuestions((prev) => {
      const next = [
        ...prev,
        {
          id: generateId("q"),
          text: "",
          options: ["", "", "", ""],
          correctOptionIndex: 0,
          explanation: "",
        },
      ];
      const newTotalPages = Math.max(
        1,
        Math.ceil(next.length / QUESTIONS_PER_PAGE)
      );
      setCurrentPage(newTotalPages);
      setJumpPageInput(String(newTotalPages));
      return next;
    });
    setSearchQuery("");
  };

  const updateQuestion = (index: number, patch: Partial<ExamQuestion>) => {
    setQuestions((prev) =>
      prev.map((q, idx) => (idx === index ? { ...q, ...patch } : q))
    );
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
    qIndex: number,
    next: { sharedContext?: string; contextTitle?: string; contextGroupId?: string },
    syncGroup: boolean
  ) => {
    setQuestions((prev) => {
      const targetGroupId = prev[qIndex]?.contextGroupId;
      return prev.map((q, idx) => {
        if (idx === qIndex || (syncGroup && targetGroupId && q.contextGroupId === targetGroupId)) {
          return {
            ...q,
            sharedContext: next.sharedContext,
            contextTitle: next.contextTitle,
            contextGroupId: next.contextGroupId,
          };
        }
        return q;
      });
    });
  };

  const handleApplySharedContextToNext = (
    qIndex: number,
    count: number,
    payload: { sharedContext: string; contextTitle: string; contextGroupId: string }
  ) => {
    setQuestions((prev) =>
      prev.map((q, idx) => {
        if (idx >= qIndex && idx <= qIndex + count) {
          return {
            ...q,
            sharedContext: payload.sharedContext,
            contextTitle: payload.contextTitle,
            contextGroupId: payload.contextGroupId,
          };
        }
        return q;
      })
    );
  };

  const handleClearSharedContext = (qIndex: number, syncGroup: boolean) => {
    setQuestions((prev) => {
      const targetGroupId = prev[qIndex]?.contextGroupId;
      return prev.map((q, idx) => {
        if (idx === qIndex || (syncGroup && targetGroupId && q.contextGroupId === targetGroupId)) {
          return {
            ...q,
            sharedContext: undefined,
            contextTitle: undefined,
            contextGroupId: undefined,
          };
        }
        return q;
      });
    });
  };

  const updateOption = (qIndex: number, optIndex: number, value: string) => {
    setQuestions((prev) =>
      prev.map((q, idx) => {
        if (idx !== qIndex) return q;
        const options = q.options.map((o, oIdx) =>
          oIdx === optIndex ? value : o
        );
        return { ...q, options };
      })
    );
  };

  const addOption = (qIndex: number) => {
    setQuestions((prev) =>
      prev.map((q, idx) => {
        if (idx !== qIndex || q.options.length >= 6) return q;
        return { ...q, options: [...q.options, ""] };
      })
    );
  };

  const removeOption = (qIndex: number, optIndex: number) => {
    setQuestions((prev) =>
      prev.map((q, idx) => {
        if (idx !== qIndex || q.options.length <= 2) return q;
        const options = q.options.filter((_, i) => i !== optIndex);
        const correctOptionIndex =
          q.correctOptionIndex >= options.length
            ? options.length - 1
            : q.correctOptionIndex > optIndex
              ? q.correctOptionIndex - 1
              : q.correctOptionIndex;
        return { ...q, options, correctOptionIndex };
      })
    );
  };

  const moveQuestion = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= questions.length) return;
    setQuestions((prev) => {
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const removeQuestion = (index: number) => {
    setQuestions((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSaveExam = async (targetStatus: "draft"| "published") => {
    setPublishError(null);
    setSuccessMsg(null);

    if (!profile) {
      setPublishError(
      "Validation Error: You must be signed in as a teacher to save or publish an exam.");
      return;
    }
    if (!title.trim()) {
      setPublishError(
      "Validation Error: Exam Title is required before saving or publishing.");
      document.getElementById("exam-title")?.focus();
      return;
    }
    if (questions.length === 0) {
      setPublishError(
      "Validation Error: Add or extract at least 1 multiple-choice question before publishing.");
      return;
    }

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!q.text.trim()) {
        const targetPage = Math.floor(i / QUESTIONS_PER_PAGE) + 1;
        goToPage(targetPage);
        setPublishError(
          `Validation Error: Question #${i + 1} (Page ${targetPage}) is missing its question text.`
        );
        return;
      }
      if (q.options.some((o) => !o.trim())) {
        const targetPage = Math.floor(i / QUESTIONS_PER_PAGE) + 1;
        goToPage(targetPage);
        setPublishError(
          `Validation Error: Question #${i + 1} (Page ${targetPage}) has an empty answer option.`
        );
        return;
      }
      if (
        !Number.isInteger(q.correctOptionIndex) ||
        q.correctOptionIndex < 0 ||
        q.correctOptionIndex >= q.options.length
      ) {
        const targetPage = Math.floor(i / QUESTIONS_PER_PAGE) + 1;
        goToPage(targetPage);
        setPublishError(
          `Validation Error: Question #${i + 1} (Page ${targetPage}) must have a valid correct answer option selected.`
        );
        return;
      }
    }

    const sanitizedPayload: Omit<ExamDoc, "createdAt"| "updatedAt"> = {
      id: examId,
      title: title.trim(),
      description: description.trim() ?? "",
      createdBy: initialExam?.createdBy ?? profile.uid,
      createdByName: initialExam?.createdByName ?? profile.name ?? "",
      durationMinutes: Math.max(1, Number(durationMinutes) || 30),
      passingScorePercent: Math.min(
        100,
        Math.max(1, Number(passingScorePercent) || 50)
      ),
      maxStrikes: Math.max(1, Number(maxStrikes) || 3),
      gracePeriodSec: Math.max(1, Number(gracePeriodSec) || 2),
      status: targetStatus,
      shuffleQuestions: Boolean(shuffleQuestions),
      shuffleOptions: Boolean(shuffleOptions),
      allowRetake: retakePolicy.allowRetakes,
      allowRetakes: retakePolicy.allowRetakes,
      maxAttempts: retakePolicy.maxAttempts,
      completionRetakesAllowed: retakePolicy.completionRetakesAllowed,
      terminationRetakesAllowed: retakePolicy.terminationRetakesAllowed,
      resumeFromTerminatedQuestion: retakePolicy.resumeFromTerminatedQuestion,
      answerReviewPolicy: "scores_only",
      questions: questions.map((q, idx) => ({
        ...q,
        id: q.id || generateId("q"),
        order: typeof q.order === "number" ? q.order : idx + 1,
        text: q.text.trim(),
        options:
          q.type === "written" ? [] : q.options.map((o) => o.trim()),
        correctOptionIndex:
          q.type === "written" ? -1 : Number(q.correctOptionIndex),
        explanation: q.explanation?.trim() ?? "",
        sharedContext: q.sharedContext?.trim() || undefined,
        contextTitle: q.contextTitle?.trim() || undefined,
        contextGroupId: q.contextGroupId?.trim() || undefined,
      })),
    };

    const safePayload = sanitizeForPostgres(sanitizedPayload);

    setSaving(true);
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        createOrUpdateExam(safePayload, !initialExam),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () =>
              reject(
                new Error(
                "Save timed out after 45 seconds. Check your internet connection and retry.")
              ),
            45_000
          );
        }),
      ]);
      router.push("/teacher");
    } catch (err) {
      console.warn("Failed to publish/save exam:", err);
      setPublishError(
        err instanceof Error
          ? err.message
          : "Failed to save exam. Please try again.");
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Gemini PDF Upload Card */}
      <Card className="border-primary/25">
        <CardHeader className="overflow-hidden rounded-t-[calc(1rem-1px)] bg-gradient-to-r from-primary/10 via-white to-muted dark:via-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg">
                <Sparkles className="h-5 w-5 text-primary"/>
                Zero-Timeout 2,000+ MCQ Chunked PDF Extractor
              </CardTitle>
              <CardDescription>
                Browser-chunked parallel AI pipeline extracts 2,000+ MCQs,
                options A–D, and trailing Answer Keys with zero timeouts.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              {questions.length > 0 && (
                <Badge variant="success" className="font-mono">
                  {questions.length.toLocaleString()} MCQs Ready
                </Badge>
              )}
              <Badge variant="default">4x Parallel Chunks</Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file && !extracting) void handlePdfUpload(file);
            }}
            onClick={() => !extracting && fileInputRef.current?.click()}
            className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-[transform,opacity,background-color,border-color] sm:p-8 ${
              extracting
                ? "border-primary/45 bg-slate-50/90 dark:bg-slate-950/70" : dragging
                  ? "border-primary bg-primary/10 cursor-pointer " : "border-slate-300 bg-slate-50/70 hover:border-primary/45 cursor-pointer dark:border-slate-700 dark:bg-slate-950/50"}`}
          >
            <input
              ref={fileInputRef}
              type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handlePdfUpload(file);
                e.target.value = "";
              }}
            />

            {extracting ? (
              <CircularProgressRing
                percent={progress.percent}
                stageLabel={progress.stageLabel}
                extractedCount={progress.extractedCount}
                elapsedSeconds={elapsedSeconds}
                fileName={pdfFileName}
                onCancel={handleCancelUpload}
              />
            ) : (
              <div className="flex flex-col items-center gap-2.5">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
                  <FileUp className="h-6 w-6"/>
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Drop an exam PDF here or click to browse
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Supports 100 to 2,000+ MCQ digital or scanned PDFs with
                    automatic question-boundary chunking
                  </p>
                </div>
                {pdfFileName && (
                  <Badge variant="secondary" className="mt-1">
                    <FileText className="h-3.5 w-3.5"/>
                    Last file: {pdfFileName}
                  </Badge>
                )}
              </div>
            )}
          </div>

          {error && (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0"/>
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0"/>
              <span>{successMsg}</span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Exam Settings & Proctoring Policy */}
      <Card>
        <CardHeader>
          <CardTitle>Exam Settings & Proctoring Strictness</CardTitle>
          <CardDescription>
            Configure timer, passing grade, strike limits, and AI look-away
            grace period.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="exam-title">Exam Title</Label>
              <Input
                id="exam-title" placeholder="e.g. CS-301 Midterm Assessment" value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exam-desc">
                Instructions / Subject (Optional)
              </Label>
              <Input
                id="exam-desc" placeholder="Closed-book examination. Stay centered in camera." value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="exam-duration">Duration (Minutes)</Label>
              <Input
                id="exam-duration" type="number" min={1}
                max={360}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exam-passing">Passing Score (%)</Label>
              <Input
                id="exam-passing" type="number" min={1}
                max={100}
                value={passingScorePercent}
                onChange={(e) => setPassingScorePercent(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exam-strikes">Max Cheating Strikes</Label>
              <Input
                id="exam-strikes" type="number" min={1}
                max={20}
                value={maxStrikes}
                onChange={(e) => setMaxStrikes(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exam-grace">Gaze Grace Period (Sec)</Label>
              <Input
                id="exam-grace" type="number" min={1}
                max={15}
                value={gracePeriodSec}
                onChange={(e) => setGracePeriodSec(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-6 rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-950/50">
            <label className="flex items-center gap-3 text-sm font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
              <Switch
                checked={shuffleQuestions}
                onCheckedChange={setShuffleQuestions}
              />
              Shuffle Question Order Per Student
            </label>
            <label className="flex items-center gap-3 text-sm font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
              <Switch
                checked={shuffleOptions}
                onCheckedChange={setShuffleOptions}
              />
              Shuffle Option Order (A–D)
            </label>
          </div>

          <RetakePolicyControl
            value={retakePolicy}
            onChange={setRetakePolicy}
          />
        </CardContent>
      </Card>

      {/* Interactive Paginated Question Editor (25 questions per page) */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              Interactive Question Bank
            </h2>
            <Badge variant="success" className="font-mono text-xs">
              {questions.length.toLocaleString()} MCQs Ready
            </Badge>
            {questions.length > QUESTIONS_PER_PAGE && (
              <Badge variant="secondary" className="font-mono text-xs">
                Page {safePage} of {totalPages} (25 / page)
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {questions.length > 0 && (
              <div className="relative w-56 sm:w-64">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400"/>
                <Input
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setCurrentPage(1);
                    setJumpPageInput("1");
                  }}
                  placeholder="Search question or #number..." className="h-9 pl-8 text-xs"/>
              </div>
            )}
            <Button type="button" variant="outline" onClick={addBlankQuestion}>
              <Plus className="h-4 w-4"/>
              Add Question
            </Button>
          </div>
        </div>

        {/* Top Pagination Bar when > 25 questions */}
        {filteredQuestionEntries.length > QUESTIONS_PER_PAGE && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
            <span className="text-slate-600 dark:text-slate-400">
              Showing questions{" "}
              <strong className="font-mono text-slate-900 dark:text-white">
                {pageStartIdx + 1}–
                {Math.min(
                  pageStartIdx + QUESTIONS_PER_PAGE,
                  filteredQuestionEntries.length
                )}
              </strong>{" "}
              of{" "}
              <strong className="font-mono text-slate-900 dark:text-white">
                {filteredQuestionEntries.length.toLocaleString()}
              </strong>
            </span>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button" variant="outline" size="sm" disabled={safePage <= 1}
                onClick={() => goToPage(safePage - 1)}
              >
                <ChevronLeft className="h-3.5 w-3.5"/>
                Prev
              </Button>

              <div className="flex items-center gap-1.5">
                <span className="text-slate-500">Jump to page:</span>
                <Input
                  type="number" min={1}
                  max={totalPages}
                  value={jumpPageInput}
                  onChange={(e) => setJumpPageInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const parsed = Number.parseInt(jumpPageInput, 10);
                      if (Number.isFinite(parsed)) goToPage(parsed);
                    }
                  }}
                  className="h-8 w-16 px-2 text-center font-mono text-xs"/>
                <Button
                  type="button" variant="secondary" size="sm" onClick={() => {
                    const parsed = Number.parseInt(jumpPageInput, 10);
                    if (Number.isFinite(parsed)) goToPage(parsed);
                  }}
                >
                  Go
                </Button>
              </div>

              <Button
                type="button" variant="outline" size="sm" disabled={safePage >= totalPages}
                onClick={() => goToPage(safePage + 1)}
              >
                Next
                <ChevronRight className="h-3.5 w-3.5"/>
              </Button>
            </div>
          </div>
        )}

        {questions.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-12 text-center">
              <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
                No questions yet. Upload a PDF above or add questions manually.
              </p>
              <Button
                type="button" variant="default" onClick={addBlankQuestion}
                className="mt-4">
                <Plus className="h-4 w-4"/>
                Create First Question
              </Button>
            </CardContent>
          </Card>
        ) : visibleEntries.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-10 text-center">
              <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
                No questions match &ldquo;{searchQuery}&rdquo;.
              </p>
              <Button
                type="button" variant="outline" size="sm" onClick={() => setSearchQuery("")}
                className="mt-3">
                Clear Search
              </Button>
            </CardContent>
          </Card>
        ) : (
          visibleEntries.map(({ q, index: qIndex }) => (
            <Card key={q.id} className="transition-shadow hover:shadow-md">
              <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0 pb-3">
                <div className="flex items-center gap-2">
                  <Badge variant="default">Question {qIndex + 1}</Badge>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Correct: Option{" "}
                    {OPTION_LETTERS[q.correctOptionIndex] ?? "A"}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button" size="icon" variant="ghost" disabled={qIndex === 0}
                    onClick={() => moveQuestion(qIndex, -1)}
                    title="Move up">
                    <ArrowUp className="h-4 w-4"/>
                  </Button>
                  <Button
                    type="button" size="icon" variant="ghost" disabled={qIndex === questions.length - 1}
                    onClick={() => moveQuestion(qIndex, 1)}
                    title="Move down">
                    <ArrowDown className="h-4 w-4"/>
                  </Button>
                  <Button
                    type="button" size="icon" variant="ghost" onClick={() => removeQuestion(qIndex)}
                    title="Delete question" className="text-red-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40">
                    <Trash2 className="h-4 w-4"/>
                  </Button>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                <SharedContextEditor
                  contextTitle={q.contextTitle}
                  sharedContext={q.sharedContext}
                  contextGroupId={q.contextGroupId}
                  groupSize={
                    q.contextGroupId
                      ? (contextGroupCounts.get(q.contextGroupId) ?? 1)
                      : 1
                  }
                  remainingCount={Math.max(0, questions.length - 1 - qIndex)}
                  onChange={(next, syncGroup) =>
                    handleSharedContextChange(qIndex, next, syncGroup)
                  }
                  onApplyToNext={(count, payload) =>
                    handleApplySharedContextToNext(qIndex, count, payload)
                  }
                  onClear={(syncGroup) =>
                    handleClearSharedContext(qIndex, syncGroup)
                  }
                />

                <div className="space-y-1.5">
                  <Label>Question Stem</Label>
                  <Textarea
                    rows={2}
                    placeholder="Enter question text..." value={q.text}
                    onChange={(e) =>
                      updateQuestion(qIndex, { text: e.target.value })
                    }
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label>Answer Options</Label>
                    {q.options.length < 6 && (
                      <button
                        type="button" onClick={() => addOption(qIndex)}
                        className="text-xs font-medium text-primary hover:underline cursor-pointer">
                        + Add Option
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {q.options.map((opt, optIdx) => {
                      const isCorrect = q.correctOptionIndex === optIdx;
                      return (
                        <div
                          key={optIdx}
                          className={`flex items-center gap-2 rounded-xl border p-2 transition-colors ${
                            isCorrect
                              ? "border-emerald-400 bg-emerald-50/70 dark:border-emerald-700 dark:bg-emerald-950/30" : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950"}`}
                        >
                          <button
                            type="button" onClick={() =>
                              updateQuestion(qIndex, {
                                correctOptionIndex: optIdx,
                              })
                            }
                            title="Mark as correct option" className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                              isCorrect
                                ? "bg-emerald-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"}`}
                          >
                            {OPTION_LETTERS[optIdx] ?? optIdx + 1}
                          </button>
                          <Input
                            value={opt}
                            placeholder={`Option ${OPTION_LETTERS[optIdx] ?? optIdx + 1}`}
                            onChange={(e) =>
                              updateOption(qIndex, optIdx, e.target.value)
                            }
                            className="h-8 border-0 bg-transparent px-1.5 shadow-none focus-visible:ring-0"/>
                          {q.options.length > 2 && (
                            <button
                              type="button" onClick={() => removeOption(qIndex, optIdx)}
                              className="rounded p-1 text-slate-400 hover:text-red-500 cursor-pointer" title="Remove option">
                              <Trash2 className="h-3.5 w-3.5"/>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label>Explanation (Optional)</Label>
                  <Input
                    placeholder="Brief rationale shown in analytics or review..." value={q.explanation ?? ""}
                    onChange={(e) =>
                      updateQuestion(qIndex, { explanation: e.target.value })
                    }
                  />
                </div>
              </CardContent>
            </Card>
          ))
        )}

        {/* Bottom Pagination Bar when > 25 questions */}
        {filteredQuestionEntries.length > QUESTIONS_PER_PAGE && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
            <span className="font-mono text-slate-600 dark:text-slate-400">
              Page {safePage} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button" variant="outline" size="sm" disabled={safePage <= 1}
                onClick={() => goToPage(safePage - 1)}
              >
                <ChevronLeft className="h-3.5 w-3.5"/>
                Previous 25
              </Button>
              <Button
                type="button" variant="outline" size="sm" disabled={safePage >= totalPages}
                onClick={() => goToPage(safePage + 1)}
              >
                Next 25
                <ChevronRight className="h-3.5 w-3.5"/>
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Sticky Action Bar */}
      <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] z-20 space-y-3 rounded-2xl border border-slate-200/90 bg-white/90 p-4 shadow-[0_12px_32px_-12px_rgba(15,23,42,0.18)] glass-chrome dark:border-slate-800/90 dark:bg-slate-900/90 lg:bottom-4">
        {publishError && (
          <div
            role="alert" className="flex items-start gap-2.5 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/60 dark:text-rose-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0"/>
            <span>{publishError}</span>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <strong className="font-mono text-slate-800 dark:text-slate-200">
              {questions.length.toLocaleString()}
            </strong>{" "}
            questions • {durationMinutes} mins • Max {maxStrikes} strikes •{" "}
            {gracePeriodSec}s grace
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              type="button" variant="outline" disabled={saving || extracting}
              onClick={() => void handleSaveExam("draft")}
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin"/>
              ) : (
                <Save className="h-4 w-4"/>
              )}
              {saving
                ? `Saving ${questions.length.toLocaleString()} MCQs...`
                : "Save as Draft"}
            </Button>
            <Button
              type="button" disabled={saving || extracting}
              onClick={() => void handleSaveExam("published")}
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin"/>
              ) : (
                <Send className="h-4 w-4"/>
              )}
              {saving
                ? `Publishing ${questions.length.toLocaleString()} MCQs...`
                : "Publish Exam Now"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
