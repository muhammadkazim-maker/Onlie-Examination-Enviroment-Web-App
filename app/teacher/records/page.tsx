"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  Database,
  FolderKanban,
  GraduationCap,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { CohortAnalyticsPanel } from "@/components/teacher/teacher-analytics-panels";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  clearLocalDevDemoData,
  createSchoolClass,
  loadLocalDevDemoData,
  readLocalDevStore,
  subscribeAllPortalExams,
  subscribeLocalDevStore,
  subscribePortalAttemptsForExams,
} from "@/lib/teacher-portal-repo";
import { isAttemptTerminated } from "@/types/exam";
import type {
  PortalAttempt,
  PortalExam,
  SchoolClass,
  StudentRecord,
} from "@/types/teacher-portal";

const TONE_STYLES: Record<
  NonNullable<SchoolClass["colorTone"]>,
  { badge: string; iconBg: string; border: string; ring: string }
> = {
  indigo: {
    badge: "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300",
    iconBg: "bg-indigo-600 text-white",
    border: "hover:border-indigo-300 dark:hover:border-indigo-700",
    ring: "text-indigo-600 dark:text-indigo-400",
  },
  teal: {
    badge: "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300",
    iconBg: "bg-teal-600 text-white",
    border: "hover:border-teal-300 dark:hover:border-teal-700",
    ring: "text-teal-600 dark:text-teal-400",
  },
  violet: {
    badge: "bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300",
    iconBg: "bg-violet-600 text-white",
    border: "hover:border-violet-300 dark:hover:border-violet-700",
    ring: "text-violet-600 dark:text-violet-400",
  },
  blue: {
    badge: "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300",
    iconBg: "bg-blue-600 text-white",
    border: "hover:border-blue-300 dark:hover:border-blue-700",
    ring: "text-blue-600 dark:text-blue-400",
  },
  emerald: {
    badge: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
    iconBg: "bg-emerald-600 text-white",
    border: "hover:border-emerald-300 dark:hover:border-emerald-700",
    ring: "text-emerald-600 dark:text-emerald-400",
  },
  amber: {
    badge: "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300",
    iconBg: "bg-amber-600 text-white",
    border: "hover:border-amber-300 dark:hover:border-amber-700",
    ring: "text-amber-600 dark:text-amber-400",
  },
};

