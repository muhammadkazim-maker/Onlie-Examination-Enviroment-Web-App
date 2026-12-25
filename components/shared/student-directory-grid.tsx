"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircle,
  Calendar,
  FileText,
  GraduationCap,
  Hash,
  Mail,
  RefreshCw,
  Search,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  formatJoinDate,
  getStudentInitials,
  matchesStudentDirectoryQuery,
  sortClassesCanonically,
  type DirectoryClassOption,
  type StudentDirectoryItem,
} from "@/lib/student-directory";
import { dedupeById } from "@/lib/utils/duplicate-students";
import { cn } from "@/lib/utils";

function StudentCardAvatar({
  src,
  name,
}: {
  src: string | null | undefined;
  name: string;
}) {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const showImage = Boolean(src) && failedSrc !== src;
  const initials = getStudentInitials(name);

  if (showImage && src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={`${name} profile photo`}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailedSrc(src)}
        className="h-20 w-20 sm:h-24 sm:w-24 rounded-full object-cover object-center ring-2 ring-blue-100 dark:ring-blue-500/25 bg-slate-100 dark:bg-slate-900"
      />
    );
  }

  return (
    <div
      aria-label={`${name} initials avatar`}
      className="flex h-20 w-20 sm:h-24 sm:w-24 items-center justify-center rounded-full bg-gradient-to-br from-blue-700 via-blue-600 to-sky-500 text-xl sm:text-2xl font-bold tracking-tight text-white ring-2 ring-blue-100 dark:ring-blue-500/30 select-none"
    >
      {initials}
    </div>
  );
}

function StudentDirectorySkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading students"
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
    >
      {Array.from({ length: 8 }).map((_, idx) => (
        <div
          key={idx}
          className="flex h-full flex-col rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0D0D12]"
        >
          <div className="flex flex-col items-center">
            <div className="h-20 w-20 sm:h-24 sm:w-24 animate-pulse rounded-full bg-slate-200/80 dark:bg-white/[0.08]" />
            <div className="mt-4 h-4 w-3/4 animate-pulse rounded-md bg-slate-200/80 dark:bg-white/[0.08]" />
            <div className="mt-2 h-5 w-20 animate-pulse rounded-md bg-blue-100/70 dark:bg-blue-500/15" />
          </div>
          <div className="mt-4 space-y-2">
            <div className="h-3 w-2/3 mx-auto animate-pulse rounded bg-slate-200/70 dark:bg-white/[0.06]" />
            <div className="h-3 w-5/6 mx-auto animate-pulse rounded bg-slate-200/70 dark:bg-white/[0.06]" />
            <div className="h-3 w-1/2 mx-auto animate-pulse rounded bg-slate-200/70 dark:bg-white/[0.06]" />
          </div>
          <div className="mt-auto pt-4">
            <div className="h-10 w-full animate-pulse rounded-xl bg-blue-100/70 dark:bg-blue-500/20" />
          </div>
        </div>
      ))}
    </div>
  );
}

