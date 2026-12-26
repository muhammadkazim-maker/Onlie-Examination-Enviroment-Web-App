"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Camera,
  CameraOff,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  UserCheck,
  X,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { AnimatedSelect } from "@/components/ui/animated-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getViolationSnapshot } from "@/lib/firebase-db";
import { resilientFetch } from "@/lib/utils/resilient-fetch";
import { formatDateTime } from "@/lib/utils";

export interface AdminViolationRecord {
  id: string;
  attemptId: string;
  examId: string;
  examTitle: string;
  teacherId: string;
  teacherName: string;
  studentUid: string;
  studentName: string;
  classId: string | null;
  className: string | null;
  type: string;
  message: string;
  hasSnapshot: boolean;
  snapshotEndpoint: string | null;
  createdAt: string | null;
}

interface FilterFacets {
  exams: Array<{ id: string; title: string; teacherName: string }>;
  classes: Array<{ id: string; name: string }>;
  students: Array<{
    uid: string;
    name: string;
    classId: string | null;
    className: string | null;
  }>;
}

const VIOLATION_TYPE_LABELS: Record<string, string> = {
  no_face: "Face Out of Frame",
  face_out_of_frame: "Face Out of Frame",
  multiple_faces: "Multiple People",
  identity_mismatch: "Unauthorized Person",
  gaze_away: "Head Turn / Gaze Away",
  head_turn: "Head Turn / Gaze Away",
  electronic_device: "Electronic Device",
  tab_switch: "Tab / Window Switch",
  fullscreen_exit: "Fullscreen Exit",
  voice_detected: "Voice / Speech Detected",
  copy_paste: "Prohibited Shortcut",
  devtools_open: "DevTools Opened",
};

