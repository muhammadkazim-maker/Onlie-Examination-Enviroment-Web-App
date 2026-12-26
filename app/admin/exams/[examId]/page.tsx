"use client";

import { resilientFetch } from "@/lib/utils/resilient-fetch";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  CalendarClock,
  Clock,
  Edit3,
  Loader2,
  UserCheck,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { AdminViolationsPanel } from "@/components/admin/admin-violations-panel";
import { useAuth } from "@/components/providers/auth-provider";
import { ExamPublisher } from "@/components/teacher/exam-publisher";
import { ExamAnalyticsPanel } from "@/components/teacher/teacher-analytics-panels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDurationReadable, normalizeQuestionToPortal } from "@/lib/exam-grading";
import {
  evaluateExamScheduleWindow,
  resolveExamOwnerTeacherName,
} from "@/lib/exam-scheduling";
import { formatDateTime } from "@/lib/utils";
import type { ExamDoc } from "@/types/exam";
import type { PortalAttempt, PortalExam } from "@/types/teacher-portal";

function toPortalExam(doc: ExamDoc): PortalExam {
  const questions = (doc.questions ?? []).map((q, idx) =>
    normalizeQuestionToPortal(q, idx)
  );
  return {
    ...doc,
    status: doc.status ?? "published",
    subject: doc.subject || "General",
    syllabus: doc.syllabus || "",
    assignedClassIds: doc.assignedClassIds ?? [],
    assignedStudentIds: doc.assignedStudentIds ?? [],
    totalMarks:
      doc.totalMarks ?? questions.reduce((s, q) => s + (q.marks || 1), 0),
    mcqCount: questions.filter((q) => q.type !== "written").length,
    writtenCount: questions.filter((q) => q.type === "written").length,
    needsReviewCount: questions.filter((q) => q.reviewStatus === "needs_review")
      .length,
    shuffleQuestions: Boolean(doc.shuffleQuestions),
    shuffleOptions: Boolean(doc.shuffleOptions),
    securitySettings: doc.securitySettings ?? {
      enableVoiceDetection: true,
      enableInFrameFace: true,
      enableFaceTurn: true,
      enableMultiplePeople: true,
      enableUnauthorizedAccess: true,
    },
    resultReleasePolicy: doc.resultReleasePolicy ?? "mcq_immediate_final_manual",
    questions,
  };
}

