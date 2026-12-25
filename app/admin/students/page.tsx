"use client";

import { formatResilientFetchError, resilientFetch } from "@/lib/utils/resilient-fetch";

import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { CountryCode } from "libphonenumber-js";
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  ExternalLink,
  KeyRound,
  Loader2,
  Merge,
  MoreVertical,
  ShieldCheck,
  Trash2,
  UserCircle2,
  UserSearch,
  X,
  XCircle,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { CheckStuckEmailModal } from "@/components/admin/check-stuck-email-modal";
import {
  DeleteAccountModal,
  type DeleteAccountTarget,
} from "@/components/admin/delete-account-modal";
import {
  DirectPasswordResetModal,
  type DirectPasswordResetTarget,
} from "@/components/admin/direct-password-reset-modal";
import { MergeStudentsModal } from "@/components/admin/merge-students-modal";
import { useAuth } from "@/components/providers/auth-provider";
import { PhoneInputField } from "@/components/shared/phone-input-field";
import { StudentDirectoryGrid } from "@/components/shared/student-directory-grid";
import { AnimatedSelect } from "@/components/ui/animated-select";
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
  assignJoinNumbers,
  sortClassesCanonically,
  type DirectoryClassOption,
  type StudentDirectoryItem,
} from "@/lib/student-directory";
import { getSchoolClassGroupLabel } from "@/lib/utils/class-order";
import {
  dedupeByUid,
  findDuplicateStudentGroups,
  type DuplicateStudentGroup,
} from "@/lib/utils/duplicate-students";
import {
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
  const [tab, setTab] = React.useState<"directory"| "requests">(initialTab);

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

  const [phoneFilter, setPhoneFilter] = React.useState<
  "all"| "verified"| "unverified">("all");
  const [openMenuUid, setOpenMenuUid] = React.useState<string | null>(null);

  // Edit / Inspect modal state
  const [selectedStudent, setSelectedStudent] = React.useState<UserProfile | null>(
    null
  );
  const [failedModalAvatarSrc, setFailedModalAvatarSrc] = React.useState<
    string | null
  >(null);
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

  // Permanent account deletion state (Admin only)
  const [deleteTarget, setDeleteTarget] = React.useState<DeleteAccountTarget | null>(null);
  const [deletingAccount, setDeletingAccount] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  // Stuck email diagnostics & direct password reset state (Admin only)
  const [stuckEmailOpen, setStuckEmailOpen] = React.useState(false);
  const [directResetTarget, setDirectResetTarget] =
    React.useState<DirectPasswordResetTarget | null>(null);

  // Duplicate detection & merge state (Admin only)
  const [duplicatesExpanded, setDuplicatesExpanded] = React.useState(false);
  const [activeMergeGroup, setActiveMergeGroup] = React.useState<
    DuplicateStudentGroup<StudentDirectoryItem> | null
  >(null);
  const [mergingDuplicate, setMergingDuplicate] = React.useState(false);
  const [mergeError, setMergeError] = React.useState<string | null>(null);

  // Request review state
  const [requestFilter, setRequestFilter] = React.useState<
  "pending"| "all">("pending");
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
            resilientFetch("/api/admin/users?role=student", { headers, cache: "no-store"}),
            fetchStaffClassesCached<SchoolClass>(uidScope, token, {
              force,
              ttlMs: 20_000,
            }).catch(() => null),
            resilientFetch("/api/admin/class-change-requests", { headers, cache: "no-store"}),
            resilientFetch("/api/teacher/grand-records", { headers, cache: "no-store"}),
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
      if (!getSwrEntry(uidScope, ADMIN_STUDENTS_KEY)) {
        setError(formatResilientFetchError(err, "Failed to load student data."));
      }
    } finally {
      setLoading(false);
    }
  }, [uidScope, fetchStudentsSnapshot]);

  React.useEffect(() => {
    if (!uidScope) return;
    let active = true;
    const cached = getSwrEntry<AdminStudentsSnapshot>(uidScope, ADMIN_STUDENTS_KEY);
    if (cached) {
      queueMicrotask(() => {
        if (!active) return;
        setStudents(cached.students);
        if (cached.classes) setClasses(cached.classes);
        if (cached.requests) setRequests(cached.requests);
        if (cached.attempts) setAttempts(cached.attempts);
        setLoading(false);
      });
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

  React.useEffect(() => {
    if (!openMenuUid) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest("[data-admin-student-menu]")) {
        setOpenMenuUid(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenuUid(null);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openMenuUid]);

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
        nextStatus === "approved" ? `Reactivated student account for ${student.name}.`
          : `Suspended student account for ${student.name}.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to update status.";
      setSaveError(msg);
      if (!selectedStudent) setError(msg);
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
      const msg = err instanceof Error ? err.message : "Failed to trigger password reset.";
      setSaveError(msg);
      if (!selectedStudent) setError(msg);
    } finally {
      setSendingResetUid(null);
    }
  };

  const handleConfirmDeleteStudent = async () => {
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
        throw new Error(data.error || "Failed to delete student account.");
      }

      const deletedUid = deleteTarget.uid;
      const deletedName = deleteTarget.name;
      const nextStudents = students.filter((s) => s.uid !== deletedUid);
      const nextRequests = requests.filter((r) => r.studentUid !== deletedUid);
      const nextAttempts = attempts.filter((a) => a.studentId !== deletedUid);
      setStudents(nextStudents);
      setRequests(nextRequests);
      setAttempts(nextAttempts);
      if (selectedStudent?.uid === deletedUid) {
        setSelectedStudent(null);
      }
      if (uidScope) {
        setSwrEntry(uidScope, ADMIN_STUDENTS_KEY, {
          students: nextStudents,
          classes,
          requests: nextRequests,
          attempts: nextAttempts,
        });
      }
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("admin-overview");
      invalidateSwrPrefix("staff-classes");
      setDeleteTarget(null);
      setToast(
        `Permanently deleted ${deletedName}.${
          data.firebaseAuthNotice ? ` ${data.firebaseAuthNotice}` : ""
        }`.trim()
      );
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : "Failed to delete student account."
      );
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleConfirmMergeStudents = async (
    primaryUserId: string,
    duplicateUserId: string
  ) => {
    if (mergingDuplicate) return;
    setMergingDuplicate(true);
    setMergeError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Session expired.");
      const res = await fetch("/api/admin/users/merge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ primaryUserId, duplicateUserId }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        migratedAttempts?: number;
        migratedViolations?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Failed to merge student accounts.");
      }

      const primaryStudent = students.find((s) => s.uid === primaryUserId);
      const nextStudents = dedupeByUid(
        students.filter((s) => s.uid !== duplicateUserId)
      );
      const nextRequests = requests.map((r) =>
        r.studentUid === duplicateUserId ? { ...r, studentUid: primaryUserId } : r
      );
      const nextAttempts = attempts.map((a) =>
        a.studentId === duplicateUserId ? { ...a, studentId: primaryUserId } : a
      );

      setStudents(nextStudents);
      setRequests(nextRequests);
      setAttempts(nextAttempts);
      if (selectedStudent?.uid === duplicateUserId) {
        setSelectedStudent(null);
      }
      if (uidScope) {
        setSwrEntry(uidScope, ADMIN_STUDENTS_KEY, {
          students: nextStudents,
          classes,
          requests: nextRequests,
          attempts: nextAttempts,
        });
      }
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("admin-overview");
      invalidateSwrPrefix("staff-classes");
      setActiveMergeGroup(null);

      const migratedAttempts = data.migratedAttempts ?? 0;
      const attemptLabel = migratedAttempts === 1 ? "attempt" : "attempts";
      const targetLabel = primaryStudent
        ? `${primaryStudent.name} (${primaryStudent.email})`
        : "the primary student account";
      setToast(`Merged ${migratedAttempts} exam ${attemptLabel} into ${targetLabel}.`);
      void loadData();
    } catch (err) {
      setMergeError(
        err instanceof Error ? err.message : "Failed to merge duplicate accounts."
      );
    } finally {
      setMergingDuplicate(false);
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
        err instanceof Error ? err.message : "Failed to save student changes.");
    } finally {
      setSavingStudent(false);
    }
  };

  const handleReviewRequest = async (
    request: ClassChangeRequest,
    decision: "approve"| "reject") => {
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
        status?: "approved"| "rejected";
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
        err instanceof Error ? err.message : "Failed to process request.");
    } finally {
      setBusyReqId(null);
    }
  };

  const studentProfileById = React.useMemo(() => {
    const map = new Map<string, UserProfile>();
    students.forEach((s) => map.set(s.uid, s));
    return map;
  }, [students]);

  // Assign permanent overall school join numbers BEFORE phone filtering so #1, #2, ... never shift
  const directoryStudentsAll = React.useMemo<StudentDirectoryItem[]>(() => {
    const mapped = dedupeByUid(students).map((s) => {
      const matchedClass =
        (s.classId ? classMap.get(s.classId) : undefined) ??
        classes.find((c) => c.studentIds.includes(s.uid));
      return {
        id: s.uid,
        studentCode: s.studentCode?.trim() || null,
        name: s.name || s.email || "Student",
        email: s.email,
        classId: matchedClass?.id ?? s.classId ?? "",
        className: matchedClass?.name ?? s.className ?? "Unassigned",
        photoUrl: s.photoUrl ?? null,
        createdAt: String(s.createdAt ?? s.updatedAt ?? ""),
        approvalStatus: s.approvalStatus,
        phoneVerified: Boolean(s.phoneVerified),
        searchExtra: `${s.phone ?? ""} ${s.fatherName ?? ""} ${s.fatherPhone ?? ""}`,
      };
    });
    return assignJoinNumbers(mapped);
  }, [students, classes, classMap]);

  const duplicateGroups = React.useMemo(
    () => findDuplicateStudentGroups(directoryStudentsAll),
    [directoryStudentsAll]
  );

  const duplicateGroupByStudentId = React.useMemo(() => {
    const map = new Map<string, DuplicateStudentGroup<StudentDirectoryItem>>();
    for (const group of duplicateGroups) {
      for (const member of group.members) {
        map.set(member.id, group);
      }
    }
    return map;
  }, [duplicateGroups]);

  const duplicateAffectedCount = React.useMemo(
    () => duplicateGroups.reduce((sum, g) => sum + g.members.length, 0),
    [duplicateGroups]
  );

  const directoryStudents = React.useMemo(() => {
    if (phoneFilter === "verified") {
      return directoryStudentsAll.filter((s) => s.phoneVerified);
    }
    if (phoneFilter === "unverified") {
      return directoryStudentsAll.filter((s) => !s.phoneVerified);
    }
    return directoryStudentsAll;
  }, [directoryStudentsAll, phoneFilter]);

  const directoryClasses = React.useMemo<DirectoryClassOption[]>(() => {
    const countMap = new Map<string, number>();
    for (const s of directoryStudents) {
      if (s.classId) countMap.set(s.classId, (countMap.get(s.classId) ?? 0) + 1);
    }
    return sortClassesCanonically(
      classes.map((cls) => ({
        id: cls.id,
        name: cls.name,
        section: cls.section ?? undefined,
        studentCount: countMap.get(cls.id) ?? 0,
      }))
    );
  }, [classes, directoryStudents]);

  const filteredRequests = React.useMemo(() => {
    if (requestFilter === "pending") {
      return requests.filter((r) => r.status === "pending");
    }
    return requests;
  }, [requests, requestFilter]);

  return (
    <AdminShell
      title="Student Governance & Transfers" subtitle="Inspect full student profiles, update roll IDs and classes, inspect exam grading status, trigger password resets, and review transfers." breadcrumbs={[
        { label: "Overview", href: "/admin"},
        { label: "Students"},
      ]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button" onClick={() => setTab("directory")}
            className={`min-h-[38px] rounded-xl px-3.5 text-xs font-semibold transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
              tab === "directory" ? "bg-primary text-white" : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-white/[0.12] dark:bg-background dark:text-slate-200"}`}
          >
            Directory ({students.length})
          </button>
          <button
            type="button" onClick={() => setTab("requests")}
            className={`min-h-[38px] rounded-xl px-3.5 text-xs font-semibold transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
              tab === "requests" ? "bg-primary text-white" : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-white/[0.12] dark:bg-background dark:text-slate-200"}`}
          >
            Transfer Requests ({pendingRequestCount})
          </button>
          <button
            type="button"
            onClick={() => setStuckEmailOpen(true)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 text-xs font-semibold text-blue-700 transition-[transform,colors] duration-150 hover:bg-blue-100 active:scale-[0.97] dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-sky-300 dark:hover:bg-blue-500/25 cursor-pointer"
          >
            <UserSearch className="h-3.5 w-3.5" />
            Check Stuck Email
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
        <div className="space-y-4">
          {duplicateGroups.length > 0 && (
            <div
              role="region"
              aria-label="Possible duplicate student accounts"
              className="rounded-2xl border border-amber-300 bg-amber-50/90 dark:border-amber-500/40 dark:bg-amber-950/30"
            >
              <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <button
                  type="button"
                  onClick={() => setDuplicatesExpanded((prev) => !prev)}
                  aria-expanded={duplicatesExpanded}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
                  <span className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                    {duplicateAffectedCount} possible duplicate student accounts detected
                    <span className="ml-1.5 font-normal text-amber-800 dark:text-amber-300">
                      ({duplicateGroups.length}{" "}
                      {duplicateGroups.length === 1 ? "pair" : "groups"})
                    </span>
                  </span>
                  {duplicatesExpanded ? (
                    <ChevronUp className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
                  )}
                </button>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setMergeError(null);
                      setActiveMergeGroup(duplicateGroups[0]);
                    }}
                    className="gap-1.5 bg-amber-600 text-white hover:bg-amber-700"
                  >
                    <Merge className="h-3.5 w-3.5" />
                    Review &amp; Merge
                  </Button>
                </div>
              </div>

              {duplicatesExpanded && (
                <div className="divide-y divide-amber-200/80 border-t border-amber-200/80 px-4 py-2 dark:divide-amber-500/20 dark:border-amber-500/20">
                  {duplicateGroups.map((group) => (
                    <div
                      key={group.groupKey}
                      className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-0.5 text-xs">
                        <p className="font-semibold text-amber-950 dark:text-amber-100 break-words">
                          {group.members
                            .map((m) => `#${m.joinNumber} ${m.name} (${m.email})`)
                            .join("  ↔  ")}
                        </p>
                        <p className="text-amber-800 dark:text-amber-300">
                          {group.reasons.join(" · ")}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setMergeError(null);
                          setActiveMergeGroup(group);
                        }}
                        className="shrink-0 gap-1.5 border-amber-300 bg-white text-amber-900 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-950/60 dark:text-amber-100 dark:hover:bg-amber-900/50"
                      >
                        <Merge className="h-3.5 w-3.5" />
                        Review &amp; Merge
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <StudentDirectoryGrid
            students={directoryStudents}
          classes={directoryClasses}
          loading={loading}
          error={null}
          onRetry={() => void loadData()}
          getGrandRecordHref={(student) =>
            `/admin/records/students/${encodeURIComponent(student.id)}`
          }
          searchPlaceholder="Search name, ID code, email, phone, or father..."
          externalFilterActive={phoneFilter !== "all"}
          onResetExternalFilters={() => setPhoneFilter("all")}
          extraFilterSlot={
            <AnimatedSelect
              value={phoneFilter}
              onChange={(val) => setPhoneFilter(val as typeof phoneFilter)}
              ariaLabel="Filter students by phone verification status"
              className="w-full sm:w-[170px] shrink-0"
              fullWidth
              align="right"
              options={[
                { value: "all", label: "All Phone States" },
                { value: "verified", label: "Phone Verified" },
                { value: "unverified", label: "Phone Unverified" },
              ]}
            />
          }
          renderCardMenu={(dirStudent) => {
            const fullProfile = studentProfileById.get(dirStudent.id);
            if (!fullProfile) return null;
            const isOpen = openMenuUid === dirStudent.id;
            const isSuspended = fullProfile.approvalStatus === "suspended";
            const isBusyStatus = busyActionUid === fullProfile.uid;
            const isBusyReset = sendingResetUid === fullProfile.uid;

            return (
              <div className="relative" data-admin-student-menu>
                <button
                  type="button"
                  aria-label={`Manage ${fullProfile.name}`}
                  aria-expanded={isOpen}
                  aria-haspopup="menu"
                  onClick={() =>
                    setOpenMenuUid((prev) =>
                      prev === dirStudent.id ? null : dirStudent.id
                    )
                  }
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:text-slate-400 dark:hover:bg-white/[0.10] dark:hover:text-white cursor-pointer"
                >
                  <MoreVertical className="h-4 w-4" />
                </button>

                {isOpen && (
                  <div
                    role="menu"
                    aria-label={`Actions for ${fullProfile.name}`}
                    className="popover-enter absolute right-0 top-9 z-30 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-[var(--shadow-floating)] dark:border-white/[0.12] dark:bg-[#14141B]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuUid(null);
                        openInspector(fullProfile);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.08] cursor-pointer"
                    >
                      <Edit3 className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                      Inspect &amp; Edit
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      disabled={isBusyStatus}
                      onClick={() => {
                        setOpenMenuUid(null);
                        void handleToggleStudentStatus(fullProfile);
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium cursor-pointer disabled:opacity-50 ${
                        isSuspended
                          ? "text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
                          : "text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      }`}
                    >
                      {isBusyStatus ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : isSuspended ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <Ban className="h-3.5 w-3.5" />
                      )}
                      {isSuspended ? "Reactivate Account" : "Suspend Account"}
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      disabled={isBusyReset}
                      onClick={() => {
                        setOpenMenuUid(null);
                        void handleTriggerPasswordReset(fullProfile);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.08] cursor-pointer disabled:opacity-50"
                    >
                      {isBusyReset ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <KeyRound className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                      )}
                      Trigger Password Reset
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuUid(null);
                        setDirectResetTarget({
                          uid: fullProfile.uid,
                          name: fullProfile.name,
                          email: fullProfile.email,
                          role: "student",
                        });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:text-sky-400 dark:hover:bg-blue-950/40 cursor-pointer"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      Set New Password
                    </button>

                    {duplicateGroupByStudentId.has(fullProfile.uid) && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const grp = duplicateGroupByStudentId.get(fullProfile.uid);
                          setOpenMenuUid(null);
                          if (grp) {
                            setMergeError(null);
                            setActiveMergeGroup(grp);
                          }
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40 cursor-pointer"
                      >
                        <Merge className="h-3.5 w-3.5" />
                        Merge Duplicate
                      </button>
                    )}

                    <div className="my-1 border-t border-slate-100 dark:border-white/[0.08]" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenMenuUid(null);
                        setDeleteError(null);
                        setDeleteTarget({
                          uid: fullProfile.uid,
                          name: fullProfile.name,
                          email: fullProfile.email,
                          role: "student",
                        });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete Account
                    </button>
                  </div>
                )}
              </div>
            );
          }}
          emptyTitle="No students match these filters"
          emptyDescription="Students appear here automatically upon completing portal registration."
        />
        </div>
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
                  type="button" onClick={() =>
                    setRequestFilter(item.id as "pending"| "all")
                  }
                  className={`min-h-[34px] rounded-xl px-3 text-xs font-medium transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
                    requestFilter === item.id
                      ? "bg-primary text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-muted dark:text-slate-300 dark:hover:bg-[#1A1A26]"}`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {filteredRequests.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center space-y-2">
                <ArrowRightLeft className="mx-auto h-8 w-8 text-slate-400"/>
                <p className="text-sm font-semibold text-slate-800 dark:text-white">
                  {requestFilter === "pending" ? "No pending class transfer requests" : "No class transfer history yet"}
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
                    className="border-slate-200 dark:border-white/[0.10] dark:bg-background">
                    <CardContent className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-bold text-slate-900 dark:text-white">
                            {req.studentName}
                          </h3>
                          <Badge
                            variant={
                              req.status === "approved" ? "success" : req.status === "rejected" ? "destructive" : "warning"}
                          >
                            {req.status === "pending" ? "Pending Review" : req.status === "approved" ? "Approved" : "Rejected"}
                          </Badge>
                        </div>
                        <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
                          {req.fromClassName || "Unassigned"} →{" "}
                          <span className="font-bold text-primary">
                            {req.toClassName || req.toClassId}
                          </span>
                        </p>
                        {req.reason && (
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            Reason: &ldquo;{req.reason}&rdquo;
                          </p>
                        )}
                        <p className="text-xs text-slate-400 tabular-nums">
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
                            placeholder="Optional review notes..." className="h-9 sm:w-52 text-xs"/>
                          <div className="flex items-center gap-2">
                            <Button
                              type="button" size="sm" disabled={isBusy}
                              onClick={() =>
                                void handleReviewRequest(req, "approve")
                              }
                              className="min-h-[38px] bg-emerald-600 text-white hover:bg-emerald-700">
                              {isBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin"/>
                              ) : (
                                <CheckCircle2 className="h-3.5 w-3.5"/>
                              )}
                              Approve
                            </Button>
                            <Button
                              type="button" size="sm" variant="destructive" disabled={isBusy}
                              onClick={() =>
                                void handleReviewRequest(req, "reject")
                              }
                              className="min-h-[38px]">
                              <XCircle className="h-3.5 w-3.5"/>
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
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4" onClick={() => !savingStudent && setSelectedStudent(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="modal-enter flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-background">
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-white/[0.08] sm:px-6">
              <div className="flex min-w-0 items-center gap-3">
                {selectedStudent.photoUrl &&
                failedModalAvatarSrc !== selectedStudent.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={selectedStudent.photoUrl}
                    alt={selectedStudent.name}
                    onError={() =>
                      setFailedModalAvatarSrc(selectedStudent.photoUrl ?? null)
                    }
                    className="h-14 w-14 shrink-0 rounded-xl object-cover border border-slate-200 dark:border-white/15"/>
                ) : (
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <UserCircle2 className="h-7 w-7"/>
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
                type="button" aria-label="Close modal" onClick={() => setSelectedStudent(null)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-100 hover:text-slate-700 active:scale-90 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer">
                <X className="h-5 w-5"/>
              </button>
            </div>

            <form onSubmit={handleSaveStudent} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain px-5 py-4 sm:px-6">
                {/* Account Security & Grand Report Shortcuts */}
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-card">
                  <Button
                    type="button" variant="outline" size="sm" disabled={sendingResetUid === selectedStudent.uid}
                    onClick={() => void handleTriggerPasswordReset(selectedStudent)}
                  >
                    {sendingResetUid === selectedStudent.uid ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin"/>
                    ) : (
                      <KeyRound className="h-3.5 w-3.5"/>
                    )}
                    Trigger Password Reset
                  </Button>
                  <Button
                    type="button" variant="outline" size="sm" disabled={busyActionUid === selectedStudent.uid}
                    onClick={() => void handleToggleStudentStatus(selectedStudent)}
                    className={
                      selectedStudent.approvalStatus === "suspended" ? "text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400" : "text-rose-600 hover:bg-rose-50 dark:text-rose-400"}
                  >
                    {selectedStudent.approvalStatus === "suspended" ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5"/>
                        Reactivate Account
                      </>
                    ) : (
                      <>
                        <Ban className="h-3.5 w-3.5"/>
                        Suspend Account
                      </>
                    )}
                  </Button>
                  <Button asChild variant="outline" size="sm">
                    <Link
                      href={`/admin/records/students/${encodeURIComponent(selectedStudent.uid)}`}
                    >
                      <ExternalLink className="h-3.5 w-3.5"/>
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
                      id="edit-st-name" required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="edit-st-code" className="text-xs font-semibold">
                      Roll ID / Student Code
                    </Label>
                    <Input
                      id="edit-st-code" value={editStudentCode}
                      onChange={(e) => setEditStudentCode(e.target.value)}
                      placeholder="HES-1001" className="font-mono"/>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="edit-st-dob" className="text-xs font-semibold">
                      Date of Birth
                    </Label>
                    <Input
                      id="edit-st-dob" type="date" value={editDob}
                      onChange={(e) => setEditDob(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="edit-st-father" className="text-xs font-semibold">
                      Father / Guardian Name
                    </Label>
                    <Input
                      id="edit-st-father" value={editFatherName}
                      onChange={(e) => setEditFatherName(e.target.value)}
                      placeholder="Full guardian name"/>
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <Label htmlFor="edit-st-class" className="text-xs font-semibold">
                      Assigned Class
                    </Label>
                    <AnimatedSelect
                      id="edit-st-class"
                      value={editClassId}
                      onChange={setEditClassId}
                      ariaLabel="Assigned Class"
                      fullWidth
                      align="right"
                      options={[
                        { value: "", label: "Unassigned" },
                        ...sortClassesCanonically(classes).map((cls) => ({
                          value: cls.id,
                          label: cls.section
                            ? `${cls.name} (${cls.section})`
                            : cls.name,
                          group: getSchoolClassGroupLabel(cls.name),
                        })),
                      ]}
                    />
                  </div>
                </div>

                <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 dark:border-white/[0.10]">
                  <PhoneInputField
                    id="edit-st-phone" label="Student Phone Number" value={editPhone}
                    country={editPhoneCountry}
                    onValueChange={setEditPhone}
                    onCountryChange={setEditPhoneCountry}
                    required={false}
                    verified={editPhoneVerified}
                    showVerificationBadge={Boolean(editPhone)}
                  />
                  <label className="flex min-h-[36px] items-center gap-2 pt-1 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox" checked={editPhoneVerified}
                      onChange={(e) => setEditPhoneVerified(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-primary"/>
                    <span>Mark student phone number as verified</span>
                  </label>
                </div>

                <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 dark:border-white/[0.10]">
                  <PhoneInputField
                    id="edit-st-fphone" label="Father / Guardian Phone Number" value={editFatherPhone}
                    country={editFatherPhoneCountry}
                    onValueChange={setEditFatherPhone}
                    onCountryChange={setEditFatherPhoneCountry}
                    required={false}
                    verified={editFatherPhoneVerified}
                    showVerificationBadge={Boolean(editFatherPhone)}
                  />
                  <label className="flex min-h-[36px] items-center gap-2 pt-1 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox" checked={editFatherPhoneVerified}
                      onChange={(e) =>
                        setEditFatherPhoneVerified(e.target.checked)
                      }
                      className="h-4 w-4 rounded border-slate-300 text-primary"/>
                    <span>Mark father / guardian phone number as verified</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs text-slate-500 dark:bg-muted dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="h-4 w-4 text-primary"/>
                    Face Registration:{" "}
                    <strong className="text-slate-900 dark:text-white">
                      {selectedStudent.photoUrl ||
                      (Array.isArray(selectedStudent.faceDescriptor) &&
                        selectedStudent.faceDescriptor.length === 128)
                        ? "Enrolled (5-angle descriptor)" : "Not enrolled yet"}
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
                          typeof att.finalPercentage === "number" ? att.finalPercentage
                            : att.score;
                        const isTerm = isAttemptTerminated(att.status);
                        return (
                          <div
                            key={att.id}
                            className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                            <div className="min-w-0 space-y-0.5">
                              <p className="truncate font-semibold text-slate-900 dark:text-white">
                                {att.examTitle || att.examId}
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                                {formatPktDateTime(att.submittedAt || att.startedAt)}
                                {" · "}
                                {att.gradingStatus === "finalized" ? "Finalized Grade" : "Awaiting Final Grading"}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              <Badge
                                variant={
                                  isTerm
                                    ? "destructive" : att.status === "in_progress" ? "warning" : "success"}
                              >
                                {att.status === "auto_submitted" ? "Auto-Submitted" : att.status === "submitted" ? "Submitted" : isTerm
                                      ? "Terminated" : "In Progress"}
                              </Badge>
                              <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                                {typeof pct === "number" ? `${Math.round(pct)}%` : " — "}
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
                  type="button" variant="outline" disabled={savingStudent}
                  onClick={() => setSelectedStudent(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit" disabled={savingStudent}
                  className="bg-primary text-white hover:bg-primary-hover">
                  {savingStudent ? (
                    <Loader2 className="h-4 w-4 animate-spin"/>
                  ) : null}
                  Save Student Profile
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
        onConfirm={() => void handleConfirmDeleteStudent()}
      />

      <MergeStudentsModal
        open={Boolean(activeMergeGroup)}
        members={activeMergeGroup?.members ?? []}
        recommendedPrimaryId={activeMergeGroup?.recommendedPrimaryId ?? ""}
        reasons={activeMergeGroup?.reasons ?? []}
        merging={mergingDuplicate}
        error={mergeError}
        onCancel={() => {
          if (!mergingDuplicate) {
            setActiveMergeGroup(null);
            setMergeError(null);
          }
        }}
        onConfirm={(primaryId, duplicateId) =>
          void handleConfirmMergeStudents(primaryId, duplicateId)
        }
      />

      <CheckStuckEmailModal
        open={stuckEmailOpen}
        getIdToken={getIdToken}
        onClose={() => setStuckEmailOpen(false)}
        onSetNewPassword={(target) => setDirectResetTarget(target)}
        onDeleted={(msg) => {
          setToast(msg);
          invalidateSwrPrefix("grand-records");
          invalidateSwrPrefix("admin-overview");
          invalidateSwrPrefix("staff-classes");
          void loadData();
        }}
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

export default function AdminStudentsPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-50 dark:bg-black" />}>
      <AdminStudentsContent />
    </Suspense>
  );
}
