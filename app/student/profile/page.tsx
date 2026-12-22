"use client";

import * as React from "react";
import type { CountryCode } from "libphonenumber-js";
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  GraduationCap,
  KeyRound,
  Loader2,
  Mail,
  Save,
  ScanFace,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import {
  FaceCaptureCard,
  type FaceCaptureResult,
} from "@/components/auth/face-capture-card";
import { useAuth } from "@/components/providers/auth-provider";
import { PasswordInput } from "@/components/shared/password-input";
import { PhoneInputField } from "@/components/shared/phone-input-field";
import { StudentShell } from "@/components/student/student-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  fetchPublicClassesCached,
  fetchSwrDeduped,
  getSwrEntry,
  invalidateSwrPrefix,
} from "@/lib/client-swr-cache";
import { saveLocalEnrolledFace } from "@/lib/fast-face-engine";
import { updateUserFaceProfile } from "@/lib/firebase-db";
import {
  hasStudentFaceProfile,
  saveStudentFaceProfile,
} from "@/lib/proctoring/face-registration-store";
import { useStudentPortalData } from "@/lib/student-portal-data";
import { formatDateTime } from "@/lib/utils";
import {
  inferPhoneCountryAndLocal,
  isValidEmailFormat,
  normalizePhoneToE164,
  validateDateOfBirth,
} from "@/lib/validation";
import type { UserProfile } from "@/types/exam";
import type { ClassChangeRequest, SchoolClass } from "@/types/teacher-portal";

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

