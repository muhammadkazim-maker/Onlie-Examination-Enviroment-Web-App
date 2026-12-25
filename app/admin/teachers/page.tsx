"use client";

import { resilientFetch } from "@/lib/utils/resilient-fetch";

import * as React from "react";
import Link from "next/link";
import type { CountryCode } from "libphonenumber-js";
import {
  ArrowRight,
  Ban,
  BookOpenCheck,
  CheckCircle2,
  Copy,
  Edit3,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
  X,
  XCircle,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import {
  DeleteAccountModal,
  type DeleteAccountTarget,
} from "@/components/admin/delete-account-modal";
import {
  DirectPasswordResetModal,
  type DirectPasswordResetTarget,
} from "@/components/admin/direct-password-reset-modal";
import { useAuth } from "@/components/providers/auth-provider";
import { PasswordInput } from "@/components/shared/password-input";
import { PhoneInputField } from "@/components/shared/phone-input-field";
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
  setSwrEntry,
} from "@/lib/client-swr-cache";
import {
  formatPktDateTime,
  getExamAvailabilityBadge,
  isExamOwnedByTeacher,
} from "@/lib/exam-availability";
import { sortSchoolClasses } from "@/lib/utils/class-order";
import { normalizePhoneToE164 } from "@/lib/validation";
import type { ApprovalStatus, ExamDoc, UserProfile } from "@/types/exam";
import type { SchoolClass } from "@/types/teacher-portal";

interface AdminTeachersSnapshot {
  teachers: UserProfile[];
  classes: SchoolClass[] | null;
  exams: ExamDoc[] | null;
}

const ADMIN_TEACHERS_KEY = "admin-teachers-snapshot";

const STATUS_BADGE: Record<
  ApprovalStatus,
  { label: string; variant: "success"| "warning"| "destructive"| "secondary"}
> = {
  approved: { label: "Approved", variant: "success"},
  pending_approval: { label: "Pending Approval", variant: "warning"},
  rejected: { label: "Rejected", variant: "destructive"},
  suspended: { label: "Suspended", variant: "secondary"},
};

function generateTemporaryPassword(length = 12): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%&*";
  const all = upper + lower + digits + symbols;

  const pick = (pool: string) => {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    return pool[arr[0] % pool.length];
  };

  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < length) {
    chars.push(pick(all));
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    const j = arr[0] % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join("");
}