function AdminExamDetailInner() {
  const params = useParams<{ examId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const examId = params?.examId ?? "";
  const { getIdToken } = useAuth();

  const [exam, setExam] = React.useState<PortalExam | null>(null);
  const [attempts, setAttempts] = React.useState<PortalAttempt[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [manualEditing, setManualEditing] = React.useState(false);
  const [reloadTick, setReloadTick] = React.useState(0);
  const editing = manualEditing || searchParams?.get("edit") === "1";

  React.useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const token = await getIdToken();
        if (!token) return;
        const headers = { Authorization: `Bearer ${token}` };

        const [exRes, grRes] = await Promise.all([
          resilientFetch(
            `/api/admin/exams?examId=${encodeURIComponent(examId)}&includeQuestions=1`,
            { headers, cache: "no-store" }
          ),
          resilientFetch("/api/teacher/grand-records", { headers, cache: "no-store" }),
        ]);

        if (!exRes.ok) {
          throw new Error("Failed to load examination.");
        }
        const exJson = (await exRes.json()) as { exams?: ExamDoc[] };
        const found = (exJson.exams ?? []).find((e) => e.id === examId);
        if (!found) {
          throw new Error("Examination not found.");
        }

        if (active) {
          setExam(toPortalExam(found));
          if (grRes.ok) {
            const grJson = (await grRes.json()) as {
              attempts?: PortalAttempt[];
            };
            setAttempts(
              (grJson.attempts ?? []).filter((a) => a.examId === examId)
            );
          }
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error ? err.message : "Failed to load examination.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [examId, getIdToken, reloadTick]);

  if (loading) {
    return (
      <AdminShell
        title="Loading Examination..." breadcrumbs={[
          { label: "Overview", href: "/admin"},
          { label: "Exams", href: "/admin/exams"},
          { label: "Inspect"},
        ]}
      >
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-primary"/>
        </div>
      </AdminShell>
    );
  }

  if (error || !exam) {
    return (
      <AdminShell
        title="Examination Unavailable" breadcrumbs={[
          { label: "Overview", href: "/admin"},
          { label: "Exams", href: "/admin/exams"},
          { label: "Unavailable"},
        ]}
      >
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
          {error || "Examination not found."}
        </div>
      </AdminShell>
    );
  }

  if (editing) {
    return (
      <AdminShell
        title={`Edit Exam: ${exam.title}`}
        subtitle="Update questions, schedule window, or security settings. Original teacher attribution is preserved by default." breadcrumbs={[
          { label: "Overview", href: "/admin"},
          { label: "Exams", href: "/admin/exams"},
          { label: exam.title },
        ]}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setManualEditing(false);
              router.replace(`/admin/exams/${exam.id}`);
            }}
          >
            Cancel Edit
          </Button>
        }
      >
        <ExamPublisher
          initialExam={exam}
          adminDelegationMode
          redirectBasePath="/admin/exams"
          onSaved={() => {
            setManualEditing(false);
            setReloadTick((n) => n + 1);
            router.replace(`/admin/exams/${exam.id}`);
          }}
        />
      </AdminShell>
    );
  }

  const win = evaluateExamScheduleWindow(exam);
  const ownerName = resolveExamOwnerTeacherName(exam) || "Faculty";

  return (
    <AdminShell
      title={exam.title}
      subtitle={`${exam.subject} · ${formatDurationReadable(exam.durationMinutes)} · Owner: ${ownerName}`}
      breadcrumbs={[
        { label: "Overview", href: "/admin"},
        { label: "Exams", href: "/admin/exams"},
        { label: exam.title },
      ]}
      actions={
        <div className="flex items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href="/admin/exams">
              <ArrowLeft className="h-4 w-4"/>
              All Exams
            </Link>
          </Button>
          <Button
            type="button" size="sm" onClick={() => setManualEditing(true)}
            className="bg-primary text-white hover:bg-primary-hover">
            <Edit3 className="h-4 w-4"/>
            Edit Exam / Schedule
          </Button>
        </div>
      }
    >
      <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4 dark:border-white/[0.10] dark:bg-background">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={
                win.windowState === "available" ? "success" : win.windowState === "scheduled" ? "warning" : win.windowState === "expired" ? "destructive" : "secondary"}
            >
              {win.label}
            </Badge>
            {exam.publishedOnBehalfOfTeacher && (
              <Badge variant="outline">Published by Admin</Badge>
            )}
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
              <UserCheck className="h-3.5 w-3.5 text-primary"/>
              Responsible Teacher: {ownerName}
            </span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 tabular-nums dark:text-slate-400">
            <CalendarClock className="h-3.5 w-3.5"/>
            {exam.scheduledAt
              ? `Starts ${formatDateTime(exam.scheduledAt)}`
              : "Opened immediately"}
            {" · "}
            {exam.scheduledEndAt
              ? `Expires ${formatDateTime(exam.scheduledEndAt)}`
              : "No expiry"}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 border-t border-slate-100 pt-4 dark:border-white/[0.08] tabular-nums">
          <div>
            <p className="text-xs text-slate-500">Duration</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white flex items-center gap-1">
              <Clock className="h-4 w-4 text-primary"/>
              {formatDurationReadable(exam.durationMinutes)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Questions</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">
              {exam.questions.length} ({exam.mcqCount} MCQ / {exam.writtenCount}{" "}
              Written)
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Total Marks</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">
              {exam.totalMarks}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Attempts Logged</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">
              {attempts.length}
            </p>
          </div>
        </div>
      </section>

      <ExamAnalyticsPanel
        exam={exam}
        attempts={attempts}
        totalAssignedCount={exam.assignedStudentIds.length}
      />

      <AdminViolationsPanel
        fixedExamId={exam.id}
        compact
        title="Exam Violations & Evidence Snapshots"
        subtitle={`Proctoring violations logged for "${exam.title}" (Owner: ${ownerName}). Snapshots load strictly on demand when clicked.`}
      />
    </AdminShell>
  );
}

export default function AdminExamDetailPage() {
  return (
    <React.Suspense
      fallback={
        <AdminShell
          title="Loading Examination..."
          breadcrumbs={[
            { label: "Overview", href: "/admin" },
            { label: "Exams", href: "/admin/exams" },
            { label: "Inspect" },
          ]}
        >
          <div className="flex items-center justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        </AdminShell>
      }
    >
      <AdminExamDetailInner />
    </React.Suspense>
  );
}
