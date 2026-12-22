"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  Clock,
  FolderKanban,
  GitPullRequest,
  GraduationCap,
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
import { isAttemptTerminated, type UserProfile } from "@/types/exam";
import type {
  AuditLogEntry,
  ClassChangeRequest,
  PortalAttempt,
  PortalExam,
  SchoolClass,
} from "@/types/teacher-portal";

export default function AdminOverviewPage() {
  const { getIdToken } = useAuth();
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [teachers, setTeachers] = React.useState<UserProfile[]>([]);
  const [studentsCount, setStudentsCount] = React.useState(0);
  const [classes, setClasses] = React.useState<SchoolClass[]>([]);
  const [exams, setExams] = React.useState<PortalExam[]>([]);
  const [attempts, setAttempts] = React.useState<PortalAttempt[]>([]);
  const [requests, setRequests] = React.useState<ClassChangeRequest[]>([]);
  const [logs, setLogs] = React.useState<AuditLogEntry[]>([]);

  React.useEffect(() => {
    let active = true;
    (async () => {
      try {
        const token = await getIdToken();
        if (!token) return;
        const headers = { Authorization: `Bearer ${token}` };
        const [teachersRes, grandRes, reqsRes, logsRes] = await Promise.all([
          fetch("/api/admin/users?role=teacher", { headers, cache: "no-store" }),
          fetch("/api/teacher/grand-records", { headers, cache: "no-store" }),
          fetch("/api/admin/class-change-requests", { headers, cache: "no-store" }),
          fetch("/api/admin/audit-logs?limit=8", { headers, cache: "no-store" }),
        ]);

        if (!active) return;

        if (teachersRes.ok) {
          const data = (await teachersRes.json()) as { users?: UserProfile[] };
          setTeachers(data.users ?? []);
        }
        if (grandRes.ok) {
          const grand = (await grandRes.json()) as {
            classes?: SchoolClass[];
            students?: Array<{ id: string }>;
            exams?: PortalExam[];
            attempts?: PortalAttempt[];
          };
          setClasses(grand.classes ?? []);
          setStudentsCount((grand.students ?? []).length);
          setExams(grand.exams ?? []);
          setAttempts(grand.attempts ?? []);
        }
        if (reqsRes.ok) {
          const reqData = (await reqsRes.json()) as { requests?: ClassChangeRequest[] };
          setRequests(reqData.requests ?? []);
        }
        if (logsRes.ok) {
          const logData = (await logsRes.json()) as { logs?: AuditLogEntry[] };
          setLogs(logData.logs ?? []);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load admin overview.");
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [getIdToken]);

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

  const awaitingGradingCount = attempts.filter(
    (a) =>
      a.gradingStatus !== "finalized" &&
      (a.status === "submitted" || isAttemptTerminated(a.status))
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
          <Button asChild variant="outline" size="sm" className="min-h-[40px]">
            <Link href="/admin/teachers">
              <UserCheck className="h-4 w-4" />
              Manage Teachers
            </Link>
          </Button>
          <Button
            asChild
            size="sm"
            className="min-h-[40px] bg-indigo-600 text-white hover:bg-indigo-700"
          >
            <Link href="/admin/publish">
              <BookOpenCheck className="h-4 w-4" />
              Publish Exam on Behalf
            </Link>
          </Button>
        </div>
      }
    >
      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
          {error}
        </div>
      )}

      {/* Action Queues Banner when pending approvals exist */}
      {(pendingTeachers.length > 0 || pendingClassRequests.length > 0) && (
        <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {pendingTeachers.length > 0 && (
            <Link
              href="/admin/teachers"
              className="flex items-center justify-between gap-4 rounded-2xl border border-amber-300/80 bg-amber-50/85 px-5 py-4 transition-colors hover:border-amber-400 dark:border-amber-500/35 dark:bg-amber-950/30"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white">
                  <Clock className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-amber-950 dark:text-amber-100">
                    {pendingTeachers.length} Pending Teacher{" "}
                    {pendingTeachers.length === 1 ? "Approval" : "Approvals"}
                  </p>
                  <p className="truncate text-xs text-amber-800 dark:text-amber-300">
                    Review self-registered faculty accounts waiting for activation
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
            </Link>
          )}

          {pendingClassRequests.length > 0 && (
            <Link
              href="/admin/students?tab=requests"
              className="flex items-center justify-between gap-4 rounded-2xl border border-indigo-300/80 bg-indigo-50/85 px-5 py-4 transition-colors hover:border-indigo-400 dark:border-indigo-500/35 dark:bg-indigo-950/30"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white">
                  <GitPullRequest className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-indigo-950 dark:text-indigo-100">
                    {pendingClassRequests.length} Class Transfer{" "}
                    {pendingClassRequests.length === 1 ? "Request" : "Requests"}
                  </p>
                  <p className="truncate text-xs text-indigo-800 dark:text-indigo-300">
                    Approve or decline student class reassignment requests
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-indigo-700 dark:text-indigo-300" />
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
              className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60"
            />
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 tabular-nums">
            <AdminStatTile
              href="/admin/teachers"
              icon={Clock}
              tone="amber"
              label="Pending Teachers"
              value={pendingTeachers.length}
            />
            <AdminStatTile
              href="/admin/teachers"
              icon={UserCheck}
              tone="indigo"
              label="Active Teachers"
              value={approvedTeachers.length}
            />
            <AdminStatTile
              href="/admin/students"
              icon={Users}
              tone="blue"
              label="Students"
              value={studentsCount}
            />
            <AdminStatTile
              href="/admin/classes"
              icon={GraduationCap}
              tone="teal"
              label="Classes"
              value={classes.length}
            />
            <AdminStatTile
              href="/admin/exams"
              icon={BookOpenCheck}
              tone="violet"
              label="Total Exams"
              value={exams.length}
            />
            <AdminStatTile
              href="/admin/records"
              icon={CheckCircle2}
              tone="emerald"
              label="Awaiting Grading"
              value={awaitingGradingCount}
            />
          </section>

          <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 tabular-nums">
            <Link
              href="/admin/exams"
              className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs transition-colors hover:border-indigo-300 dark:border-white/[0.10] dark:bg-[#0A0A0E]"
            >
              <span className="text-slate-500 dark:text-slate-400">Available Now</span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400">
                {availableExamsCount}
              </span>
            </Link>
            <Link
              href="/admin/exams"
              className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs transition-colors hover:border-indigo-300 dark:border-white/[0.10] dark:bg-[#0A0A0E]"
            >
              <span className="text-slate-500 dark:text-slate-400">Scheduled</span>
              <span className="font-bold text-amber-600 dark:text-amber-400">
                {scheduledExamsCount}
              </span>
            </Link>
            <Link
              href="/admin/exams"
              className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs transition-colors hover:border-indigo-300 dark:border-white/[0.10] dark:bg-[#0A0A0E]"
            >
              <span className="text-slate-500 dark:text-slate-400">Completed / Expired</span>
              <span className="font-bold text-slate-800 dark:text-slate-200">
                {completedOrExpiredExamsCount}
              </span>
            </Link>
            <Link
              href="/admin/records"
              className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs transition-colors hover:border-indigo-300 dark:border-white/[0.10] dark:bg-[#0A0A0E]"
            >
              <span className="text-slate-500 dark:text-slate-400">Finalized Results</span>
              <span className="font-bold text-indigo-600 dark:text-indigo-400">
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
        <Card className="lg:col-span-5">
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
                className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3.5 py-3 transition-colors hover:border-indigo-300 hover:bg-indigo-50/40 dark:border-white/[0.10] dark:hover:border-indigo-500/40 dark:hover:bg-indigo-950/20"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-indigo-600 dark:bg-[#12121A] dark:text-indigo-400">
                    <item.icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {item.label}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {item.desc}
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
              </Link>
            ))}
          </CardContent>
        </Card>

        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row items-center justify-between pb-3">
            <div>
              <CardTitle className="text-base">Recent Audit Activity</CardTitle>
              <CardDescription className="text-xs">
                Latest sensitive administrative actions
              </CardDescription>
            </div>
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/audit-logs">View All</Link>
            </Button>
          </CardHeader>
          <CardContent>
            {logs.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 py-10 text-center dark:border-white/[0.10]">
                <ShieldAlert className="mb-2 h-6 w-6 text-slate-400" />
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No audit events logged yet.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-white/[0.08]">
                {logs.map((entry) => (
                  <div key={entry.id} className="py-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-white break-words">
                        {entry.summary}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {entry.actorName || entry.actorRole} ·{" "}
                        <span className="font-mono">{entry.action}</span>
                      </p>
                    </div>
                    <span className="shrink-0 text-[11px] text-slate-400 tabular-nums">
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
  tone: "amber" | "indigo" | "blue" | "teal" | "violet" | "emerald";
  label: string;
  value: number;
}) {
  const toneCls =
    tone === "amber"
      ? "bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400"
      : tone === "emerald"
        ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400"
        : tone === "teal"
          ? "bg-teal-50 text-teal-600 dark:bg-teal-950/40 dark:text-teal-400"
          : tone === "blue"
            ? "bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400"
            : tone === "violet"
              ? "bg-violet-50 text-violet-600 dark:bg-violet-950/40 dark:text-violet-400"
              : "bg-indigo-50 text-indigo-600 dark:bg-indigo-950/40 dark:text-indigo-400";

  return (
    <Link
      href={href}
      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs transition-colors hover:border-indigo-300 dark:border-white/[0.10] dark:bg-[#0A0A0E] dark:hover:border-indigo-500/40"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[11px] font-medium text-slate-500 dark:text-slate-400">
          {label}
        </span>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${toneCls}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="portal-display mt-2 text-2xl font-bold text-slate-900 dark:text-white">
        {value}
      </p>
    </Link>
  );
}