async function compressAvatarFile(file: File): Promise<string> {
  if (!/^image\/(jpeg|jpg|png|webp)$/i.test(file.type)) {
    throw new Error("Please select a JPEG, PNG, or WebP image file.");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("Image file must be smaller than 10 MB.");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read selected image."));
      el.src = objectUrl;
    });

    const renderAt = (maxDim: number, quality: number): string => {
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Canvas image processing is unavailable in this browser.");
      }
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL("image/jpeg", quality);
    };

    let dataUrl = renderAt(320, 0.82);
    if (dataUrl.length > 150_000) {
      dataUrl = renderAt(240, 0.68);
    }
    if (dataUrl.length > 170_000) {
      dataUrl = renderAt(192, 0.58);
    }
    if (dataUrl.length > 175_000) {
      throw new Error("Compressed photo is still too large. Choose a simpler image.");
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export default function StudentProfilePage() {
  const { profile, isConfigured } = useAuth();
  const dataset = useStudentPortalData(
    profile?.uid,
    isConfigured,
    profile?.classId
  );

  const editorKey = `${profile?.uid ?? "guest"}:${profile?.updatedAt ?? "init"}:${profile?.email ?? ""}:${profile?.phone ?? ""}:${profile?.fatherPhone ?? ""}:${profile?.photoUrl ?? ""}`;

  return (
    <StudentShell
      title="My Profile"
      subtitle="Personal account information, verification status, profile photo, biometrics, and class requests"
      breadcrumbs={[
        { label: "Dashboard", href: "/student" },
        { label: "My Profile" },
      ]}
      notifications={dataset.notifications}
    >
      <StudentProfileEditor key={editorKey} profile={profile} />
    </StudentShell>
  );
}

function StudentProfileEditor({ profile }: { profile: UserProfile | null }) {
  const { getIdToken, updateMyProfile, refreshProfile } = useAuth();

  const initialStudentPhone = React.useMemo(
    () => inferPhoneCountryAndLocal(profile?.phone, "PK"),
    [profile?.phone]
  );
  const initialFatherPhone = React.useMemo(
    () =>
      inferPhoneCountryAndLocal(
        profile?.fatherPhone,
        initialStudentPhone.country
      ),
    [profile?.fatherPhone, initialStudentPhone.country]
  );

  const [name, setName] = React.useState(profile?.name || "");
  const [email, setEmail] = React.useState(profile?.email || "");
  const [phone, setPhone] = React.useState(initialStudentPhone.value);
  const [phoneCountry, setPhoneCountry] = React.useState<CountryCode>(
    initialStudentPhone.country
  );
  const [fatherName, setFatherName] = React.useState(profile?.fatherName || "");
  const [fatherPhone, setFatherPhone] = React.useState(initialFatherPhone.value);
  const [fatherPhoneCountry, setFatherPhoneCountry] =
    React.useState<CountryCode>(initialFatherPhone.country);
  const [dob, setDob] = React.useState(
    profile?.dob ? profile.dob.slice(0, 10) : ""
  );

  const [savingProfile, setSavingProfile] = React.useState(false);
  const [profileError, setProfileError] = React.useState<string | null>(null);
  const [profileNotice, setProfileNotice] = React.useState<string | null>(null);

  // Inline password confirmation modal when changing email
  const [emailConfirmOpen, setEmailConfirmOpen] = React.useState(false);
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [confirmModalError, setConfirmModalError] = React.useState<string | null>(
    null
  );

  // Custom avatar upload (keeps 5-pose faceDescriptor untouched)
  const avatarInputRef = React.useRef<HTMLInputElement | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = React.useState(false);
  const [avatarNotice, setAvatarNotice] = React.useState<string | null>(null);
  const [avatarError, setAvatarError] = React.useState<string | null>(null);

  // Face ID re-capture
  const [showFaceUpdate, setShowFaceUpdate] = React.useState(false);
  const [pendingFace, setPendingFace] =
    React.useState<FaceCaptureResult | null>(null);
  const [savingFace, setSavingFace] = React.useState(false);
  const [faceMessage, setFaceMessage] = React.useState<string | null>(null);
  const [faceError, setFaceError] = React.useState<string | null>(null);

  // Class change requests
  const uidScope = profile?.uid ?? "";
  const initialClasses = getSwrEntry<{ classes: SchoolClass[] }>(
    "public",
    "classes-payload"
  )?.classes;
  const initialRequests = uidScope
    ? getSwrEntry<ClassChangeRequest[]>(uidScope, "student-class-requests")
    : undefined;

  const [classes, setClasses] = React.useState<SchoolClass[]>(
    () => initialClasses ?? []
  );
  const [requests, setRequests] = React.useState<ClassChangeRequest[]>(
    () => initialRequests ?? []
  );
  const [loadingRequests, setLoadingRequests] = React.useState(
    () => !(initialClasses && initialRequests)
  );
  const [targetClassId, setTargetClassId] = React.useState("");
  const [requestReason, setRequestReason] = React.useState("");
  const [submittingRequest, setSubmittingRequest] = React.useState(false);
  const [requestError, setRequestError] = React.useState<string | null>(null);
  const [requestNotice, setRequestNotice] = React.useState<string | null>(null);

  const fetchClassesAndRequests = React.useCallback(
    async (force = false) => {
      const token = await getIdToken();
      const [nextClasses, nextRequests] = await Promise.all([
        fetchPublicClassesCached({ force, ttlMs: 60_000 }) as Promise<SchoolClass[]>,
        token && uidScope
          ? fetchSwrDeduped<ClassChangeRequest[]>(
              uidScope,
              "student-class-requests",
              async () => {
                const reqRes = await fetch("/api/profile/class-change-requests", {
                  headers: { Authorization: `Bearer ${token}` },
                  cache: "no-store",
                });
                if (!reqRes.ok) return [];
                const json = (await reqRes.json()) as {
                  requests?: ClassChangeRequest[];
                };
                return Array.isArray(json.requests) ? json.requests : [];
              },
              { force, ttlMs: 12_000 }
            )
          : Promise.resolve<ClassChangeRequest[]>([]),
      ]);
      return {
        classes: Array.isArray(nextClasses) ? nextClasses : [],
        requests: Array.isArray(nextRequests) ? nextRequests : [],
      };
    },
    [getIdToken, uidScope]
  );

  React.useEffect(() => {
    let active = true;
    const hasCache = Boolean(initialClasses && initialRequests);
    fetchClassesAndRequests(hasCache)
      .then(({ classes: nextClasses, requests: nextRequests }) => {
        if (!active) return;
        setClasses(nextClasses);
        setRequests(nextRequests);
      })
      .catch(() => {
        // Non-blocking secondary panel load
      })
      .finally(() => {
        if (active) setLoadingRequests(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchClassesAndRequests]);

  React.useEffect(() => {
    if (!emailConfirmOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !savingProfile) {
        setEmailConfirmOpen(false);
        setConfirmPassword("");
        setConfirmModalError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [emailConfirmOpen, savingProfile]);

  const validateAndBuildProfilePatch = () => {
    const trimmedName = name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 100) {
      throw new Error("Full name must be between 2 and 100 characters.");
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!isValidEmailFormat(normalizedEmail)) {
      throw new Error("Please enter a valid email address.");
    }

    if (phone.trim()) {
      const phoneCheck = normalizePhoneToE164(phone, phoneCountry);
      if (!phoneCheck.valid) {
        throw new Error(phoneCheck.error || "Enter a valid phone number.");
      }
    }

    const trimmedFather = fatherName.trim();
    if (trimmedFather && trimmedFather.length < 2) {
      throw new Error("Father / Guardian name must be at least 2 characters.");
    }

    if (fatherPhone.trim()) {
      const fatherCheck = normalizePhoneToE164(fatherPhone, fatherPhoneCountry);
      if (!fatherCheck.valid) {
        throw new Error(
          fatherCheck.error || "Enter a valid Father / Guardian phone number."
        );
      }
    }

    if (dob.trim()) {
      const dobCheck = validateDateOfBirth(dob);
      if (!dobCheck.valid) {
        throw new Error(dobCheck.error || "Invalid date of birth.");
      }
    }

    return {
      name: trimmedName,
      email: normalizedEmail,
      phone: phone.trim() || undefined,
      phoneCountry,
      fatherName: trimmedFather,
      fatherPhone: fatherPhone.trim() || undefined,
      fatherPhoneCountry,
      dob: dob.trim() || undefined,
    };
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError(null);
    setProfileNotice(null);

    let patch;
    try {
      patch = validateAndBuildProfilePatch();
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : "Please review the highlighted fields."
      );
      return;
    }

    const currentEmail = (profile?.email ?? "").trim().toLowerCase();
    if (patch.email && patch.email !== currentEmail) {
      setConfirmPassword("");
      setConfirmModalError(null);
      setEmailConfirmOpen(true);
      return;
    }

    setSavingProfile(true);
    try {
      await updateMyProfile(patch);
      setProfileNotice("Your profile details were updated.");
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : "Failed to save profile changes."
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleConfirmEmailUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setConfirmModalError(null);

    if (!confirmPassword.trim()) {
      setConfirmModalError("Enter your current account password to continue.");
      return;
    }

    let patch;
    try {
      patch = validateAndBuildProfilePatch();
    } catch (err) {
      setConfirmModalError(
        err instanceof Error ? err.message : "Invalid profile input."
      );
      return;
    }

    setSavingProfile(true);
    try {
      await updateMyProfile({
        ...patch,
        currentPassword: confirmPassword,
      });
      setEmailConfirmOpen(false);
      setConfirmPassword("");
      setProfileNotice(
        "Email and profile updated. A verification link was sent to your new email address."
      );
    } catch (err) {
      setConfirmModalError(
        err instanceof Error
          ? err.message
          : "Unable to verify password and update your email."
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setAvatarError(null);
    setAvatarNotice(null);
    setUploadingAvatar(true);
    try {
      const compressed = await compressAvatarFile(file);
      await updateMyProfile({ photoUrl: compressed });
      setAvatarNotice(
        "Profile photo updated. Your 5-Pose Face ID baseline remains intact."
      );
    } catch (err) {
      setAvatarError(
        err instanceof Error ? err.message : "Failed to upload profile photo."
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleRemoveAvatar = async () => {
    setAvatarError(null);
    setAvatarNotice(null);
    setUploadingAvatar(true);
    try {
      await updateMyProfile({ photoUrl: null });
      setAvatarNotice(
        "Custom profile photo removed. Your 5-Pose Face ID baseline remains intact."
      );
    } catch (err) {
      setAvatarError(
        err instanceof Error ? err.message : "Failed to remove profile photo."
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveFaceUpdate = async () => {
    if (!profile || !pendingFace || savingFace) return;
    setSavingFace(true);
    setFaceError(null);
    setFaceMessage(null);
    try {
      const uid = profile.uid.trim();
      saveLocalEnrolledFace(uid, {
        photoDataUrl: pendingFace.photoDataUrl,
        faceDescriptor:
          pendingFace.faceDescriptor.length === 128
            ? pendingFace.faceDescriptor
            : null,
        confidence: pendingFace.confidence,
        poses: pendingFace.poses,
        neutralBaseline: pendingFace.neutralBaseline,
      });

      await saveStudentFaceProfile(
        uid,
        {
          photoDataUrl: pendingFace.photoDataUrl,
          referenceFacePhoto: pendingFace.photoDataUrl,
          faceDescriptor:
            pendingFace.faceDescriptor.length === 128
              ? pendingFace.faceDescriptor
              : null,
          confidence: pendingFace.confidence,
          poses: pendingFace.poses,
          neutralBaseline: pendingFace.neutralBaseline,
          registeredAt: pendingFace.registeredAt ?? Date.now(),
        },
        {
          persistRemote: async (bundle) => {
            await updateUserFaceProfile(
              uid,
              bundle.photoDataUrl,
              bundle.faceDescriptor ?? []
            );
          },
          persistRemoteFallback: async (bundle) => {
            await updateUserFaceProfile(
              uid,
              bundle.photoDataUrl,
              bundle.faceDescriptor ?? []
            );
          },
        }
      );

      await refreshProfile().catch(() => {});
      setPendingFace(null);
      setShowFaceUpdate(false);
      setFaceMessage("Biometric Face ID profile updated successfully.");
    } catch (err) {
      setFaceError(
        err instanceof Error ? err.message : "Unable to update biometric Face ID."
      );
    } finally {
      setSavingFace(false);
    }
  };

  const handleSubmitClassChangeRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setRequestError(null);
    setRequestNotice(null);

    if (!targetClassId) {
      setRequestError("Please select the class you want to move into.");
      return;
    }

    setSubmittingRequest(true);
    try {
      const token = await getIdToken();
      if (!token) {
        throw new Error(
          "Please sign in again before submitting a class change request."
        );
      }
      const res = await fetch("/api/profile/class-change-requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          toClassId: targetClassId,
          reason: requestReason.trim() || undefined,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(json.error || "Failed to submit class change request.");
      }
      setTargetClassId("");
      setRequestReason("");
      setRequestNotice("Class change request sent to Administrator for review.");
      if (uidScope) {
        invalidateSwrPrefix("student-class-requests");
      }
      const updated = await fetchClassesAndRequests(true);
      setClasses(updated.classes);
      setRequests(updated.requests);
    } catch (err) {
      setRequestError(
        err instanceof Error
          ? err.message
          : "Failed to submit class change request."
      );
    } finally {
      setSubmittingRequest(false);
    }
  };

  const hasFace = Boolean(
    profile && hasStudentFaceProfile(profile.uid, profile)
  );
  const currentClassObj = classes.find((c) => c.id === profile?.classId);
  const currentClassName =
    currentClassObj?.name || profile?.className || "Unassigned";
  const alternativeClasses = classes.filter(
    (c) => c.isActive !== false && c.id !== profile?.classId
  );
  const hasPendingClassRequest = requests.some((r) => r.status === "pending");
  const studentCode =
    profile?.studentCode ||
    `HES-${profile?.uid?.slice(-5).toUpperCase() || "STU"}`;
  const todayIso = getLocalTodayIso();
  const emailChangedPending =
    email.trim().toLowerCase() !== (profile?.email ?? "").trim().toLowerCase();

  return (
    <>
      {/* Top Identity & Profile Photo Banner */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xs dark:border-zinc-800 dark:bg-[#050507]">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-4 min-w-0">
            <div className="relative shrink-0">
              {profile?.photoUrl ? (
                <img
                  src={profile.photoUrl}
                  alt={profile.name}
                  className="h-20 w-20 rounded-2xl object-cover border border-slate-200 dark:border-zinc-700"
                />
              ) : (
                <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                  <GraduationCap className="h-9 w-9" />
                </div>
              )}
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                onChange={(e) => void handleAvatarSelected(e)}
                aria-label="Upload custom profile photo"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="portal-display truncate text-xl font-bold text-slate-900 dark:text-white">
                  {profile?.name || "Student"}
                </h2>
                <Badge variant="default">{studentCode}</Badge>
                <Badge variant="secondary">Role: Student</Badge>
              </div>
              <p className="truncate text-xs text-slate-500 dark:text-zinc-400">
                Class:{" "}
                <strong className="text-slate-800 dark:text-zinc-200">
                  {currentClassName}
                </strong>
                {profile?.email ? ` · ${profile.email}` : ""}
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={uploadingAvatar}
                  onClick={() => avatarInputRef.current?.click()}
                  className="min-h-[36px] text-xs"
                >
                  {uploadingAvatar ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Camera className="h-3.5 w-3.5" />
                  )}
                  {profile?.photoUrl ? "Change Photo" : "Upload Photo"}
                </Button>
                {profile?.photoUrl && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={uploadingAvatar}
                    onClick={() => void handleRemoveAvatar()}
                    className="min-h-[36px] text-xs text-slate-500 hover:text-rose-600 dark:text-zinc-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove
                  </Button>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Badge variant={hasFace ? "success" : "warning"}>
              {hasFace ? (
                <>
                  <ShieldCheck className="mr-1 h-3 w-3" />
                  Face ID Enrolled
                </>
              ) : (
                <>
                  <ShieldAlert className="mr-1 h-3 w-3" />
                  Face ID Pending
                </>
              )}
            </Badge>
            <Badge variant={profile?.emailVerified ? "success" : "secondary"}>
              {profile?.emailVerified ? "Email Verified" : "Email Unverified"}
            </Badge>
            <Badge variant={profile?.phoneVerified ? "success" : "secondary"}>
              {profile?.phoneVerified ? "Phone Verified" : "Phone Unverified"}
            </Badge>
          </div>
        </div>

        {(avatarNotice || avatarError) && (
          <div className="mt-4">
            {avatarError && (
              <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{avatarError}</span>
              </div>
            )}
            {avatarNotice && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{avatarNotice}</span>
              </div>
            )}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Personal Information & Biometrics */}
        <div className="space-y-6 lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <UserCheck className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                Personal &amp; Guardian Details
              </CardTitle>
              <CardDescription>
                Update your contact information, guardian details, and date of
                birth. Changing your email requires confirming your password.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => void handleSaveProfile(e)}
                className="space-y-4"
              >
                {profileError && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{profileError}</span>
                  </div>
                )}
                {profileNotice && (
                  <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{profileNotice}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="stu_name">Full Name</Label>
                    <Input
                      id="stu_name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label
                      htmlFor="stu_dob"
                      className="flex items-center gap-1.5"
                    >
                      <Calendar className="h-3.5 w-3.5 text-slate-400" />
                      Date of Birth
                    </Label>
                    <Input
                      id="stu_dob"
                      type="date"
                      value={dob}
                      max={todayIso}
                      onChange={(e) => setDob(e.target.value)}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label
                      htmlFor="stu_email"
                      className="flex items-center gap-1.5"
                    >
                      <Mail className="h-3.5 w-3.5 text-slate-400" />
                      Email Address
                    </Label>
                    <Badge
                      variant={
                        emailChangedPending
                          ? "warning"
                          : profile?.emailVerified
                            ? "success"
                            : "secondary"
                      }
                    >
                      {emailChangedPending
                        ? "Password Check Required"
                        : profile?.emailVerified
                          ? "Verified"
                          : "Unverified"}
                    </Badge>
                  </div>
                  <Input
                    id="stu_email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                      Student Phone Number
                    </span>
                    <Badge
                      variant={profile?.phoneVerified ? "success" : "secondary"}
                    >
                      {profile?.phoneVerified ? "Verified" : "Unverified"}
                    </Badge>
                  </div>
                  <PhoneInputField
                    id="stu_phone"
                    label=""
                    value={phone}
                    country={phoneCountry}
                    onValueChange={setPhone}
                    onCountryChange={setPhoneCountry}
                  />
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="stu_father_name">
                      Father / Guardian Name
                    </Label>
                    <Input
                      id="stu_father_name"
                      value={fatherName}
                      onChange={(e) => setFatherName(e.target.value)}
                      placeholder="Guardian full name"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                        Father / Guardian Phone
                      </span>
                      <Badge
                        variant={
                          profile?.fatherPhoneVerified ? "success" : "secondary"
                        }
                      >
                        {profile?.fatherPhoneVerified
                          ? "Verified"
                          : "Unverified"}
                      </Badge>
                    </div>
                    <PhoneInputField
                      id="stu_father_phone"
                      label=""
                      value={fatherPhone}
                      country={fatherPhoneCountry}
                      onValueChange={setFatherPhone}
                      onCountryChange={setFatherPhoneCountry}
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <Button
                    type="submit"
                    disabled={savingProfile}
                    className="min-h-[44px] w-full sm:w-auto"
                  >
                    {savingProfile ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Save className="h-4 w-4" />
                    )}
                    {savingProfile
                      ? "Saving Changes..."
                      : emailChangedPending
                        ? "Continue to Verify Password"
                        : "Save Profile Changes"}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Biometric Photo / Face ID */}
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <ScanFace className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                    5-Pose Biometric Face ID
                  </CardTitle>
                  <CardDescription>
                    Used exclusively for automated pre-exam identity checks.
                    Uploading a custom profile photo above does not overwrite
                    this baseline.
                  </CardDescription>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setShowFaceUpdate((v) => !v);
                    setFaceError(null);
                    setFaceMessage(null);
                  }}
                  className="min-h-[40px]"
                >
                  {showFaceUpdate
                    ? "Close Camera"
                    : hasFace
                      ? "Re-Capture Face ID"
                      : "Enroll Face ID"}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {faceMessage && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{faceMessage}</span>
                </div>
              )}
              {faceError && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{faceError}</span>
                </div>
              )}

              {showFaceUpdate && profile ? (
                <FaceCaptureCard
                  userId={profile.uid}
                  capturedPreview={pendingFace?.photoDataUrl ?? null}
                  onCaptured={(res) => {
                    setFaceError(null);
                    setPendingFace(res);
                  }}
                  onReset={() => setPendingFace(null)}
                  onContinue={
                    pendingFace ? () => void handleSaveFaceUpdate() : undefined
                  }
                  continueLabel="Save Updated Face ID"
                  continuing={savingFace}
                />
              ) : (
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  {hasFace
                    ? "Your 5-pose Face ID profile is active. Re-capture only if lighting, glasses, or appearance changed significantly."
                    : "No Face ID baseline stored yet. Enroll now so you can launch proctored examinations smoothly."}
                </p>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right: Read-Only Account Record & Class Change Request Workflow */}
        <div className="space-y-6 lg:col-span-5">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldCheck className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                Institutional Account Record
              </CardTitle>
              <CardDescription>
                Read-only enrollment identifiers maintained by your school
                administrator.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-zinc-800 dark:bg-black">
                <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                  Student Roll ID
                </p>
                <p className="mt-0.5 text-sm font-bold text-slate-900 dark:text-white">
                  {studentCode}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-zinc-800 dark:bg-black">
                <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                  Account Role
                </p>
                <p className="mt-0.5 text-sm font-bold capitalize text-slate-900 dark:text-white">
                  {profile?.role || "student"}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 sm:col-span-2 dark:border-zinc-800 dark:bg-black">
                <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                  Account UID
                </p>
                <p className="mt-0.5 truncate font-mono text-xs text-slate-700 dark:text-zinc-300">
                  {profile?.uid || "—"}
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <GraduationCap className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                Class Assignment &amp; Transfer Request
              </CardTitle>
              <CardDescription>
                Direct self-switching is locked after registration. Submit a
                class change request for Administrator approval.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-zinc-800 dark:bg-black">
                <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                  Current Assigned Class
                </p>
                <p className="mt-1 text-sm font-bold text-slate-900 dark:text-white">
                  {currentClassName}
                </p>
              </div>

              <form
                onSubmit={(e) => void handleSubmitClassChangeRequest(e)}
                className="space-y-3"
              >
                {requestError && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                    {requestError}
                  </div>
                )}
                {requestNotice && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
                    {requestNotice}
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="target_class">Requested New Class</Label>
                  <select
                    id="target_class"
                    value={targetClassId}
                    onChange={(e) => setTargetClassId(e.target.value)}
                    disabled={
                      hasPendingClassRequest || alternativeClasses.length === 0
                    }
                    className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-zinc-700 dark:bg-black dark:text-white"
                  >
                    <option value="">
                      {alternativeClasses.length === 0
                        ? "No other active classes available"
                        : "Select target class..."}
                    </option>
                    {alternativeClasses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.section ? ` (${c.section})` : ""}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="class_change_reason">Reason (optional)</Label>
                  <Textarea
                    id="class_change_reason"
                    rows={2}
                    value={requestReason}
                    onChange={(e) => setRequestReason(e.target.value)}
                    disabled={hasPendingClassRequest}
                    placeholder="e.g., Enrolled in Section B lab group this term..."
                  />
                </div>

                <Button
                  type="submit"
                  disabled={
                    submittingRequest ||
                    hasPendingClassRequest ||
                    !targetClassId
                  }
                  className="min-h-[44px] w-full"
                >
                  {submittingRequest ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  {hasPendingClassRequest
                    ? "Pending Request Under Review"
                    : submittingRequest
                      ? "Submitting Request..."
                      : "Submit Class Change Request"}
                </Button>
              </form>

              <div className="space-y-2.5 border-t border-slate-100 pt-4 dark:border-zinc-800">
                <p className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
                  Request History ({requests.length})
                </p>

                {loadingRequests ? (
                  <div className="py-4 text-center text-xs text-slate-400">
                    Loading requests...
                  </div>
                ) : requests.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    No class change requests submitted yet.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {requests.map((reqItem) => (
                      <div
                        key={reqItem.id}
                        className="rounded-xl border border-slate-200/80 p-3 text-xs space-y-1.5 dark:border-zinc-800"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-white">
                            {reqItem.fromClassName || "Unassigned"}
                            <ArrowRight className="h-3 w-3 text-slate-400" />
                            {reqItem.toClassName || reqItem.toClassId}
                          </span>
                          <Badge
                            variant={
                              reqItem.status === "approved"
                                ? "success"
                                : reqItem.status === "rejected"
                                  ? "destructive"
                                  : "warning"
                            }
                          >
                            {reqItem.status}
                          </Badge>
                        </div>
                        {reqItem.reason && (
                          <p className="text-slate-600 dark:text-zinc-400">
                            {reqItem.reason}
                          </p>
                        )}
                        {reqItem.reviewNotes && (
                          <p className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-700 dark:bg-black dark:text-zinc-300">
                            <strong>Admin Note:</strong> {reqItem.reviewNotes}
                          </p>
                        )}
                        <p className="flex items-center gap-1 text-[11px] text-slate-400 tabular-nums">
                          <Clock className="h-3 w-3" />
                          Submitted {formatDateTime(reqItem.createdAt)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Inline Password Confirmation Modal for Email Changes */}
      {emailConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-email-modal-title"
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-3 sm:p-4 backdrop-blur-xs"
        >
          <div className="modal-enter flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-[#050507]">
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 sm:px-6 dark:border-zinc-800/80">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">
                  <KeyRound className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h3
                    id="confirm-email-modal-title"
                    className="text-base font-bold text-slate-900 dark:text-white"
                  >
                    Confirm Email Change
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Re-enter your current password to verify this update.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => {
                  setEmailConfirmOpen(false);
                  setConfirmPassword("");
                  setConfirmModalError(null);
                }}
                aria-label="Close confirmation modal"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-100 hover:text-slate-700 active:scale-90 dark:hover:bg-zinc-900 dark:hover:text-zinc-200 cursor-pointer touch-manipulation"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-5 sm:p-6">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1 dark:border-zinc-800 dark:bg-black">
                <p className="break-all text-slate-500 dark:text-zinc-400">
                  Current:{" "}
                  <strong className="text-slate-800 dark:text-zinc-200">
                    {profile?.email || "Not set"}
                  </strong>
                </p>
                <p className="break-all text-slate-500 dark:text-zinc-400">
                  New:{" "}
                  <strong className="text-indigo-700 dark:text-indigo-300">
                    {email.trim().toLowerCase()}
                  </strong>
                </p>
                <p className="pt-1 text-[11px] text-amber-700 dark:text-amber-300">
                  Your email status will reset to Unverified and a fresh
                  verification link will be sent.
                </p>
              </div>

              <form
                onSubmit={(e) => void handleConfirmEmailUpdate(e)}
                className="mt-4 space-y-4"
              >
                {confirmModalError && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{confirmModalError}</span>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="confirm_current_password">
                    Current Account Password <span className="text-rose-500">*</span>
                  </Label>
                  <PasswordInput
                    id="confirm_current_password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Enter your current password"
                    autoFocus
                    required
                  />
                </div>

                <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={savingProfile}
                    onClick={() => {
                      setEmailConfirmOpen(false);
                      setConfirmPassword("");
                      setConfirmModalError(null);
                    }}
                    className="min-h-[44px]"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={savingProfile}
                    className="min-h-[44px]"
                  >
                    {savingProfile ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-4 w-4" />
                    )}
                    {savingProfile ? "Verifying & Saving..." : "Confirm & Save Email"}
                  </Button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
