"use client";

import * as React from "react";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import {
  Award,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
  Users,
  XCircle,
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
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AnimatedSelect } from "@/components/ui/animated-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  getAttemptById,
  getAttemptViolations,
  getExamById,
  getViolationSnapshot,
  subscribeExamAttempts,
  subscribeTeacherExams,
} from "@/lib/firebase-db";
import { formatDateTime } from "@/lib/utils";
import {
  isAttemptTerminated,
  VIOLATION_LABELS,
  type ExamAttempt,
  type ExamDoc,
  type ViolationDoc,
} from "@/types/exam";

function csvEscape(value: unknown): string {
  const str = String(value ?? "");
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function ResultsAnalyticsContent() {
  const searchParams = useSearchParams();
  const initialExamId = searchParams.get("examId") ?? "";
  const { profile, isConfigured, getIdToken } = useAuth();
  const [snapshotMap, setSnapshotMap] = React.useState<Record<string, string | null>>({});
  const [loadingSnapId, setLoadingSnapId] = React.useState<string | null>(null);
  const blobUrlsRef = React.useRef<string[]>([]);

  React.useEffect(() => {
    const urls = blobUrlsRef.current;
    return () => {
      urls.forEach((u) => {
        try {
          URL.revokeObjectURL(u);
        } catch {
          // ignore
        }
      });
    };
  }, []);

  const handleLoadSnapshot = React.useCallback(
    async (violationId: string) => {
      if (loadingSnapId === violationId) return;
      setLoadingSnapId(violationId);
      try {
        const token = await getIdToken().catch(() => null);
        const url = await getViolationSnapshot(violationId, token);
        if (url && url.startsWith("blob:")) {
          blobUrlsRef.current.push(url);
        }
        setSnapshotMap((prev) => ({ ...prev, [violationId]: url }));
      } catch {
        setSnapshotMap((prev) => ({ ...prev, [violationId]: null }));
      } finally {
        setLoadingSnapId((curr) => (curr === violationId ? null : curr));
      }
    },
    [getIdToken, loadingSnapId]
  );

  const [exams, setExams] = React.useState<ExamDoc[]>([]);
  const [selectedExamId, setSelectedExamId] = React.useState(initialExamId);
  const [attempts, setAttempts] = React.useState<ExamAttempt[]>([]);
  const [loading, setLoading] = React.useState(true);

  const [selectedAttempt, setSelectedAttempt] =
    React.useState<ExamAttempt | null>(null);
  const [attemptViolations, setAttemptViolations] = React.useState<
    ViolationDoc[]
  >([]);
  const [loadingViolations, setLoadingViolations] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [refreshTick, setRefreshTick] = React.useState(0);
  const [refreshing, setRefreshing] = React.useState(false);
  const profileUid = profile?.uid ?? "";

  const handleRefresh = React.useCallback(() => {
    if (!profileUid || !isConfigured) return;
    setActionError(null);
    setRefreshing(true);
    setRefreshTick((t) => t + 1);
  }, [profileUid, isConfigured]);

  React.useEffect(() => {
    if (!profileUid || !isConfigured) {
      return;
    }
    const force = refreshTick > 0;
    const unsub = subscribeTeacherExams(
      profileUid,
      (list) => {
        setExams(list);
        setSelectedExamId((prev) => {
          if (prev && list.some((e) => e.id === prev)) return prev;
          return list[0]?.id ?? "";
        });
        setLoading(false);
        if (!list.length) setRefreshing(false);
      },
      (err) => {
        setActionError(err.message);
        setLoading(false);
        setRefreshing(false);
      },
      { force }
    );
    return () => unsub();
  }, [profileUid, isConfigured, refreshTick]);

  React.useEffect(() => {
    if (!selectedExamId || !isConfigured) {
      return;
    }
    const force = refreshTick > 0;
    const unsub = subscribeExamAttempts(
      selectedExamId,
      (list) => {
        setAttempts(list);
        setRefreshing(false);
      },
      (err) => {
        setActionError(err.message);
        setRefreshing(false);
      },
      { force }
    );
    return () => unsub();
  }, [selectedExamId, isConfigured, refreshTick]);

  const effectiveLoading = Boolean(profileUid && isConfigured) && loading;
  const displayedAttempts =
    selectedExamId && isConfigured ? attempts : [];
  const selectedExam = exams.find((e) => e.id === selectedExamId);

  const completedAttempts = displayedAttempts.filter(
    (a) => a.status !== "in_progress");
  const avgScore =
    completedAttempts.length > 0
      ? Math.round(
          completedAttempts.reduce((acc, a) => acc + (a.score ?? 0), 0) /
            completedAttempts.length
        )
      : 0;
  const passCount = completedAttempts.filter((a) => a.passed).length;
  const passRate =
    completedAttempts.length > 0
      ? Math.round((passCount / completedAttempts.length) * 100)
      : 0;
  const terminatedCount = displayedAttempts.filter((a) =>
    isAttemptTerminated(a.status)
  ).length;

  const [fullExamDetails, setFullExamDetails] = React.useState<ExamDoc | null>(null);

  const inspectAttempt = async (attempt: ExamAttempt) => {
    setSelectedAttempt(attempt);
    setLoadingViolations(true);
    setActionError(null);
    try {
      const [list, loadedExam, fullAttempt] = await Promise.all([
        getAttemptViolations(attempt.id),
        selectedExam && selectedExam.questions.length === 0
          ? getExamById(selectedExam.id).catch(() => null)
          : Promise.resolve(null),
        Object.keys(attempt.answers ?? {}).length === 0
          ? getAttemptById(attempt.id).catch(() => null)
          : Promise.resolve(null),
      ]);
      setAttemptViolations(list);
      if (loadedExam) {
        setFullExamDetails(loadedExam);
      }
      if (fullAttempt) {
        setSelectedAttempt(fullAttempt);
      }
    } catch (err) {
      setAttemptViolations([]);
      setActionError(
        err instanceof Error ? err.message : "Failed to load violation log.");
    } finally {
      setLoadingViolations(false);
    }
  };

  const detailExam =
    fullExamDetails && fullExamDetails.id === selectedExamId
      ? fullExamDetails
      : selectedExam;

  const handleExportCsv = () => {
    if (!selectedExam || displayedAttempts.length === 0) return;

    const headers = [
    "Student Name",
    "Email",
    "Student ID",
    "Attempt ID",
    "Status",
    "Score (%)",
    "Correct Answers",
    "Total Questions",
    "Passed",
    "Strikes",
    "Started At",
    "Submitted At",
    "Termination Reason",
    ];

    const rows = displayedAttempts.map((a) => [
      a.studentName || "",
      a.studentEmail || "",
      a.studentId,
      a.id,
      a.status,
      a.score ?? 0,
      a.correctCount ?? 0,
      a.totalQuestions ??
        selectedExam.questionCount ??
        selectedExam.questions.length,
      a.passed ? "Yes" : "No",
      a.strikeCount ?? 0,
      formatDateTime(a.startedAt),
      formatDateTime(a.submittedAt),
      a.terminationReason || a.terminatedReason || "",
    ]);

    const csvString = [
      headers.map(csvEscape).join(","),
      ...rows.map((r) => r.map(csvEscape).join(",")),
    ].join("\r\n");

    const blob = new Blob([csvString], { type: "text/csv;charset=utf-8;"});
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const slug = selectedExam.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " -")
      .replace(/^-|-$/g, "");
    link.href = url;
    link.download = `${slug || "exam"}-results.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <TeacherShell
      title="Results & Integrity Analytics" subtitle="Auto-graded scoreboards, per-question breakdowns, violation logs, and CSV export " actions={
        <div className="flex items-center gap-2">
          <div className="w-48 sm:w-64">
            <AnimatedSelect
              value={selectedExamId}
              onChange={setSelectedExamId}
              ariaLabel="Select exam for analytics"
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
            onClick={handleRefresh}
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
          <Button
            type="button" size="sm" variant="outline" disabled={displayedAttempts.length === 0}
            onClick={handleExportCsv}
          >
            <Download className="h-4 w-4"/>
            <span className="hidden sm:inline">Export CSV</span>
          </Button>
        </div>
      }
    >
      {/* KPI Metrics */}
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
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {[
          { label: "Total Attempts", value: displayedAttempts.length, icon: Users },
          { label: "Average Score", value: `${avgScore}%`, icon: TrendingUp },
          { label: "Pass Rate", value: `${passRate}%`, icon: Award },
          {
            label: "Terminated",
            value: terminatedCount,
            icon: ShieldAlert,
          },
        ].map((kpi) => (
          <Card key={kpi.label}>
            <CardContent className="flex items-center justify-between p-4 sm:p-5">
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {kpi.label}
                </p>
                <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">
                  {kpi.value}
                </p>
              </div>
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <kpi.icon className="h-5 w-5"/>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Scoreboard */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base">
              {selectedExam
                ? `${selectedExam.title} — Candidate Scoreboard`
                : "Candidate Scoreboard"}
            </CardTitle>
            <CardDescription className="text-xs">
              Click Inspect on any student to review answer choices and
              proctoring evidence.
            </CardDescription>
          </div>
          <FileSpreadsheet className="hidden h-5 w-5 text-slate-400 sm:block"/>
        </CardHeader>

        <CardContent>
          {effectiveLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-7 w-7 animate-spin text-primary"/>
            </div>
          ) : displayedAttempts.length === 0 ? (
            <p className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
              No student submissions recorded for this exam yet.
            </p>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden overflow-x-auto py-2 md:block">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <th className="py-3 pr-4">Student</th>
                      <th className="py-3 pr-4">Status</th>
                      <th className="py-3 pr-4">Score</th>
                      <th className="py-3 pr-4">Strikes</th>
                      <th className="py-3 pr-4">Submitted</th>
                      <th className="py-3 text-right">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {displayedAttempts.map((a) => (
                      <tr
                        key={a.id}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-900/50">
                        <td className="py-3.5 pr-4">
                          <p className="font-semibold text-slate-900 dark:text-white">
                            {a.studentName || a.studentId}
                          </p>
                          <p className="text-xs text-slate-500">
                            {a.studentEmail || a.studentId}
                          </p>
                        </td>
                        <td className="py-3.5 pr-4">
                          <Badge
                            variant={
                              isAttemptTerminated(a.status)
                                ? "destructive" : a.status === "in_progress" ? "warning" : a.passed
                                    ? "success" : "secondary"}
                          >
                            {isAttemptTerminated(a.status)
                              ? "Terminated" : a.status === "in_progress" ? "In Progress" : a.passed
                                  ? "Passed" : "Submitted"}
                          </Badge>
                        </td>
                        <td className="py-3.5 pr-4 font-bold text-slate-900 dark:text-white">
                          {a.score ?? 0}%{" "}
                          <span className="text-xs font-normal text-slate-400">
                            ({a.correctCount ?? 0}/
                            {a.totalQuestions ??
                              selectedExam?.questionCount ??
                              selectedExam?.questions.length ??
                              0}
                            )
                          </span>
                        </td>
                        <td className="py-3.5 pr-4">
                          <Badge
                            variant={
                              a.strikeCount > 0 ? "warning" : "secondary"}
                          >
                            {a.strikeCount ?? 0}
                          </Badge>
                        </td>
                        <td className="py-3.5 pr-4 text-xs text-slate-500">
                          {formatDateTime(a.submittedAt ?? a.startedAt)}
                        </td>
                        <td className="py-3.5 text-right">
                          <Button
                            type="button" size="sm" variant="outline" onClick={() => inspectAttempt(a)}
                          >
                            <Eye className="h-3.5 w-3.5"/>
                            Inspect
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Stacked Cards */}
              <div className="space-y-3 md:hidden">
                {displayedAttempts.map((a) => (
                  <div
                    key={a.id}
                    className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-slate-900 dark:text-white">
                          {a.studentName || a.studentId}
                        </p>
                        <p className="text-xs text-slate-500">
                          {a.studentEmail}
                        </p>
                      </div>
                      <Badge
                        variant={
                          isAttemptTerminated(a.status)
                            ? "destructive" : a.passed
                              ? "success" : "secondary"}
                      >
                        {a.score ?? 0}%
                      </Badge>
                    </div>
                    <div className="mt-3 flex items-center justify-between text-xs text-slate-500">
                      <span>Strikes: {a.strikeCount ?? 0}</span>
                      <Button
                        type="button" size="sm" variant="outline" onClick={() => inspectAttempt(a)}
                      >
                        <Eye className="h-3.5 w-3.5"/>
                        Inspect
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Per-Student Answer & Violation Breakdown Dialog */}
      <Dialog
        open={Boolean(selectedAttempt)}
        onOpenChange={(open) => !open && setSelectedAttempt(null)}
      >
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {selectedAttempt?.studentName || "Candidate"} — Detailed Report
            </DialogTitle>
            <DialogDescription>
              Score: {selectedAttempt?.score ?? 0}% • Strikes:{" "}
              {selectedAttempt?.strikeCount ?? 0} • Status:{" "}
              {selectedAttempt?.status}
            </DialogDescription>
          </DialogHeader>

          <Tabs defaultValue="answers" className="w-full">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="answers">
                Answer Breakdown ({detailExam?.questionCount ?? detailExam?.questions.length ?? 0})
              </TabsTrigger>
              <TabsTrigger value="violations">
                Violation History ({attemptViolations.length})
              </TabsTrigger>
            </TabsList>

            <TabsContent value="answers" className="space-y-3 pt-2">
              {detailExam?.questions.map((q, idx) => {
                const chosenIdx = selectedAttempt?.answers?.[q.id];
                const isCorrect = chosenIdx === q.correctOptionIndex;
                return (
                  <div
                    key={q.id}
                    className="rounded-xl border border-slate-200 p-3.5 text-xs dark:border-slate-800">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {idx + 1}. {q.text}
                      </p>
                      {isCorrect ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500"/>
                      ) : (
                        <XCircle className="h-4 w-4 shrink-0 text-red-500"/>
                      )}
                    </div>
                    <p className="mt-2 text-slate-600 dark:text-slate-300">
                      Student Choice:{" "}
                      <strong
                        className={
                          isCorrect ? "text-emerald-600" : "text-red-500"}
                      >
                        {chosenIdx !== undefined
                          ? q.options[chosenIdx] ?? "Invalid" : "Unanswered"}
                      </strong>
                    </p>
                    {!isCorrect && (
                      <p className="mt-1 text-emerald-700 dark:text-emerald-400">
                        Correct Answer:{" "}
                        <strong>{q.options[q.correctOptionIndex]}</strong>
                      </p>
                    )}
                    {q.explanation && (
                      <p className="mt-1.5 text-xs text-slate-500">
                        Note: {q.explanation}
                      </p>
                    )}
                  </div>
                );
              })}
            </TabsContent>

            <TabsContent value="violations" className="space-y-3 pt-2">
              {loadingViolations ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-primary"/>
                </div>
              ) : attemptViolations.length === 0 ? (
                <p className="py-8 text-center text-sm text-slate-500">
                  No violations recorded for this attempt.
                </p>
              ) : (
                attemptViolations.map((v) => {
                  const hasLoaded = v.id in snapshotMap;
                  const resolvedSnap = v.snapshotUrl ?? (hasLoaded ? snapshotMap[v.id] : null);
                  const isSnapLoading = loadingSnapId === v.id;

                  return (
                    <div
                      key={v.id}
                      className="flex flex-col gap-3 rounded-xl border border-slate-200 p-3.5 sm:flex-row dark:border-slate-800">
                      {resolvedSnap ? (
                        <Image
                          src={resolvedSnap}
                          alt={v.type}
                          width={128}
                          height={96}
                          unoptimized
                          className="h-24 w-32 rounded-lg border border-slate-200 object-cover dark:border-slate-700"/>
                      ) : hasLoaded ? null : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isSnapLoading}
                          onClick={() => void handleLoadSnapshot(v.id)}
                          className="h-9 shrink-0 self-start text-xs"
                        >
                          {isSnapLoading ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                          View Snapshot
                        </Button>
                      )}
                      <div className="space-y-1 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant={
                              v.severity === "critical" || v.severity === "high" ? "destructive" : "warning"}
                          >
                            {VIOLATION_LABELS[v.type] ?? v.type}
                          </Badge>
                          <span className="text-slate-400">
                            {formatDateTime(v.timestamp)}
                          </span>
                        </div>
                        <p className="text-slate-700 dark:text-slate-300">
                          {v.description}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>
    </TeacherShell>
  );
}