export default function AdminTeachersPage() {
  const { profile, getIdToken } = useAuth();
  const uidScope = profile?.uid ?? "";
  const initialSnap = uidScope
    ? getSwrEntry<AdminTeachersSnapshot>(uidScope, ADMIN_TEACHERS_KEY)
    : undefined;
  const initialClasses = uidScope
    ? getSwrEntry<SchoolClass[]>(uidScope, "staff-classes")
    : undefined;

  const [teachers, setTeachers] = React.useState<UserProfile[]>(
    () => initialSnap?.teachers ?? []
  );
  const [classes, setClasses] = React.useState<SchoolClass[]>(
    () => initialSnap?.classes ?? initialClasses ?? []
  );
  const [exams, setExams] = React.useState<ExamDoc[]>(
    () => initialSnap?.exams ?? []
  );
  const [loading, setLoading] = React.useState(() => !initialSnap);
  const [error, setError] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);

  const [filterStatus, setFilterStatus] = React.useState<
  "all"| "pending_approval"| "approved"| "rejected_suspended">("all");
  const [search, setSearch] = React.useState("");
  const [busyUid, setBusyUid] = React.useState<string | null>(null);
  const [sendingResetUid, setSendingResetUid] = React.useState<string | null>(null);

  // Add Approved Teacher modal state
  const [addOpen, setAddOpen] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const [newEmail, setNewEmail] = React.useState("");
  const [newPhone, setNewPhone] = React.useState("");
  const [newPhoneCountry, setNewPhoneCountry] = React.useState<CountryCode>("PK");
  const [newSubjects, setNewSubjects] = React.useState<string[]>([]);
  const [newClassIds, setNewClassIds] = React.useState<string[]>([]);
  const [newTempPassword, setNewTempPassword] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [handoffInfo, setHandoffInfo] = React.useState<{
    name: string;
    email: string;
    temporaryPassword: string;
  } | null>(null);

  // Edit / Inspect Teacher modal state
  const [editingTeacher, setEditingTeacher] = React.useState<UserProfile | null>(null);
  const [editName, setEditName] = React.useState("");
  const [editPhone, setEditPhone] = React.useState("");
  const [editPhoneCountry, setEditPhoneCountry] = React.useState<CountryCode>("PK");
  const [editSubjects, setEditSubjects] = React.useState<string[]>([]);
  const [editClassIds, setEditClassIds] = React.useState<string[]>([]);
  const [editPhoneVerified, setEditPhoneVerified] = React.useState(false);
  const [editError, setEditError] = React.useState<string | null>(null);
  const [savingEdit, setSavingEdit] = React.useState(false);

  // Permanent account deletion state (Admin only)
  const [deleteTarget, setDeleteTarget] = React.useState<DeleteAccountTarget | null>(null);
  const [deletingAccount, setDeletingAccount] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  // Direct instant password reset state (Admin only)
  const [directResetTarget, setDirectResetTarget] =
    React.useState<DirectPasswordResetTarget | null>(null);

  const fetchTeachersSnapshot = React.useCallback(
    async (force = false): Promise<AdminTeachersSnapshot | null> => {
      if (!uidScope) return null;
      return fetchSwrDeduped<AdminTeachersSnapshot>(
        uidScope,
        ADMIN_TEACHERS_KEY,
        async () => {
          const token = await getIdToken();
          if (!token) {
            return { teachers: [], classes: null, exams: null };
          }
          const headers = { Authorization: `Bearer ${token}` };
          const [usersRes, staffClasses, examsRes] = await Promise.all([
            resilientFetch("/api/admin/users?role=teacher", { headers, cache: "no-store"}),
            fetchStaffClassesCached<SchoolClass>(uidScope, token, {
              force,
              ttlMs: 20_000,
            }).catch(() => null),
            resilientFetch("/api/admin/exams", { headers, cache: "no-store"}),
          ]);
          if (!usersRes.ok) {
            const b = (await usersRes.json().catch(() => ({}))) as { error?: string };
            throw new Error(b.error || "Failed to load teachers.");
          }
          const usersJson = (await usersRes.json()) as { users?: UserProfile[] };
          const exJson = examsRes.ok
            ? ((await examsRes.json()) as { exams?: ExamDoc[] })
            : null;
          return {
            teachers: usersJson.users ?? [],
            classes: staffClasses,
            exams: exJson?.exams ?? null,
          };
        },
        { force, ttlMs: 12_000 }
      );
    },
    [uidScope, getIdToken]
  );

  React.useEffect(() => {
    if (!uidScope) return;
    let active = true;
    const cached = getSwrEntry<AdminTeachersSnapshot>(uidScope, ADMIN_TEACHERS_KEY);
    if (cached) {
      queueMicrotask(() => {
        if (!active) return;
        setTeachers(cached.teachers);
        if (cached.classes) setClasses(cached.classes);
        if (cached.exams) setExams(cached.exams);
        setLoading(false);
      });
    }

    fetchTeachersSnapshot(Boolean(cached))
      .then((snap) => {
        if (!active || !snap) return;
        setTeachers(snap.teachers);
        if (snap.classes) setClasses(snap.classes);
        if (snap.exams) setExams(snap.exams);
      })
      .catch((err) => {
        if (!active || cached) return;
        setError(err instanceof Error ? err.message : "Failed to load teachers.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [uidScope, fetchTeachersSnapshot]);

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

  const handleStatusChange = async (
    teacher: UserProfile,
    approvalStatus: ApprovalStatus
  ) => {
    setBusyUid(teacher.uid);
    setError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: {
        "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ uid: teacher.uid, approvalStatus }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        user?: UserProfile;
        error?: string;
      };
      if (!res.ok || !data.user) {
        throw new Error(data.error || "Failed to update teacher status.");
      }
      setTeachers((prev) => {
        const next = prev.map((t) => (t.uid === teacher.uid ? data.user! : t));
        if (uidScope) {
          setSwrEntry(uidScope, ADMIN_TEACHERS_KEY, {
            teachers: next,
            classes,
            exams,
          });
        }
        return next;
      });
      invalidateSwrPrefix("admin-overview");
      invalidateSwrPrefix("staff-classes");
      if (editingTeacher?.uid === teacher.uid) {
        setEditingTeacher(data.user);
      }
      setToast(`${teacher.name} marked as ${STATUS_BADGE[approvalStatus].label}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    } finally {
      setBusyUid(null);
    }
  };

  const handleTriggerPasswordReset = async (teacher: UserProfile) => {
    if (sendingResetUid) return;
    setSendingResetUid(teacher.uid);
    setError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");
      const res = await fetch("/api/admin/password-reset", {
        method: "POST",
        headers: {
        "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ uid: teacher.uid }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        email?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to send password reset email.");
      }
      setToast(`Firebase password reset email sent to ${data.email || teacher.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to trigger password reset.");
    } finally {
      setSendingResetUid(null);
    }
  };

  const handleCreateTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreateError(null);

    const normalizedPhone = normalizePhoneToE164(newPhone, newPhoneCountry);
    if (!normalizedPhone.valid || !normalizedPhone.e164) {
      setCreateError(normalizedPhone.error || "Enter a valid international phone number.");
      return;
    }
    if (newSubjects.length === 0) {
      setCreateError("Assign at least one subject.");
      return;
    }
    if (newTempPassword.length < 6) {
      setCreateError("Temporary password must be at least 6 characters.");
      return;
    }

    setCreating(true);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");

      const res = await fetch("/api/admin/teachers", {
        method: "POST",
        headers: {
        "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: newName.trim(),
          email: newEmail.trim().toLowerCase(),
          phone: normalizedPhone.e164,
          phoneCountry: newPhoneCountry,
          subjects: newSubjects,
          authorizedClassIds: newClassIds,
          temporaryPassword: newTempPassword,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        user?: UserProfile;
        error?: string;
      };
      if (!res.ok || !body.user) {
        throw new Error(body.error || "Failed to create teacher.");
      }

      setTeachers((prev) => {
        const next = [body.user!, ...prev];
        if (uidScope) {
          setSwrEntry(uidScope, ADMIN_TEACHERS_KEY, {
            teachers: next,
            classes,
            exams,
          });
        }
        return next;
      });
      invalidateSwrPrefix("admin-overview");
      invalidateSwrPrefix("staff-classes");
      setHandoffInfo({
        name: body.user.name,
        email: body.user.email,
        temporaryPassword: newTempPassword,
      });
      setAddOpen(false);
      setNewName("");
      setNewEmail("");
      setNewPhone("");
      setNewSubjects([]);
      setNewClassIds([]);
      setNewTempPassword("");
      setToast(`Approved teacher ${body.user.name} created.`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to create teacher.");
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (t: UserProfile) => {
    setEditingTeacher(t);
    setEditError(null);
    setEditName(t.name || "");
    setEditPhone(t.phone || "");
    setEditPhoneCountry("PK");
    setEditSubjects(t.subjects ?? []);
    setEditClassIds(t.authorizedClassIds ?? []);
    setEditPhoneVerified(Boolean(t.phoneVerified));
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTeacher || savingEdit) return;
    setEditError(null);

    if (editName.trim().length < 2) {
      setEditError("Teacher name must be at least 2 characters.");
      return;
    }

    let finalPhone: string | undefined;
    if (editPhone.trim()) {
      const p = normalizePhoneToE164(editPhone, editPhoneCountry);
      if (!p.valid || !p.e164) {
        setEditError(p.error || "Invalid international phone number.");
        return;
      }
      finalPhone = p.e164;
    }

    setSavingEdit(true);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");
      const payload: Record<string, unknown> = {
        uid: editingTeacher.uid,
        name: editName.trim(),
        subjects: editSubjects,
        authorizedClassIds: editClassIds,
        phoneVerified: editPhoneVerified,
      };
      if (finalPhone) {
        payload.phone = finalPhone;
        payload.phoneCountry = editPhoneCountry;
      }

      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: {
        "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as {
        user?: UserProfile;
        error?: string;
      };
      if (!res.ok || !body.user) {
        throw new Error(body.error || "Failed to update teacher profile.");
      }
      setTeachers((prev) => {
        const next = prev.map((item) =>
          item.uid === editingTeacher.uid ? body.user! : item
        );
        if (uidScope) {
          setSwrEntry(uidScope, ADMIN_TEACHERS_KEY, {
            teachers: next,
            classes,
            exams,
          });
        }
        return next;
      });
      invalidateSwrPrefix("admin-overview");
      invalidateSwrPrefix("staff-classes");
      invalidateSwrPrefix("grand-records");
      setEditingTeacher(null);
      setToast(`Updated profile and assignments for ${body.user.name}.`);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Failed to update teacher.");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDeleteTeacher = async () => {
    if (!deleteTarget || deletingAccount) return;
    setDeletingAccount(true);
    setDeleteError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(deleteTarget.uid)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        deletedUserId?: string;
        firebaseAuthNotice?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Failed to delete teacher account.");
      }

      const deletedUid = deleteTarget.uid;
      const deletedName = deleteTarget.name;
      const nextTeachers = teachers.filter((item) => item.uid !== deletedUid);
      setTeachers(nextTeachers);
      if (editingTeacher?.uid === deletedUid) {
        setEditingTeacher(null);
      }
      if (uidScope) {
        setSwrEntry(uidScope, ADMIN_TEACHERS_KEY, {
          teachers: nextTeachers,
          classes,
          exams,
        });
      }
      invalidateSwrPrefix("admin-overview");
      invalidateSwrPrefix("staff-classes");
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("exams");
      setDeleteTarget(null);
      setToast(
        `Permanently deleted ${deletedName}. Authored exams were preserved with ownership detached.${
          data.firebaseAuthNotice ? ` ${data.firebaseAuthNotice}` : ""
        }`
      );
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : "Failed to delete teacher account."
      );
    } finally {
      setDeletingAccount(false);
    }
  };

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return teachers.filter((t) => {
      const st = (t.approvalStatus ?? "approved") as ApprovalStatus;
      if (filterStatus === "pending_approval" && st !== "pending_approval") return false;
      if (filterStatus === "approved" && st !== "approved") return false;
      if (
        filterStatus === "rejected_suspended" &&
        st !== "rejected" &&
        st !== "suspended") {
        return false;
      }
      if (q) {
        const hay = `${t.name} ${t.email} ${t.phone ?? ""} ${(t.subjects ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [teachers, filterStatus, search]);

  const counts = React.useMemo(() => {
    let pending = 0;
    let approved = 0;
    let suspended = 0;
    teachers.forEach((t) => {
      const st = t.approvalStatus ?? "approved";
      if (st === "pending_approval") pending += 1;
      else if (st === "approved") approved += 1;
      else suspended += 1;
    });
    return { pending, approved, suspended, all: teachers.length };
  }, [teachers]);

  const editingTeacherExams = React.useMemo(() => {
    if (!editingTeacher) return [];
    return exams.filter((ex) => isExamOwnedByTeacher(ex, editingTeacher.uid));
  }, [exams, editingTeacher]);

  return (
    <AdminShell
      title="Teacher Management" subtitle="Approve faculty registrations, provision pre-approved teachers, inspect owned exams, and manage subjects & class authorizations." breadcrumbs={[
        { label: "Overview", href: "/admin"},
        { label: "Teachers"},
      ]}
      actions={
        <Button
          onClick={() => {
            setCreateError(null);
            setAddOpen(true);
          }}
          className="min-h-[42px] bg-primary text-white hover:bg-primary-hover">
          <Plus className="h-4 w-4"/>
          Add Approved Teacher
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

      {handoffInfo && (
        <Card className="border-emerald-300 bg-emerald-50/70 dark:border-emerald-500/40 dark:bg-emerald-950/20">
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <p className="text-sm font-bold text-emerald-950 dark:text-emerald-100">
                One-Time Teacher Credentials Ready ({handoffInfo.name})
              </p>
              <p className="text-xs text-emerald-800 dark:text-emerald-300">
                Share this temporary password securely. They will be required to set a new
                password on first sign-in.
              </p>
              <p className="font-mono text-xs text-emerald-950 dark:text-white">
                Email: {handoffInfo.email} · Temp Password: {handoffInfo.temporaryPassword}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button" variant="outline" size="sm" onClick={() => {
                  void navigator.clipboard?.writeText(
                    `Email: ${handoffInfo.email}\nTemporary Password: ${handoffInfo.temporaryPassword}`
                  );
                  setToast("Credentials copied to clipboard.");
                }}
              >
                <Copy className="h-3.5 w-3.5"/>
                Copy
              </Button>
              <Button
                type="button" variant="ghost" size="sm" onClick={() => setHandoffInfo(null)}
              >
                Dismiss
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Search & Status Tabs */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3 dark:border-white/[0.10] dark:bg-background">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/>
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search teacher name, email, phone, or subject..." className="pl-9"/>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: "all", label: `All (${counts.all})` },
              { id: "pending_approval", label: `Pending (${counts.pending})` },
              { id: "approved", label: `Approved (${counts.approved})` },
              { id: "rejected_suspended", label: `Rejected/Suspended (${counts.suspended})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button" onClick={() => setFilterStatus(tab.id as typeof filterStatus)}
                className={`min-h-[36px] rounded-xl px-3 text-xs font-medium transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
                  filterStatus === tab.id
                    ? "bg-primary text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-muted dark:text-slate-300 dark:hover:bg-[#1A1A26]"}`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Teachers Cards */}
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
          <CardContent className="py-12 text-center space-y-2">
            <UserCheck className="mx-auto h-8 w-8 text-slate-400"/>
            <p className="text-sm font-semibold text-slate-800 dark:text-white">
              No teacher accounts match this filter
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Self-registered teachers appear here for approval, or you can create an approved
              teacher directly.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {filtered.map((t) => {
            const st = (t.approvalStatus ?? "approved") as ApprovalStatus;
            const stMeta = STATUS_BADGE[st];
            const isBusy = busyUid === t.uid;
            const ownedExams = exams.filter((ex) => isExamOwnedByTeacher(ex, t.uid));
            const adminDelegatedCount = ownedExams.filter(
              (ex) => ex.publishedOnBehalfOfTeacher
            ).length;

            return (
              <Card
                key={t.uid}
                className="border-slate-200 dark:border-white/[0.10] dark:bg-background">
                <CardContent className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white">
                        {t.name}
                      </h3>
                      <Badge variant={stMeta.variant}>{stMeta.label}</Badge>
                      {t.mustChangePassword && (
                        <Badge variant="warning">Temp Password Active</Badge>
                      )}
                      {t.phone && (
                        <Badge variant={t.phoneVerified ? "success" : "secondary"}>
                          {t.phoneVerified ? "Phone Verified" : "Phone Unverified"}
                        </Badge>
                      )}
                      <Badge variant="outline">
                        {ownedExams.length} {ownedExams.length === 1 ? "Exam" : "Exams"}
                        {adminDelegatedCount > 0 ? ` (${adminDelegatedCount} delegated)` : ""}
                      </Badge>
                    </div>

                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums break-words">
                      <span className="break-all">{t.email}</span>
                      {t.phone ? ` · ${t.phone}` : ""}
                      {t.createdAt ? ` · Joined ${formatPktDateTime(t.createdAt)}` : ""}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-xs">
                      <span className="text-slate-600 dark:text-slate-300">
                        <strong>Subjects:</strong>{" "}
                        {t.subjects && t.subjects.length > 0
                          ? t.subjects.join(", ")
                          : "None assigned"}
                      </span>
                      <span className="text-slate-600 dark:text-slate-300">
                        <strong>Classes:</strong>{" "}
                        {t.authorizedClassIds && t.authorizedClassIds.length > 0
                          ? t.authorizedClassIds
                              .map((cid) => classMap.get(cid)?.name || cid)
                              .join(", ")
                          : "None assigned"}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {st === "approved" && (
                      <Button asChild variant="outline" size="sm" className="min-h-[38px]">
                        <Link href={`/admin/publish?teacherId=${encodeURIComponent(t.uid)}`}>
                          <BookOpenCheck className="h-3.5 w-3.5"/>
                          Publish Exam
                        </Link>
                      </Button>
                    )}

                    <Button
                      type="button" variant="outline" size="sm" disabled={isBusy}
                      onClick={() => openEditModal(t)}
                      className="min-h-[38px]">
                      <Edit3 className="h-3.5 w-3.5"/>
                      Inspect &amp; Edit
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        setDirectResetTarget({
                          uid: t.uid,
                          name: t.name,
                          email: t.email,
                          role: "teacher",
                        })
                      }
                      className="min-h-[38px] border-blue-200 text-blue-700 hover:bg-blue-50 dark:border-blue-500/30 dark:text-sky-400 dark:hover:bg-blue-950/40"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      Set New Password
                    </Button>

                    {st !== "approved" && (
                      <Button
                        type="button" size="sm" disabled={isBusy}
                        onClick={() => void handleStatusChange(t, "approved")}
                        className="min-h-[38px] bg-emerald-600 text-white hover:bg-emerald-700">
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin"/>
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5"/>
                        )}
                        Approve
                      </Button>
                    )}

                    {st === "pending_approval" && (
                      <Button
                        type="button" variant="destructive" size="sm" disabled={isBusy}
                        onClick={() => void handleStatusChange(t, "rejected")}
                        className="min-h-[38px]">
                        <XCircle className="h-3.5 w-3.5"/>
                        Reject
                      </Button>
                    )}

                    {st === "approved" && (
                      <Button
                        type="button" variant="outline" size="sm" disabled={isBusy}
                        onClick={() => void handleStatusChange(t, "suspended")}
                        className="min-h-[38px] text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30">
                        <Ban className="h-3.5 w-3.5"/>
                        Suspend
                      </Button>
                    )}

                    {t.uid !== profile?.uid && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        aria-label={`Delete account for ${t.name}`}
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget({
                            uid: t.uid,
                            name: t.name,
                            email: t.email,
                            role: "teacher",
                          });
                        }}
                        className="min-h-[38px] border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Add Approved Teacher Modal */}
      {addOpen && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4" onClick={() => !creating && setAddOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-background">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/[0.08] sm:px-6">
              <div className="min-w-0">
                <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
                  Provision Approved Teacher
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Account activates immediately and requires a password update on first login.
                </p>
              </div>
              <button
                type="button" aria-label="Close modal" onClick={() => setAddOpen(false)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-100 hover:text-slate-700 active:scale-90 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer">
                <X className="h-5 w-5"/>
              </button>
            </div>

            <form onSubmit={handleCreateTeacher} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain px-5 py-4 sm:px-6">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="new-teacher-name" className="text-xs font-semibold">
                      Full Name *
                    </Label>
                    <Input
                      id="new-teacher-name" required
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Dr. Ayesha Khan"/>
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="new-teacher-email" className="text-xs font-semibold">
                      Email *
                    </Label>
                    <Input
                      id="new-teacher-email" type="email" required
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      placeholder="ayesha@school.edu"/>
                  </div>
                </div>

                <PhoneInputField
                  id="new-teacher-phone" label="Phone Number" value={newPhone}
                  country={newPhoneCountry}
                  onValueChange={setNewPhone}
                  onCountryChange={setNewPhoneCountry}
                />

                <SubjectChipInput
                  id="new-teacher-subjects" label="Assigned Subjects" subjects={newSubjects}
                  onChange={setNewSubjects}
                />

                {classes.length > 0 && (
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold">Authorized Classes (Optional)</Label>
                    <div className="grid max-h-36 grid-cols-1 gap-1.5 overflow-y-auto rounded-xl border border-slate-200 p-2.5 dark:border-white/[0.12] sm:grid-cols-2">
                      {sortSchoolClasses(classes).map((cls) => {
                        const checked = newClassIds.includes(cls.id);
                        return (
                          <label
                            key={cls.id}
                            className="flex min-h-[36px] items-center gap-2 py-1 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                            <input
                              type="checkbox" checked={checked}
                              onChange={(e) =>
                                setNewClassIds((prev) =>
                                  e.target.checked
                                    ? [...prev, cls.id]
                                    : prev.filter((id) => id !== cls.id)
                                )
                              }
                              className="h-4 w-4 rounded border-slate-300 text-primary"/>
                            <span className="truncate">{cls.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="new-teacher-pass" className="text-xs font-semibold">
                    Initial Temporary Password *
                  </Label>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <PasswordInput
                        id="new-teacher-pass" required
                        minLength={6}
                        value={newTempPassword}
                        onChange={(e) => setNewTempPassword(e.target.value)}
                        placeholder="Enter custom or generate secure password"/>
                    </div>
                    <Button
                      type="button" variant="outline" onClick={() => setNewTempPassword(generateTemporaryPassword())}
                      className="h-10 shrink-0">
                      <RefreshCw className="h-3.5 w-3.5"/>
                      Generate
                    </Button>
                  </div>
                </div>

                {createError && (
                  <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                    {createError}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-200 px-5 py-3.5 dark:border-white/[0.08] sm:px-6">
                <Button
                  type="button" variant="outline" disabled={creating}
                  onClick={() => setAddOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit" disabled={creating}
                  className="bg-primary text-white hover:bg-primary-hover">
                  {creating ? <Loader2 className="h-4 w-4 animate-spin"/> : null}
                  Create Approved Teacher
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Full Teacher Profile, Assignments & Owned Exams Inspector Modal */}
      {editingTeacher && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4" onClick={() => !savingEdit && setEditingTeacher(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-background">
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-white/[0.08] sm:px-6">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white break-words">
                    {editingTeacher.name}
                  </h2>
                  <Badge
                    variant={
                      STATUS_BADGE[(editingTeacher.approvalStatus ?? "approved") as ApprovalStatus]
                        .variant
                    }
                  >
                    {
                      STATUS_BADGE[(editingTeacher.approvalStatus ?? "approved") as ApprovalStatus]
                        .label
                    }
                  </Badge>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 break-all">
                  {editingTeacher.email}
                  {editingTeacher.createdAt
                    ? ` · Joined ${formatPktDateTime(editingTeacher.createdAt)}`
                    : ""}
                </p>
              </div>
              <button
                type="button" aria-label="Close modal" onClick={() => setEditingTeacher(null)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-100 hover:text-slate-700 active:scale-90 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer">
                <X className="h-5 w-5"/>
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-y-contain px-5 py-4 sm:px-6">
                {/* Account Security Actions */}
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-card">
                  <Button
                    type="button" variant="outline" size="sm" disabled={sendingResetUid === editingTeacher.uid}
                    onClick={() => void handleTriggerPasswordReset(editingTeacher)}
                  >
                    {sendingResetUid === editingTeacher.uid ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin"/>
                    ) : (
                      <KeyRound className="h-3.5 w-3.5"/>
                    )}
                    Trigger Password Reset
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setDirectResetTarget({
                        uid: editingTeacher.uid,
                        name: editingTeacher.name,
                        email: editingTeacher.email,
                        role: "teacher",
                      })
                    }
                    className="border-blue-200 text-blue-700 hover:bg-blue-50 dark:border-blue-500/30 dark:text-sky-400 dark:hover:bg-blue-950/40"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    Set New Password
                  </Button>
                  {(editingTeacher.approvalStatus ?? "approved") === "approved" && (
                    <Button asChild variant="outline" size="sm">
                      <Link
                        href={`/admin/publish?teacherId=${encodeURIComponent(editingTeacher.uid)}`}
                      >
                        <BookOpenCheck className="h-3.5 w-3.5"/>
                        Publish Exam for Teacher
                      </Link>
                    </Button>
                  )}
                  {(editingTeacher.approvalStatus ?? "approved") !== "approved" ? (
                    <Button
                      type="button" size="sm" disabled={busyUid === editingTeacher.uid}
                      onClick={() => void handleStatusChange(editingTeacher, "approved")}
                      className="bg-emerald-600 text-white hover:bg-emerald-700">
                      <CheckCircle2 className="h-3.5 w-3.5"/>
                      Approve Account
                    </Button>
                  ) : (
                    <Button
                      type="button" variant="outline" size="sm" disabled={busyUid === editingTeacher.uid}
                      onClick={() => void handleStatusChange(editingTeacher, "suspended")}
                      className="text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30">
                      <Ban className="h-3.5 w-3.5"/>
                      Suspend Account
                    </Button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="edit-teacher-name" className="text-xs font-semibold">
                      Teacher Full Name *
                    </Label>
                    <Input
                      id="edit-teacher-name" required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                    />
                  </div>
                  <PhoneInputField
                    id="edit-teacher-phone" label="Phone Number" value={editPhone}
                    country={editPhoneCountry}
                    onValueChange={setEditPhone}
                    onCountryChange={setEditPhoneCountry}
                    required={false}
                    verified={editPhoneVerified}
                    showVerificationBadge={Boolean(editPhone)}
                  />
                </div>

                <SubjectChipInput
                  id="edit-teacher-subjects" label="Assigned Subjects" subjects={editSubjects}
                  onChange={setEditSubjects}
                  required={false}
                />

                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">
                    Authorized Classes for Grand Reports &amp; Rosters
                  </Label>
                  {classes.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      No classes configured yet. Create classes in Admin → Classes first.
                    </p>
                  ) : (
                    <div className="grid max-h-40 grid-cols-1 gap-1.5 overflow-y-auto rounded-xl border border-slate-200 p-2.5 dark:border-white/[0.12] sm:grid-cols-2">
                      {sortSchoolClasses(classes).map((cls) => (
                        <label
                          key={cls.id}
                          className="flex min-h-[36px] items-center gap-2 py-1 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                          <input
                            type="checkbox" checked={editClassIds.includes(cls.id)}
                            onChange={(e) =>
                              setEditClassIds((prev) =>
                                e.target.checked
                                  ? [...prev, cls.id]
                                  : prev.filter((id) => id !== cls.id)
                              )
                            }
                            className="h-4 w-4 rounded border-slate-300 text-primary"/>
                          <span className="truncate">{cls.name}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                {editPhone && (
                  <label className="flex min-h-[44px] items-center gap-2.5 rounded-xl border border-slate-200 p-3 text-xs font-medium text-slate-700 dark:border-white/[0.12] dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox" checked={editPhoneVerified}
                      onChange={(e) => setEditPhoneVerified(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-primary"/>
                    <span>Mark phone verified</span>
                  </label>
                )}

                {/* Teacher-Created & Admin-Delegated Exams */}
                <div className="space-y-2">
                  <Label className="text-xs font-semibold">
                    Owned Examinations ({editingTeacherExams.length})
                  </Label>
                  {editingTeacherExams.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-slate-200 px-3.5 py-3 text-xs text-slate-500 dark:border-white/[0.10]">
                      No exams created by or published on behalf of this teacher yet.
                    </p>
                  ) : (
                    <div className="max-h-44 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 dark:divide-white/[0.06] dark:border-white/[0.10]">
                      {editingTeacherExams.map((ex) => {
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
                                {ex.publishedOnBehalfOfTeacher && (
                                  <Badge variant="outline">Published by Admin</Badge>
                                )}
                              </div>
                              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                                {ex.subject || "General"}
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

                {editError && (
                  <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                    {editError}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-200 px-5 py-3.5 dark:border-white/[0.08] sm:px-6">
                <Button
                  type="button" variant="outline" disabled={savingEdit}
                  onClick={() => setEditingTeacher(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit" disabled={savingEdit}
                  className="bg-primary text-white hover:bg-primary-hover">
                  {savingEdit ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  Save Teacher Profile
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      <DeleteAccountModal
        target={deleteTarget}
        deleting={deletingAccount}
        error={deleteError}
        onCancel={() => {
          if (!deletingAccount) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
        onConfirm={() => void handleConfirmDeleteTeacher()}
      />

      <DirectPasswordResetModal
        target={directResetTarget}
        getIdToken={getIdToken}
        onClose={() => setDirectResetTarget(null)}
        onSuccess={(msg) => setToast(msg)}
      />
    </AdminShell>
  );
}
