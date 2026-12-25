"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpenCheck,
  FolderKanban,
  Plus,
  Radio,
  RefreshCw,
  Users,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Button } from "@/components/ui/button";
import { getSwrEntry, setSwrEntry } from "@/lib/client-swr-cache";
import { evaluateExamScheduleWindow } from "@/lib/exam-scheduling";
import { useTeacherGrandRecords } from "@/lib/teacher-grand-records";
import { subscribeAllPortalExams } from "@/lib/teacher-portal-repo";
import type { PortalExam } from "@/types/teacher-portal";

const TEACHER_EXAMS_KEY = "teacher-exams-list";

export default function TeacherDashboardPage() {
  const { profile, isConfigured } = useAuth();
  const uidScope = profile?.uid ?? "";
  const initialExams = uidScope
    ? getSwrEntry<PortalExam[]>(uidScope, TEACHER_EXAMS_KEY)
    : undefined;

  const { classes, students } = useTeacherGrandRecords();
  const classCount = classes.length;
  const studentCount = students.length;

  const [exams, setExams] = React.useState<PortalExam[]>(() => initialExams ?? []);
  const [loading, setLoading] = React.useState(() => !initialExams);
  const [refreshTick, setRefreshTick] = React.useState(0);
  const [refreshing, setRefreshing] = React.useState(false);

  React.useEffect(() => {
    const force = refreshTick > 0;
    const cached = !force && uidScope
      ? getSwrEntry<PortalExam[]>(uidScope, TEACHER_EXAMS_KEY)
      : undefined;
    if (cached) {
      setExams(cached);
      setLoading(false);
    }

    const unsubExams = subscribeAllPortalExams(
      profile?.uid ?? null,
      isConfigured,
      (list) => {
        if (uidScope) {
          setSwrEntry(uidScope, TEACHER_EXAMS_KEY, list);
        }
        setExams(list);
        setLoading(false);
        setRefreshing(false);
      },
      () => {
        setLoading(false);
        setRefreshing(false);
      },
      { force }
    );
    return () => {
      unsubExams();
    };
  }, [profile?.uid, uidScope, isConfigured, refreshTick]);

  const publishedCount = exams.filter(
    (e) =>
      e.status === "published" ||
      e.status === "in_progress" ||
      e.status === "scheduled" ||
      e.status === "completed"
  ).length;
  const ongoingCount = exams.filter(
    (e) => evaluateExamScheduleWindow(e).windowState === "available"
  ).length;
  const upcomingCount = exams.filter(
    (e) => evaluateExamScheduleWindow(e).windowState === "scheduled"
  ).length;
  const completedCount = exams.filter(
    (e) => evaluateExamScheduleWindow(e).windowState === "expired"
  ).length;
  const draftCount = exams.filter((e) => e.status === "draft").length;

  return (
    <TeacherShell title="Dashboard" subtitle="HES Examination System · Teacher Portal">
      {/* Hero Greeting */}
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between border-b border-border pb-5 sm:pb-6">
        <div className="space-y-1.5 min-w-0">
          <h2 className="portal-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            Welcome back, {profile?.name?.split(" ")[0] || "Teacher"}
          </h2>
          <p className="text-sm sm:text-[15px] text-muted-foreground max-w-2xl">
            Manage your authored examinations, review student performance, and track assigned class progress.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            disabled={refreshing || !profile?.uid}
            onClick={() => {
              setRefreshing(true);
              setRefreshTick((t) => t + 1);
            }}
            className="min-h-[44px] sm:h-9 sm:min-h-0 sm:px-3 sm:text-xs"
          >
            <RefreshCw className={`h-4 w-4 sm:h-3.5 sm:w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button
            asChild
            variant="outline"
            className="min-h-[44px] sm:h-9 sm:min-h-0 sm:px-3 sm:text-xs"
          >
            <Link href="/teacher/war-room">
              <Radio className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              Live War Room
            </Link>
          </Button>
        </div>
      </section>

      {/* Two Primary Balanced Cards */}
      <section className="stagger-grid grid grid-cols-1 gap-5 sm:gap-6 lg:grid-cols-2 items-stretch">
        {/* CARD 1: Published Exams — valid non-nested sibling links */}
        <article className="group relative flex min-w-0 flex-col justify-between rounded-[20px] border border-border bg-card p-5 sm:p-7 shadow-[var(--shadow-resting)] transition-[transform,border-color] duration-160 ease-[cubic-bezier(0.22,1,0.36,1)] [@media(hover:hover)]:hover:-translate-y-0.5 hover:border-primary/45">
          <div className="relative space-y-4 sm:space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex h-11 w-11 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-[10px] bg-primary/10 text-primary">
                <BookOpenCheck className="h-5 w-5 sm:h-6 sm:w-6" />
              </div>
              <span
                aria-hidden="true"
                className="inline-flex items-center gap-1 text-xs font-semibold text-primary group-hover:translate-x-0.5 transition-transform duration-160 whitespace-nowrap"
              >
                Open list
                <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </div>

            <div className="space-y-1.5 sm:space-y-2">
              <h3 className="portal-display text-xl sm:text-2xl font-bold tracking-tight text-foreground">
                <Link
                  href="/teacher/exams"
                  className="focus-visible:outline-none after:absolute after:inset-0 after:z-0 after:rounded-[20px] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                >
                  Published Exams
                </Link>
              </h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                View your examinations, review questions, and analyze student results.
              </p>
            </div>

            <div className="pt-3 border-t border-border">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span className="portal-display text-3xl sm:text-4xl font-bold tracking-tight text-foreground tabular-nums">
                  {loading ? "—" : publishedCount}
                </span>
                <span className="text-xs font-medium text-muted-foreground">
                  published examination{publishedCount === 1 ? "" : "s"}
                </span>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
                <span>Live: {ongoingCount}</span>
                <span aria-hidden="true">·</span>
                <span>Scheduled: {upcomingCount}</span>
                <span aria-hidden="true">·</span>
                <span>Expired: {completedCount}</span>
                <span aria-hidden="true">·</span>
                <span>Drafts: {draftCount}</span>
              </div>
            </div>
          </div>

          <div className="relative z-10 mt-6 sm:mt-7">
            <Button asChild size="lg" className="min-h-[48px] w-full">
              <Link href="/teacher/exams/new">
                <Plus className="h-4 w-4" />
                Publish Exam
              </Link>
            </Button>
          </div>
        </article>

        {/* CARD 2: Grand Records */}
        <Link
          href="/teacher/records"
          aria-label="Open Grand Records"
          className="group relative flex min-w-0 flex-col justify-between rounded-[20px] border border-border bg-card p-5 sm:p-7 shadow-[var(--shadow-resting)] transition-[transform,border-color] duration-160 ease-[cubic-bezier(0.22,1,0.36,1)] [@media(hover:hover)]:hover:-translate-y-0.5 hover:border-primary/45 active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
        >
          <div className="relative space-y-4 sm:space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex h-11 w-11 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-[10px] bg-accent/15 text-warning-text">
                <FolderKanban className="h-5 w-5 sm:h-6 sm:w-6" />
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-primary group-hover:translate-x-0.5 transition-transform duration-160 whitespace-nowrap">
                Explore records
                <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </div>

            <div className="space-y-1.5 sm:space-y-2">
              <h3 className="portal-display text-xl sm:text-2xl font-bold tracking-tight text-foreground">
                Grand Records
              </h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Explore every assigned student&apos;s complete examination history and academic performance.
              </p>
            </div>

            <div
              aria-hidden="true"
              className="flex items-end gap-1.5 sm:gap-2 h-14 pt-3 border-t border-border"
            >
              {[34, 52, 46, 70, 62, 84, 76, 92].map((h, i) => (
                <div
                  key={i}
                  className="flex-1 rounded-t-[4px] bg-primary/25 transition-transform duration-160 group-hover:bg-primary/40 group-hover:scale-y-105 origin-bottom"
                  style={{ height: `${h}%` }}
                />
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-5 sm:gap-6 pt-1 tabular-nums">
              <div>
                <p className="portal-display text-2xl font-bold text-foreground">
                  {classCount}
                </p>
                <p className="text-xs text-muted-foreground">
                  Authorized Class{classCount === 1 ? "" : "es"}
                </p>
              </div>
              <div className="h-8 w-px bg-border" aria-hidden="true" />
              <div>
                <p className="portal-display text-2xl font-bold text-foreground">
                  {studentCount}
                </p>
                <p className="text-xs text-muted-foreground flex items-center gap-1">
                  <Users className="h-3.5 w-3.5" />
                  Student{studentCount === 1 ? "" : "s"}
                </p>
              </div>
            </div>
          </div>

          <div className="relative mt-6 sm:mt-7 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[10px] border border-border bg-muted px-5 py-3 text-sm font-semibold text-foreground transition-colors duration-160 group-hover:border-primary/40 group-hover:bg-primary/10 group-hover:text-primary">
            Open Grand Records
            <ArrowRight className="h-4 w-4" />
          </div>
        </Link>
      </section>
    </TeacherShell>
  );
}
