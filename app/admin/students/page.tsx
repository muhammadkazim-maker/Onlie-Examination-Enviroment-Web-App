"use client";

import * as React from "react";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import type { CountryCode } from "libphonenumber-js";
import {
  ArrowRightLeft,
  CheckCircle2,
  Edit3,
  GraduationCap,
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
import { formatDateTime } from "@/lib/utils";
import {
  formatCalendarDate,
  normalizePhoneToE164,
  validateDateOfBirth,
} from "@/lib/validation";
import type { UserProfile } from "@/types/exam";
import type { ClassChangeRequest, SchoolClass } from "@/types/teacher-portal";

function AdminStudentsContent() {
  const searchParams = useSearchParams();
  const { getIdToken } = useAuth();

  const initialTab =
    searchParams.get("tab") === "requests" ? "requests" : "directory";
  const [tab, setTab] = React.useState<"directory" | "requests">(initialTab);

  const [students, setStudents] = React.useState<UserProfile[]>([]);
  const [classes, setClasses] = React.useState<SchoolClass[]>([]);
  const [requests, setRequests] = React.useState<ClassChangeRequest[]>([]);
  const [loading, setLoading] = React.useState(true);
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
  const [saveError, setSaveError] = React.useState<string | null>(null);

  // Request review state
  const [requestFilter, setRequestFilter] = React.useState<
    "pending" | "all"
  >("pending");
  const [reviewNotesById, setReviewNotesById] = React.useState<
    Record<string, string>
  >({});
  const [busyReqId, setBusyReqId] = React.useState<string | null>(null);

  const fetchStudentsSnapshot = React.useCallback(async () => {
    const token = await getIdToken();
    if (!token) return null;
    const headers = { Authorization: `Bearer ${token}` };

    const [usersRes, classesRes, reqRes] = await Promise.all([
      fetch("/api/admin/users?role=student", { headers, cache: "no-store" }),
      fetch("/api/classes", { headers, cache: "no-store" }),
      fetch("/api/admin/class-change-requests", { headers, cache: "no-store" }),
    ]);

    if (!usersRes.ok) {
      const b = (await usersRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(b.error || "Failed to load students.");
    }

    const usersJson = (await usersRes.json()) as { users?: UserProfile[] };
    const clsJson = classesRes.ok
      ? ((await classesRes.json()) as { classes?: SchoolClass[] })
      : null;
    const reqJson = reqRes.ok
      ? ((await reqRes.json()) as { requests?: ClassChangeRequest[] })
      : null;

    return {
      students: usersJson.users ?? [],
      classes: clsJson?.classes ?? null,
      requests: reqJson?.requests ?? null,
    };
  }, [getIdToken]);

  const loadData = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const snap = await fetchStudentsSnapshot();
      if (!snap) return;
      setStudents(snap.students);
      if (snap.classes) setClasses(snap.classes);
      if (snap.requests) setRequests(snap.requests);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load student data.");
    } finally {
      setLoading(false);
    }
  }, [fetchStudentsSnapshot]);

  React.useEffect(() => {
    let active = true;
    fetchStudentsSnapshot()
      .then((snap) => {
        if (!active || !snap) return;
        setStudents(snap.students);
        if (snap.classes) setClasses(snap.classes);
        if (snap.requests) setRequests(snap.requests);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load student data.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchStudentsSnapshot]);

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

  const openInspector = (student: UserProfile) => {
    setSelectedStudent(student);
    setSaveError(null);
    setEditName(student.name || "");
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

      setStudents((prev) =>
        prev.map((s) => (s.uid === selectedStudent.uid ? body.user! : s))
      );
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
      subtitle="Inspect full student profiles, verify phone contacts, update class enrollments, and review transfer requests."
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Students" },
      ]}
      actions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab("directory")}
            className={`min-h-[38px] rounded-xl px-3.5 text-xs font-semibold transition-colors cursor-pointer ${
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
            className={`min-h-[38px] rounded-xl px-3.5 text-xs font-semibold transition-colors cursor-pointer ${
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
                return (
                  <Card
                    key={s.uid}
                    className="border-slate-200 dark:border-white/[0.10] dark:bg-[#0A0A0E]"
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
                            {s.photoUrl || (Array.isArray(s.faceDescriptor) && s.faceDescriptor.length === 128) ? (
                              <Badge variant="success">Face ID Ready</Badge>
                            ) : (
                              <Badge variant="warning">Face ID Pending</Badge>
                            )}
                          </div>

                          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                            {s.email}
                            {s.dob ? ` · DOB ${formatCalendarDate(s.dob)}` : ""}
                            {s.createdAt
                              ? ` · Joined ${formatDateTime(s.createdAt)}`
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

                      <div className="flex items-center gap-2 shrink-0">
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
                  className={`min-h-[34px] rounded-xl px-3 text-xs font-medium cursor-pointer ${
                    requestFilter === item.id
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-600 dark:bg-[#12121A] dark:text-slate-300"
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
                          Submitted {formatDateTime(req.createdAt)}
                          {req.reviewedAt
                            ? ` · Reviewed by ${req.reviewedByName || "Admin"} on ${formatDateTime(req.reviewedAt)}`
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 overflow-y-auto"
          onClick={() => !savingStudent && setSelectedStudent(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-white/[0.12] dark:bg-[#0A0A0E] space-y-5 my-8"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                {selectedStudent.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={selectedStudent.photoUrl}
                    alt={selectedStudent.name}
                    className="h-14 w-14 rounded-xl object-cover border border-slate-200 dark:border-white/15"
                  />
                ) : (
                  <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                    <UserCircle2 className="h-7 w-7" />
                  </div>
                )}
                <div>
                  <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
                    {selectedStudent.name}
                  </h2>
                  <p className="font-mono text-xs text-slate-500 dark:text-slate-400">
                    {selectedStudent.studentCode || selectedStudent.uid} ·{" "}
                    {selectedStudent.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedStudent(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveStudent} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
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
                <div className="space-y-1.5">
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
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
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
                <div className="space-y-1.5">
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
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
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
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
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
                    {selectedStudent.photoUrl || (Array.isArray(selectedStudent.faceDescriptor) && selectedStudent.faceDescriptor.length === 128)
                      ? "Enrolled (5-angle descriptor)"
                      : "Not enrolled yet"}
                  </strong>
                </span>
                {Boolean(selectedStudent.lastLoginAt) ? (
                  <span className="tabular-nums">
                    Last Sign-In: {formatDateTime(selectedStudent.lastLoginAt as string | number)}
                  </span>
                ) : null}
              </div>

              {saveError && (
                <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                  {saveError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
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
