"use client";

import * as React from "react";
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  GraduationCap,
  Loader2,
  Mail,
  Save,
  ScanFace,
  Send,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import {
  FaceCaptureCard,
  type FaceCaptureResult,
} from "@/components/auth/face-capture-card";
import { useAuth } from "@/components/providers/auth-provider";
import { PhoneInputField } from "@/components/shared/phone-input-field";
import { StudentShell } from "@/components/student/student-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { saveLocalEnrolledFace } from "@/lib/fast-face-engine";
import { updateUserFaceProfile } from "@/lib/firebase-db";
import {
  hasStudentFaceProfile,
  saveStudentFaceProfile,
} from "@/lib/proctoring/face-registration-store";
import type { CountryCode } from "libphonenumber-js";
import { useStudentPortalData } from "@/lib/student-portal-data";
import { formatDateTime } from "@/lib/utils";
import { validateDateOfBirth } from "@/lib/validation";
import type { ClassChangeRequest, SchoolClass } from "@/types/teacher-portal";

export default function StudentProfilePage() {
  const {
    profile,
    isConfigured,
    getIdToken,
    updateMyProfile,
    refreshProfile,
  } = useAuth();
  const dataset = useStudentPortalData(profile?.uid, isConfigured, profile?.classId);

  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [phoneCountry, setPhoneCountry] = React.useState<CountryCode>("PK");
  const [fatherName, setFatherName] = React.useState("");
  const [fatherPhone, setFatherPhone] = React.useState("");
  const [fatherPhoneCountry, setFatherPhoneCountry] = React.useState<CountryCode>("PK");
  const [dob, setDob] = React.useState("");

  const [savingProfile, setSavingProfile] = React.useState(false);
  const [profileError, setProfileError] = React.useState<string | null>(null);
  const [profileNotice, setProfileNotice] = React.useState<string | null>(null);

  // Face ID re-capture
  const [showFaceUpdate, setShowFaceUpdate] = React.useState(false);
  const [pendingFace, setPendingFace] = React.useState<FaceCaptureResult | null>(null);
  const [savingFace, setSavingFace] = React.useState(false);
  const [faceMessage, setFaceMessage] = React.useState<string | null>(null);
  const [faceError, setFaceError] = React.useState<string | null>(null);

  // Class change requests
  const [classes, setClasses] = React.useState<SchoolClass[]>([]);
  const [requests, setRequests] = React.useState<ClassChangeRequest[]>([]);
  const [loadingRequests, setLoadingRequests] = React.useState(true);
  const [targetClassId, setTargetClassId] = React.useState("");
  const [requestReason, setRequestReason] = React.useState("");
  const [submittingRequest, setSubmittingRequest] = React.useState(false);
  const [requestError, setRequestError] = React.useState<string | null>(null);
  const [requestNotice, setRequestNotice] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!profile) return;
    setName(profile.name || "");
    setEmail(profile.email || "");
    setPhone(profile.phone || "");
    setFatherName(profile.fatherName || "");
    setFatherPhone(profile.fatherPhone || "");
    setDob(profile.dob ? profile.dob.slice(0, 10) : "");
  }, [profile]);

  const loadClassAndRequests = React.useCallback(async () => {
    setLoadingRequests(true);
    try {
      const token = await getIdToken();
      const [clsRes, reqRes] = await Promise.all([
        fetch("/api/classes", { cache: "no-store" }),
        token
          ? fetch("/api/profile/class-change-requests", {
              headers: { Authorization: `Bearer ${token}` },
              cache: "no-store",
            })
          : Promise.resolve(null),
      ]);
      if (clsRes.ok) {
        const clsJson = (await clsRes.json()) as { classes?: SchoolClass[] };
        setClasses(Array.isArray(clsJson.classes) ? clsJson.classes : []);
      }
      if (reqRes?.ok) {
        const reqJson = (await reqRes.json()) as { requests?: ClassChangeRequest[] };
        setRequests(Array.isArray(reqJson.requests) ? reqJson.requests : []);
      }
    } catch {
      // Non-blocking secondary panel load
    } finally {
      setLoadingRequests(false);
    }
  }, [getIdToken]);

  React.useEffect(() => {
    void loadClassAndRequests();
  }, [loadClassAndRequests]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError(null);
    setProfileNotice(null);

    if (!name.trim() || name.trim().length < 2) {
      setProfileError("Please enter your full name.");
      return;
    }

    if (dob.trim()) {
      const dobCheck = validateDateOfBirth(dob);
      if (!dobCheck.valid) {
        setProfileError(dobCheck.error || "Invalid date of birth.");
        return;
      }
    }

    setSavingProfile(true);
    try {
      await updateMyProfile({
        name: name.trim(),
        email: email.trim().toLowerCase(),
        phone: phone.trim(),
        phoneCountry,
        fatherName: fatherName.trim(),
        fatherPhone: fatherPhone.trim(),
        fatherPhoneCountry,
        dob: dob.trim() || undefined,
      });
      setProfileNotice("Your profile details were updated.");
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : "Failed to save profile changes."
      );
    } finally {
      setSavingProfile(false);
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
        throw new Error("Please sign in again before submitting a class change request.");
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
      await loadClassAndRequests();
    } catch (err) {
      setRequestError(
        err instanceof Error ? err.message : "Failed to submit class change request."
      );
    } finally {
      setSubmittingRequest(false);
    }
  };

  const hasFace = Boolean(profile && hasStudentFaceProfile(profile.uid, profile));
  const currentClassObj = classes.find((c) => c.id === profile?.classId);
  const currentClassName = currentClassObj?.name || profile?.className || "Unassigned";
  const alternativeClasses = classes.filter(
    (c) => c.isActive !== false && c.id !== profile?.classId
  );
  const hasPendingClassRequest = requests.some((r) => r.status === "pending");

  return (
    <StudentShell
      title="My Profile"
      subtitle="Personal account information, phone verification status, biometrics, and class requests"
      breadcrumbs={[
        { label: "Dashboard", href: "/student" },
        { label: "My Profile" },
      ]}
      notifications={dataset.notifications}
    >
      {/* Top Identity Banner */}
      <section className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4 min-w-0">
            {profile?.photoUrl ? (
              <img
                src={profile.photoUrl}
                alt={profile.name}
                className="h-16 w-16 shrink-0 rounded-2xl object-cover border border-slate-200 dark:border-slate-700"
              />
            ) : (
              <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                <GraduationCap className="h-8 w-8" />
              </div>
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="portal-display truncate text-xl font-bold text-slate-900 dark:text-white">
                  {profile?.name || "Student"}
                </h2>
                <Badge variant="default">
                  {profile?.studentCode || `HES-${profile?.uid?.slice(-5).toUpperCase() || "STU"}`}
                </Badge>
              </div>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                Class: <strong className="text-slate-800 dark:text-slate-200">{currentClassName}</strong>
                {profile?.email ? ` · ${profile.email}` : ""}
              </p>
              <p className="text-[11px] font-mono text-slate-400">UID: {profile?.uid}</p>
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
            <Badge variant={profile?.phoneVerified ? "success" : "secondary"}>
              {profile?.phoneVerified ? "Phone Verified" : "Phone Unverified"}
            </Badge>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Personal Information Form */}
        <div className="space-y-6 lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <UserCheck className="h-4 w-4 text-indigo-600" />
                Personal &amp; Guardian Details
              </CardTitle>
              <CardDescription>
                Update your contact information, guardian details, and date of birth.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-4">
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
                    <Label htmlFor="stu_dob" className="flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5 text-slate-400" />
                      Date of Birth
                    </Label>
                    <Input
                      id="stu_dob"
                      type="date"
                      value={dob}
                      onChange={(e) => setDob(e.target.value)}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="stu_email" className="flex items-center gap-1.5">
                    <Mail className="h-3.5 w-3.5 text-slate-400" />
                    Email Address
                  </Label>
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
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Student Phone Number
                    </span>
                    <Badge variant={profile?.phoneVerified ? "success" : "secondary"}>
                      {profile?.phoneVerified ? "Admin Verified" : "Unverified"}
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
                    <Label htmlFor="stu_father_name">Father / Guardian Name</Label>
                    <Input
                      id="stu_father_name"
                      value={fatherName}
                      onChange={(e) => setFatherName(e.target.value)}
                      placeholder="Guardian full name"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        Father / Guardian Phone
                      </span>
                      <Badge variant={profile?.fatherPhoneVerified ? "success" : "secondary"}>
                        {profile?.fatherPhoneVerified ? "Verified" : "Unverified"}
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
                    {savingProfile ? "Saving Changes..." : "Save Profile Changes"}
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
                    <ScanFace className="h-4 w-4 text-indigo-600" />
                    Biometric Face ID
                  </CardTitle>
                  <CardDescription>
                    5-pose facial baseline used for automated pre-exam identity checks.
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
                  {showFaceUpdate ? "Close Camera" : hasFace ? "Re-Capture Face ID" : "Enroll Face ID"}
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
                  onContinue={pendingFace ? () => void handleSaveFaceUpdate() : undefined}
                  continueLabel="Save Updated Face ID"
                  continuing={savingFace}
                />
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {hasFace
                    ? "Your 5-pose Face ID profile is active. Re-capture only if lighting, glasses, or appearance changed significantly."
                    : "No Face ID baseline stored yet. Enroll now so you can launch proctored examinations smoothly."}
                </p>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right: Class Assignment & Change Request Workflow */}
        <div className="space-y-6 lg:col-span-5">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <GraduationCap className="h-4 w-4 text-teal-600" />
                Class Assignment &amp; Transfer Request
              </CardTitle>
              <CardDescription>
                Direct self-switching is locked after registration. Submit a class change request for Administrator approval.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Current Assigned Class
                </p>
                <p className="mt-1 text-sm font-bold text-slate-900 dark:text-white">
                  {currentClassName}
                </p>
              </div>

              <form onSubmit={(e) => void handleSubmitClassChangeRequest(e)} className="space-y-3">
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
                    disabled={hasPendingClassRequest || alternativeClasses.length === 0}
                    className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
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

              <div className="space-y-2.5 border-t border-slate-100 pt-4 dark:border-slate-800">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Request History ({requests.length})
                </p>

                {loadingRequests ? (
                  <div className="py-4 text-center text-xs text-slate-400">
                    Loading requests...
                  </div>
                ) : requests.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No class change requests submitted yet.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {requests.map((reqItem) => (
                      <div
                        key={reqItem.id}
                        className="rounded-xl border border-slate-200/80 p-3 text-xs space-y-1.5 dark:border-slate-800"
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
                          <p className="text-slate-600 dark:text-slate-400">{reqItem.reason}</p>
                        )}
                        {reqItem.reviewNotes && (
                          <p className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-700 dark:bg-slate-950 dark:text-slate-300">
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
    </StudentShell>
  );
}