export default function GrandRecordsPage() {
  const { profile, isConfigured } = useAuth();

  const [classes, setClasses] = React.useState<SchoolClass[]>([]);
  const [students, setStudents] = React.useState<StudentRecord[]>([]);
  const [demoLoaded, setDemoLoaded] = React.useState(false);
  const [exams, setExams] = React.useState<PortalExam[]>([]);
  const [attempts, setAttempts] = React.useState<PortalAttempt[]>([]);

  const [searchQuery, setSearchQuery] = React.useState("");
  const [selectedClassId, setSelectedClassId] = React.useState("all");
  const [selectedSubject, setSelectedSubject] = React.useState("all");
  const [selectedYear, setSelectedYear] = React.useState("all");

  const [showCreateForm, setShowCreateForm] = React.useState(false);
  const [newClassName, setNewClassName] = React.useState("");
  const [newClassSection, setNewClassSection] = React.useState("");
  const [newClassYear, setNewClassYear] = React.useState("2026–2027");
  const [newClassTone, setNewClassTone] =
    React.useState<NonNullable<SchoolClass["colorTone"]>>("indigo");
  const [formError, setFormError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const sync = () => {
      const store = readLocalDevStore();
      setClasses(store.classes);
      setStudents(store.students);
      setDemoLoaded(store.demoLoaded);
    };
    sync();
    return subscribeLocalDevStore(sync);
  }, []);

  React.useEffect(() => {
    return subscribeAllPortalExams(
      profile?.uid ?? null,
      isConfigured,
      (list) => setExams(list)
    );
  }, [profile?.uid, isConfigured]);

  React.useEffect(() => {
    return subscribePortalAttemptsForExams(exams, isConfigured, (list) => {
      setAttempts(list);
    });
  }, [exams, isConfigured]);

  const subjects = React.useMemo(() => {
    const set = new Set<string>();
    exams.forEach((e) => {
      if (e.subject) set.add(e.subject);
    });
    return Array.from(set).sort();
  }, [exams]);

  const years = React.useMemo(() => {
    const set = new Set<string>();
    classes.forEach((c) => {
      if (c.academicYear) set.add(c.academicYear);
    });
    return Array.from(set).sort().reverse();
  }, [classes]);

  const filteredClasses = React.useMemo(() => {
    return classes.filter((cls) => {
      if (selectedClassId !== "all" && cls.id !== selectedClassId) return false;
      if (selectedYear !== "all" && cls.academicYear !== selectedYear) return false;
      if (selectedSubject !== "all") {
        const hasSubjectExam = exams.some(
          (e) =>
            e.subject === selectedSubject &&
            (e.assignedClassIds.includes(cls.id) ||
              e.assignedStudentIds.some((sid) => cls.studentIds.includes(sid)))
        );
        if (!hasSubjectExam) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const classMatch =
          cls.name.toLowerCase().includes(q) ||
          (cls.section ?? "").toLowerCase().includes(q);
        const studentMatch = students.some(
          (s) =>
            s.classId === cls.id &&
            (s.name.toLowerCase().includes(q) ||
              s.studentCode.toLowerCase().includes(q) ||
              s.email.toLowerCase().includes(q))
        );
        if (!classMatch && !studentMatch) return false;
      }
      return true;
    });
  }, [classes, exams, students, selectedClassId, selectedYear, selectedSubject, searchQuery]);

  const matchingStudents = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return students.filter(
      (s) =>
        (selectedClassId === "all" || s.classId === selectedClassId) &&
        (s.name.toLowerCase().includes(q) ||
          s.studentCode.toLowerCase().includes(q) ||
          s.email.toLowerCase().includes(q))
    );
  }, [students, searchQuery, selectedClassId]);

  const finalizedAttempts = React.useMemo(
    () =>
      attempts.filter(
        (a) => a.gradingStatus === "finalized" && typeof a.finalPercentage === "number"
      ),
    [attempts]
  );

  const handleCreateClass = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClassName.trim()) {
      setFormError("Please enter a class name.");
      return;
    }
    setFormError(null);
    createSchoolClass({
      name: newClassName,
      section: newClassSection,
      academicYear: newClassYear,
      colorTone: newClassTone,
      teacherId: profile?.uid,
    });
    setNewClassName("");
    setNewClassSection("");
    setShowCreateForm(false);
  };

  return (
    <TeacherShell
      title="Grand Records"
      subtitle="School-wide classes, student rosters, and verified academic performance."
      breadcrumbs={[{ label: "Dashboard", href: "/teacher" }, { label: "Grand Records" }]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {demoLoaded ? (
            <Button
              variant="outline"
              onClick={() => clearLocalDevDemoData()}
              className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs gap-1.5"
            >
              <Trash2 className="h-4 w-4" />
              Clear Demo Data
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() =>
                loadLocalDevDemoData(
                  profile?.uid ?? "local_teacher",
                  profile?.name ?? "Teacher"
                )
              }
              className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs gap-1.5"
            >
              <Sparkles className="h-4 w-4 text-indigo-600" />
              Load Demo Data
            </Button>
          )}
          <Button
            onClick={() => setShowCreateForm((v) => !v)}
            className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3.5 lg:text-xs gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700"
          >
            {showCreateForm ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
            {showCreateForm ? "Close" : "Create Class"}
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {demoLoaded ? (
          <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
            <Database className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <span className="font-semibold">Local Dev Mode active:</span> Class rosters and
              demo student records are stored in browser localStorage and clearly separated from
              live backend records.
            </div>
          </div>
        ) : null}

        {/* Shared Cohort Analytics Overview */}
        <CohortAnalyticsPanel
          title="Grand Records Analytics"
          subtitle="Verified totals across authorized classes, exams, and finalized results."
          studentsCount={students.length}
          exams={exams}
          attempts={attempts}
          subject={selectedSubject}
        />

        {/* Inline Create Class Form */}
        {showCreateForm ? (
          <form
            onSubmit={handleCreateClass}
            className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Create New Class
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Classes are stored locally in Local Dev Mode until a dedicated roster table is
                  provisioned.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Class Name *
                </label>
                <Input
                  value={newClassName}
                  onChange={(e) => setNewClassName(e.target.value)}
                  placeholder="e.g. Grade 12 — Section A"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Department / Section
                </label>
                <Input
                  value={newClassSection}
                  onChange={(e) => setNewClassSection(e.target.value)}
                  placeholder="e.g. Sciences"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Academic Year
                </label>
                <Input
                  value={newClassYear}
                  onChange={(e) => setNewClassYear(e.target.value)}
                  placeholder="2026–2027"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Card Accent
                </label>
                <select
                  value={newClassTone}
                  onChange={(e) =>
                    setNewClassTone(e.target.value as NonNullable<SchoolClass["colorTone"]>)
                  }
                  className="h-11 sm:h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                >
                  <option value="indigo">Indigo</option>
                  <option value="teal">Teal</option>
                  <option value="violet">Violet</option>
                  <option value="blue">Blue</option>
                  <option value="emerald">Emerald</option>
                  <option value="amber">Amber</option>
                </select>
              </div>
            </div>

            {formError ? (
              <p className="mt-3 text-xs font-medium text-rose-600 dark:text-rose-400">
                {formError}
              </p>
            ) : null}

            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowCreateForm(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                className="bg-indigo-600 text-white hover:bg-indigo-700"
              >
                Save Class
              </Button>
            </div>
          </form>
        ) : null}

        {/* Summary Counters */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Total Classes
            </p>
            <p className="mt-1.5 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {classes.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Registered Students
            </p>
            <p className="mt-1.5 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {students.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Active / Historical Exams
            </p>
            <p className="mt-1.5 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {exams.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Finalized Attempts
            </p>
            <p className="mt-1.5 text-3xl font-bold text-emerald-600 tabular-nums dark:text-emerald-400">
              {finalizedAttempts.length}
            </p>
          </div>
        </div>

        {/* Search & Filters */}
        <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs lg:flex-row lg:items-center dark:border-slate-800 dark:bg-slate-900">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search classes, student names, IDs, or email..."
              className="pl-9"
            />
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:flex lg:items-center">
            <select
              value={selectedClassId}
              onChange={(e) => setSelectedClassId(e.target.value)}
              aria-label="Filter by class"
              className="h-11 sm:h-10 w-full lg:w-auto rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="all">All Classes</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              value={selectedSubject}
              onChange={(e) => setSelectedSubject(e.target.value)}
              aria-label="Filter by subject"
              className="h-11 sm:h-10 w-full lg:w-auto rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="all">All Subjects</option>
              {subjects.map((sub) => (
                <option key={sub} value={sub}>
                  {sub}
                </option>
              ))}
            </select>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              aria-label="Filter by academic year"
              className="h-11 sm:h-10 w-full lg:w-auto rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="all">All Years</option>
              {years.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Direct Student Search Matches */}
        {matchingStudents.length > 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
              Matching Students ({matchingStudents.length})
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {matchingStudents.map((stu) => (
                <Link
                  key={stu.id}
                  href={`/teacher/records/students/${stu.id}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3.5 py-2.5 transition-colors hover:border-indigo-300 hover:bg-indigo-50/40 dark:border-slate-800 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/30"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                      {stu.name}
                    </p>
                    <p className="truncate text-xs text-slate-500 tabular-nums dark:text-slate-400">
                      {stu.studentCode} · {stu.className}
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
                </Link>
              ))}
            </div>
          </div>
        ) : null}

        {/* Classes Grid */}
        {classes.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center dark:border-slate-700 dark:bg-slate-900">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
              <FolderKanban className="h-6 w-6" />
            </div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              No classes recorded yet
            </h2>
            <p className="mt-1.5 max-w-md text-sm text-slate-500 dark:text-slate-400">
              Create your first class to organize students and track finalized academic results,
              or load the clearly badged Local Dev Mode demo dataset to explore.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <Button
                onClick={() => setShowCreateForm(true)}
                className="gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700"
              >
                <Plus className="h-4 w-4" />
                Create First Class
              </Button>
              <Button
                variant="outline"
                onClick={() =>
                  loadLocalDevDemoData(
                    profile?.uid ?? "local_teacher",
                    profile?.name ?? "Teacher"
                  )
                }
                className="gap-1.5"
              >
                <Sparkles className="h-4 w-4 text-indigo-600" />
                Load Demo Data
              </Button>
            </div>
          </div>
        ) : filteredClasses.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center dark:border-slate-800 dark:bg-slate-900">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No classes match your current search or filters.
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                setSearchQuery("");
                setSelectedClassId("all");
                setSelectedSubject("all");
                setSelectedYear("all");
              }}
            >
              Reset Filters
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
            {filteredClasses.map((cls) => {
              const tone = TONE_STYLES[cls.colorTone ?? "indigo"];
              const classStudents = students.filter((s) => s.classId === cls.id);
              const classStudentIds = new Set(classStudents.map((s) => s.id));
              const classExams = exams.filter(
                (e) =>
                  e.assignedClassIds.includes(cls.id) ||
                  e.assignedStudentIds.some((sid) => classStudentIds.has(sid))
              );
              const classFinalized = finalizedAttempts.filter(
                (a) => a.classId === cls.id || classStudentIds.has(a.studentId)
              );
              const avgPct =
                classFinalized.length > 0
                  ? classFinalized.reduce((s, a) => s + (a.finalPercentage ?? 0), 0) /
                    classFinalized.length
                  : null;
              const pendingCount = attempts.filter(
                (a) =>
                  (a.classId === cls.id || classStudentIds.has(a.studentId)) &&
                  a.gradingStatus !== "finalized" &&
                  (a.status === "submitted" || isAttemptTerminated(a.status))
              ).length;

              return (
                <Link
                  key={cls.id}
                  href={`/teacher/records/classes/${cls.id}`}
                  className={`group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition-all duration-150 ${tone.border} dark:border-slate-800 dark:bg-slate-900`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${tone.iconBg}`}
                      >
                        <GraduationCap className="h-5 w-5" />
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {cls.isDemo ? (
                          <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                            Demo
                          </span>
                        ) : null}
                        <span className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${tone.badge}`}>
                          {cls.academicYear || "2026–2027"}
                        </span>
                      </div>
                    </div>

                    <h3 className="mt-4 text-lg font-semibold text-slate-900 group-hover:text-indigo-700 dark:text-white dark:group-hover:text-indigo-300">
                      {cls.name}
                    </h3>
                    <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
                      {cls.section || "General Curriculum"}
                    </p>

                    <div className="mt-5 grid grid-cols-3 gap-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                      <div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Students</p>
                        <p className="text-base font-bold text-slate-900 tabular-nums dark:text-white">
                          {classStudents.length}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Exams</p>
                        <p className="text-base font-bold text-slate-900 tabular-nums dark:text-white">
                          {classExams.length}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Final Avg</p>
                        <p className="text-base font-bold text-slate-900 tabular-nums dark:text-white">
                          {avgPct !== null ? `${avgPct.toFixed(0)}%` : "—"}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-2 pt-3 text-sm border-t border-slate-100 dark:border-slate-800">
                    <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                      <Users className="h-3.5 w-3.5" />
                      {pendingCount > 0 ? `${pendingCount} awaiting grading` : "View class roster"}
                    </span>
                    <span className={`inline-flex items-center gap-1 text-xs font-semibold ${tone.ring}`}>
                      Open
                      <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5 motion-reduce:transform-none" />
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </TeacherShell>
  );
}
