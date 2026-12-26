"use client";

import { resilientFetch } from "@/lib/utils/resilient-fetch";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  Edit3,
  FilePlus2,
  Loader2,
  Search,
  ShieldAlert,
  Trash2,
  UserCheck,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { useAuth } from "@/components/providers/auth-provider";
import { AnimatedSelect } from "@/components/ui/animated-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  fetchStaffClassesCached,
  fetchSwrDeduped,
  getSwrEntry,
  invalidateSwrPrefix,
  setSwrEntry,
} from "@/lib/client-swr-cache";
import {
  evaluateExamScheduleWindow,
  resolveExamOwnerTeacherName,
} from "@/lib/exam-scheduling";
import { formatPktDateTime } from "@/lib/exam-availability";
import { formatDurationReadable } from "@/lib/exam-grading";
import { sortSchoolClasses } from "@/lib/utils/class-order";
import type { ExamDoc, UserProfile } from "@/types/exam";
import type { SchoolClass } from "@/types/teacher-portal";

interface AdminExamsSnapshot {
  exams: ExamDoc[];
  classes: SchoolClass[] | null;
  teachers: UserProfile[] | null;
}

const ADMIN_EXAMS_KEY = "admin-exams-snapshot";

export default function AdminExamsPage() {
  const { profile, getIdToken } = useAuth();
  const uidScope = profile?.uid ?? "";
  const initialSnap = uidScope
    ? getSwrEntry<AdminExamsSnapshot>(uidScope, ADMIN_EXAMS_KEY)
    : undefined;
  const initialClasses = uidScope
    ? getSwrEntry<SchoolClass[]>(uidScope, "staff-classes")
    : undefined;

  const [exams, setExams] = React.useState<ExamDoc[]>(
    () => initialSnap?.exams ?? []
  );
  const [classes, setClasses] = React.useState<SchoolClass[]>(
    () => initialSnap?.classes ?? initialClasses ?? []
  );
  const [teachers, setTeachers] = React.useState<UserProfile[]>(
    () => initialSnap?.teachers ?? []
  );
  const [loading, setLoading] = React.useState(() => !initialSnap);
  const [error, setError] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);

  const [search, setSearch] = React.useState("");
  const [teacherFilter, setTeacherFilter] = React.useState("all");
  const [statusFilter, setStatusFilter] = React.useState("all");
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const [confirmDeleteExam, setConfirmDeleteExam] =
    React.useState<ExamDoc | null>(null);

  const fetchExamsSnapshot = React.useCallback(
    async (force = false): Promise<AdminExamsSnapshot | null> => {
      if (!uidScope) return null;
      return fetchSwrDeduped<AdminExamsSnapshot>(
        uidScope,
        ADMIN_EXAMS_KEY,
        async () => {
          const token = await getIdToken();
          if (!token) {
            return { exams: [], classes: null, teachers: null };
          }
          const headers = { Authorization: `Bearer ${token}` };

          const [exRes, staffClasses, tRes] = await Promise.all([
            resilientFetch("/api/admin/exams", { headers, cache: "no-store"}),
            fetchStaffClassesCached<SchoolClass>(uidScope, token, {
              force,
              ttlMs: 20_000,
            }).catch(() => null),
            resilientFetch("/api/admin/users?role=teacher", { headers, cache: "no-store"}),
          ]);

          if (!exRes.ok) {
            const b = (await exRes.json().catch(() => ({}))) as { error?: string };
            throw new Error(b.error || "Failed to load institutional exams.");
          }

          const exJson = (await exRes.json()) as { exams?: ExamDoc[] };
          const tJson = tRes.ok
            ? ((await tRes.json()) as { users?: UserProfile[] })
            : null;

          return {
            exams: exJson.exams ?? [],
            classes: staffClasses,
            teachers: tJson?.users ?? null,
          };
        },
        { force, ttlMs: 45_000 }
      );
    },
    [uidScope, getIdToken]
  );

  React.useEffect(() => {
    if (!uidScope) return;
    let active = true;
    const cached = getSwrEntry<AdminExamsSnapshot>(uidScope, ADMIN_EXAMS_KEY);
    if (cached) {
      queueMicrotask(() => {
        if (!active) return;
        setExams(cached.exams);
        if (cached.classes) setClasses(cached.classes);
        if (cached.teachers) setTeachers(cached.teachers);
        setLoading(false);
      });
    }

    fetchExamsSnapshot(false)
      .then((snap) => {
        if (!active || !snap) return;
        setExams(snap.exams);
        if (snap.classes) setClasses(snap.classes);
        if (snap.teachers) setTeachers(snap.teachers);
      })
      .catch((err) => {
        if (!active || cached) return;
        setError(
          err instanceof Error ? err.message : "Failed to load examinations.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [uidScope, fetchExamsSnapshot]);

  React.useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const classMap = React.useMemo(() => {
    const map = new Map<string, SchoolClass>();
    classes.forEach((c) => map.set(c.id, c));
    return map;
  }, [classes]);

  const handleDelete = async () => {
    if (!confirmDeleteExam || deletingId) return;
    setDeletingId(confirmDeleteExam.id);
    setError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");
      const res = await fetch(
        `/api/admin/exams?examId=${encodeURIComponent(confirmDeleteExam.id)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || "Failed to delete exam.");
      }
      setToast(`Deleted exam"${confirmDeleteExam.title}".`);
      setExams((prev) => {
        const next = prev.filter((e) => e.id !== confirmDeleteExam.id);
        if (uidScope) {
          setSwrEntry(uidScope, ADMIN_EXAMS_KEY, {
            exams: next,
            classes,
            teachers,
          });
        }
        return next;
      });
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("admin-overview");
      setConfirmDeleteExam(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete exam.");
    } finally {
      setDeletingId(null);
    }
  };

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return exams.filter((ex) => {
      const ownerId = ex.ownerTeacherId || ex.createdBy || "";
      if (teacherFilter !== "all" && ownerId !== teacherFilter) return false;

      const win = evaluateExamScheduleWindow(ex);
      if (statusFilter !== "all" && win.windowState !== statusFilter) {
        return false;
      }

      if (q) {
        const ownerName = resolveExamOwnerTeacherName(ex) || "";
        const hay = `${ex.title} ${ex.subject ?? ""} ${ownerName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [exams, teacherFilter, statusFilter, search]);

  return (
    <AdminShell
      title="Institutional Examinations" subtitle="Oversee every examination, audit scheduled expiry windows, and create or publish exams on behalf of approved teachers." breadcrumbs={[
        { label: "Overview", href: "/admin"},
        { label: "Exams"},
      ]}
      actions={
        <Button
          asChild
          className="min-h-[40px] bg-primary text-white hover:bg-primary-hover">
          <Link href="/admin/publish">
            <FilePlus2 className="h-4 w-4"/>
            Publish Exam for Teacher
          </Link>
        </Button>
      }
    >
      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
          {error}
        </div>
      )}

      {toast && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200">
          {toast}
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/[0.10] dark:bg-background">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="relative md:col-span-6">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/>
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search exam title, subject, or teacher..." className="pl-9"/>
          </div>
          <div className="md:col-span-3">
            <AnimatedSelect
              value={teacherFilter}
              onChange={setTeacherFilter}
              ariaLabel="Filter exams by teacher"
              fullWidth
              options={[
                { value: "all", label: "All Teachers", count: teachers.length },
                ...teachers.map((t) => ({ value: t.uid, label: t.name })),
              ]}
            />
          </div>
          <div className="md:col-span-3">
            <AnimatedSelect
              value={statusFilter}
              onChange={setStatusFilter}
              ariaLabel="Filter exams by schedule state"
              fullWidth
              options={[
                { value: "all", label: "All Schedule States" },
                { value: "available", label: "Open / Available" },
                { value: "scheduled", label: "Scheduled (Upcoming)" },
                { value: "expired", label: "Expired / Completed" },
                { value: "draft", label: "Draft" },
              ]}
            />
          </div>
        </div>
      </div>

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60"/>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center space-y-3">
            <CalendarClock className="mx-auto h-8 w-8 text-slate-400"/>
            <p className="text-sm font-semibold text-slate-800 dark:text-white">
              No exams match these filters
            </p>
            <Button
              asChild
              className="bg-primary text-white hover:bg-primary-hover">
              <Link href="/admin/publish">Create Delegated Exam</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {filtered.map((ex) => {
            const win = evaluateExamScheduleWindow(ex);
            const ownerName = resolveExamOwnerTeacherName(ex) || "Faculty";
            const badgeVariant =
              win.windowState === "available" ? "success" : win.windowState === "scheduled" ? "warning" : win.windowState === "expired" ? "destructive" : "secondary";

            return (
              <Card
                key={ex.id}
                className="border-slate-200 dark:border-white/[0.10] dark:bg-background">
                <CardContent className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white">
                        {ex.title}
                      </h3>
                      <Badge variant={badgeVariant}>{win.label}</Badge>
                      {ex.publishedOnBehalfOfTeacher && (
                        <Badge variant="outline">Published by Admin</Badge>
                      )}
                    </div>

                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-200">
                        <UserCheck className="h-3.5 w-3.5 text-primary"/>
                        Owner: {ownerName}
                      </span>
                      {" · "}
                      {ex.subject || "General"}
                      {" · "}
                      {formatDurationReadable(ex.durationMinutes)}
                      {(() => {
                        const qCount =
                          typeof (ex as { questionCount?: number | null }).questionCount === "number"
                            ? (ex as { questionCount?: number | null }).questionCount
                            : ex.questions.length > 0
                              ? ex.questions.length
                              : null;
                        return qCount !== null ? ` · ${qCount} questions` : "";
                      })()}
                    </p>

                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {ex.scheduledAt
                        ? `Starts ${formatPktDateTime(ex.scheduledAt)}`
                        : "Open immediately"}
                      {" · "}
                      {ex.scheduledEndAt
                        ? `Expires ${formatPktDateTime(ex.scheduledEndAt)}`
                        : "No expiry"}
                      {ex.assignedClassIds && ex.assignedClassIds.length > 0
                        ? ` · Classes: ${sortSchoolClasses(
                            ex.assignedClassIds.map((cid) => ({
                              name: classMap.get(cid)?.name || cid,
                            }))
                          )
                            .map((c) => c.name)
                            .join(", ")}`
                        : ""}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Button
                      asChild
                      size="sm"
                      className="bg-primary text-white hover:bg-primary-hover">
                      <Link href={`/admin/exams/${ex.id}?edit=1`}>
                        <Edit3 className="h-3.5 w-3.5"/>
                        Edit Exam
                      </Link>
                    </Button>
                    <Button asChild variant="outline" size="sm">
                      <Link href={`/admin/exams/${ex.id}`}>
                        Inspect
                        <ArrowRight className="h-3.5 w-3.5"/>
                      </Link>
                    </Button>
                    <Button asChild variant="outline" size="sm">
                      <Link href={`/admin/violations?examId=${encodeURIComponent(ex.id)}`}>
                        <ShieldAlert className="h-3.5 w-3.5 text-rose-500"/>
                        Violations
                      </Link>
                    </Button>
                    <Button
                      type="button" variant="ghost" size="sm" onClick={() => setConfirmDeleteExam(ex)}
                      className="text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30" aria-label={`Delete ${ex.title}`}
                    >
                      <Trash2 className="h-4 w-4"/>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {confirmDeleteExam && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4" onClick={() => !deletingId && setConfirmDeleteExam(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto overscroll-y-contain rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-white/[0.12] dark:bg-background">
            <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
              Delete Institutional Exam?
            </h2>
            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              Permanently deletes <strong>{confirmDeleteExam.title}</strong> along
              with any associated attempts and violation records.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button" variant="outline" onClick={() => setConfirmDeleteExam(null)}
              >
                Cancel
              </Button>
              <Button
                type="button" variant="destructive" disabled={Boolean(deletingId)}
                onClick={() => void handleDelete()}
              >
                {deletingId ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : null}
                Delete Exam
              </Button>
            </div>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
