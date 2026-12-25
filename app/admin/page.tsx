"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  Clock,
  Download,
  FolderKanban,
  GitPullRequest,
  GraduationCap,
  Loader2,
  ShieldAlert,
  UserCheck,
  Users,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { useAuth } from "@/components/providers/auth-provider";
import { CohortAnalyticsPanel } from "@/components/teacher/teacher-analytics-panels";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  evaluateExamScheduleWindow,
  formatPktDateTime,
} from "@/lib/exam-availability";
import {
  fetchSwrDeduped,
  getSwrEntry,
} from "@/lib/client-swr-cache";
import { useTeacherGrandRecords } from "@/lib/teacher-grand-records";
import { isAttemptAwaitingGrading } from "@/lib/utils/exam-grading";
import {
  formatResilientFetchError,
  resilientFetch,
} from "@/lib/utils/resilient-fetch";
import { type UserProfile } from "@/types/exam";
import type {
  AuditLogEntry,
  ClassChangeRequest,
} from "@/types/teacher-portal";

interface AdminOverviewMetaSnapshot {
  teachers: UserProfile[];
  requests: ClassChangeRequest[];
  logs: AuditLogEntry[];
}

const ADMIN_OVERVIEW_META_KEY = "admin-overview-meta";

export default function AdminOverviewPage() {
  const { profile, getIdToken } = useAuth();
  const uidScope = profile?.uid ?? "";
  const cachedMeta = uidScope
    ? getSwrEntry<AdminOverviewMetaSnapshot>(uidScope, ADMIN_OVERVIEW_META_KEY)
    : undefined;

  const {
    classes,
    students,
    exams,
    attempts,
    loading: grandLoading,
    error: grandError,
    refresh: refreshGrandRecords,
  } = useTeacherGrandRecords();

  const [metaLoading, setMetaLoading] = React.useState(() => !cachedMeta);
  const [metaError, setMetaError] = React.useState<string | null>(null);
  const [teachers, setTeachers] = React.useState<UserProfile[]>(
    () => cachedMeta?.teachers ?? []
  );
  const [requests, setRequests] = React.useState<ClassChangeRequest[]>(
    () => cachedMeta?.requests ?? []
  );
  const [logs, setLogs] = React.useState<AuditLogEntry[]>(
    () => cachedMeta?.logs ?? []
  );
  const [exportingBackup, setExportingBackup] = React.useState(false);
  const [backupToast, setBackupToast] = React.useState<string | null>(null);

  const studentsCount = students.length;
  const loading = grandLoading || metaLoading;
  const error = grandError ?? metaError;

  const handleDownloadBackup = React.useCallback(async () => {
    if (exportingBackup) return;
    setExportingBackup(true);
    setBackupToast(null);
    setMetaError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Your admin session expired. Please sign in again.");

      const res = await fetch("/api/admin/backup/export", {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Backup export failed (${res.status}).`);
      }

      const blob = await res.blob();
      const dateStamp = new Date().toISOString().slice(0, 10);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `hes-exam-backup-${dateStamp}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);

      setBackupToast(`Backup downloaded: hes-exam-backup-${dateStamp}.json`);
    } catch (err) {
      setMetaError(
        err instanceof Error ? err.message : "Failed to download backup."
      );
    } finally {
      setExportingBackup(false);
    }
  }, [exportingBackup, getIdToken]);

  React.useEffect(() => {
    if (!uidScope) return;
    let active = true;

    const cached = getSwrEntry<AdminOverviewMetaSnapshot>(
      uidScope,
      ADMIN_OVERVIEW_META_KEY
    );
    if (cached) {
      queueMicrotask(() => {
        if (!active) return;
        setTeachers(cached.teachers);
        setRequests(cached.requests);
        setLogs(cached.logs);
        setMetaLoading(false);
      });
    }

    fetchSwrDeduped<AdminOverviewMetaSnapshot>(
      uidScope,
      ADMIN_OVERVIEW_META_KEY,
      async () => {
        const token = await getIdToken();
        if (!token) {
          return { teachers: [], requests: [], logs: [] };
        }
        const headers = { Authorization: `Bearer ${token}` };
        const [teachersRes, reqsRes, logsRes] = await Promise.all([
          resilientFetch("/api/admin/users?role=teacher", { headers, cache: "no-store" }),
          resilientFetch("/api/admin/class-change-requests", { headers, cache: "no-store" }),
          resilientFetch("/api/admin/audit-logs?limit=8", { headers, cache: "no-store" }),
        ]);

        const teachersData = teachersRes.ok
          ? ((await teachersRes.json()) as { users?: UserProfile[] })
          : null;
        const reqData = reqsRes.ok
          ? ((await reqsRes.json()) as { requests?: ClassChangeRequest[] })
          : null;
        const logData = logsRes.ok
          ? ((await logsRes.json()) as { logs?: AuditLogEntry[] })
          : null;

        return {
          teachers: teachersData?.users ?? cached?.teachers ?? [],
          requests: reqData?.requests ?? cached?.requests ?? [],
          logs: logData?.logs ?? cached?.logs ?? [],
        };
      },
      { force: Boolean(cached), ttlMs: 12_000 }
    )
      .then((snap) => {
        if (!active) return;
        setTeachers(snap.teachers);
        setRequests(snap.requests);
        setLogs(snap.logs);
      })
      .catch((err) => {
        if (active && !cached) {
          setMetaError(
            formatResilientFetchError(err, "Failed to load admin overview.")
          );
        }
      })
      .finally(() => {
        if (active) setMetaLoading(false);
      });

    return () => {
      active = false;
    };
  }, [uidScope, getIdToken]);

  const pendingTeachers = teachers.filter(
    (t) => (t.approvalStatus ?? "approved") === "pending_approval"
  );
  const approvedTeachers = teachers.filter(
    (t) => (t.approvalStatus ?? "approved") === "approved"
  );
  const pendingClassRequests = requests.filter((r) => r.status === "pending");

  let scheduledExamsCount = 0;
  let availableExamsCount = 0;
  let completedOrExpiredExamsCount = 0;
  exams.forEach((ex) => {
    const win = evaluateExamScheduleWindow(ex);
    if (win.windowState === "scheduled") scheduledExamsCount += 1;
    else if (win.windowState === "available") availableExamsCount += 1;
    else if (win.windowState === "expired") completedOrExpiredExamsCount += 1;
  });

  const examById = React.useMemo(() => {
    const map = new Map<string, (typeof exams)[number]>();
    for (const ex of exams) map.set(ex.id, ex);
    return map;
  }, [exams]);

  const awaitingGradingCount = attempts.filter((a) =>
    isAttemptAwaitingGrading(a, examById.get(a.examId))
  ).length;
  const finalizedAttemptsCount = attempts.filter(
    (a) => a.gradingStatus === "finalized"
  ).length;

  return (
    <AdminShell
      title="Administrator Overview"
      subtitle="Institutional governance, user approvals, scheduling oversight, and school-wide records."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={exportingBackup}
            onClick={() => void handleDownloadBackup()}
            className="min-h-[36px] text-xs"
          >
            {exportingBackup ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Download Backup (JSON)
          </Button>
          <Button asChild variant="outline" size="sm" className="min-h-[36px] text-xs">
            <Link href="/admin/teachers">
              <UserCheck className="h-3.5 w-3.5" />
              Manage Teachers
            </Link>
          </Button>
          <Button asChild size="sm" className="min-h-[36px] text-xs">
            <Link href="/admin/publish">
              <BookOpenCheck className="h-3.5 w-3.5" />
              Publish Exam on Behalf
            </Link>
          </Button>
        </div>
      }
    >
      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger-text">
          <span>{error}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setMetaError(null);
              void refreshGrandRecords();
            }}
          >
            Retry
          </Button>
        </div>
      )}

      {backupToast && (
        <div
          role="status"
          className="rounded-[14px] border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/40 dark:text-emerald-200"
        >
          {backupToast}
        </div>
      )}

      {/* Action Queues Banner when pending approvals exist */}
      {(pendingTeachers.length > 0 || pendingClassRequests.length > 0) && (
        <section className="stagger-grid grid grid-cols-1 gap-4 md:grid-cols-2">
          {pendingTeachers.length > 0 && (
            <Link
              href="/admin/teachers"
              className="flex min-w-0 items-center justify-between gap-4 rounded-[14px] border border-warning-border bg-warning-soft px-5 py-4 transition-[transform,border-color] duration-160 hover:border-warning active:scale-[0.985]"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-warning text-white">
                  <Clock className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-warning-text">
                    {pendingTeachers.length} Pending Teacher{" "}
                    {pendingTeachers.length === 1 ? "Approval" : "Approvals"}
                  </p>
                  <p className="truncate text-xs text-warning-text/90">
                    Review self-registered faculty accounts waiting for activation
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-warning-text" />
            </Link>
          )}

          {pendingClassRequests.length > 0 && (
            <Link
              href="/admin/students?tab=requests"
              className="flex min-w-0 items-center justify-between gap-4 rounded-[14px] border border-info-border bg-info-soft px-5 py-4 transition-[transform,border-color] duration-160 hover:border-info active:scale-[0.985]"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-info text-white">
                  <GitPullRequest className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-info-text">
                    {pendingClassRequests.length} Class Transfer{" "}
                    {pendingClassRequests.length === 1 ? "Request" : "Requests"}
                  </p>
                  <p className="truncate text-xs text-info-text/90">
                    Approve or decline student class reassignment requests
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-info-text" />
            </Link>
          )}
        </section>
      )}

      {/* Primary KPI Grid */}
      {loading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-[14px] bg-muted"
            />
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 tabular-nums">
            <AdminStatTile
              href="/admin/teachers"
              icon={Clock}
              tone="warning"
              label="Pending Teachers"
              value={pendingTeachers.length}
            />
            <AdminStatTile
              href="/admin/teachers"
              icon={UserCheck}
              tone="primary"
              label="Active Teachers"
              value={approvedTeachers.length}
            />
            <AdminStatTile
              href="/admin/students"
              icon={Users}
              tone="info"
              label="Students"
              value={studentsCount}
            />
            <AdminStatTile
              href="/admin/classes"
              icon={GraduationCap}
              tone="primary"
              label="Classes"
              value={classes.length}
            />
            <AdminStatTile
              href="/admin/exams"
              icon={BookOpenCheck}
              tone="accent"
              label="Total Exams"
              value={exams.length}
            />
            <AdminStatTile
              href="/admin/records"
              icon={CheckCircle2}
              tone="success"
              label="Awaiting Grading"
              value={awaitingGradingCount}
            />
          </section>

          <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 tabular-nums">
            <Link
              href="/admin/exams"
              className="flex min-w-0 items-center justify-between gap-2 rounded-[10px] border border-border bg-card px-3.5 py-2.5 text-xs transition-[transform,border-color] duration-160 hover:border-primary/45 active:scale-[0.985]"
            >
              <span className="truncate text-muted-foreground">Available Now</span>
              <span className="shrink-0 font-bold text-success-text">
                {availableExamsCount}
              </span>
            </Link>
            <Link
              href="/admin/exams"
              className="flex min-w-0 items-center justify-between gap-2 rounded-[10px] border border-border bg-card px-3.5 py-2.5 text-xs transition-[transform,border-color] duration-160 hover:border-primary/45 active:scale-[0.985]"
            >
              <span className="truncate text-muted-foreground">Scheduled</span>
              <span className="shrink-0 font-bold text-warning-text">
                {scheduledExamsCount}
              </span>
            </Link>
            <Link
              href="/admin/exams"
              className="flex min-w-0 items-center justify-between gap-2 rounded-[10px] border border-border bg-card px-3.5 py-2.5 text-xs transition-[transform,border-color] duration-160 hover:border-primary/45 active:scale-[0.985]"
            >
              <span className="truncate text-muted-foreground">Completed / Expired</span>
              <span className="shrink-0 font-bold text-foreground">
                {completedOrExpiredExamsCount}
              </span>
            </Link>
            <Link
              href="/admin/records"
              className="flex min-w-0 items-center justify-between gap-2 rounded-[10px] border border-border bg-card px-3.5 py-2.5 text-xs transition-[transform,border-color] duration-160 hover:border-primary/45 active:scale-[0.985]"
            >
              <span className="text-muted-foreground">Finalized Results</span>
              <span className="font-bold text-primary">
                {finalizedAttemptsCount}
              </span>
            </Link>
          </section>
        </div>
      )}

      {/* Institutional Analytics */}
      <CohortAnalyticsPanel
        title="Institutional Performance Snapshot"
        subtitle="Verified school-wide exam metrics across all classes and finalized submissions."
        studentsCount={studentsCount}
        exams={exams}
        attempts={attempts}
      />

      {/* Quick Admin Shortcuts & Recent Audit Trail */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Card className="min-w-0 lg:col-span-5">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Governance Shortcuts</CardTitle>
            <CardDescription className="text-xs">
              Direct administrative workflows
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {[
              {
                href: "/admin/teachers",
                label: "Approve or Add Faculty",
                desc: "Review registrations, provision accounts, assign subjects & classes",
                icon: UserCheck,
              },
              {
                href: "/admin/students",
                label: "Student Directory & Class Transfers",
                desc: "Inspect full student profiles, guardian phones, and class requests",
                icon: Users,
              },
              {
                href: "/admin/classes",
                label: "Class & Subject Assignment",
                desc: "Create classes, assign teachers, and configure curriculum subjects",
                icon: GraduationCap,
              },
              {
                href: "/admin/records",
                label: "Institutional Grand Reports",
                desc: "Drill into every class and student with full chart suites",
                icon: FolderKanban,
              },
            ].map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="flex items-center justify-between gap-3 rounded-[10px] border border-border px-3.5 py-3 transition-[transform,border-color,background-color] duration-160 hover:border-primary/45 hover:bg-primary/5 active:scale-[0.985]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-primary/10 text-primary">
                    <item.icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground truncate">
                      {item.label}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {item.desc}
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </Link>
            ))}
          </CardContent>
        </Card>

        <Card className="min-w-0 lg:col-span-7">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
            <div className="min-w-0">
              <CardTitle className="text-base">Recent Audit Activity</CardTitle>
              <CardDescription className="text-xs">
                Latest sensitive administrative actions
              </CardDescription>
            </div>
            <Button asChild variant="outline" size="sm" className="shrink-0">
              <Link href="/admin/audit-logs">View All</Link>
            </Button>
          </CardHeader>
          <CardContent>
            {logs.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-[14px] border border-dashed border-border py-10 text-center">
                <ShieldAlert className="mb-2 h-6 w-6 text-muted-foreground" />
                <p className="text-xs text-muted-foreground">
                  No audit events logged yet.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {logs.map((entry) => (
                  <div key={entry.id} className="py-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground break-words">
                        {entry.summary}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {entry.actorName || entry.actorRole} ·{" "}
                        <span className="font-mono">{entry.action}</span>
                      </p>
                    </div>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {formatPktDateTime(entry.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </section>
    </AdminShell>
  );
}

function AdminStatTile({
  href,
  icon: Icon,
  tone,
  label,
  value,
}: {
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: "warning" | "primary" | "info" | "accent" | "success";
  label: string;
  value: number;
}) {
  const toneCls =
    tone === "warning"
      ? "bg-warning-soft text-warning-text"
      : tone === "success"
        ? "bg-success-soft text-success-text"
        : tone === "info"
          ? "bg-info-soft text-info-text"
          : tone === "accent"
            ? "bg-accent/15 text-warning-text"
            : "bg-primary/10 text-primary";

  return (
    <Link
      href={href}
      className="min-w-0 rounded-[14px] border border-border bg-card p-4 shadow-[var(--shadow-resting)] transition-[transform,border-color] duration-160 hover:border-primary/45 active:scale-[0.985]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted-foreground">
          {label}
        </span>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] ${toneCls}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="portal-display mt-2 text-2xl font-bold text-foreground">
        {value}
      </p>
    </Link>
  );
}
