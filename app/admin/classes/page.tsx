"use client";

import * as React from "react";
import Link from "next/link";
import {
  Archive,
  ArrowRight,
  BookOpenCheck,
  Edit3,
  ExternalLink,
  Eye,
  GraduationCap,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { useAuth } from "@/components/providers/auth-provider";
import { SubjectChipInput } from "@/components/shared/subject-chip-input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  fetchStaffClassesCached,
  fetchSwrDeduped,
  getSwrEntry,
  invalidateSwrPrefix,
} from "@/lib/client-swr-cache";
import {
  formatPktDateTime,
  getExamAvailabilityBadge,
  resolveExamOwnerTeacherName,
} from "@/lib/exam-availability";
import type { ExamDoc, UserProfile } from "@/types/exam";
import type { SchoolClass } from "@/types/teacher-portal";

interface AdminClassesSnapshot {
  classes: SchoolClass[];
  teachers: UserProfile[] | null;
  students: UserProfile[] | null;
  exams: ExamDoc[] | null;
}

const ADMIN_CLASSES_KEY = "admin-classes-snapshot";

const TONE_OPTIONS: Array<{
  value: NonNullable<SchoolClass["colorTone"]>;
  label: string;
  swatch: string;
}> = [
  { value: "indigo", label: "Indigo", swatch: "bg-indigo-500" },
  { value: "teal", label: "Teal", swatch: "bg-teal-500" },
  { value: "violet", label: "Violet", swatch: "bg-violet-500" },
  { value: "blue", label: "Blue", swatch: "bg-blue-500" },
  { value: "emerald", label: "Emerald", swatch: "bg-emerald-500" },
  { value: "amber", label: "Amber", swatch: "bg-amber-500" },
];

