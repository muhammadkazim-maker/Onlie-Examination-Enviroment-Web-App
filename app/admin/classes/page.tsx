"use client";

import { resilientFetch } from "@/lib/utils/resilient-fetch";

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
  Sparkles,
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
import { sortSchoolClasses } from "@/lib/utils/class-order";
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
  { value: "indigo", label: "Royal Blue", swatch: "bg-blue-600" },
  { value: "teal", label: "Sky Cyan", swatch: "bg-sky-500" },
  { value: "violet", label: "Slate Navy", swatch: "bg-slate-700" },
  { value: "blue", label: "Cobalt Azure", swatch: "bg-blue-700" },
  { value: "emerald", label: "Ocean Teal", swatch: "bg-teal-600" },
  { value: "amber", label: "Cerulean", swatch: "bg-sky-400" },
];

interface HesClassPalette {
  key: string;
  label: string;
  stripClass: string;
  surfaceClass: string;
  hoverBorderClass: string;
  iconBgClass: string;
  swatchClass: string;
  badgeTextClass: string;
}

const HES_BLUE_PALETTES: HesClassPalette[] = [
  {
    key: "grade 6th",
    label: "Royal Blue",
    stripClass: "bg-[#2563EB]",
    surfaceClass:
      "bg-gradient-to-br from-[#EFF6FF] via-white to-white dark:from-[#2563EB]/16 dark:via-[#0A101D] dark:to-[#0A101D]",
    hoverBorderClass: "hover:border-[#2563EB]/55 dark:hover:border-[#3B82F6]/60",
    iconBgClass:
      "bg-[#2563EB]/12 text-[#1D4ED8] border-[#2563EB]/25 dark:bg-[#2563EB]/20 dark:text-[#60A5FA] dark:border-[#3B82F6]/35",
    swatchClass: "bg-[#2563EB]",
    badgeTextClass: "text-[#1D4ED8] dark:text-[#60A5FA]",
  },
  {
    key: "grade 7th",
    label: "Sky Cyan",
    stripClass: "bg-[#0284C7]",
    surfaceClass:
      "bg-gradient-to-br from-[#F0F9FF] via-white to-white dark:from-[#0284C7]/16 dark:via-[#0A101D] dark:to-[#0A101D]",
    hoverBorderClass: "hover:border-[#0284C7]/55 dark:hover:border-[#38BDF8]/60",
    iconBgClass:
      "bg-[#0284C7]/12 text-[#0369A1] border-[#0284C7]/25 dark:bg-[#0284C7]/20 dark:text-[#38BDF8] dark:border-[#38BDF8]/35",
    swatchClass: "bg-[#0284C7]",
    badgeTextClass: "text-[#0369A1] dark:text-[#38BDF8]",
  },
  {
    key: "pre 9th",
    label: "Ocean Teal",
    stripClass: "bg-[#0D9488]",
    surfaceClass:
      "bg-gradient-to-br from-[#F0FDFA] via-white to-white dark:from-[#0D9488]/16 dark:via-[#0A101D] dark:to-[#0A101D]",
    hoverBorderClass: "hover:border-[#0D9488]/55 dark:hover:border-[#2DD4BF]/60",
    iconBgClass:
      "bg-[#0D9488]/12 text-[#0F766E] border-[#0D9488]/25 dark:bg-[#0D9488]/20 dark:text-[#2DD4BF] dark:border-[#2DD4BF]/35",
    swatchClass: "bg-[#0D9488]",
    badgeTextClass: "text-[#0F766E] dark:text-[#2DD4BF]",
  },
  {
    key: "9th a",
    label: "Cobalt Sapphire",
    stripClass: "bg-[#1D4ED8]",
    surfaceClass:
      "bg-gradient-to-br from-[#EEF2FF] via-white to-white dark:from-[#1D4ED8]/18 dark:via-[#0A101D] dark:to-[#0A101D]",
    hoverBorderClass: "hover:border-[#1D4ED8]/55 dark:hover:border-[#60A5FA]/60",
    iconBgClass:
      "bg-[#1D4ED8]/12 text-[#1E40AF] border-[#1D4ED8]/25 dark:bg-[#1D4ED8]/22 dark:text-[#93C5FD] dark:border-[#60A5FA]/35",
    swatchClass: "bg-[#1D4ED8]",
    badgeTextClass: "text-[#1E40AF] dark:text-[#93C5FD]",
  },
  {
    key: "9th b",
    label: "Cerulean Breeze",
    stripClass: "bg-[#0EA5E9]",
    surfaceClass:
      "bg-gradient-to-br from-[#ECFEFF] via-white to-white dark:from-[#0EA5E9]/16 dark:via-[#0A101D] dark:to-[#0A101D]",
    hoverBorderClass: "hover:border-[#0EA5E9]/55 dark:hover:border-[#38BDF8]/60",
    iconBgClass:
      "bg-[#0EA5E9]/12 text-[#0284C7] border-[#0EA5E9]/25 dark:bg-[#0EA5E9]/20 dark:text-[#7DD3FC] dark:border-[#38BDF8]/35",
    swatchClass: "bg-[#0EA5E9]",
    badgeTextClass: "text-[#0284C7] dark:text-[#7DD3FC]",
  },
  {
    key: "10th",
    label: "Deep Marine",
    stripClass: "bg-[#0369A1]",
    surfaceClass:
      "bg-gradient-to-br from-[#E0F2FE] via-white to-white dark:from-[#0369A1]/18 dark:via-[#0A101D] dark:to-[#0A101D]",
    hoverBorderClass: "hover:border-[#0369A1]/55 dark:hover:border-[#38BDF8]/55",
    iconBgClass:
      "bg-[#0369A1]/12 text-[#075985] border-[#0369A1]/25 dark:bg-[#0369A1]/24 dark:text-[#38BDF8] dark:border-[#0EA5E9]/35",
    swatchClass: "bg-[#0369A1]",
    badgeTextClass: "text-[#075985] dark:text-[#38BDF8]",
  },
  {
    key: "11th",
    label: "Steel Azure",
    stripClass: "bg-[#3B82F6]",
    surfaceClass:
      "bg-gradient-to-br from-[#EFF6FF] via-white to-white dark:from-[#3B82F6]/16 dark:via-[#0A101D] dark:to-[#0A101D]",
    hoverBorderClass: "hover:border-[#3B82F6]/55 dark:hover:border-[#60A5FA]/60",
    iconBgClass:
      "bg-[#3B82F6]/12 text-[#2563EB] border-[#3B82F6]/25 dark:bg-[#3B82F6]/20 dark:text-[#93C5FD] dark:border-[#60A5FA]/35",
    swatchClass: "bg-[#3B82F6]",
    badgeTextClass: "text-[#2563EB] dark:text-[#93C5FD]",
  },
  {
    key: "12th",
    label: "Slate Navy",
    stripClass: "bg-[#1E40AF]",
    surfaceClass:
      "bg-gradient-to-br from-[#F1F5F9] via-white to-white dark:from-[#334155]/30 dark:via-[#0A101D] dark:to-[#0A101D]",
    hoverBorderClass: "hover:border-[#1E40AF]/55 dark:hover:border-[#60A5FA]/50",
    iconBgClass:
      "bg-[#334155]/12 text-[#1E3A8A] border-[#334155]/25 dark:bg-[#334155]/35 dark:text-[#CBD5E1] dark:border-[#64748B]/40",
    swatchClass: "bg-[#334155]",
    badgeTextClass: "text-[#1E3A8A] dark:text-[#CBD5E1]",
  },
];

