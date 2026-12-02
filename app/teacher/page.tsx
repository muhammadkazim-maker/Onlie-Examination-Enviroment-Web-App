"use client";

import * as React from "react";
import Link from "next/link";
import {
  BarChart3,
  BookOpenCheck,
  Clock,
  Copy,
  Edit3,
  FileUp,
  Loader2,
  Plus,
  Radio,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  createOrUpdateExam,
  deleteExam,
  subscribeTeacherExams,
} from "@/lib/firebase-db";
import { formatDateTime } from "@/lib/utils";
import type { ExamDoc } from "@/types/exam";

export default function TeacherOverviewPage() {
  const { profile, isConfigured } = useAuth();
  const [exams, setExams] = React.useState<ExamDoc[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!profile || !isConfigured) {
      return;
    }
    const unsub = subscribeTeacherExams(
      profile.uid,
      (list) => {
        setExams(list);
        setLoading(false);
      },
      (err) => {
        setActionError(err.message);
        setLoading(false);
      }
    );
    return () => unsub();
  }, [profile, isConfigured]);

  const effectiveLoading = Boolean(profile && isConfigured) && loading;

  const publishedCount = exams.filter((e) => e.status === "published").length;
  const draftCount = exams.filter((e) => e.status === "draft").length;
  const totalQuestions = exams.reduce((acc, e) => acc + e.questions.length, 0);

  const togglePublish = async (exam: ExamDoc) => {
    setActionError(null);
    const nextStatus = exam.status === "published" ? "draft" : "published";
    try {
      await createOrUpdateExam({ ...exam, status: nextStatus }, false);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to update exam status."
      );
    }
  };

  const handleDelete = async (examId: string) => {
    if (!window.confirm("Delete this exam permanently? Attempts remain archived.")) {
      return;
    }
    setActionError(null);
    try {
      await deleteExam(examId);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to delete exam."
      );
    }
  };

  const copyStudentLink = (examId: string) => {
    const url = `${window.location.origin}/student/exam/${examId}`;
    navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedId(examId);
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <TeacherShell
      title="Faculty Exam Dashboard"
      subtitle="Create assessments from PDFs, configure AI proctoring, and monitor live rooms"
      actions={
        <Button asChild size="sm">
          <Link href="/teacher/create">
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">New PDF Exam</span>
            <span className="sm:hidden">New</span>
          </Link>
        </Button>
      }
    >
      {/* KPI Cards */}
      {actionError && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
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
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {[
          {
            label: "Total Exams",
            value: exams.length,
            icon: BookOpenCheck,
            tone: "text-indigo-600 bg-indigo-50 dark:bg-indigo-950/60 dark:text-indigo-400",
          },
          {
            label: "Published Live",
            value: publishedCount,
            icon: Radio,
            tone: "text-emerald-600 bg-emerald-50 dark:bg-emerald-950/60 dark:text-emerald-400",
          },
          {
            label: "Drafts",
            value: draftCount,
            icon: Edit3,
            tone: "text-amber-600 bg-amber-50 dark:bg-amber-950/60 dark:text-amber-400",
          },
          {
            label: "Question Bank",
            value: totalQuestions,
            icon: FileUp,
            tone: "text-violet-600 bg-violet-50 dark:bg-violet-950/60 dark:text-violet-400",
          },
        ].map((stat) => (
          <Card key={stat.label}>
            <CardContent className="flex items-center justify-between p-4 sm:p-5">
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {stat.label}
                </p>
                <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">
                  {stat.value}
                </p>
              </div>
              <div
                className={`flex h-10 w-10 items-center justify-center rounded-xl ${stat.tone}`}
              >
                <stat.icon className="h-5 w-5" />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Exam List */}
      {effectiveLoading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        </div>
      ) : exams.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
              <FileUp className="h-7 w-7" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
              No exams created yet
            </h2>
            <p className="mt-1 max-w-md text-sm text-slate-500 dark:text-slate-400">
              Upload an MCQ PDF to extract questions automatically using Gemini
              AI, or build a custom exam from scratch.
            </p>
            <Button asChild className="mt-5">
              <Link href="/teacher/create">
                <Plus className="h-4 w-4" />
                Create Your First Exam
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {exams.map((exam) => (
            <Card
              key={exam.id}
              className="flex flex-col justify-between transition-all hover:shadow-md"
            >
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-2">
                  <Badge
                    variant={
                      exam.status === "published" ? "success" : "warning"
                    }
                  >
                    {exam.status === "published" ? "Published" : "Draft"}
                  </Badge>
                  <span className="text-[11px] text-slate-400">
                    {formatDateTime(exam.createdAt)}
                  </span>
                </div>
                <CardTitle className="mt-2 line-clamp-2 text-base">
                  {exam.title}
                </CardTitle>
                <CardDescription className="line-clamp-2 text-xs">
                  {exam.description || "AI-proctored multiple-choice exam"}
                </CardDescription>
              </CardHeader>

              <CardContent className="space-y-3 pb-4">
                <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-2.5 text-center dark:bg-slate-950">
                  <div>
                    <p className="text-[11px] text-slate-500">Questions</p>
                    <p className="text-sm font-bold text-slate-900 dark:text-white">
                      {exam.questions.length}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 flex items-center justify-center gap-1">
                      <Clock className="h-3 w-3" /> Mins
                    </p>
                    <p className="text-sm font-bold text-slate-900 dark:text-white">
                      {exam.durationMinutes}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 flex items-center justify-center gap-1">
                      <ShieldAlert className="h-3 w-3" /> Strikes
                    </p>
                    <p className="text-sm font-bold text-slate-900 dark:text-white">
                      {exam.maxStrikes}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => togglePublish(exam)}
                    className="flex-1"
                  >
                    {exam.status === "published" ? "Move to Draft" : "Publish"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => copyStudentLink(exam.id)}
                    title="Copy direct exam link"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedId === exam.id ? "Copied" : "Link"}
                  </Button>
                </div>
              </CardContent>

              <CardFooter className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                <div className="flex items-center gap-1.5">
                  <Button asChild size="sm" variant="secondary">
                    <Link href={`/teacher/exams/${exam.id}`}>
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit
                    </Link>
                  </Button>
                  <Button asChild size="sm" variant="default">
                    <Link href={`/teacher/war-room?examId=${exam.id}`}>
                      <Radio className="h-3.5 w-3.5" />
                      War Room
                    </Link>
                  </Button>
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/teacher/results?examId=${exam.id}`}>
                      <BarChart3 className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => handleDelete(exam.id)}
                  className="h-8.5 w-8.5 text-red-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                  title="Delete exam"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </CardFooter>
            </Card>
          ))}
        </div>
      )}
    </TeacherShell>
  );
}
