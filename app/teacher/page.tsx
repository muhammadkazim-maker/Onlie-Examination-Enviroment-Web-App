"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpenCheck,
  Database,
  FolderKanban,
  Plus,
  Radio,
  Trash2,
  Users,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Button } from "@/components/ui/button";
import {
  clearLocalDevDemoData,
  loadLocalDevDemoData,
  readLocalDevStore,
  subscribeAllPortalExams,
  subscribeLocalDevStore,
} from "@/lib/teacher-portal-repo";
import type { PortalExam } from "@/types/teacher-portal";

export default function TeacherDashboardPage() {
  const { profile, isConfigured } = useAuth();

  const [exams, setExams] = React.useState<PortalExam[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [classCount, setClassCount] = React.useState(0);
  const [studentCount, setStudentCount] = React.useState(0);
  const [demoLoaded, setDemoLoaded] = React.useState(false);

  React.useEffect(() => {
    const syncLocal = () => {
      const store = readLocalDevStore();
      setClassCount(store.classes.length);
      setStudentCount(store.students.length);
      setDemoLoaded(store.demoLoaded);
    };
    syncLocal();
    const unsubLocal = subscribeLocalDevStore(syncLocal);
    const unsubExams = subscribeAllPortalExams(
      profile?.uid ?? null,
      isConfigured,
      (list) => {
        setExams(list);
        setLoading(false);
      },
      () => setLoading(false)
    );
    return () => {
      unsubLocal();
      unsubExams();
    };
  }, [profile?.uid, isConfigured]);

  const publishedCount = exams.filter(
    (e) =>
      e.status === "published" ||
      e.status === "in_progress" ||
      e.status === "scheduled" ||
      e.status === "completed"
  ).length;
  const ongoingCount = exams.filter((e) => e.status === "in_progress").length;
  const upcomingCount = exams.filter((e) => e.status === "scheduled").length;
  const completedCount = exams.filter((e) => e.status === "completed").length;
  const draftCount = exams.filter((e) => e.status === "draft").length;

  const handleLoadDemo = () => {
    loadLocalDevDemoData(
      profile?.uid ?? "local_teacher",
      profile?.name ?? "Faculty Member"
    );
  };

  const handleClearDemo = () => {
    clearLocalDevDemoData();
  };

  return (
    <TeacherShell title="Dashboard" subtitle="Online Examination System • Teacher Portal">
      {/* Hero Greeting */}
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between border-b border-slate-200/80 pb-5 sm:pb-6 dark:border-slate-800">
        <div className="space-y-1.5 min-w-0">
          <h2 className="portal-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Welcome Back, Teacher
          </h2>
          <p className="text-sm sm:text-[15px] text-slate-600 dark:text-slate-400 max-w-2xl">
            Manage examinations, review student performance, and track academic progress.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {demoLoaded ? (
            <Button
              type="button"
              variant="outline"
              onClick={handleClearDemo}
              className="min-h-[44px] sm:h-9 sm:min-h-0 sm:px-3 sm:text-xs border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <Trash2 className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              Clear Demo Data
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={handleLoadDemo}
              className="min-h-[44px] sm:h-9 sm:min-h-0 sm:px-3 sm:text-xs text-slate-700 dark:text-slate-200"
            >
              <Database className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              Load Demo Data
            </Button>
          )}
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

      {demoLoaded && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <span className="font-semibold">Local Dev Mode:</span> Sample classes, students, and demo exam attempts are loaded locally in your browser and kept strictly separate from live school records.
        </div>
      )}

      {/* Two Primary Balanced Cards */}
      <section className="grid grid-cols-1 gap-5 sm:gap-6 lg:grid-cols-2 items-stretch">
        {/* CARD 1: Published Exams — valid non-nested sibling links */}
        <article className="group relative flex flex-col justify-between overflow-hidden rounded-2xl border border-indigo-200/85 bg-white/95 p-5 sm:p-7 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_2px_6px_rgba(15,23,42,0.04),0_12px_32px_-16px_rgba(79,70,229,0.16)] transition-[transform,box-shadow,border-color] duration-200 ease-out [@media(hover:hover)]:hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-[0_18px_40px_-18px_rgba(79,70,229,0.24)] dark:border-indigo-900/60 dark:bg-slate-900/92 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04),0_12px_34px_-16px_rgba(0,0,0,0.65)] dark:hover:border-indigo-700">
          {/* Subtle Top Accent Gradient Wash */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-br from-indigo-600/12 via-violet-500/8 to-transparent dark:from-indigo-500/20 dark:via-violet-500/10"
          />

          <div className="relative space-y-4 sm:space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex h-11 w-11 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#1e1b4b] via-[#4f46e5] to-[#7c3aed] text-white shadow-sm">
                <BookOpenCheck className="h-5 w-5 sm:h-6 sm:w-6" />
              </div>
              <span
                aria-hidden="true"
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 dark:text-indigo-300 group-hover:translate-x-0.5 transition-transform whitespace-nowrap"
              >
                Open list
                <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </div>

            <div className="space-y-1.5 sm:space-y-2">
              <h3 className="portal-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                <Link
                  href="/teacher/exams"
                  className="focus-visible:outline-none after:absolute after:inset-0 after:z-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-indigo-500 focus-visible:after:ring-inset"
                >
                  Published Exams
                </Link>
              </h3>
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                View examinations, review questions, and analyze student results.
              </p>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span className="portal-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white tabular-nums">
                  {loading ? "—" : publishedCount}
                </span>
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  published examination{publishedCount === 1 ? "" : "s"}
                </span>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                <span>Ongoing: {ongoingCount}</span>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                <span>Upcoming: {upcomingCount}</span>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                <span>Completed: {completedCount}</span>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                <span>Drafts: {draftCount}</span>
              </div>
            </div>
          </div>

          {/* Isolated Wide Rectangular Publish Exam Action (sibling above stretched card link) */}
          <div className="relative z-10 mt-6 sm:mt-7">
            <Link
              href="/teacher/exams/new"
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-indigo-700/20 bg-gradient-to-b from-indigo-500 via-indigo-600 to-violet-600 px-5 py-3 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_2px_4px_rgba(79,70,229,0.24),0_10px_22px_-6px_rgba(79,70,229,0.42)] transition-[transform,box-shadow,filter] duration-150 [@media(hover:hover)]:hover:-translate-y-px [@media(hover:hover)]:hover:brightness-105 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_14px_26px_-8px_rgba(99,102,241,0.5)] active:translate-y-0 active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:border-indigo-400/25 dark:focus-visible:ring-offset-slate-900 whitespace-nowrap touch-manipulation"
            >
              <Plus className="h-4 w-4" />
              Publish Exam
            </Link>
          </div>
        </article>

        {/* CARD 2: Grand Records */}
        <Link
          href="/teacher/records"
          aria-label="Open Grand Records"
          className="group relative flex flex-col justify-between overflow-hidden rounded-2xl border border-teal-200/85 bg-white/95 p-5 sm:p-7 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_2px_6px_rgba(15,23,42,0.04),0_12px_32px_-16px_rgba(13,148,136,0.16)] transition-[transform,box-shadow,border-color] duration-200 ease-out [@media(hover:hover)]:hover:-translate-y-0.5 hover:border-teal-300 hover:shadow-[0_18px_40px_-18px_rgba(13,148,136,0.24)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 dark:border-teal-900/60 dark:bg-slate-900/92 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04),0_12px_34px_-16px_rgba(0,0,0,0.65)] dark:hover:border-teal-700 touch-manipulation"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-br from-teal-500/12 via-blue-500/8 to-transparent dark:from-teal-500/20 dark:via-blue-500/10"
          />

          <div className="relative space-y-4 sm:space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex h-11 w-11 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#0f172a] via-[#0d9488] to-[#2563eb] text-white shadow-sm">
                <FolderKanban className="h-5 w-5 sm:h-6 sm:w-6" />
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700 dark:text-teal-300 group-hover:translate-x-0.5 transition-transform whitespace-nowrap">
                Explore records
                <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </div>

            <div className="space-y-1.5 sm:space-y-2">
              <h3 className="portal-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Grand Records
              </h3>
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                Explore every student&apos;s complete examination history and academic performance.
              </p>
            </div>

            {/* Subtle Decorative Inline Bar Visual */}
            <div
              aria-hidden="true"
              className="flex items-end gap-1.5 sm:gap-2 h-14 pt-2 border-t border-slate-100 dark:border-slate-800/80"
            >
              {[34, 52, 46, 70, 62, 84, 76, 92].map((h, i) => (
                <div
                  key={i}
                  className="flex-1 rounded-t-md bg-gradient-to-t from-teal-600/25 to-blue-500/45 dark:from-teal-500/25 dark:to-blue-400/40 transition-transform duration-200 group-hover:scale-y-105 origin-bottom"
                  style={{ height: `${h}%` }}
                />
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-5 sm:gap-6 pt-1 tabular-nums">
              <div>
                <p className="portal-display text-2xl font-bold text-slate-900 dark:text-white">
                  {classCount}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Class{classCount === 1 ? "" : "es"}
                </p>
              </div>
              <div className="h-8 w-px bg-slate-200 dark:bg-slate-800" aria-hidden="true" />
              <div>
                <p className="portal-display text-2xl font-bold text-slate-900 dark:text-white">
                  {studentCount}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                  <Users className="h-3 w-3" />
                  Student{studentCount === 1 ? "" : "s"}
                </p>
              </div>
            </div>
          </div>

          <div className="relative mt-6 sm:mt-7 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-teal-500/30 bg-gradient-to-b from-teal-50 to-emerald-50/80 px-5 py-3 text-sm font-semibold text-teal-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_2px_6px_-2px_rgba(13,148,136,0.14)] transition-[transform,box-shadow,background-color,color,border-color] duration-150 group-hover:border-teal-600/30 group-hover:from-teal-500 group-hover:to-emerald-600 group-hover:text-white group-hover:shadow-[0_10px_22px_-6px_rgba(13,148,136,0.38)] dark:border-teal-500/35 dark:from-teal-950/60 dark:to-emerald-950/40 dark:text-teal-200 dark:shadow-none dark:group-hover:from-teal-500 dark:group-hover:to-emerald-600 dark:group-hover:text-white">
            Open Grand Records
            <ArrowRight className="h-4 w-4" />
          </div>
        </Link>
      </section>
    </TeacherShell>
  );
}