const STANDARD_HES_CLASSES: Array<{
  name: string;
  colorTone: NonNullable<SchoolClass["colorTone"]>;
}> = [
  { name: "Grade 6th", colorTone: "indigo" },
  { name: "Grade 7th", colorTone: "teal" },
  { name: "Pre 9th", colorTone: "emerald" },
  { name: "9th A", colorTone: "blue" },
  { name: "9th B", colorTone: "teal" },
  { name: "10th", colorTone: "blue" },
  { name: "11th", colorTone: "indigo" },
  { name: "12th", colorTone: "violet" },
];

function getClassBluePalette(cls: SchoolClass, fallbackIndex: number): HesClassPalette {
  const normalized = cls.name.trim().toLowerCase().replace(/\s+/g, " ");
  const direct = HES_BLUE_PALETTES.find((p) => p.key === normalized);
  if (direct) return direct;

  let hash = fallbackIndex;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
  }
  return HES_BLUE_PALETTES[hash % HES_BLUE_PALETTES.length];
}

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

  // Delete / Archive / Quick-Add busy state
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [quickAdding, setQuickAdding] = React.useState(false);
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
              resilientFetch("/api/admin/users?role=teacher&status=approved", {
                headers,
                cache: "no-store",
              }),
              resilientFetch("/api/admin/users?role=student", {
                headers,
                cache: "no-store",
              }),
              resilientFetch("/api/admin/exams", { headers, cache: "no-store"}),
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
      queueMicrotask(() => {
        if (!active) return;
        setClasses(cached.classes);
        if (cached.teachers) setTeachers(cached.teachers);
        if (cached.students) setStudents(cached.students);
        if (cached.exams) setExams(cached.exams);
        setLoading(false);
      });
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
          ? `Updated class"${name.trim()}".`
          : `Created class"${name.trim()}".`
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
          ? `Restored class"${cls.name}".`
          : `Archived class"${cls.name}".`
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
      setToast(`Deleted class"${confirmDeleteClass.name}".`);
      setConfirmDeleteClass(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete class.");
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickAddStandardClasses = async () => {
    if (quickAdding) return;
    setQuickAdding(true);
    setError(null);
    setFormError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");

      const existingNames = new Set(
        classes.map((c) => c.name.trim().toLowerCase().replace(/\s+/g, " "))
      );

      let addedCount = 0;
      let skippedCount = 0;
      for (const spec of STANDARD_HES_CLASSES) {
        const key = spec.name.trim().toLowerCase().replace(/\s+/g, " ");
        if (existingNames.has(key)) {
          skippedCount += 1;
          continue;
        }
        const res = await fetch("/api/classes", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            name: spec.name,
            section: "",
            academicYear: "2026–2027",
            colorTone: spec.colorTone,
            teacherIds: [],
            subjectIds: [],
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Failed to create "${spec.name}".`);
        }
        existingNames.add(key);
        addedCount += 1;
      }

      invalidateSwrPrefix("classes-payload");
      invalidateSwrPrefix("staff-classes");
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("admin-overview");
      await loadData();
      setModalOpen(false);
      if (addedCount === 0) {
        setToast(`All ${STANDARD_HES_CLASSES.length} standard HES classes already exist.`);
      } else {
        setToast(
          `Added ${addedCount} HES class${addedCount === 1 ? "" : "es"}${
            skippedCount > 0 ? ` (${skippedCount} already existed and preserved).` : "."
          }`
        );
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to quick-add standard classes.";
      setError(message);
      setFormError(message);
    } finally {
      setQuickAdding(false);
    }
  };

  const visibleClasses = React.useMemo(
    () =>
      sortSchoolClasses(
        classes.filter((c) => (showArchived ? true : c.isActive !== false))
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
      title="Institutional Class Management" subtitle="Create cohorts, inspect student rosters & exam activity, assign approved teachers and subjects, and manage class visibility." breadcrumbs={[
        { label: "Overview", href: "/admin"},
        { label: "Classes"},
      ]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {archivedCount > 0 && (
            <Button
              type="button" variant="outline" size="sm" onClick={() => setShowArchived((v) => !v)}
              className="min-h-[40px]">
              {showArchived
                ? "Hide Archived" : `Show Archived (${archivedCount})`}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={quickAdding}
            onClick={() => void handleQuickAddStandardClasses()}
            className="min-h-[38px] rounded-full border-blue-200 bg-blue-50/70 px-3.5 text-xs text-blue-700 hover:bg-blue-100 dark:border-blue-500/35 dark:bg-blue-950/35 dark:text-sky-300 dark:hover:bg-blue-900/45"
          >
            {quickAdding ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            <span className="whitespace-nowrap">Quick Add Standard Classes</span>
          </Button>
          <Button
            type="button" onClick={openCreateModal}
            className="min-h-[38px] rounded-full bg-primary px-4 text-xs sm:text-sm text-white hover:bg-primary-hover">
            <Plus className="h-4 w-4"/>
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
              className="h-44 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60"/>
          ))}
        </div>
      ) : visibleClasses.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center space-y-3">
            <Layers className="mx-auto h-9 w-9 text-slate-400"/>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                No classes created yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Create classes first so students can select their class during signup and teachers can target exams.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={quickAdding}
                onClick={() => void handleQuickAddStandardClasses()}
                className="border-blue-200 bg-blue-50/70 text-blue-700 hover:bg-blue-100 dark:border-blue-500/35 dark:bg-blue-950/35 dark:text-sky-300"
              >
                {quickAdding ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                Quick Add Standard Classes
              </Button>
              <Button
                type="button" onClick={openCreateModal}
                className="bg-primary text-white hover:bg-primary-hover">
                <Plus className="h-4 w-4"/>
                Create First Class
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="stagger-grid grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {visibleClasses.map((cls, idx) => {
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
            const palette = getClassBluePalette(cls, idx);
            const isBusy = busyId === cls.id;

            return (
              <Card
                key={cls.id}
                className={`card-hover-lift group relative min-w-0 overflow-hidden border border-slate-200/90 transition-[transform,border-color,box-shadow] duration-200 dark:border-slate-800/80 ${palette.surfaceClass} ${palette.hoverBorderClass} ${
                  isArchived ? "opacity-75" : ""}`}
              >
                {/* Distinct 4px Blue-Graded Top Accent Strip */}
                <div
                  aria-hidden="true"
                  className={`h-1 w-full ${palette.stripClass}`}
                />
                <CardContent className="flex h-full min-w-0 flex-col justify-between gap-4 p-5">
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <div
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${palette.iconBgClass}`}
                        >
                          <GraduationCap className="h-4 w-4" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-2 w-2 rounded-full shrink-0 ${palette.swatchClass}`}
                            />
                            <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                              {cls.name}
                            </h3>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-400">
                            {cls.section ? `Section ${cls.section} · ` : ""}
                            {cls.academicYear || "2026–2027"}
                          </p>
                        </div>
                      </div>
                      <Badge variant={isArchived ? "secondary" : "success"}>
                        {isArchived ? "Archived" : "Active"}
                      </Badge>
                    </div>

                    <div className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <p className="inline-flex items-center gap-1.5 tabular-nums font-medium">
                          <Users className={`h-3.5 w-3.5 ${palette.badgeTextClass}`} />
                          {enrolledCount} student{enrolledCount === 1 ? "" : "s"}
                        </p>
                        <p className="inline-flex items-center gap-1.5 tabular-nums font-medium">
                          <GraduationCap className={`h-3.5 w-3.5 ${palette.badgeTextClass}`} />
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
                        <BookOpenCheck className={`h-3.5 w-3.5 shrink-0 ${palette.badgeTextClass}`} />
                        <span className="truncate">
                          {cls.subjectIds && cls.subjectIds.length > 0
                            ? cls.subjectIds.join(", ")
                            : "No specific subjects tagged"}
                        </span>
                      </p>
                    </div>
                  </div>

                  {/* Balanced Action Bar — zero text truncation on Roster & Activity */}
                  <div className="flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-3.5 dark:border-slate-800/80">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => setInspectClass(cls)}
                      className="min-h-[36px] shrink-0 whitespace-nowrap rounded-xl border-slate-200/90 bg-white/80 px-3 text-xs font-medium hover:bg-white dark:border-slate-700/80 dark:bg-slate-900/60 dark:hover:bg-slate-800/80"
                    >
                      <Eye className="h-3.5 w-3.5 shrink-0" />
                      <span>Roster &amp; Activity</span>
                    </Button>
                    <div className="flex flex-1 items-center justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => openEditModal(cls)}
                        className="min-h-[36px] shrink-0 whitespace-nowrap rounded-xl border-slate-200/90 bg-white/80 px-2.5 text-xs hover:bg-white dark:border-slate-700/80 dark:bg-slate-900/60 dark:hover:bg-slate-800/80"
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
                        className="min-h-[36px] shrink-0 whitespace-nowrap rounded-xl border-slate-200/90 bg-white/80 px-2.5 text-xs hover:bg-white dark:border-slate-700/80 dark:bg-slate-900/60 dark:hover:bg-slate-800/80"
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
                        className="h-9 w-9 min-h-[36px] min-w-[36px] shrink-0 rounded-xl text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-950/35"
                        aria-label={`Delete ${cls.name}`}
                        title={`Delete ${cls.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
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
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4" onClick={() => setInspectClass(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-background">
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
                type="button" aria-label="Close modal" onClick={() => setInspectClass(null)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-100 hover:text-slate-700 active:scale-90 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer">
                <X className="h-5 w-5"/>
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-y-contain px-5 py-4 sm:px-6">
              <div className="flex flex-wrap items-center gap-2">
                <Button asChild size="sm" className="bg-primary text-white hover:bg-primary-hover">
                  <Link href={`/admin/records/classes/${encodeURIComponent(inspectClass.id)}`}>
                    <ExternalLink className="h-3.5 w-3.5"/>
                    Open Class Grand Report
                  </Link>
                </Button>
                <Button
                  type="button" variant="outline" size="sm" onClick={() => {
                    const cls = inspectClass;
                    setInspectClass(null);
                    openEditModal(cls);
                  }}
                >
                  <Edit3 className="h-3.5 w-3.5"/>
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
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900 dark:text-white">
                            {s.name}{" "}
                            <span className="font-mono text-xs font-normal text-primary">
                              ({s.studentCode || `HES-${s.uid.slice(-5).toUpperCase()}`})
                            </span>
                          </p>
                          <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                            {s.email}
                          </p>
                        </div>
                        <Link
                          href={`/admin/records/students/${encodeURIComponent(s.uid)}`}
                          className="inline-flex shrink-0 items-center gap-1 font-medium text-primary transition-[transform,opacity] duration-150 hover:underline active:scale-[0.97]">
                          Report
                          <ArrowRight className="h-3 w-3"/>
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
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-semibold text-slate-900 dark:text-white">
                                {ex.title}
                              </span>
                              <Badge variant={avail.variant}>{avail.label}</Badge>
                            </div>
                            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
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
                            className="inline-flex shrink-0 items-center gap-1 font-medium text-primary transition-[transform,opacity] duration-150 hover:underline active:scale-[0.97]">
                            Inspect
                            <ArrowRight className="h-3 w-3"/>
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
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4" onClick={() => !saving && setModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-background">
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
                type="button" aria-label="Close modal" onClick={() => setModalOpen(false)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-100 hover:text-slate-700 active:scale-90 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer">
                <X className="h-5 w-5"/>
              </button>
            </div>

            <form onSubmit={handleSave} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain px-5 py-4 sm:px-6">
                {!editingClass && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200/80 bg-blue-50/70 px-3.5 py-2.5 dark:border-blue-500/30 dark:bg-blue-950/30">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-blue-900 dark:text-sky-200">
                        Setup all 8 standard HES classes
                      </p>
                      <p className="text-xs text-blue-700/90 dark:text-sky-300/80">
                        Grade 6th, Grade 7th, Pre 9th, 9th A, 9th B, 10th, 11th &amp; 12th — skips duplicates safely.
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={quickAdding || saving}
                      onClick={() => void handleQuickAddStandardClasses()}
                      className="shrink-0 border-blue-300 bg-white text-xs text-blue-700 hover:bg-blue-100 dark:border-blue-500/40 dark:bg-slate-900/70 dark:text-sky-300"
                    >
                      {quickAdding ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      Quick Add Standard Classes
                    </Button>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="cls-name" className="text-xs font-semibold">
                      Class Name *
                    </Label>
                    <Input
                      id="cls-name" required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Grade 10 — Pre-Medical"/>
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="cls-section" className="text-xs font-semibold">
                      Section / Stream
                    </Label>
                    <Input
                      id="cls-section" value={section}
                      onChange={(e) => setSection(e.target.value)}
                      placeholder="Section A / Science"/>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="cls-year" className="text-xs font-semibold">
                      Academic Year
                    </Label>
                    <Input
                      id="cls-year" value={academicYear}
                      onChange={(e) => setAcademicYear(e.target.value)}
                      placeholder="2026-2027"/>
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label className="text-xs font-semibold">Color Accent</Label>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {TONE_OPTIONS.map((tone) => (
                        <button
                          key={tone.value}
                          type="button" onClick={() => setColorTone(tone.value)}
                          className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
                            colorTone === tone.value
                              ? "border-primary bg-primary/10 text-primary " : "border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"}`}
                        >
                          <span className={`h-2.5 w-2.5 rounded-full ${tone.swatch}`} />
                          {tone.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <SubjectChipInput
                  id="cls-subjects" label="Class Subjects (Optional)" subjects={subjects}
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
                          className="flex min-h-[36px] items-center gap-2 py-1 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                          <input
                            type="checkbox" checked={selectedTeacherIds.includes(t.uid)}
                            onChange={(e) =>
                              setSelectedTeacherIds((prev) =>
                                e.target.checked
                                  ? [...prev, t.uid]
                                  : prev.filter((id) => id !== t.uid)
                              )
                            }
                            className="h-4 w-4 rounded border-slate-300 text-primary"/>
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
                  type="button" variant="outline" disabled={saving}
                  onClick={() => setModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit" disabled={saving}
                  className="bg-primary text-white hover:bg-primary-hover">
                  {saving ? <Loader2 className="h-4 w-4 animate-spin"/> : null}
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
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4" onClick={() => !busyId && setConfirmDeleteClass(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto overscroll-y-contain rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-white/[0.12] dark:bg-background">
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
                type="button" variant="outline" onClick={() => setConfirmDeleteClass(null)}
              >
                Cancel
              </Button>
              <Button
                type="button" variant="destructive" disabled={Boolean(busyId)}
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
