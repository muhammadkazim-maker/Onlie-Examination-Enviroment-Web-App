"use client";

import * as React from "react";
import type { CountryCode } from "libphonenumber-js";
import {
  Ban,
  CheckCircle2,
  Copy,
  Edit3,
  Loader2,
  Plus,
  Search,
  UserCheck,
  X,
  XCircle,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { useAuth } from "@/components/providers/auth-provider";
import { PasswordInput } from "@/components/shared/password-input";
import { PhoneInputField } from "@/components/shared/phone-input-field";
import { SubjectChipInput } from "@/components/shared/subject-chip-input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/utils";
import { normalizePhoneToE164 } from "@/lib/validation";
import type { ApprovalStatus, UserProfile } from "@/types/exam";
import type { SchoolClass } from "@/types/teacher-portal";

const STATUS_BADGE: Record<
  ApprovalStatus,
  { label: string; variant: "success" | "warning" | "destructive" | "secondary" }
> = {
  approved: { label: "Approved", variant: "success" },
  pending_approval: { label: "Pending Approval", variant: "warning" },
  rejected: { label: "Rejected", variant: "destructive" },
  suspended: { label: "Suspended", variant: "secondary" },
};

export default function AdminTeachersPage() {
  const { getIdToken } = useAuth();

  const [teachers, setTeachers] = React.useState<UserProfile[]>([]);
  const [classes, setClasses] = React.useState<SchoolClass[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);

  const [filterStatus, setFilterStatus] = React.useState<
    "all" | "pending_approval" | "approved" | "rejected_suspended"
  >("all");
  const [search, setSearch] = React.useState("");
  const [busyUid, setBusyUid] = React.useState<string | null>(null);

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

  // Edit teacher subjects / classes modal state
  const [editingTeacher, setEditingTeacher] = React.useState<UserProfile | null>(null);
  const [editSubjects, setEditSubjects] = React.useState<string[]>([]);
  const [editClassIds, setEditClassIds] = React.useState<string[]>([]);
  const [editPhoneVerified, setEditPhoneVerified] = React.useState(false);
  const [savingEdit, setSavingEdit] = React.useState(false);

  const fetchTeachersSnapshot = React.useCallback(async () => {
    const token = await getIdToken();
    if (!token) return null;
    const headers = { Authorization: `Bearer ${token}` };
    const [usersRes, classesRes] = await Promise.all([
      fetch("/api/admin/users?role=teacher", { headers, cache: "no-store" }),
      fetch("/api/classes", { headers, cache: "no-store" }),
    ]);
    if (!usersRes.ok) {
      const b = (await usersRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(b.error || "Failed to load teachers.");
    }
    const usersJson = (await usersRes.json()) as { users?: UserProfile[] };
    const clsJson = classesRes.ok
      ? ((await classesRes.json()) as { classes?: SchoolClass[] })
      : null;
    return {
      teachers: usersJson.users ?? [],
      classes: clsJson?.classes ?? null,
    };
  }, [getIdToken]);

  const loadData = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const snap = await fetchTeachersSnapshot();
      if (!snap) return;
      setTeachers(snap.teachers);
      if (snap.classes) setClasses(snap.classes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load teachers.");
    } finally {
      setLoading(false);
    }
  }, [fetchTeachersSnapshot]);

  React.useEffect(() => {
    let active = true;
    fetchTeachersSnapshot()
      .then((snap) => {
        if (!active || !snap) return;
        setTeachers(snap.teachers);
        if (snap.classes) setClasses(snap.classes);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load teachers.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchTeachersSnapshot]);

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
      setTeachers((prev) =>
        prev.map((t) => (t.uid === teacher.uid ? data.user! : t))
      );
      setToast(`${teacher.name} marked as ${STATUS_BADGE[approvalStatus].label}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    } finally {
      setBusyUid(null);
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

      setTeachers((prev) => [body.user!, ...prev]);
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
    setEditSubjects(t.subjects ?? []);
    setEditClassIds(t.authorizedClassIds ?? []);
    setEditPhoneVerified(Boolean(t.phoneVerified));
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTeacher || savingEdit) return;
    setSavingEdit(true);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          uid: editingTeacher.uid,
          subjects: editSubjects,
          authorizedClassIds: editClassIds,
          phoneVerified: editPhoneVerified,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        user?: UserProfile;
        error?: string;
      };
      if (!res.ok || !body.user) {
        throw new Error(body.error || "Failed to update teacher assignments.");
      }
      setTeachers((prev) =>
        prev.map((item) => (item.uid === editingTeacher.uid ? body.user! : item))
      );
      setEditingTeacher(null);
      setToast(`Updated assignments for ${body.user.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update teacher.");
    } finally {
      setSavingEdit(false);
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
        st !== "suspended"
      ) {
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

  return (
    <AdminShell
      title="Teacher Management"
      subtitle="Approve faculty registrations, provision pre-approved teachers, and manage subjects & class authorizations."
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Teachers" },
      ]}
      actions={
        <Button
          onClick={() => {
            setCreateError(null);
            setAddOpen(true);
          }}
          className="min-h-[42px] bg-indigo-600 text-white hover:bg-indigo-700"
        >
          <Plus className="h-4 w-4" />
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
                Share this temporary password securely. They will be forced to set a new
                password on first sign-in.
              </p>
              <p className="font-mono text-xs text-emerald-950 dark:text-white">
                Email: {handoffInfo.email} · Temp Password: {handoffInfo.temporaryPassword}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(
                    `Email: ${handoffInfo.email}\nTemporary Password: ${handoffInfo.temporaryPassword}`
                  );
                  setToast("Credentials copied to clipboard.");
                }}
              >
                <Copy className="h-3.5 w-3.5" />
                Copy
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setHandoffInfo(null)}
              >
                Dismiss
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Search & Status Tabs */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search teacher name, email, phone, or subject..."
              className="pl-9"
            />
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
                type="button"
                onClick={() => setFilterStatus(tab.id as typeof filterStatus)}
                className={`min-h-[36px] rounded-xl px-3 text-xs font-medium transition-colors cursor-pointer ${
                  filterStatus === tab.id
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-[#12121A] dark:text-slate-300 dark:hover:bg-[#1A1A26]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Teachers Table / Cards */}
      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center space-y-2">
            <UserCheck className="mx-auto h-8 w-8 text-slate-400" />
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

            return (
              <Card
                key={t.uid}
                className="border-slate-200 dark:border-white/[0.10] dark:bg-[#0A0A0E]"
              >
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
                    </div>

                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {t.email}
                      {t.phone ? ` · ${t.phone}` : ""}
                      {t.createdAt ? ` · Joined ${formatDateTime(t.createdAt)}` : ""}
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
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => openEditModal(t)}
                      className="min-h-[38px]"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Assign Classes/Subjects
                    </Button>

                    {st !== "approved" && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleStatusChange(t, "approved")}
                        className="min-h-[38px] bg-emerald-600 text-white hover:bg-emerald-700"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        Approve
                      </Button>
                    )}

                    {st === "pending_approval" && (
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleStatusChange(t, "rejected")}
                        className="min-h-[38px]"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Reject
                      </Button>
                    )}

                    {st === "approved" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleStatusChange(t, "suspended")}
                        className="min-h-[38px] text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30"
                      >
                        <Ban className="h-3.5 w-3.5" />
                        Suspend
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto"
          onClick={() => !creating && setAddOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-white/[0.12] dark:bg-[#0A0A0E] space-y-4 my-8"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
                  Provision Approved Teacher
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Account activates immediately and requires a password update on first login.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCreateTeacher} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="new-teacher-name" className="text-xs font-semibold">
                    Full Name *
                  </Label>
                  <Input
                    id="new-teacher-name"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Dr. Ayesha Khan"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="new-teacher-email" className="text-xs font-semibold">
                    Email *
                  </Label>
                  <Input
                    id="new-teacher-email"
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="ayesha@school.edu"
                  />
                </div>
              </div>

              <PhoneInputField
                id="new-teacher-phone"
                label="Phone Number"
                value={newPhone}
                country={newPhoneCountry}
                onValueChange={setNewPhone}
                onCountryChange={setNewPhoneCountry}
              />

              <SubjectChipInput
                id="new-teacher-subjects"
                label="Assigned Subjects"
                subjects={newSubjects}
                onChange={setNewSubjects}
              />

              {classes.length > 0 && (
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Authorized Classes (Optional)</Label>
                  <div className="grid grid-cols-1 gap-1.5 max-h-36 overflow-y-auto rounded-xl border border-slate-200 p-2.5 dark:border-white/[0.12] sm:grid-cols-2">
                    {classes.map((cls) => {
                      const checked = newClassIds.includes(cls.id);
                      return (
                        <label
                          key={cls.id}
                          className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setNewClassIds((prev) =>
                                e.target.checked
                                  ? [...prev, cls.id]
                                  : prev.filter((id) => id !== cls.id)
                              )
                            }
                            className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                          />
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
                <PasswordInput
                  id="new-teacher-pass"
                  required
                  minLength={6}
                  value={newTempPassword}
                  onChange={(e) => setNewTempPassword(e.target.value)}
                  placeholder="Min 6 characters"
                />
              </div>

              {createError && (
                <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                  {createError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={creating}
                  onClick={() => setAddOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={creating}
                  className="bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  Create Approved Teacher
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Subjects & Classes Modal */}
      {editingTeacher && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto"
          onClick={() => !savingEdit && setEditingTeacher(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-white/[0.12] dark:bg-[#0A0A0E] space-y-4 my-8"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
                  Assign Classes &amp; Subjects
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {editingTeacher.name} · {editingTeacher.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingTeacher(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <SubjectChipInput
                id="edit-teacher-subjects"
                label="Assigned Subjects"
                subjects={editSubjects}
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
                  <div className="grid grid-cols-1 gap-1.5 max-h-44 overflow-y-auto rounded-xl border border-slate-200 p-2.5 dark:border-white/[0.12] sm:grid-cols-2">
                    {classes.map((cls) => (
                      <label
                        key={cls.id}
                        className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={editClassIds.includes(cls.id)}
                          onChange={(e) =>
                            setEditClassIds((prev) =>
                              e.target.checked
                                ? [...prev, cls.id]
                                : prev.filter((id) => id !== cls.id)
                            )
                          }
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                        />
                        <span className="truncate">{cls.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {editingTeacher.phone && (
                <label className="flex items-center gap-2.5 rounded-xl border border-slate-200 p-3 text-xs font-medium text-slate-700 dark:border-white/[0.12] dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editPhoneVerified}
                    onChange={(e) => setEditPhoneVerified(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                  />
                  <span>Mark phone ({editingTeacher.phone}) as verified</span>
                </label>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingEdit}
                  onClick={() => setEditingTeacher(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={savingEdit}
                  className="bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  {savingEdit ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  Save Assignments
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