function formatViolationTypeLabel(type: string): string {
  const key = type.trim().toLowerCase();
  if (VIOLATION_TYPE_LABELS[key]) return VIOLATION_TYPE_LABELS[key];
  return key
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function getViolationAccentClass(type: string): string {
  const key = type.trim().toLowerCase();
  if (
    key === "no_face" ||
    key === "face_out_of_frame" ||
    key === "multiple_faces" ||
    key === "identity_mismatch" ||
    key === "electronic_device"
  ) {
    return "text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-950/50 dark:border-rose-500/30";
  }
  if (
    key === "gaze_away" ||
    key === "head_turn" ||
    key === "tab_switch" ||
    key === "voice_detected"
  ) {
    return "text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/50 dark:border-amber-500/30";
  }
  return "text-slate-700 bg-slate-100 border-slate-200 dark:text-slate-300 dark:bg-white/[0.06] dark:border-white/[0.12]";
}

export function AdminViolationsPanel({
  fixedExamId,
  initialExamId = "",
  title = "Proctoring Violations & Evidence Snapshots",
  subtitle,
  compact = false,
}: {
  fixedExamId?: string;
  initialExamId?: string;
  title?: string;
  subtitle?: string;
  compact?: boolean;
}) {
  const { getIdToken } = useAuth();

  const [violations, setViolations] = React.useState<AdminViolationRecord[]>([]);
  const [facets, setFacets] = React.useState<FilterFacets>({
    exams: [],
    classes: [],
    students: [],
  });
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [examFilter, setExamFilter] = React.useState<string>(
    fixedExamId || initialExamId || "all"
  );
  const [classFilter, setClassFilter] = React.useState<string>("all");
  const [studentFilter, setStudentFilter] = React.useState<string>("all");
  const [typeFilter, setTypeFilter] = React.useState<string>("all");
  const [search, setSearch] = React.useState<string>("");

  // Click-to-load Snapshot Lightbox state (zero image egress until clicked!)
  const [activeViolation, setActiveViolation] =
    React.useState<AdminViolationRecord | null>(null);
  const [snapshotUrl, setSnapshotUrl] = React.useState<string | null>(null);
  const [snapshotLoading, setSnapshotLoading] = React.useState(false);
  const [snapshotError, setSnapshotError] = React.useState<string | null>(null);

  // Per-session blob URL cache with guaranteed revocation on unmount
  const blobCacheRef = React.useRef<Map<string, string>>(new Map());
  const facetsLoadedRef = React.useRef(false);

  React.useEffect(() => {
    const cache = blobCacheRef.current;
    return () => {
      for (const url of cache.values()) {
        if (url.startsWith("blob:")) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Safe ignore
          }
        }
      }
      cache.clear();
    };
  }, []);

  const [reloadTick, setReloadTick] = React.useState(0);
  const effectiveExamId = fixedExamId || (examFilter !== "all" ? examFilter : "");

  // Fetch once on mount and whenever explicit server filters or manual Refresh change (ZERO polling intervals!)
  React.useEffect(() => {
    let active = true;
    const isManualRefresh = reloadTick > 0;

    async function loadViolations() {
      try {
        const token = await getIdToken();
        if (!active) return;
        if (!token) {
          throw new Error("Administrator session expired. Please sign in again.");
        }
        const params = new URLSearchParams();
        if (effectiveExamId) params.set("examId", effectiveExamId);
        if (!fixedExamId && classFilter !== "all") params.set("classId", classFilter);
        if (studentFilter !== "all") params.set("studentUid", studentFilter);
        if (typeFilter !== "all") params.set("type", typeFilter);
        params.set("limit", compact ? "100" : "150");
        if (!fixedExamId && (!facetsLoadedRef.current || isManualRefresh)) {
          params.set("includeFilters", "1");
        }

        const res = await resilientFetch(
          `/api/admin/violations?${params.toString()}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          }
        );
        if (!active) return;
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || "Failed to load violations.");
        }
        const data = (await res.json()) as {
          violations?: AdminViolationRecord[];
          filters?: FilterFacets;
        };
        if (!active) return;
        setViolations(Array.isArray(data.violations) ? data.violations : []);
        if (data.filters) {
          setFacets(data.filters);
          facetsLoadedRef.current = true;
        }
        setError(null);
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof Error ? err.message : "Unable to load proctoring violations."
        );
      } finally {
        if (active) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }

    void loadViolations();
    return () => {
      active = false;
    };
  }, [
    classFilter,
    compact,
    effectiveExamId,
    fixedExamId,
    getIdToken,
    reloadTick,
    studentFilter,
    typeFilter,
  ]);

  const triggerManualRefresh = React.useCallback(() => {
    setRefreshing(true);
    setError(null);
    setReloadTick((n) => n + 1);
  }, []);

  const loadSnapshotForViolation = React.useCallback(
    async (violation: AdminViolationRecord, forceReload = false) => {
      setActiveViolation(violation);
      setSnapshotError(null);

      const cached = blobCacheRef.current.get(violation.id);
      if (cached && !forceReload) {
        setSnapshotUrl(cached);
        setSnapshotLoading(false);
        return;
      }

      setSnapshotUrl(null);
      setSnapshotLoading(true);
      try {
        const token = await getIdToken();
        if (!token) {
          throw new Error("Administrator session expired. Please sign in again.");
        }
        const loadedUrl = await getViolationSnapshot(violation.id, token);
        if (!loadedUrl) {
          setSnapshotUrl(null);
          setSnapshotError("No snapshot image was captured for this violation.");
        } else {
          const prev = blobCacheRef.current.get(violation.id);
          if (prev && prev !== loadedUrl && prev.startsWith("blob:")) {
            try {
              URL.revokeObjectURL(prev);
            } catch {
              // Ignore
            }
          }
          blobCacheRef.current.set(violation.id, loadedUrl);
          setSnapshotUrl(loadedUrl);
        }
      } catch (err) {
        setSnapshotError(
          err instanceof Error
            ? err.message
            : "Unable to load evidence snapshot right now."
        );
      } finally {
        setSnapshotLoading(false);
      }
    },
    [getIdToken]
  );

  // Escape key closes lightbox modal cleanly
  React.useEffect(() => {
    if (!activeViolation) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveViolation(null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [activeViolation]);

  const availableTypes = React.useMemo(() => {
    const set = new Set<string>([
      "no_face",
      "multiple_faces",
      "identity_mismatch",
      "gaze_away",
      "electronic_device",
      "tab_switch",
      "voice_detected",
      "fullscreen_exit",
    ]);
    for (const v of violations) {
      if (v.type) set.add(v.type);
    }
    return Array.from(set);
  }, [violations]);

  const visibleStudentsForSelect = React.useMemo(() => {
    if (fixedExamId) {
      const map = new Map<string, string>();
      for (const v of violations) {
        if (v.studentUid && !map.has(v.studentUid)) {
          map.set(v.studentUid, v.studentName);
        }
      }
      return Array.from(map.entries())
        .map(([uid, name]) => ({ uid, name }))
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    const base =
      classFilter === "all"
        ? facets.students
        : facets.students.filter((s) => s.classId === classFilter);
    return base;
  }, [classFilter, facets.students, fixedExamId, violations]);

  const filteredViolations = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return violations;
    return violations.filter(
      (v) =>
        v.studentName.toLowerCase().includes(q) ||
        v.examTitle.toLowerCase().includes(q) ||
        v.teacherName.toLowerCase().includes(q) ||
        v.message.toLowerCase().includes(q) ||
        formatViolationTypeLabel(v.type).toLowerCase().includes(q) ||
        (v.className ?? "").toLowerCase().includes(q)
    );
  }, [search, violations]);

  const snapshotCount = React.useMemo(
    () => filteredViolations.filter((v) => v.hasSnapshot).length,
    [filteredViolations]
  );

  const hasActiveFilters =
    (!fixedExamId && examFilter !== "all") ||
    (!fixedExamId && classFilter !== "all") ||
    studentFilter !== "all" ||
    typeFilter !== "all" ||
    search.trim().length > 0;

  const resetFilters = () => {
    if (!fixedExamId) {
      setExamFilter("all");
      setClassFilter("all");
    }
    setStudentFilter("all");
    setTypeFilter("all");
    setSearch("");
  };

  return (
    <section className="space-y-4">
      {/* Header & Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3.5 sm:px-5 dark:border-white/[0.10] dark:bg-background">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4.5 w-4.5 shrink-0 text-rose-600 dark:text-rose-400" />
            <h2 className="portal-display text-base font-bold text-slate-900 dark:text-white truncate">
              {title}
            </h2>
          </div>
          {subtitle && (
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {subtitle}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span>
              <strong className="font-semibold text-slate-900 dark:text-white">
                {filteredViolations.length}
              </strong>{" "}
              logged
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="font-semibold text-slate-900 dark:text-white">
                {snapshotCount}
              </strong>{" "}
              with snapshot
            </span>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing || loading}
            onClick={triggerManualRefresh}
            className="whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            Refresh
          </Button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/[0.10] dark:bg-background">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className={`relative ${fixedExamId ? "md:col-span-5" : "md:col-span-4"}`}>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                fixedExamId
                  ? "Search student, violation reason..."
                  : "Search student, exam, teacher, reason..."
              }
              className="pl-9"
            />
          </div>

          {!fixedExamId && (
            <div className="md:col-span-3">
              <AnimatedSelect
                value={examFilter}
                onChange={setExamFilter}
                ariaLabel="Filter violations by exam"
                fullWidth
                options={[
                  { value: "all", label: "All Exams", count: facets.exams.length },
                  ...facets.exams.map((e) => ({
                    value: e.id,
                    label: e.title,
                    description: `Owner: ${e.teacherName}`,
                  })),
                ]}
              />
            </div>
          )}

          {!fixedExamId && (
            <div className="md:col-span-2">
              <AnimatedSelect
                value={classFilter}
                onChange={(val) => {
                  setClassFilter(val);
                  setStudentFilter("all");
                }}
                ariaLabel="Filter violations by class"
                fullWidth
                options={[
                  { value: "all", label: "All Classes", count: facets.classes.length },
                  ...facets.classes.map((c) => ({ value: c.id, label: c.name })),
                ]}
              />
            </div>
          )}

          <div className={fixedExamId ? "md:col-span-4" : "md:col-span-3"}>
            <AnimatedSelect
              value={typeFilter}
              onChange={setTypeFilter}
              ariaLabel="Filter violations by type"
              fullWidth
              options={[
                { value: "all", label: "All Violation Types" },
                ...availableTypes.map((t) => ({
                  value: t,
                  label: formatViolationTypeLabel(t),
                })),
              ]}
            />
          </div>

          {visibleStudentsForSelect.length > 0 && (
            <div className={fixedExamId ? "md:col-span-3" : "md:col-span-4"}>
              <AnimatedSelect
                value={studentFilter}
                onChange={setStudentFilter}
                ariaLabel="Filter violations by student"
                fullWidth
                options={[
                  {
                    value: "all",
                    label: "All Students",
                    count: visibleStudentsForSelect.length,
                  },
                  ...visibleStudentsForSelect.map((s) => ({
                    value: s.uid,
                    label: s.name,
                  })),
                ]}
              />
            </div>
          )}

          {hasActiveFilters && (
            <div className="flex items-center md:col-span-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={resetFilters}
                className="text-xs text-slate-600 dark:text-slate-300"
              >
                Reset Filters
              </Button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={triggerManualRefresh}
          >
            Retry
          </Button>
        </div>
      )}

      {/* Ledger Table (Desktop) + Cards (Mobile) */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-white/[0.10] dark:bg-background">
        {loading ? (
          <div className="divide-y divide-slate-100 dark:divide-white/[0.06]">
            {[1, 2, 3, 4, 5].map((n) => (
              <div
                key={n}
                className="flex items-center justify-between gap-4 px-4 py-3.5"
              >
                <div className="space-y-2 flex-1">
                  <div className="h-3.5 w-44 animate-pulse rounded bg-slate-200 dark:bg-white/[0.08]" />
                  <div className="h-3 w-72 animate-pulse rounded bg-slate-100 dark:bg-white/[0.05]" />
                </div>
                <div className="h-8 w-28 animate-pulse rounded-lg bg-slate-200 dark:bg-white/[0.08]" />
              </div>
            ))}
          </div>
        ) : filteredViolations.length === 0 ? (
          <div className="py-12 px-4 text-center space-y-2.5">
            <ShieldAlert className="mx-auto h-8 w-8 text-slate-400" />
            <p className="text-sm font-semibold text-slate-900 dark:text-white">
              No proctoring violations found
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              {hasActiveFilters
                ? "Try clearing one or more filters to view all institutional violation logs."
                : "Violations and captured evidence snapshots across all teacher and admin exams will appear here automatically."}
            </p>
            {hasActiveFilters && (
              <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
                Clear Filters
              </Button>
            )}
          </div>
        ) : (
          <>
            {/* Desktop High-Density Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-400">
                    <th className="px-4 py-2.5">Student</th>
                    {!fixedExamId && <th className="px-4 py-2.5">Exam & Teacher</th>}
                    <th className="px-4 py-2.5">Violation</th>
                    <th className="px-4 py-2.5">Time</th>
                    <th className="px-4 py-2.5 text-right">Evidence</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs dark:divide-white/[0.06]">
                  {filteredViolations.map((v) => (
                    <tr
                      key={v.id}
                      className="transition-colors hover:bg-slate-50/70 dark:hover:bg-white/[0.03]"
                    >
                      <td className="px-4 py-3 align-top">
                        <p className="font-semibold text-slate-900 dark:text-white">
                          {v.studentName}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {v.className || "Unassigned class"}
                        </p>
                      </td>

                      {!fixedExamId && (
                        <td className="px-4 py-3 align-top max-w-[240px]">
                          {v.examId ? (
                            <Link
                              href={`/admin/exams/${v.examId}`}
                              className="font-semibold text-slate-900 hover:text-primary dark:text-white dark:hover:text-primary line-clamp-1"
                            >
                              {v.examTitle}
                            </Link>
                          ) : (
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {v.examTitle}
                            </span>
                          )}
                          <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                            <UserCheck className="h-3 w-3 text-primary shrink-0" />
                            <span className="truncate">{v.teacherName}</span>
                          </p>
                        </td>
                      )}

                      <td className="px-4 py-3 align-top max-w-[340px]">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${getViolationAccentClass(v.type)}`}
                        >
                          {formatViolationTypeLabel(v.type)}
                        </span>
                        <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300 line-clamp-2">
                          {v.message}
                        </p>
                      </td>

                      <td className="px-4 py-3 align-top whitespace-nowrap text-slate-500 dark:text-slate-400 tabular-nums">
                        {v.createdAt ? formatDateTime(v.createdAt) : "—"}
                      </td>

                      <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          {v.hasSnapshot ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => void loadSnapshotForViolation(v)}
                              className="h-8 gap-1.5 text-xs font-semibold"
                            >
                              <Camera className="h-3.5 w-3.5 text-primary" />
                              View Snapshot
                            </Button>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500">
                              <CameraOff className="h-3.5 w-3.5" />
                              No snapshot captured
                            </span>
                          )}
                          {v.attemptId && (
                            <Button
                              asChild
                              size="sm"
                              variant="ghost"
                              className="h-8 px-2 text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                              title="Inspect full attempt report"
                            >
                              <Link href={`/admin/records/attempts/${v.attemptId}`}>
                                <ExternalLink className="h-3.5 w-3.5" />
                              </Link>
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Responsive Stacked List */}
            <div className="divide-y divide-slate-100 md:hidden dark:divide-white/[0.06]">
              {filteredViolations.map((v) => (
                <div key={v.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {v.studentName}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {v.className || "Unassigned class"}
                        {" · "}
                        <span className="tabular-nums">
                          {v.createdAt ? formatDateTime(v.createdAt) : "—"}
                        </span>
                      </p>
                    </div>
                    <span
                      className={`shrink-0 inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${getViolationAccentClass(v.type)}`}
                    >
                      {formatViolationTypeLabel(v.type)}
                    </span>
                  </div>

                  {!fixedExamId && (
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      <span className="font-medium text-slate-900 dark:text-white">
                        {v.examTitle}
                      </span>{" "}
                      <span className="text-slate-400">·</span> {v.teacherName}
                    </p>
                  )}

                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {v.message}
                  </p>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    {v.hasSnapshot ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void loadSnapshotForViolation(v)}
                        className="min-h-[38px] gap-1.5 text-xs font-semibold"
                      >
                        <Camera className="h-3.5 w-3.5 text-primary" />
                        View Snapshot
                      </Button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs text-slate-400 dark:text-slate-500">
                        <CameraOff className="h-3.5 w-3.5" />
                        No snapshot captured
                      </span>
                    )}

                    {v.attemptId && (
                      <Button asChild size="sm" variant="ghost" className="text-xs">
                        <Link href={`/admin/records/attempts/${v.attemptId}`}>
                          Attempt
                          <ExternalLink className="h-3.5 w-3.5" />
                        </Link>
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Click-to-Load Authenticated Evidence Snapshot Lightbox Modal */}
      {activeViolation && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Violation evidence snapshot"
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/80 p-3 sm:p-6"
          onClick={() => setActiveViolation(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-black"
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5 sm:px-5 dark:border-white/[0.10]">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${getViolationAccentClass(activeViolation.type)}`}
                  >
                    {formatViolationTypeLabel(activeViolation.type)}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {activeViolation.createdAt
                      ? formatDateTime(activeViolation.createdAt)
                      : "Timestamp unavailable"}
                  </span>
                </div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  {activeViolation.studentName}
                  {activeViolation.className ? ` · ${activeViolation.className}` : ""}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {activeViolation.examTitle} · Owner: {activeViolation.teacherName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveViolation(null)}
                aria-label="Close snapshot preview"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-white/[0.12] dark:text-slate-300 dark:hover:bg-white/[0.08] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Modal Image Viewport */}
            <div className="overflow-y-auto p-4 sm:p-5 space-y-4">
              <div className="relative flex min-h-[240px] items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-950 dark:border-white/[0.10]">
                {snapshotLoading ? (
                  <div className="flex flex-col items-center gap-2 py-12 text-slate-300">
                    <Loader2 className="h-7 w-7 animate-spin text-primary" />
                    <span className="text-xs">Loading authenticated evidence snapshot...</span>
                  </div>
                ) : snapshotUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={snapshotUrl}
                    alt={`Violation evidence for ${activeViolation.studentName}`}
                    className="max-h-[55dvh] w-auto max-w-full object-contain"
                  />
                ) : (
                  <div className="flex flex-col items-center gap-2.5 px-6 py-12 text-center text-slate-300">
                    <ImageIcon className="h-8 w-8 text-slate-500" />
                    <p className="text-xs font-medium">
                      {snapshotError || "No snapshot captured for this violation."}
                    </p>
                    {activeViolation.hasSnapshot && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          void loadSnapshotForViolation(activeViolation, true)
                        }
                        className="border-white/20 bg-white/10 text-white hover:bg-white/20"
                      >
                        Retry Snapshot
                      </Button>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-700 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-200">
                <p className="font-semibold text-slate-900 dark:text-white mb-0.5">
                  Violation Details
                </p>
                <p className="leading-relaxed">{activeViolation.message}</p>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-3 sm:px-5 dark:border-white/[0.10]">
              <div className="flex items-center gap-2">
                {activeViolation.attemptId && (
                  <Button asChild variant="outline" size="sm">
                    <Link
                      href={`/admin/records/attempts/${activeViolation.attemptId}`}
                      onClick={() => setActiveViolation(null)}
                    >
                      Open Attempt Report
                      <ExternalLink className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                )}
                {activeViolation.examId && !fixedExamId && (
                  <Button asChild variant="outline" size="sm">
                    <Link
                      href={`/admin/exams/${activeViolation.examId}`}
                      onClick={() => setActiveViolation(null)}
                    >
                      Inspect Exam
                    </Link>
                  </Button>
                )}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setActiveViolation(null)}
              >
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
