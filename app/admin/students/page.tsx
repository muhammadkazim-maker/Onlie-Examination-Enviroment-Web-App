"use client";

import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { CountryCode } from "libphonenumber-js";
import {
  ArrowRightLeft,
  Ban,
  CheckCircle2,
  Edit3,
  ExternalLink,
  FileText,
  GraduationCap,
  KeyRound,
  Loader2,
  Search,
  ShieldCheck,
  UserCircle2,
  X,
  XCircle,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { useAuth } from "@/components/providers/auth-provider";
import { PhoneInputField } from "@/components/shared/phone-input-field";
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
import { formatPktDateTime } from "@/lib/exam-availability";
import {
  formatCalendarDate,
  normalizePhoneToE164,
  validateDateOfBirth,
} from "@/lib/validation";
import { isAttemptTerminated, type ApprovalStatus, type UserProfile } from "@/types/exam";
import type { ClassChangeRequest, PortalAttempt, SchoolClass } from "@/types/teacher-portal";

interface AdminStudentsSnapshot {
  students: UserProfile[];
  classes: SchoolClass[] | null;
  requests: ClassChangeRequest[] | null;
  attempts: PortalAttempt[] | null;
}

const ADMIN_STUDENTS_KEY = "admin-students-snapshot";

function AdminStudentsContent() {
  const searchParams = useSearchParams();
  const { profile, getIdToken } = useAuth();
  const uidScope = profile?.uid ?? "";
  const initialSnap = uidScope
    ? getSwrEntry<AdminStudentsSnapshot>(uidScope, ADMIN_STUDENTS_KEY)
    : undefined;
  const initialClasses = uidScope
    ? getSwrEntry<SchoolClass[]>(uidScope, "staff-classes")
    : undefined;

  const initialTab =
    searchParams.get("tab") === "requests" ? "requests" : "directory";
  const [tab, setTab] = React.useState<"directory" | "requests">(initialTab);

  const [students, setStudents] = React.useState<UserProfile[]>(
    () => initialSnap?.students ?? []
  );
  const [classes, setClasses] = React.useState<SchoolClass[]>(
    () => initialSnap?.classes ?? initialClasses ?? []
  );
  const [requests, setRequests] = React.useState<ClassChangeRequest[]>(
    () => initialSnap?.requests ?? []
  );
  const [attempts, setAttempts] = React.useState<PortalAttempt[]>(
    () => initialSnap?.attempts ?? []
  );
  const [loading, setLoading] = React.useState(() => !initialSnap);
  const [error, setError] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);

  const [search, setSearch] = React.useState("");
  const [classFilter, setClassFilter] = React.useState<string>("all");
  const [phoneFilter, setPhoneFilter] = React.useState<
    "all" | "verified" | "unverified"
  >("all");

  // Edit / Inspect modal state
  const [selectedStudent, setSelectedStudent] = React.useState<UserProfile | null>(
    null
  );
  const [editName, setEditName] = React.useState("");
  const [editStudentCode, setEditStudentCode] = React.useState("");
  const [editPhone, setEditPhone] = React.useState("");
  const [editPhoneCountry, setEditPhoneCountry] = React.useState<CountryCode>("PK");
  const [editPhoneVerified, setEditPhoneVerified] = React.useState(false);
  const [editFatherName, setEditFatherName] = React.useState("");
  const [editFatherPhone, setEditFatherPhone] = React.useState("");
  const [editFatherPhoneCountry, setEditFatherPhoneCountry] =
    React.useState<CountryCode>("PK");
  const [editFatherPhoneVerified, setEditFatherPhoneVerified] = React.useState(false);
  const [editDob, setEditDob] = React.useState("");
  const [editClassId, setEditClassId] = React.useState("");
  const [savingStudent, setSavingStudent] = React.useState(false);
  const [busyActionUid, setBusyActionUid] = React.useState<string | null>(null);
  const [sendingResetUid, setSendingResetUid] = React.useState<string | null>(null);
  const [saveError, setSaveError] = React.useState<string | null>(null);

  // Request review state
  const [requestFilter, setRequestFilter] = React.useState<
    "pending" | "all"
  >("pending");
  const [reviewNotesById, setReviewNotesById] = React.useState<
    Record<string, string>
  >({});
  const [busyReqId, setBusyReqId] = React.useState<string | null>(null);

  const fetchStudentsSnapshot = React.useCallback(
    async (force = false): Promise<AdminStudentsSnapshot | null> => {
      if (!uidScope) return null;
      return fetchSwrDeduped<AdminStudentsSnapshot>(
        uidScope,
        ADMIN_STUDENTS_KEY,
        async () => {
          const token = await getIdToken();
          if (!token) {
            return { students: [], classes: null, requests: null, attempts: null };
          }
          const headers = { Authorization: `Bearer ${token}` };

          const [usersRes, staffClasses, reqRes, grandRes] = await Promise.all([
            fetch("/api/admin/users?role=student", { headers, cache: "no-store" }),
            fetchStaffClassesCached<SchoolClass>(uidScope, token, {
              force,
              ttlMs: 20_000,
            }).catch(() => null),
            fetch("/api/admin/class-change-requests", { headers, cache: "no-store" }),
            fetch("/api/teacher/grand-records", { headers, cache: "no-store" }),
          ]);

          if (!usersRes.ok) {
            const b = (await usersRes.json().catch(() => ({}))) as { error?: string };
            throw new Error(b.error || "Failed to load students.");
          }

          const usersJson = (await usersRes.json()) as { users?: UserProfile[] };
          const reqJson = reqRes.ok
            ? ((await reqRes.json()) as { requests?: ClassChangeRequest[] })
            : null;
          const grandJson = grandRes.ok
            ? ((await grandRes.json()) as { attempts?: PortalAttempt[] })
            : null;

          return {
            students: usersJson.users ?? [],
            classes: staffClasses,
            requests: reqJson?.requests ?? null,
            attempts: grandJson?.attempts ?? null,
          };
        },
        { force, ttlMs: 12_000 }
      );
    },
    [uidScope, getIdToken]
  );

  const loadData = React.useCallback(async () => {
    if (!uidScope) return;
    if (!getSwrEntry(uidScope, ADMIN_STUDENTS_KEY)) {
      setLoading(true);
    }
    setError(null);
    try {
      const snap = await fetchStudentsSnapshot(true);
      if (!snap) return;
      setStudents(snap.students);
      if (snap.classes) setClasses(snap.classes);
      if (snap.requests) setRequests(snap.requests);
      if (snap.attempts) setAttempts(snap.attempts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load student data.");
    } finally {
      setLoading(false);
    }
  }, [uidScope, fetchStudentsSnapshot]);

  React.useEffect(() => {
    if (!uidScope) return;
    let active = true;
    const cached = getSwrEntry<AdminStudentsSnapshot>(uidScope, ADMIN_STUDENTS_KEY);
    if (cached) {
      setStudents(cached.students);
      if (cached.classes) setClasses(cached.classes);
      if (cached.requests) setRequests(cached.requests);
      if (cached.attempts) setAttempts(cached.attempts);
      setLoading(false);
    }

    fetchStudentsSnapshot(Boolean(cached))
      .then((snap) => {
        if (!active || !snap) return;
        setStudents(snap.students);
        if (snap.classes) setClasses(snap.classes);
        if (snap.requests) setRequests(snap.requests);
        if (snap.attempts) setAttempts(snap.attempts);
      })
      .catch((err) => {
        if (!active || cached) return;
        setError(err instanceof Error ? err.message : "Failed to load student data.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [uidScope, fetchStudentsSnapshot]);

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

  const pendingRequestCount = React.useMemo(
    () => requests.filter((r) => r.status === "pending").length,
    [requests]
  );

  const selectedStudentAttempts = React.useMemo(() => {
    if (!selectedStudent) return [];
    return attempts.filter((a) => a.studentId === selectedStudent.uid);
  }, [attempts, selectedStudent]);

  const openInspector = (student: UserProfile) => {
    setSelectedStudent(student);
    setSaveError(null);
    setEditName(student.name || "");
    setEditStudentCode(student.studentCode || "");
    setEditPhone(student.phone || "");
    setEditPhoneCountry("PK");
    setEditPhoneVerified(Boolean(student.phoneVerified));
    setEditFatherName(student.fatherName || "");
    setEditFatherPhone(student.fatherPhone || "");
    setEditFatherPhoneCountry("PK");
    setEditFatherPhoneVerified(Boolean(student.fatherPhoneVerified));
    setEditDob(student.dob || "");
    setEditClassId(student.classId || "");
  };

  const handleToggleStudentStatus = async (student: UserProfile) => {
    const current = (student.approvalStatus ?? "approved") as ApprovalStatus;
    const nextStatus: ApprovalStatus = current === "suspended" ? "approved" : "suspended";
    setBusyActionUid(student.uid);
    setSaveError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ uid: student.uid, approvalStatus: nextStatus }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        user?: UserProfile;
        error?: string;
      };
      if (!res.ok || !body.user) {
        throw new Error(body.error || "Failed to update account status.");
      }
      setStudents((prev) => {
        const next = prev.map((s) => (s.uid === student.uid ? body.user! : s));
        if (uidScope) {
          setSwrEntry(uidScope, ADMIN_STUDENTS_KEY, {
            students: next,
            classes,
            requests,
            attempts,
          });
        }
        return next;
      });
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("admin-overview");
      if (selectedStudent?.uid === student.uid) {
        setSelectedStudent(body.user);
      }
      setToast(
        nextStatus === "approved"
          ? `Reactivated student account for ${student.name}.`
          : `Suspended student account for ${student.name}.`
      );
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to update status.");
    } finally {
      setBusyActionUid(null);
    }
  };

  const handleTriggerPasswordReset = async (student: UserProfile) => {
    if (sendingResetUid) return;
    setSendingResetUid(student.uid);
    setSaveError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");
      const res = await fetch("/api/admin/password-reset", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ uid: student.uid }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        email?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to send password reset email.");
      }
      setToast(`Firebase password reset email sent to ${data.email || student.email}.`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to trigger password reset.");
    } finally {
      setSendingResetUid(null);
    }
  };

  const handleSaveStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudent || savingStudent) return;
    setSaveError(null);

    if (!editName.trim() || editName.trim().length < 2) {
      setSaveError("Student full name must be at least 2 characters.");
      return;
    }

    let finalPhone: string | undefined;
    if (editPhone.trim()) {
      const norm = normalizePhoneToE164(editPhone, editPhoneCountry);
      if (!norm.valid || !norm.e164) {
        setSaveError(norm.error || "Invalid student phone number.");
        return;
      }
      finalPhone = norm.e164;
    }

    let finalFatherPhone: string | undefined;
    if (editFatherPhone.trim()) {
      const norm = normalizePhoneToE164(
        editFatherPhone,
        editFatherPhoneCountry
      );
      if (!norm.valid || !norm.e164) {
        setSaveError(norm.error || "Invalid guardian phone number.");
        return;
      }
      finalFatherPhone = norm.e164;
    }

    let finalDob: string | undefined;
    if (editDob.trim()) {
      const dobCheck = validateDateOfBirth(editDob);
      if (!dobCheck.valid || !dobCheck.isoDate) {
        setSaveError(dobCheck.error || "Invalid date of birth.");
        return;
      }
      finalDob = dobCheck.isoDate;
    }

    setSavingStudent(true);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");

      const payload: Record<string, unknown> = {
        uid: selectedStudent.uid,
        name: editName.trim(),
        studentCode: editStudentCode.trim(),
        phoneVerified: editPhoneVerified,
        fatherName: editFatherName.trim(),
        fatherPhoneVerified: editFatherPhoneVerified,
      };
      if (finalPhone) {
        payload.phone = finalPhone;
        payload.phoneCountry = editPhoneCountry;
      }
      if (finalFatherPhone) {
        payload.fatherPhone = finalFatherPhone;
      }
      if (finalDob) {
        payload.dob = finalDob;
      }
      if (editClassId && editClassId !== (selectedStudent.classId ?? "")) {
        payload.classId = editClassId;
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
        throw new Error(body.error || "Failed to update student profile.");
      }

      setStudents((prev) => {
        const next = prev.map((s) =>
          s.uid === selectedStudent.uid ? body.user! : s
        );
        if (uidScope) {
          setSwrEntry(uidScope, ADMIN_STUDENTS_KEY, {
            students: next,
            classes,
            requests,
            attempts,
          });
        }
        return next;
      });
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("admin-overview");
      invalidateSwrPrefix("staff-classes");
      setSelectedStudent(null);
      setToast(`Updated student record for ${body.user.name}.`);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : "Failed to save student changes."
      );
    } finally {
      setSavingStudent(false);
    }
  };

  const handleReviewRequest = async (
    request: ClassChangeRequest,
    decision: "approve" | "reject"
  ) => {
    setBusyReqId(request.id);
    setError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");

      const res = await fetch("/api/admin/class-change-requests", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          requestId: request.id,
          decision,
          reviewNotes: reviewNotesById[request.id] || "",
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        status?: "approved" | "rejected";
        error?: string;
      };
      if (!res.ok || !body.status) {
        throw new Error(body.error || "Failed to review request.");
      }

      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("admin-overview");
      invalidateSwrPrefix("staff-classes");
      setToast(
        `${decision === "approve" ? "Approved" : "Rejected"} class change for ${request.studentName}.`
      );
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to process request."
      );
    } finally {
      setBusyReqId(null);
    }
  };

  const filteredStudents = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) => {
      if (classFilter !== "all" && (s.classId || "") !== classFilter) {
        return false;
      }
      if (phoneFilter === "verified" && !s.phoneVerified) return false;
      if (phoneFilter === "unverified" && s.phoneVerified) return false;
      if (q) {
        const hay = `${s.name} ${s.email} ${s.studentCode ?? ""} ${s.phone ?? ""} ${s.fatherName ?? ""} ${s.fatherPhone ?? ""} ${s.className ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [students, classFilter, phoneFilter, search]);

  const filteredRequests = React.useMemo(() => {
    if (requestFilter === "pending") {
      return requests.filter((r) => r.status === "pending");
    }
    return requests;
  }, [requests, requestFilter]);

  return (
    <AdminShell
      title="Student Governance & Transfers"
      subtitle="Inspect full student profiles, update roll IDs and classes, inspect exam grading status, trigger password resets, and review transfers."
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Students" },
      ]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setTab("directory")}
            className={`min-h-[38px] rounded-xl px-3.5 text-xs font-semibold transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
              tab === "directory"
                ? "bg-indigo-600 text-white"
                : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-white/[0.12] dark:bg-[#0A0A0E] dark:text-slate-200"
            }`}
          >
            Directory ({students.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("requests")}
            className={`min-h-[38px] rounded-xl px-3.5 text-xs font-semibold transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
              tab === "requests"
                ? "bg-indigo-600 text-white"
                : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-white/[0.12] dark:bg-[#0A0A0E] dark:text-slate-200"
            }`}
          >
            Transfer Requests ({pendingRequestCount})
          </button>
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

      {tab === "directory" ? (
        <>
          {/* Filter Bar */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="relative md:col-span-6">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search student name, ID code, email, phone, or father..."
                  className="pl-9"
                />
              </div>
              <div className="md:col-span-3">
                <select
                  value={classFilter}
                  onChange={(e) => setClassFilter(e.target.value)}
                  className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-white/[0.12] dark:bg-[#101018] dark:text-white"
                >
                  <option value="all">All Classes ({classes.length})</option>
                  {classes.map((cls) => (
                    <option key={cls.id} value={cls.id}>
                      {cls.name}
                      {cls.section ? ` (${cls.section})` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-3">
                <select
                  value={phoneFilter}
                  onChange={(e) =>
                    setPhoneFilter(e.target.value as typeof phoneFilter)
                  }
                  className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-white/[0.12] dark:bg-[#101018] dark:text-white"
                >
                  <option value="all">All Phone States</option>
                  <option value="verified">Phone Verified</option>
                  <option value="unverified">Phone Unverified</option>
                </select>
              </div>
            </div>
          </div>

          {loading ? (
            <div className="space-y-3">
              {[1, 2, 3, 4].map((n) => (
                <div
                  key={n}
                  className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60"
                />
              ))}
            </div>
          ) : filteredStudents.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center space-y-2">
                <GraduationCap className="mx-auto h-8 w-8 text-slate-400" />
                <p className="text-sm font-semibold text-slate-800 dark:text-white">
                  No students match these filters
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Students appear here automatically upon completing portal registration.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {filteredStudents.map((s) => {
                const resolvedClass =
                  (s.classId && classMap.get(s.classId)?.name) ||
                  s.className ||
                  "Unassigned";
                const isSuspended = s.approvalStatus === "suspended";
                const studentAttemptCount = attempts.filter(
                  (a) => a.studentId === s.uid
                ).length;

                return (
                  <Card
                    key={s.uid}
                    className={`border-slate-200 dark:border-white/[0.10] dark:bg-[#0A0A0E] ${
                      isSuspended ? "opacity-75" : ""
                    }`}
                  >
                    <CardContent className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
                      <div className="flex items-start gap-3.5 min-w-0 flex-1">
                        {s.photoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={s.photoUrl}
                            alt={s.name}
                            className="h-12 w-12 shrink-0 rounded-xl object-cover border border-slate-200 dark:border-white/15"
                          />
                        ) : (
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                            <UserCircle2 className="h-6 w-6" />
                          </div>
                        )}

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                              {s.name}
                            </h3>
                            <span className="font-mono text-xs font-semibold text-indigo-600 dark:text-indigo-300">
                              {s.studentCode || `HES-${s.uid.slice(-5).toUpperCase()}`}
                            </span>
                            <Badge variant="outline">{resolvedClass}</Badge>
                            {isSuspended ? (
                              <Badge variant="destructive">Suspended</Badge>
                            ) : s.photoUrl ||
                              (Array.isArray(s.faceDescriptor) &&
                                s.faceDescriptor.length === 128) ? (
                              <Badge variant="success">Face ID Ready</Badge>
                            ) : (
                              <Badge variant="warning">Face ID Pending</Badge>
                            )}
                            <Badge variant="secondary">
                              {studentAttemptCount} Attempt{studentAttemptCount === 1 ? "" : "s"}
                            </Badge>
                          </div>

                          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums break-words">
                            <span className="break-all">{s.email}</span>
                            {s.dob ? ` · DOB ${formatCalendarDate(s.dob)}` : ""}
                            {s.createdAt
                              ? ` · Joined ${formatPktDateTime(s.createdAt)}`
                              : ""}
                          </p>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                            <span>
                              <strong>Phone:</strong> {s.phone || "Not set"}{" "}
                              {s.phone ? (
                                <span
                                  className={
                                    s.phoneVerified
                                      ? "text-emerald-600 dark:text-emerald-400 font-semibold"
                                      : "text-amber-600 dark:text-amber-400"
                                  }
                                >
                                  ({s.phoneVerified ? "Verified" : "Unverified"})
                                </span>
                              ) : null}
                            </span>
                            <span>
                              <strong>Father:</strong> {s.fatherName || "Not set"}
                              {s.fatherPhone ? ` (${s.fatherPhone})` : ""}
                              {s.fatherPhone ? (
                                <span
                                  className={
                                    s.fatherPhoneVerified
                                      ? " text-emerald-600 dark:text-emerald-400 font-semibold"
                                      : " text-amber-600 dark:text-amber-400"
                                  }
                                >
                                  {" "}
                                  · {s.fatherPhoneVerified ? "Verified" : "Unverified"}
                                </span>
                              ) : null}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <Button asChild variant="outline" size="sm" className="min-h-[38px]">
                          <Link href={`/admin/records/students/${encodeURIComponent(s.uid)}`}>
                            <FileText className="h-3.5 w-3.5" />
                            Grand Report
                          </Link>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openInspector(s)}
                          className="min-h-[38px]"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Inspect &amp; Edit
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Students request class transfers from their Profile page. Approved transfers update both class rosters immediately.
            </p>
            <div className="flex items-center gap-1.5">
              {[
                { id: "pending", label: `Pending (${pendingRequestCount})` },
                { id: "all", label: `All History (${requests.length})` },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    setRequestFilter(item.id as "pending" | "all")
                  }
                  className={`min-h-[34px] rounded-xl px-3 text-xs font-medium transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
                    requestFilter === item.id
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-[#12121A] dark:text-slate-300 dark:hover:bg-[#1A1A26]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {filteredRequests.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center space-y-2">
                <ArrowRightLeft className="mx-auto h-8 w-8 text-slate-400" />
                <p className="text-sm font-semibold text-slate-800 dark:text-white">
                  {requestFilter === "pending"
                    ? "No pending class transfer requests"
                    : "No class transfer history yet"}
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {filteredRequests.map((req) => {
                const isBusy = busyReqId === req.id;
                return (
                  <Card
                    key={req.id}
                    className="border-slate-200 dark:border-white/[0.10] dark:bg-[#0A0A0E]"
                  >
                    <CardContent className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-bold text-slate-900 dark:text-white">
                            {req.studentName}
                          </h3>
                          <Badge
                            variant={
                              req.status === "approved"
                                ? "success"
                                : req.status === "rejected"
                                  ? "destructive"
                                  : "warning"
                            }
                          >
                            {req.status === "pending"
                              ? "Pending Review"
                              : req.status === "approved"
                                ? "Approved"
                                : "Rejected"}
                          </Badge>
                        </div>
                        <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
                          {req.fromClassName || "Unassigned"} →{" "}
                          <span className="font-bold text-indigo-600 dark:text-indigo-400">
                            {req.toClassName || req.toClassId}
                          </span>
                        </p>
                        {req.reason && (
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            Reason: &ldquo;{req.reason}&rdquo;
                          </p>
                        )}
                        <p className="text-[11px] text-slate-400 tabular-nums">
                          Submitted {formatPktDateTime(req.createdAt)}
                          {req.reviewedAt
                            ? ` · Reviewed by ${req.reviewedByName || "Admin"} on ${formatPktDateTime(req.reviewedAt)}`
                            : ""}
                        </p>
                        {req.reviewNotes && req.status !== "pending" && (
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            Admin notes: {req.reviewNotes}
                          </p>
                        )}
                      </div>

                      {req.status === "pending" && (
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center shrink-0">
                          <Input
                            value={reviewNotesById[req.id] ?? ""}
                            onChange={(e) =>
                              setReviewNotesById((prev) => ({
                                ...prev,
                                [req.id]: e.target.value,
                              }))
                            }
                            placeholder="Optional review notes..."
                            className="h-9 sm:w-52 text-xs"
                          />
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              disabled={isBusy}
                              onClick={() =>
                                void handleReviewRequest(req, "approve")
                              }
                              className="min-h-[38px] bg-emerald-600 text-white hover:bg-emerald-700"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              )}
                              Approve
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={isBusy}
                              onClick={() =>
                                void handleReviewRequest(req, "reject")
                              }
                              className="min-h-[38px]"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              Reject
                            </Button>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Full Profile Inspector / Edit Modal */}
      {selectedStudent && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4"
          onClick={() => !savingStudent && setSelectedStudent(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-[#0A0A0E]"
          >
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-white/[0.08] sm:px-6">
              <div className="flex min-w-0 items-center gap-3">
                {selectedStudent.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={selectedStudent.photoUrl}
                    alt={selectedStudent.name}
                    className="h-14 w-14 shrink-0 rounded-xl object-cover border border-slate-200 dark:border-white/15"
                  />
                ) : (
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                    <UserCircle2 className="h-7 w-7" />
                  </div>
                )}
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white break-words">
                      {selectedStudent.name}
                    </h2>
                    {selectedStudent.approvalStatus === "suspended" ? (
                      <Badge variant="destructive">Suspended</Badge>
                    ) : (
                      <Badge variant="success">Active</Badge>
                    )}
                  </div>
                  <p className="font-mono text-xs text-slate-500 dark:text-slate-400 break-all">
                    {selectedStudent.studentCode || selectedStudent.uid} ·{" "}
                    {selectedStudent.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setSelectedStudent(null)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-100 hover:text-slate-700 active:scale-90 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveStudent} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain px-5 py-4 sm:px-6">
                {/* Account Security & Grand Report Shortcuts */}
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-[#101018]">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={sendingResetUid === selectedStudent.uid}
                    onClick={() => void handleTriggerPasswordReset(selectedStudent)}
                  >
                    {sendingResetUid === selectedStudent.uid ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <KeyRound className="h-3.5 w-3.5" />
                    )}
                    Trigger Password Reset
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busyActionUid === selectedStudent.uid}
                    onClick={() => void handleToggleStudentStatus(selectedStudent)}
                    className={
                      selectedStudent.approvalStatus === "suspended"
                        ? "text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400"
                        : "text-rose-600 hover:bg-rose-50 dark:text-rose-400"
                    }
                  >
                    {selectedStudent.approvalStatus === "suspended" ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Reactivate Account
                      </>
                    ) : (
                      <>
                        <Ban className="h-3.5 w-3.5" />
                        Suspend Account
                      </>
                    )}
                  </Button>
                  <Button asChild variant="outline" size="sm">
                    <Link
                      href={`/admin/records/students/${encodeURIComponent(selectedStudent.uid)}`}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open Student Grand Report
                    </Link>
                  </Button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5 min-w-0 sm:col-span-2">
                    <Label htmlFor="edit-st-name" className="text-xs font-semibold">
                      Student Full Name *
                    </Label>
                    <Input
                      id="edit-st-name"
                      required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="edit-st-code" className="text-xs font-semibold">
                      Roll ID / Student Code
                    </Label>
                    <Input
                      id="edit-st-code"
                      value={editStudentCode}
                      onChange={(e) => setEditStudentCode(e.target.value)}
                      placeholder="HES-1001"
                      className="font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="edit-st-dob" className="text-xs font-semibold">
                      Date of Birth
                    </Label>
                    <Input
                      id="edit-st-dob"
                      type="date"
                      value={editDob}
                      onChange={(e) => setEditDob(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="edit-st-father" className="text-xs font-semibold">
                      Father / Guardian Name
                    </Label>
                    <Input
                      id="edit-st-father"
                      value={editFatherName}
                      onChange={(e) => setEditFatherName(e.target.value)}
                      placeholder="Full guardian name"
                    />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="edit-st-class" className="text-xs font-semibold">
                      Assigned Class
                    </Label>
                    <select
                      id="edit-st-class"
                      value={editClassId}
                      onChange={(e) => setEditClassId(e.target.value)}
                      className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-white/[0.12] dark:bg-[#101018] dark:text-white"
                    >
                      <option value="">Unassigned</option>
                      {classes.map((cls) => (
                        <option key={cls.id} value={cls.id}>
                          {cls.name}
                          {cls.section ? ` (${cls.section})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 dark:border-white/[0.10]">
                  <PhoneInputField
                    id="edit-st-phone"
                    label="Student Phone Number"
                    value={editPhone}
                    country={editPhoneCountry}
                    onValueChange={setEditPhone}
                    onCountryChange={setEditPhoneCountry}
                    required={false}
                    verified={editPhoneVerified}
                    showVerificationBadge={Boolean(editPhone)}
                  />
                  <label className="flex min-h-[36px] items-center gap-2 pt-1 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editPhoneVerified}
                      onChange={(e) => setEditPhoneVerified(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>Mark student phone number as verified</span>
                  </label>
                </div>

                <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 dark:border-white/[0.10]">
                  <PhoneInputField
                    id="edit-st-fphone"
                    label="Father / Guardian Phone Number"
                    value={editFatherPhone}
                    country={editFatherPhoneCountry}
                    onValueChange={setEditFatherPhone}
                    onCountryChange={setEditFatherPhoneCountry}
                    required={false}
                    verified={editFatherPhoneVerified}
                    showVerificationBadge={Boolean(editFatherPhone)}
                  />
                  <label className="flex min-h-[36px] items-center gap-2 pt-1 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editFatherPhoneVerified}
                      onChange={(e) =>
                        setEditFatherPhoneVerified(e.target.checked)
                      }
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    />
                    <span>Mark father / guardian phone number as verified</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs text-slate-500 dark:bg-[#12121A] dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="h-4 w-4 text-indigo-500" />
                    Face Registration:{" "}
                    <strong className="text-slate-900 dark:text-white">
                      {selectedStudent.photoUrl ||
                      (Array.isArray(selectedStudent.faceDescriptor) &&
                        selectedStudent.faceDescriptor.length === 128)
                        ? "Enrolled (5-angle descriptor)"
                        : "Not enrolled yet"}
                    </strong>
                  </span>
                  {Boolean(selectedStudent.lastLoginAt) ? (
                    <span className="tabular-nums">
                      Last Sign-In:{" "}
                      {formatPktDateTime(selectedStudent.lastLoginAt as string | number)}
                    </span>
                  ) : null}
                </div>

                {/* Exam Attempts & Grading Status */}
                <div className="space-y-2">
                  <Label className="text-xs font-semibold">
                    Exam Attempts &amp; Grading Status ({selectedStudentAttempts.length})
                  </Label>
                  {selectedStudentAttempts.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-slate-200 px-3.5 py-3 text-xs text-slate-500 dark:border-white/[0.10]">
                      No exam attempts recorded yet for this student.
                    </p>
                  ) : (
                    <div className="max-h-44 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 dark:divide-white/[0.06] dark:border-white/[0.10]">
                      {selectedStudentAttempts.map((att) => {
                        const pct =
                          typeof att.finalPercentage === "number"
                            ? att.finalPercentage
                            : att.score;
                        const isTerm = isAttemptTerminated(att.status);
                        return (
                          <div
                            key={att.id}
                            className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <p className="truncate font-semibold text-slate-900 dark:text-white">
                                {att.examTitle || att.examId}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                {formatPktDateTime(att.submittedAt || att.startedAt)}
                                {" · "}
                                {att.gradingStatus === "finalized"
                                  ? "Finalized Grade"
                                  : "Awaiting Final Grading"}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              <Badge
                                variant={
                                  isTerm
                                    ? "destructive"
                                    : att.status === "in_progress"
                                      ? "warning"
                                      : "success"
                                }
                              >
                                {att.status === "auto_submitted"
                                  ? "Auto-Submitted"
                                  : att.status === "submitted"
                                    ? "Submitted"
                                    : isTerm
                                      ? "Terminated"
                                      : "In Progress"}
                              </Badge>
                              <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                                {typeof pct === "number" ? `${Math.round(pct)}%` : "—"}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {saveError && (
                  <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                    {saveError}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-200 px-5 py-3.5 dark:border-white/[0.08] sm:px-6">
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingStudent}
                  onClick={() => setSelectedStudent(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={savingStudent}
                  className="bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  {savingStudent ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : null}
                  Save Student Profile
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AdminShell>
  );
}

export default function AdminStudentsPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-50 dark:bg-black" />}>
      <AdminStudentsContent />
    </Suspense>
  );
}