export interface StudentDirectoryGridProps {
  students: StudentDirectoryItem[];
  classes: DirectoryClassOption[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  getGrandRecordHref: (student: StudentDirectoryItem) => string;
  searchPlaceholder?: string;
  extraFilterSlot?: React.ReactNode;
  externalFilterActive?: boolean;
  onResetExternalFilters?: () => void;
  renderCardMenu?: (student: StudentDirectoryItem) => React.ReactNode;
  emptyTitle?: string;
  emptyDescription?: string;
}

export function StudentDirectoryGrid({
  students,
  classes,
  loading = false,
  error = null,
  onRetry,
  getGrandRecordHref,
  searchPlaceholder = "Search by name, email, or roll ID...",
  extraFilterSlot,
  externalFilterActive = false,
  onResetExternalFilters,
  renderCardMenu,
  emptyTitle = "No students match your filters",
  emptyDescription = "Try clearing the search query or selecting All Classes to view every enrolled student.",
}: StudentDirectoryGridProps) {
  const [search, setSearch] = React.useState("");
  const [selectedClassId, setSelectedClassId] = React.useState<string>("all");

  const sortedClasses = React.useMemo(
    () => sortClassesCanonically(classes),
    [classes]
  );

  const uniqueStudents = React.useMemo(
    () => dedupeById(students),
    [students]
  );

  // Derive accurate per-class counts from the deduplicated students list
  const classCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of uniqueStudents) {
      if (s.classId) {
        counts.set(s.classId, (counts.get(s.classId) ?? 0) + 1);
      }
    }
    return counts;
  }, [uniqueStudents]);

  const filteredStudents = React.useMemo(() => {
    return uniqueStudents.filter((student) => {
      if (selectedClassId !== "all" && student.classId !== selectedClassId) {
        return false;
      }
      return matchesStudentDirectoryQuery(student, search);
    });
  }, [uniqueStudents, selectedClassId, search]);

  const hasActiveFilters =
    selectedClassId !== "all" || search.trim().length > 0 || externalFilterActive;

  const resetFilters = () => {
    setSearch("");
    setSelectedClassId("all");
    onResetExternalFilters?.();
  };

  return (
    <div className="space-y-5">
      {/* Toolbar: Search, Desktop Class Selector, Optional Extra Filter & Live Count */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-white/[0.10] dark:bg-[#0A0A0D]">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label="Search students"
              className="h-10 pl-9 pr-9 rounded-xl border-slate-200 bg-slate-50/70 focus-visible:bg-white dark:border-white/[0.12] dark:bg-[#121218] dark:focus-visible:bg-[#15151E]"
            />
            {search.trim().length > 0 && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="hidden md:flex md:items-center md:gap-2.5 shrink-0">
            <select
              value={selectedClassId}
              onChange={(e) => setSelectedClassId(e.target.value)}
              aria-label="Filter students by class"
              className="h-10 min-w-[180px] rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:border-white/[0.12] dark:bg-[#121218] dark:text-slate-100"
            >
              <option value="all">All Classes ({uniqueStudents.length})</option>
              {sortedClasses.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.name}
                  {cls.section ? ` (${cls.section})` : ""} (
                  {classCounts.get(cls.id) ?? cls.studentCount ?? 0})
                </option>
              ))}
            </select>
            {extraFilterSlot}
          </div>

          <div className="flex items-center justify-between gap-2 md:hidden">
            {extraFilterSlot ? (
              <div className="flex-1 min-w-0">{extraFilterSlot}</div>
            ) : (
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 tabular-nums">
                <Users className="h-3.5 w-3.5 text-primary" />
                <span>
                  {filteredStudents.length}{" "}
                  {filteredStudents.length === 1 ? "student" : "students"}
                </span>
              </div>
            )}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="shrink-0 text-xs font-semibold text-primary hover:underline cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Mobile Horizontally Scrollable Class Filter Buttons */}
        <div
          role="tablist"
          aria-label="Filter students by class"
          className="mt-3 flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:hidden"
        >
          <button
            type="button"
            role="tab"
            aria-selected={selectedClassId === "all"}
            onClick={() => setSelectedClassId("all")}
            className={cn(
              "shrink-0 min-h-[38px] rounded-xl px-3.5 text-xs font-semibold whitespace-nowrap transition-[transform,background-color,color] duration-150 active:scale-[0.97] cursor-pointer tabular-nums",
              selectedClassId === "all"
                ? "bg-primary text-white"
                : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-white/[0.12] dark:bg-[#14141B] dark:text-slate-200"
            )}
          >
            All Classes ({uniqueStudents.length})
          </button>
          {sortedClasses.map((cls) => {
            const active = selectedClassId === cls.id;
            const count = classCounts.get(cls.id) ?? cls.studentCount ?? 0;
            return (
              <button
                key={cls.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedClassId(cls.id)}
                className={cn(
                  "shrink-0 min-h-[38px] rounded-xl px-3.5 text-xs font-semibold whitespace-nowrap transition-[transform,background-color,color] duration-150 active:scale-[0.97] cursor-pointer tabular-nums",
                  active
                    ? "bg-primary text-white"
                    : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-white/[0.12] dark:bg-[#14141B] dark:text-slate-200"
                )}
              >
                {cls.name} ({count})
              </button>
            );
          })}
        </div>

        {/* Desktop Subtle Meta Line & Class Quick-Tabs */}
        <div className="mt-3 hidden items-center justify-between gap-3 border-t border-slate-100 pt-3 md:flex dark:border-white/[0.08]">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedClassId("all")}
              className={cn(
                "rounded-lg px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer tabular-nums",
                selectedClassId === "all"
                  ? "bg-primary text-white"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white"
              )}
            >
              All ({uniqueStudents.length})
            </button>
            {sortedClasses.map((cls) => {
              const active = selectedClassId === cls.id;
              const count = classCounts.get(cls.id) ?? cls.studentCount ?? 0;
              return (
                <button
                  key={cls.id}
                  type="button"
                  onClick={() => setSelectedClassId(cls.id)}
                  className={cn(
                    "rounded-lg px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer tabular-nums",
                    active
                      ? "bg-primary text-white"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white"
                  )}
                >
                  {cls.name} ({count})
                </button>
              );
            })}
          </div>

          <div className="flex shrink-0 items-center gap-3 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span>
              Showing{" "}
              <strong className="font-semibold text-slate-900 dark:text-white">
                {filteredStudents.length}
              </strong>{" "}
              of {uniqueStudents.length}
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
              >
                Reset filters
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-sm text-rose-800 sm:flex-row sm:items-center sm:justify-between dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <p className="break-words">{error}</p>
          </div>
          {onRetry && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onRetry}
              className="shrink-0 gap-1.5 border-rose-300 bg-white text-rose-700 hover:bg-rose-100 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          )}
        </div>
      )}

      {/* Main Content Area: Loading / Empty / Unified Card Grid */}
      {loading ? (
        <StudentDirectorySkeleton />
      ) : filteredStudents.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-white/[0.10] dark:bg-[#0D0D12]">
          <GraduationCap className="mx-auto h-9 w-9 text-slate-400" />
          <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-white">
            {emptyTitle}
          </h3>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            {emptyDescription}
          </p>
          {hasActiveFilters && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={resetFilters}
              className="mt-4"
            >
              Reset filters
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredStudents.map((student) => {
            const isSuspended = student.approvalStatus === "suspended";
            const joinDateLabel = formatJoinDate(student.createdAt);

            return (
              <article
                key={student.id}
                className={cn(
                  "group relative flex h-full flex-col rounded-2xl border border-slate-200 bg-white p-5 transition-[border-color,transform] duration-200 hover:border-blue-300 dark:border-white/[0.10] dark:bg-[#0D0D12] dark:hover:border-blue-500/40",
                  isSuspended && "opacity-75"
                )}
              >
                {/* Join Sequence Badge (#N overall school order) */}
                <span
                  aria-label={`Join number ${student.joinNumber}`}
                  className="absolute left-3.5 top-3.5 inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-600 tabular-nums dark:bg-white/[0.08] dark:text-slate-300"
                >
                  #{student.joinNumber}
                </span>

                {/* Optional Admin Action Menu Slot (top-right ⋮) */}
                {renderCardMenu && (
                  <div className="absolute right-2.5 top-2.5 z-10">
                    {renderCardMenu(student)}
                  </div>
                )}

                {/* Top: Centered Student Portrait / Gradient Initials Fallback */}
                <div className="flex flex-col items-center pt-3">
                  <StudentCardAvatar src={student.photoUrl} name={student.name} />
                </div>

                {/* Middle: Name, Class, Compact Metadata */}
                <div className="mt-4 flex flex-col items-center text-center min-w-0">
                  <h3
                    title={student.name}
                    className="w-full truncate text-base font-bold leading-snug text-slate-900 dark:text-white"
                  >
                    {student.name}
                  </h3>

                  <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1.5 text-xs font-medium text-blue-700 dark:text-sky-300">
                    <span>{student.className || "Unassigned"}</span>
                    {isSuspended && (
                      <>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                          ·
                        </span>
                        <span className="font-semibold text-rose-600 dark:text-rose-400">
                          Suspended
                        </span>
                      </>
                    )}
                  </div>

                  <div className="mt-3 w-full space-y-1.5 text-xs text-slate-500 dark:text-slate-400">
                    {student.studentCode && (
                      <p className="flex items-center justify-center gap-1.5 font-mono text-slate-700 dark:text-slate-200 tabular-nums truncate">
                        <Hash className="h-3 w-3 shrink-0 text-slate-400" />
                        <span className="truncate">{student.studentCode}</span>
                      </p>
                    )}

                    <p
                      title={student.email}
                      className="flex items-center justify-center gap-1.5 min-w-0"
                    >
                      <Mail className="h-3 w-3 shrink-0 text-slate-400" />
                      <span className="truncate">{student.email}</span>
                    </p>

                    <p className="flex items-center justify-center gap-1.5 tabular-nums">
                      <Calendar className="h-3 w-3 shrink-0 text-slate-400" />
                      <span>Joined {joinDateLabel}</span>
                    </p>
                  </div>
                </div>

                {/* Bottom: Pinned Primary HES-Blue Grand Record Button */}
                <div className="mt-auto pt-4">
                  <div className="border-t border-slate-100 pt-3 dark:border-white/[0.08]">
                    <Button
                      asChild
                      className="h-10 w-full gap-1.5 rounded-xl bg-primary text-xs font-semibold text-white hover:bg-primary-hover active:scale-[0.98] transition-[transform,background-color] duration-150"
                    >
                      <Link href={getGrandRecordHref(student)}>
                        <FileText className="h-3.5 w-3.5" />
                        Grand Record
                      </Link>
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
