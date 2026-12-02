"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  FileText,
  FileUp,
  Loader2,
  Plus,
  Save,
  Send,
  Sparkles,
  Trash2,
  AlertCircle,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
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
import { generateId } from "@/lib/utils";
import type { ExamDoc, ExamQuestion } from "@/types/exam";

interface PdfExamEditorProps {
  initialExam?: ExamDoc | null;
}

const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F"];

export function PdfExamEditor({ initialExam }: PdfExamEditorProps) {
  const router = useRouter();
  const { profile } = useAuth();
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const [examId] = React.useState(() => initialExam?.id ?? generateId("exam"));
  const [title, setTitle] = React.useState(initialExam?.title ?? "");
  const [description, setDescription] = React.useState(
    initialExam?.description ?? ""
  );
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
  const [questions, setQuestions] = React.useState<ExamQuestion[]>(
    initialExam?.questions ?? []
  );

  const [dragging, setDragging] = React.useState(false);
  const [extracting, setExtracting] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [pdfFileName, setPdfFileName] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [publishError, setPublishError] = React.useState<string | null>(null);
  const [successMsg, setSuccessMsg] = React.useState<string | null>(null);

  const handlePdfUpload = async (file: File) => {
    setError(null);
    setPublishError(null);
    setSuccessMsg(null);
    setPdfFileName(file.name);
    setExtracting(true);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch("/api/exams/parse-pdf", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "PDF parsing failed.");
      }

      if (data.examTitle && !title.trim()) {
        setTitle(data.examTitle);
      }
      if (Array.isArray(data.questions) && data.questions.length > 0) {
        const sanitizedQuestions = JSON.parse(
          JSON.stringify(
            data.questions.map((q: ExamQuestion) => ({
              id: q.id || generateId("q"),
              text: String(q.text ?? "").trim(),
              options: Array.isArray(q.options)
                ? q.options.map((o) => String(o ?? "").trim())
                : ["", ""],
              correctOptionIndex: Number.isInteger(q.correctOptionIndex)
                ? q.correctOptionIndex
                : 0,
              explanation: q.explanation ? String(q.explanation).trim() : null,
            }))
          )
        ) as ExamQuestion[];

        setQuestions((prev) =>
          prev.length === 0 ? sanitizedQuestions : [...prev, ...sanitizedQuestions]
        );
        setSuccessMsg(
          `Extracted ${sanitizedQuestions.length} MCQs from ${file.name} via ${data.model}. Review and edit below before publishing.`
        );
      } else {
        setError("Gemini did not detect any MCQ items in this PDF.");
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to parse PDF. Verify GEMINI_API_KEY in .env.local."
      );
    } finally {
      setExtracting(false);
    }
  };

  const addBlankQuestion = () => {
    setQuestions((prev) => [
      ...prev,
      {
        id: generateId("q"),
        text: "",
        options: ["", "", "", ""],
        correctOptionIndex: 0,
        explanation: "",
      },
    ]);
  };

  const updateQuestion = (index: number, patch: Partial<ExamQuestion>) => {
    setQuestions((prev) =>
      prev.map((q, idx) => (idx === index ? { ...q, ...patch } : q))
    );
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

  const handleSaveExam = async (targetStatus: "draft" | "published") => {
    setPublishError(null);
    setSuccessMsg(null);

    if (!profile) {
      setPublishError(
        "Validation Error: You must be signed in as a teacher to save or publish an exam."
      );
      return;
    }
    if (!title.trim()) {
      setPublishError(
        "Validation Error: Exam Title is required before saving or publishing."
      );
      document.getElementById("exam-title")?.focus();
      return;
    }
    if (questions.length === 0) {
      setPublishError(
        "Validation Error: Add or extract at least 1 multiple-choice question before publishing."
      );
      return;
    }

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!q.text.trim()) {
        setPublishError(
          `Validation Error: Question #${i + 1} is missing its question text.`
        );
        return;
      }
      if (q.options.some((o) => !o.trim())) {
        setPublishError(
          `Validation Error: Question #${i + 1} has an empty answer option.`
        );
        return;
      }
      if (
        !Number.isInteger(q.correctOptionIndex) ||
        q.correctOptionIndex < 0 ||
        q.correctOptionIndex >= q.options.length
      ) {
        setPublishError(
          `Validation Error: Question #${i + 1} must have a valid correct answer option selected.`
        );
        return;
      }
    }

    const sanitizedPayload = JSON.parse(
      JSON.stringify({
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
        questions: questions.map((q) => ({
          id: q.id || generateId("q"),
          text: q.text.trim(),
          options: q.options.map((o) => o.trim()),
          correctOptionIndex: Number(q.correctOptionIndex),
          explanation: q.explanation?.trim() ?? "",
        })),
      })
    ) as Omit<ExamDoc, "createdAt" | "updatedAt">;

    setSaving(true);
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        createOrUpdateExam(sanitizedPayload, !initialExam),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () =>
              reject(
                new Error(
                  "Publish timed out after 20 seconds. Check your internet connection, Firestore database setup, and security rules."
                )
              ),
            20_000
          );
        }),
      ]);
      router.push("/teacher");
    } catch (err) {
      console.error("Failed to publish/save exam:", err);
      setPublishError(
        err instanceof Error
          ? err.message
          : "Failed to save exam to Firestore. Please try again."
      );
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Gemini PDF Upload Card */}
      <Card className="overflow-hidden border-indigo-200/80 dark:border-indigo-900/50">
        <CardHeader className="bg-gradient-to-r from-indigo-50/80 via-white to-violet-50/60 dark:from-indigo-950/30 dark:via-slate-900 dark:to-violet-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg">
                <Sparkles className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
                Gemini AI PDF-to-MCQ Extractor
              </CardTitle>
              <CardDescription>
                Upload any question paper PDF and Gemini extracts questions,
                options A–D, answer keys, and explanations into strict JSON.
              </CardDescription>
            </div>
            <Badge variant="default">gemini-4-hydrogen</Badge>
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
              if (file) handlePdfUpload(file);
            }}
            onClick={() => !extracting && fileInputRef.current?.click()}
            className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-all cursor-pointer sm:p-8 ${
              dragging
                ? "border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40"
                : "border-slate-300 bg-slate-50/70 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-950/50"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handlePdfUpload(file);
                e.target.value = "";
              }}
            />

            {extracting ? (
              <div className="flex flex-col items-center gap-3">
                <Loader2 className="h-10 w-10 animate-spin text-indigo-600 dark:text-indigo-400" />
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Analyzing {pdfFileName} with Gemini AI...
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Structuring questions, choices, and answer key schema
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2.5">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-400">
                  <FileUp className="h-6 w-6" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Drop an exam PDF here or click to browse
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Supports scanned or digital MCQ PDFs up to 25 MB
                  </p>
                </div>
                {pdfFileName && (
                  <Badge variant="secondary" className="mt-1">
                    <FileText className="h-3.5 w-3.5" />
                    Last file: {pdfFileName}
                  </Badge>
                )}
              </div>
            )}
          </div>

          {error && (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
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
                id="exam-title"
                placeholder="e.g. CS-301 Midterm Assessment"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exam-desc">Instructions / Subject (Optional)</Label>
              <Input
                id="exam-desc"
                placeholder="Closed-book examination. Stay centered in camera."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="exam-duration">Duration (Minutes)</Label>
              <Input
                id="exam-duration"
                type="number"
                min={1}
                max={360}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exam-passing">Passing Score (%)</Label>
              <Input
                id="exam-passing"
                type="number"
                min={1}
                max={100}
                value={passingScorePercent}
                onChange={(e) => setPassingScorePercent(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exam-strikes">Max Cheating Strikes</Label>
              <Input
                id="exam-strikes"
                type="number"
                min={1}
                max={20}
                value={maxStrikes}
                onChange={(e) => setMaxStrikes(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exam-grace">Gaze Grace Period (Sec)</Label>
              <Input
                id="exam-grace"
                type="number"
                min={1}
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
        </CardContent>
      </Card>

      {/* Interactive Question Editor */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              Interactive Question Bank ({questions.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Select the green radio button next to the correct answer option
              for each question.
            </p>
          </div>
          <Button type="button" variant="outline" onClick={addBlankQuestion}>
            <Plus className="h-4 w-4" />
            Add Question
          </Button>
        </div>

        {questions.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-12 text-center">
              <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
                No questions yet. Upload a PDF above or add questions manually.
              </p>
              <Button
                type="button"
                variant="default"
                onClick={addBlankQuestion}
                className="mt-4"
              >
                <Plus className="h-4 w-4" />
                Create First Question
              </Button>
            </CardContent>
          </Card>
        ) : (
          questions.map((q, qIndex) => (
            <Card key={q.id} className="transition-shadow hover:shadow-md">
              <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0 pb-3">
                <div className="flex items-center gap-2">
                  <Badge variant="default">Question {qIndex + 1}</Badge>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Correct: Option {OPTION_LETTERS[q.correctOptionIndex] ?? "A"}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={qIndex === 0}
                    onClick={() => moveQuestion(qIndex, -1)}
                    title="Move up"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={qIndex === questions.length - 1}
                    onClick={() => moveQuestion(qIndex, 1)}
                    title="Move down"
                  >
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={() => removeQuestion(qIndex)}
                    title="Delete question"
                    className="text-red-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <Label>Question Stem</Label>
                  <Textarea
                    rows={2}
                    placeholder="Enter question text..."
                    value={q.text}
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
                        type="button"
                        onClick={() => addOption(qIndex)}
                        className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer"
                      >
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
                              ? "border-emerald-400 bg-emerald-50/70 dark:border-emerald-700 dark:bg-emerald-950/30"
                              : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              updateQuestion(qIndex, {
                                correctOptionIndex: optIdx,
                              })
                            }
                            title="Mark as correct option"
                            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                              isCorrect
                                ? "bg-emerald-600 text-white"
                                : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                            }`}
                          >
                            {OPTION_LETTERS[optIdx] ?? optIdx + 1}
                          </button>
                          <Input
                            value={opt}
                            placeholder={`Option ${OPTION_LETTERS[optIdx] ?? optIdx + 1}`}
                            onChange={(e) =>
                              updateOption(qIndex, optIdx, e.target.value)
                            }
                            className="h-8 border-0 bg-transparent px-1.5 shadow-none focus-visible:ring-0"
                          />
                          {q.options.length > 2 && (
                            <button
                              type="button"
                              onClick={() => removeOption(qIndex, optIdx)}
                              className="rounded p-1 text-slate-400 hover:text-red-500 cursor-pointer"
                              title="Remove option"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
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
                    placeholder="Brief rationale shown in analytics or review..."
                    value={q.explanation ?? ""}
                    onChange={(e) =>
                      updateQuestion(qIndex, { explanation: e.target.value })
                    }
                  />
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      {/* Sticky Action Bar */}
      <div className="sticky bottom-16 z-20 space-y-3 rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-lg backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95 lg:bottom-4">
        {publishError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900/70 dark:bg-red-950/60 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{publishError}</span>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            <strong className="text-slate-800 dark:text-slate-200">
              {questions.length}
            </strong>{" "}
            questions • {durationMinutes} mins • Max {maxStrikes} strikes •{" "}
            {gracePeriodSec}s grace
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => handleSaveExam("draft")}
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              Save as Draft
            </Button>
            <Button
              type="button"
              disabled={saving}
              onClick={() => handleSaveExam("published")}
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              {saving ? "Publishing..." : "Publish Exam Now"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