export default function AdminClassesPage() {
  const { profile, getIdToken } = useAuth();
  const uidScope = profile?.uid ?? "";
  const initialSnap = uidScope
    ? getSwrEntry<AdminClassesSnapshot>(uidScope, ADMIN_CLASSES_KEY)
    : undefined;
  const initialClasses = uidScope
    ? getSwrEntry<SchoolClass[]>(uidScope, "staff-classes")
    : undefined;

  const [classes, setClasses] = React.useState<SchoolClass[]>(
    () => initialSnap?.classes ?? initialClasses ?? []
  );
  const [teachers, setTeachers] = React.useState<UserProfile[]>(
    () => initialSnap?.teachers ?? []
  );
  const [students, setStudents] = React.useState<UserProfile[]>(
    () => initialSnap?.students ?? []
  );
  const [exams, setExams] = React.useState<ExamDoc[]>(
    () => initialSnap?.exams ?? []
  );
  const [loading, setLoading] = React.useState(() => !initialSnap);
  const [error, setError] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);
  const [showArchived, setShowArchived] = React.useState(false);

  // Cohort Inspector modal state
  const [inspectClass, setInspectClass] = React.useState<SchoolClass | null>(null);

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingClass, setEditingClass] = React.useState<SchoolClass | null>(null);
  const [name, setName] = React.useState("");
  const [section, setSection] = React.useState("");
  const [academicYear, setAcademicYear] = React.useState(
    `${new Date().getFullYear()}-${new Date().getFullYear() + 1}`
  );
  const [colorTone, setColorTone] =
    React.useState<NonNullable<SchoolClass["colorTone"]>>("indigo");
  const [selectedTeacherIds, setSelectedTeacherIds] = React.useState<string[]>([]);
  const [subjects, setSubjects] = React.useState<string[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  // Delete / Archive busy state
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [confirmDeleteClass, setConfirmDeleteClass] =
    React.useState<SchoolClass | null>(null);

  const fetchClassesSnapshot = React.useCallback(
    async (force = false): Promise<AdminClassesSnapshot | null> => {
      if (!uidScope) return null;
      return fetchSwrDeduped<AdminClassesSnapshot>(
        uidScope,
        ADMIN_CLASSES_KEY,
        async () => {
          const token = await getIdToken();
          if (!token) {
            return { classes: [], teachers: null, students: null, exams: null };
          }
          const headers = { Authorization: `Bearer ${token}` };

          const [staffClasses, teachersRes, studentsRes, examsRes] =
            await Promise.all([
              fetchStaffClassesCached<SchoolClass>(uidScope, token, {
                force,
                ttlMs: 20_000,
              }),
              fetch("/api/admin/users?role=teacher&status=approved", {
                headers,
                cache: "no-store",
              }),
              fetch("/api/admin/users?role=student", {
                headers,
                cache: "no-store",
              }),
              fetch("/api/admin/exams", { headers, cache: "no-store" }),
            ]);

          const tJson = teachersRes.ok
            ? ((await teachersRes.json()) as { users?: UserProfile[] })
            : null;
          const sJson = studentsRes.ok
            ? ((await studentsRes.json()) as { users?: UserProfile[] })
            : null;
          const eJson = examsRes.ok
            ? ((await examsRes.json()) as { exams?: ExamDoc[] })
            : null;

          return {
            classes: staffClasses,
            teachers: tJson?.users ?? null,
            students: sJson?.users ?? null,
            exams: eJson?.exams ?? null,
          };
        },
        { force, ttlMs: 12_000 }
      );
    },
    [uidScope, getIdToken]
  );

  const loadData = React.useCallback(async () => {
    if (!uidScope) return;
    if (!getSwrEntry(uidScope, ADMIN_CLASSES_KEY)) {
      setLoading(true);
    }
    setError(null);
    try {
      const snap = await fetchClassesSnapshot(true);
      if (!snap) return;
      setClasses(snap.classes);
      if (snap.teachers) setTeachers(snap.teachers);
      if (snap.students) setStudents(snap.students);
      if (snap.exams) setExams(snap.exams);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load classes.");
    } finally {
      setLoading(false);
    }
  }, [uidScope, fetchClassesSnapshot]);

  React.useEffect(() => {
    if (!uidScope) return;
    let active = true;
    const cached = getSwrEntry<AdminClassesSnapshot>(uidScope, ADMIN_CLASSES_KEY);
    if (cached) {
      setClasses(cached.classes);
      if (cached.teachers) setTeachers(cached.teachers);
      if (cached.students) setStudents(cached.students);
      if (cached.exams) setExams(cached.exams);
      setLoading(false);
    }

    fetchClassesSnapshot(Boolean(cached))
      .then((snap) => {
        if (!active || !snap) return;
        setClasses(snap.classes);
        if (snap.teachers) setTeachers(snap.teachers);
        if (snap.students) setStudents(snap.students);
        if (snap.exams) setExams(snap.exams);
      })
      .catch((err) => {
        if (!active || cached) return;
        setError(err instanceof Error ? err.message : "Failed to load classes.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [uidScope, fetchClassesSnapshot]);

  React.useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const teacherNameMap = React.useMemo(() => {
    const map = new Map<string, string>();
    teachers.forEach((t) => map.set(t.uid, t.name));
    return map;
  }, [teachers]);

  const openCreateModal = () => {
    setEditingClass(null);
    setFormError(null);
    setName("");
    setSection("");
    setAcademicYear(`${new Date().getFullYear()}-${new Date().getFullYear() + 1}`);
    setColorTone("indigo");
    setSelectedTeacherIds([]);
    setSubjects([]);
    setModalOpen(true);
  };

  const openEditModal = (cls: SchoolClass) => {
    setEditingClass(cls);
    setFormError(null);
    setName(cls.name);
    setSection(cls.section || "");
    setAcademicYear(
      cls.academicYear ||
        `${new Date().getFullYear()}-${new Date().getFullYear() + 1}`
    );
    setColorTone(cls.colorTone || "indigo");
    setSelectedTeacherIds(
      cls.teacherIds?.length ? cls.teacherIds : cls.teacherId ? [cls.teacherId] : []
    );
    setSubjects(cls.subjectIds ?? []);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFormError(null);

    if (name.trim().length < 2) {
      setFormError("Class name must be at least 2 characters.");
      return;
    }

    setSaving(true);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");

      const payload = {
        name: name.trim(),
        section: section.trim(),
        academicYear: academicYear.trim(),
        colorTone,
        teacherIds: selectedTeacherIds,
        subjectIds: subjects,
      };

      const res = await fetch(
        editingClass
          ? `/api/classes/${encodeURIComponent(editingClass.id)}`
          : "/api/classes",
        {
          method: editingClass ? "PATCH" : "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        }
      );

      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(body.error || "Failed to save class.");
      }

      invalidateSwrPrefix("classes-payload");
      invalidateSwrPrefix("staff-classes");
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("admin-overview");
      setModalOpen(false);
      setToast(
        editingClass
          ? `Updated class "${name.trim()}".`
          : `Created class "${name.trim()}".`
      );
      await loadData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save class.");
    } finally {
      setSaving(false);
    }
  };

  const toggleArchive = async (cls: SchoolClass) => {
    setBusyId(cls.id);
    setError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");

      const nextActive = cls.isActive === false;
      const res = await fetch(`/api/classes/${encodeURIComponent(cls.id)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ isActive: nextActive }),
      });

      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || "Failed to update class status.");
      }

      invalidateSwrPrefix("classes-payload");
      invalidateSwrPrefix("staff-classes");
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("admin-overview");
      setToast(
        nextActive
          ? `Restored class "${cls.name}".`
          : `Archived class "${cls.name}".`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update class.");
    } finally {
      setBusyId(null);
    }
  };

  const handleHardDelete = async () => {
    if (!confirmDeleteClass) return;
    setBusyId(confirmDeleteClass.id);
    setError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");

      const res = await fetch(
        `/api/classes/${encodeURIComponent(confirmDeleteClass.id)}?hard=true`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }
      );

      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || "Failed to delete class.");
      }

      invalidateSwrPrefix("classes-payload");
      invalidateSwrPrefix("staff-classes");
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("admin-overview");
      setToast(`Deleted class "${confirmDeleteClass.name}".`);
      setConfirmDeleteClass(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete class.");
    } finally {
      setBusyId(null);
    }
  };

  const visibleClasses = React.useMemo(
    () =>
      classes.filter((c) =>
        showArchived ? true : c.isActive !== false
      ),
    [classes, showArchived]
  );

  const archivedCount = React.useMemo(
    () => classes.filter((c) => c.isActive === false).length,
    [classes]
  );

  const inspectRoster = React.useMemo(() => {
    if (!inspectClass) return [];
    const rosterSet = new Set(inspectClass.studentIds ?? []);
    return students.filter(
      (s) => s.classId === inspectClass.id || rosterSet.has(s.uid)
    );
  }, [inspectClass, students]);

  const inspectExams = React.useMemo(() => {
    if (!inspectClass) return [];
    return exams.filter((ex) =>
      (ex.assignedClassIds ?? []).includes(inspectClass.id)
    );
  }, [inspectClass, exams]);

  return (
    <AdminShell
      title="Institutional Class Management"
      subtitle="Create cohorts, inspect student rosters & exam activity, assign approved teachers and subjects, and manage class visibility."
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Classes" },
      ]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {archivedCount > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowArchived((v) => !v)}
              className="min-h-[40px]"
            >
              {showArchived
                ? "Hide Archived"
                : `Show Archived (${archivedCount})`}
            </Button>
          )}
          <Button
            type="button"
            onClick={openCreateModal}
            className="min-h-[38px] rounded-full bg-indigo-600 px-4 text-xs sm:text-sm text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            Create Class
          </Button>
        </div>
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

      {loading ? (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-44 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60"
            />
          ))}
        </div>
      ) : visibleClasses.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center space-y-3">
            <Layers className="mx-auto h-9 w-9 text-slate-400" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                No classes created yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Create classes first so students can select their class during signup and teachers can target exams.
              </p>
            </div>
            <Button
              type="button"
              onClick={openCreateModal}
              className="bg-indigo-600 text-white hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              Create First Class
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="stagger-grid grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {visibleClasses.map((cls) => {
            const isArchived = cls.isActive === false;
            const assignedTeachers = (cls.teacherIds ?? [])
              .map((id) => teacherNameMap.get(id) || id)
              .filter(Boolean);
            const rosterSet = new Set(cls.studentIds ?? []);
            const enrolledCount = students.filter(
              (s) => s.classId === cls.id || rosterSet.has(s.uid)
            ).length || (cls.studentIds?.length ?? 0);
            const classExamsCount = exams.filter((ex) =>
              (ex.assignedClassIds ?? []).includes(cls.id)
            ).length;
            const toneObj =
              TONE_OPTIONS.find((t) => t.value === cls.colorTone) ??
              TONE_OPTIONS[0];
            const isBusy = busyId === cls.id;

            return (
              <Card
                key={cls.id}
                className={`card-hover-lift min-w-0 border-slate-200/90 dark:border-zinc-800 dark:bg-[#0A0A0E] ${
                  isArchived ? "opacity-75" : ""
                }`}
              >
                <CardContent className="flex h-full min-w-0 flex-col justify-between gap-4 p-5">
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2.5 w-2.5 rounded-full shrink-0 ${toneObj.swatch}`}
                          />
                          <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                            {cls.name}
                          </h3>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {cls.section ? `Section ${cls.section} · ` : ""}
                          {cls.academicYear || "Active Term"}
                        </p>
                      </div>
                      <Badge variant={isArchived ? "secondary" : "success"}>
                        {isArchived ? "Archived" : "Active"}
                      </Badge>
                    </div>

                    <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <p className="inline-flex items-center gap-1.5 tabular-nums font-medium">
                          <Users className="h-3.5 w-3.5 text-slate-400" />
                          {enrolledCount} student{enrolledCount === 1 ? "" : "s"}
                        </p>
                        <p className="inline-flex items-center gap-1.5 tabular-nums font-medium">
                          <GraduationCap className="h-3.5 w-3.5 text-slate-400" />
                          {classExamsCount} exam{classExamsCount === 1 ? "" : "s"}
                        </p>
                      </div>
                      <p className="truncate">
                        <strong>Teachers:</strong>{" "}
                        {assignedTeachers.length > 0
                          ? assignedTeachers.join(", ")
                          : "Unassigned"}
                      </p>
                      <p className="inline-flex items-center gap-1.5 truncate">
                        <BookOpenCheck className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                        <span className="truncate">
                          {cls.subjectIds && cls.subjectIds.length > 0
                            ? cls.subjectIds.join(", ")
                            : "No specific subjects tagged"}
                        </span>
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3.5 sm:flex-nowrap dark:border-zinc-800/80">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => setInspectClass(cls)}
                      className="min-h-[38px] min-w-0 flex-1 rounded-xl px-2.5 text-xs sm:min-h-[34px]"
                    >
                      <Eye className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">Roster &amp; Activity</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => openEditModal(cls)}
                      className="min-h-[38px] shrink-0 rounded-xl px-2.5 text-xs sm:min-h-[34px]"
                    >
                      <Edit3 className="h-3.5 w-3.5 shrink-0" />
                      <span>Edit</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void toggleArchive(cls)}
                      className="min-h-[38px] shrink-0 rounded-xl px-2.5 text-xs sm:min-h-[34px]"
                    >
                      {isArchived ? (
                        <>
                          <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                          <span>Restore</span>
                        </>
                      ) : (
                        <>
                          <Archive className="h-3.5 w-3.5 shrink-0" />
                          <span>Archive</span>
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={isBusy}
                      onClick={() => setConfirmDeleteClass(cls)}
                      className="h-9 w-9 min-h-[36px] min-w-[36px] shrink-0 rounded-xl text-rose-600 hover:bg-rose-50 hover:text-rose-700 sm:h-[34px] sm:w-[34px] sm:min-h-[34px] sm:min-w-[34px] dark:text-rose-400 dark:hover:bg-rose-950/30"
                      aria-label={`Delete ${cls.name}`}
                      title={`Delete ${cls.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Class Roster, Exam Activity & Grand Report Inspector Modal */}
      {inspectClass && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4"
          onClick={() => setInspectClass(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-[#0A0A0E]"
          >
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-white/[0.08] sm:px-6">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white break-words">
                    {inspectClass.name}
                  </h2>
                  <Badge variant={inspectClass.isActive === false ? "secondary" : "success"}>
                    {inspectClass.isActive === false ? "Archived" : "Active"}
                  </Badge>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {inspectClass.section ? `Section ${inspectClass.section} · ` : ""}
                  {inspectClass.academicYear || "Active Term"} · {inspectRoster.length} Students ·{" "}
                  {inspectExams.length} Exams
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setInspectClass(null)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-100 hover:text-slate-700 active:scale-90 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-y-contain px-5 py-4 sm:px-6">
              <div className="flex flex-wrap items-center gap-2">
                <Button asChild size="sm" className="bg-indigo-600 text-white hover:bg-indigo-700">
                  <Link href={`/admin/records/classes/${encodeURIComponent(inspectClass.id)}`}>
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Class Grand Report
                  </Link>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const cls = inspectClass;
                    setInspectClass(null);
                    openEditModal(cls);
                  }}
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  Edit Class Settings
                </Button>
              </div>

              {/* Authorized Teachers */}
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Authorized Teachers</Label>
                <div className="flex flex-wrap gap-1.5">
                  {(inspectClass.teacherIds ?? []).length === 0 ? (
                    <span className="text-xs text-slate-500">No teachers assigned yet.</span>
                  ) : (
                    (inspectClass.teacherIds ?? []).map((tid) => (
                      <Badge key={tid} variant="outline">
                        {teacherNameMap.get(tid) || tid}
                      </Badge>
                    ))
                  )}
                </div>
              </div>

              {/* Enrolled Student Roster */}
              <div className="space-y-2">
                <Label className="text-xs font-semibold">
                  Enrolled Student Roster ({inspectRoster.length})
                </Label>
                {inspectRoster.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 px-3.5 py-3 text-xs text-slate-500 dark:border-white/[0.10]">
                    No students enrolled in this class yet.
                  </p>
                ) : (
                  <div className="max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 dark:divide-white/[0.06] dark:border-white/[0.10]">
                    {inspectRoster.map((s) => (
                      <div
                        key={s.uid}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900 dark:text-white">
                            {s.name}{" "}
                            <span className="font-mono text-[11px] font-normal text-indigo-600 dark:text-indigo-300">
                              ({s.studentCode || `HES-${s.uid.slice(-5).toUpperCase()}`})
                            </span>
                          </p>
                          <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                            {s.email}
                          </p>
                        </div>
                        <Link
                          href={`/admin/records/students/${encodeURIComponent(s.uid)}`}
                          className="inline-flex shrink-0 items-center gap-1 font-medium text-indigo-600 transition-[transform,opacity] duration-150 hover:underline active:scale-[0.97] dark:text-indigo-400"
                        >
                          Report
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Class Exam Activity */}
              <div className="space-y-2">
                <Label className="text-xs font-semibold">
                  Class Exam Activity ({inspectExams.length})
                </Label>
                {inspectExams.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 px-3.5 py-3 text-xs text-slate-500 dark:border-white/[0.10]">
                    No exams assigned to this class yet.
                  </p>
                ) : (
                  <div className="max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 dark:divide-white/[0.06] dark:border-white/[0.10]">
                    {inspectExams.map((ex) => {
                      const avail = getExamAvailabilityBadge(ex);
                      return (
                        <div
                          key={ex.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-semibold text-slate-900 dark:text-white">
                                {ex.title}
                              </span>
                              <Badge variant={avail.variant}>{avail.label}</Badge>
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {resolveExamOwnerTeacherName(ex) || "Faculty"}
                              {ex.scheduledAt
                                ? ` · Starts ${formatPktDateTime(ex.scheduledAt)}`
                                : ""}
                              {ex.scheduledEndAt
                                ? ` · Expires ${formatPktDateTime(ex.scheduledEndAt)}`
                                : ""}
                            </p>
                          </div>
                          <Link
                            href={`/admin/exams/${ex.id}`}
                            className="inline-flex shrink-0 items-center gap-1 font-medium text-indigo-600 transition-[transform,opacity] duration-150 hover:underline active:scale-[0.97] dark:text-indigo-400"
                          >
                            Inspect
                            <ArrowRight className="h-3 w-3" />
                          </Link>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Class Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4"
          onClick={() => !saving && setModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-[#0A0A0E]"
          >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/[0.08] sm:px-6">
              <div className="min-w-0">
                <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
                  {editingClass ? "Edit Class" : "Create New Class"}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Configure cohort metadata, subjects, and authorized teacher oversight.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setModalOpen(false)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-100 hover:text-slate-700 active:scale-90 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain px-5 py-4 sm:px-6">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="cls-name" className="text-xs font-semibold">
                      Class Name *
                    </Label>
                    <Input
                      id="cls-name"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Grade 10 — Pre-Medical"
                    />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="cls-section" className="text-xs font-semibold">
                      Section / Stream
                    </Label>
                    <Input
                      id="cls-section"
                      value={section}
                      onChange={(e) => setSection(e.target.value)}
                      placeholder="Section A / Science"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="cls-year" className="text-xs font-semibold">
                      Academic Year
                    </Label>
                    <Input
                      id="cls-year"
                      value={academicYear}
                      onChange={(e) => setAcademicYear(e.target.value)}
                      placeholder="2026-2027"
                    />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label className="text-xs font-semibold">Color Accent</Label>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {TONE_OPTIONS.map((tone) => (
                        <button
                          key={tone.value}
                          type="button"
                          onClick={() => setColorTone(tone.value)}
                          className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
                            colorTone === tone.value
                              ? "border-indigo-600 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200"
                              : "border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
                          }`}
                        >
                          <span className={`h-2.5 w-2.5 rounded-full ${tone.swatch}`} />
                          {tone.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <SubjectChipInput
                  id="cls-subjects"
                  label="Class Subjects (Optional)"
                  subjects={subjects}
                  onChange={setSubjects}
                  required={false}
                />

                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">
                    Assigned Approved Teachers
                  </Label>
                  {teachers.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      No approved teachers yet. Approve teachers from Admin → Teachers first.
                    </p>
                  ) : (
                    <div className="grid max-h-40 grid-cols-1 gap-1.5 overflow-y-auto rounded-xl border border-slate-200 p-2.5 dark:border-white/[0.12] sm:grid-cols-2">
                      {teachers.map((t) => (
                        <label
                          key={t.uid}
                          className="flex min-h-[36px] items-center gap-2 py-1 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={selectedTeacherIds.includes(t.uid)}
                            onChange={(e) =>
                              setSelectedTeacherIds((prev) =>
                                e.target.checked
                                  ? [...prev, t.uid]
                                  : prev.filter((id) => id !== t.uid)
                              )
                            }
                            className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                          />
                          <span className="truncate">{t.name}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                {formError && (
                  <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                    {formError}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-200 px-5 py-3.5 dark:border-white/[0.08] sm:px-6">
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={saving}
                  className="bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {editingClass ? "Save Changes" : "Create Class"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Hard Delete Confirmation */}
      {confirmDeleteClass && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4"
          onClick={() => !busyId && setConfirmDeleteClass(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto overscroll-y-contain rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-white/[0.12] dark:bg-[#0A0A0E]"
          >
            <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
              Permanently Delete Class?
            </h2>
            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              You are deleting <strong>{confirmDeleteClass.name}</strong>.{" "}
              {(confirmDeleteClass.studentIds?.length ?? 0) > 0
                ? `${confirmDeleteClass.studentIds.length} enrolled students will lose their class reference. Consider Archiving instead.`
                : "This action cannot be undone."}
            </p>
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmDeleteClass(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={Boolean(busyId)}
                onClick={() => void handleHardDelete()}
              >
                {busyId ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Delete Permanently
              </Button>
            </div>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
