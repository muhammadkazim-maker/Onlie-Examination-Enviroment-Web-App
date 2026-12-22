"use client";

import * as React from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import type { CountryCode } from "libphonenumber-js";
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookOpenCheck,
  Calendar,
  CheckCircle2,
  Eye,
  GraduationCap,
  Loader2,
  Lock,
  Mail,
  RotateCcw,
  ScanFace,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import {
  getPostAuthDestination,
  useAuth,
} from "@/components/providers/auth-provider";
import {
  FaceCaptureCard,
  type FaceCaptureResult,
} from "@/components/auth/face-capture-card";
import { HelpSupportButton } from "@/components/shared/help-support-button";
import { PasswordInput } from "@/components/shared/password-input";
import { PhoneInputField } from "@/components/shared/phone-input-field";
import { SetupBanner } from "@/components/shared/setup-banner";
import { SubjectChipInput } from "@/components/shared/subject-chip-input";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { saveLocalEnrolledFace } from "@/lib/fast-face-engine";
import { saveStudentFaceProfileSync } from "@/lib/proctoring/face-registration-store";
import {
  isValidEmailFormat,
  normalizePhoneToE164,
  normalizeSubjectList,
  validateDateOfBirth,
} from "@/lib/validation";

interface PublicClassOption {
  id: string;
  name: string;
  section?: string;
  academicYear?: string;
}

export function AuthPortal() {
  const router = useRouter();
  const {
    firebaseUser,
    profile,
    profileError,
    loading,
    isConfigured,
    signIn,
    register,
    resetPassword,
    signOut,
    clearLocalSession,
    refreshProfile,
  } = useAuth();

  const [mode, setMode] = React.useState<"login" | "register">("login");
  const [regRole, setRegRole] = React.useState<"student" | "teacher">("student");
  const [studentStep, setStudentStep] = React.useState<1 | 2>(1);

  // Shared credentials (preserved cleanly across validation/auth errors)
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");

  // Teacher registration fields
  const [teacherName, setTeacherName] = React.useState("");
  const [teacherPhone, setTeacherPhone] = React.useState("");
  const [teacherPhoneCountry, setTeacherPhoneCountry] =
    React.useState<CountryCode>("PK");
  const [teacherSubjects, setTeacherSubjects] = React.useState<string[]>([]);

  // Student registration fields
  const [studentName, setStudentName] = React.useState("");
  const [studentPhone, setStudentPhone] = React.useState("");
  const [studentPhoneCountry, setStudentPhoneCountry] =
    React.useState<CountryCode>("PK");
  const [fatherName, setFatherName] = React.useState("");
  const [fatherPhone, setFatherPhone] = React.useState("");
  const [fatherPhoneCountry, setFatherPhoneCountry] =
    React.useState<CountryCode>("PK");
  const [classId, setClassId] = React.useState("");
  const [dob, setDob] = React.useState("");
  const [capturedFace, setCapturedFace] =
    React.useState<FaceCaptureResult | null>(null);

  // Live classes from /api/classes
  const [classes, setClasses] = React.useState<PublicClassOption[]>([]);
  const [classesLoading, setClassesLoading] = React.useState(true);

  // Inline password reset
  const [forgotOpen, setForgotOpen] = React.useState(false);
  const [resetEmail, setResetEmail] = React.useState("");
  const [resetSending, setResetSending] = React.useState(false);

  const [submitting, setSubmitting] = React.useState(false);
  const [clearingSession, setClearingSession] = React.useState(false);
  const [retryingProfile, setRetryingProfile] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/classes", { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as { classes?: PublicClassOption[] };
        if (active && Array.isArray(json.classes)) {
          setClasses(json.classes);
        }
      } catch {
        // Non-fatal in unconfigured environments
      } finally {
        if (active) setClassesLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const urlResetDoneRef = React.useRef(false);
  React.useEffect(() => {
    if (urlResetDoneRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("reset") !== "1") return;
    urlResetDoneRef.current = true;
    clearLocalSession().then(() => {
      setEmail("");
      setPassword("");
      setError(null);
      setNotice("Browser session and form fields cleared.");
    });
  }, [clearLocalSession]);

  React.useEffect(() => {
    if (!loading && profile) {
      router.replace(getPostAuthDestination(profile));
    }
  }, [loading, profile, router]);

  const handleResetAll = React.useCallback(async () => {
    setClearingSession(true);
    setError(null);
    setNotice(null);
    try {
      await clearLocalSession();
      setEmail("");
      setPassword("");
      setTeacherName("");
      setTeacherPhone("");
      setTeacherSubjects([]);
      setStudentName("");
      setStudentPhone("");
      setFatherName("");
      setFatherPhone("");
      setClassId("");
      setDob("");
      setCapturedFace(null);
      setStudentStep(1);
      setNotice("Browser session, cache, and form fields cleared.");
    } finally {
      setClearingSession(false);
    }
  }, [clearLocalSession]);

  const handleModeChange = (next: "login" | "register") => {
    setMode(next);
    setStudentStep(1);
    setForgotOpen(false);
    setError(null);
    setNotice(null);
  };

  const handleRoleTabChange = (next: string) => {
    setRegRole(next === "teacher" ? "teacher" : "student");
    setStudentStep(1);
    setError(null);
    setNotice(null);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfigured) {
      setError("Please configure Firebase environment variables first.");
      return;
    }
    if (!isValidEmailFormat(email)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!password) {
      setError("Please enter your password.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const signedIn = await signIn(email, password);
      router.push(getPostAuthDestination(signedIn));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to sign in. Please check your email and password."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetEmail = (resetEmail || email).trim();
    if (!isValidEmailFormat(targetEmail)) {
      setError("Enter a valid registered email address to send a reset link.");
      return;
    }
    setResetSending(true);
    setError(null);
    setNotice(null);
    try {
      await resetPassword(targetEmail);
      setNotice(`Password reset instructions have been sent to ${targetEmail}.`);
      setForgotOpen(false);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to send password reset email."
      );
    } finally {
      setResetSending(false);
    }
  };

  const handleStudentStep1Continue = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (studentName.trim().length < 2) {
      setError("Enter your Student Full Name (at least 2 characters).");
      return;
    }
    const studentPhoneCheck = normalizePhoneToE164(
      studentPhone,
      studentPhoneCountry
    );
    if (!studentPhoneCheck.valid) {
      setError(studentPhoneCheck.error || "Enter a valid Student Phone Number.");
      return;
    }
    if (fatherName.trim().length < 2) {
      setError("Enter Father / Guardian Full Name.");
      return;
    }
    const fatherPhoneCheck = normalizePhoneToE164(
      fatherPhone,
      fatherPhoneCountry
    );
    if (!fatherPhoneCheck.valid) {
      setError(
        fatherPhoneCheck.error || "Enter a valid Father / Guardian Phone Number."
      );
      return;
    }
    if (!classId.trim()) {
      setError("Select your Student Class before continuing.");
      return;
    }
    if (!isValidEmailFormat(email)) {
      setError("Enter a valid Student Email Address.");
      return;
    }
    const dobCheck = validateDateOfBirth(dob);
    if (!dobCheck.valid) {
      setError(dobCheck.error || "Enter a valid Date of Birth.");
      return;
    }
    if (password.length < 6) {
      setError("Create an Account Password of at least 6 characters.");
      return;
    }

    setStudentStep(2);
  };

  const handleTeacherRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfigured) {
      setError("Please configure Firebase environment variables first.");
      return;
    }
    setError(null);
    setNotice(null);

    if (teacherName.trim().length < 2) {
      setError("Enter your Teacher Name (at least 2 characters).");
      return;
    }
    const phoneCheck = normalizePhoneToE164(teacherPhone, teacherPhoneCountry);
    if (!phoneCheck.valid || !phoneCheck.e164) {
      setError(phoneCheck.error || "Enter a valid Phone Number.");
      return;
    }
    const normalizedSubjects = normalizeSubjectList(teacherSubjects);
    if (normalizedSubjects.length === 0) {
      setError("Add at least one teaching subject before registering.");
      return;
    }
    if (!isValidEmailFormat(email)) {
      setError("Enter a valid Faculty Email Address.");
      return;
    }
    if (password.length < 6) {
      setError("Create a Password of at least 6 characters.");
      return;
    }

    setSubmitting(true);
    try {
      const created = await register({
        role: "teacher",
        name: teacherName.trim(),
        phone: phoneCheck.e164,
        phoneCountry: teacherPhoneCountry,
        subjects: normalizedSubjects,
        email: email.trim().toLowerCase(),
        password,
      });
      router.push(getPostAuthDestination(created));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Teacher registration failed. Please check your details."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleStudentRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfigured) {
      setError("Please configure Firebase environment variables first.");
      return;
    }
    if (!capturedFace) {
      setError("Complete 5-pose live Face ID verification before submitting.");
      return;
    }

    const sPhone = normalizePhoneToE164(studentPhone, studentPhoneCountry);
    const fPhone = normalizePhoneToE164(fatherPhone, fatherPhoneCountry);
    const dobRes = validateDateOfBirth(dob);
    const matchedClass = classes.find((c) => c.id === classId);

    if (!sPhone.valid || !sPhone.e164 || !fPhone.valid || !fPhone.e164 || !dobRes.valid || !dobRes.isoDate) {
      setError("Please verify your phone numbers and date of birth in Step 1.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const created = await register({
        role: "student",
        name: studentName.trim(),
        phone: sPhone.e164,
        phoneCountry: studentPhoneCountry,
        fatherName: fatherName.trim(),
        fatherPhone: fPhone.e164,
        fatherPhoneCountry: fatherPhoneCountry,
        dob: dobRes.isoDate,
        classId,
        className: matchedClass?.name,
        email: email.trim().toLowerCase(),
        password,
        photoDataUrl: capturedFace.photoDataUrl,
        faceDescriptor: capturedFace.faceDescriptor,
      });

      if (capturedFace.photoDataUrl) {
        const registeredAt = capturedFace.registeredAt ?? Date.now();
        saveLocalEnrolledFace(created.uid, {
          photoDataUrl: capturedFace.photoDataUrl,
          faceDescriptor: capturedFace.faceDescriptor,
          confidence: capturedFace.confidence,
          poses: capturedFace.poses,
          neutralBaseline: capturedFace.neutralBaseline,
        });
        saveStudentFaceProfileSync(created.uid, {
          photoDataUrl: capturedFace.photoDataUrl,
          referenceFacePhoto: capturedFace.photoDataUrl,
          faceDescriptor:
            capturedFace.faceDescriptor.length === 128
              ? capturedFace.faceDescriptor
              : null,
          confidence: capturedFace.confidence,
          poses: capturedFace.poses,
          neutralBaseline: capturedFace.neutralBaseline,
          registeredAt,
        });
      }

      router.push(getPostAuthDestination(created));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Student registration failed. Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const todayIso = new Date().toISOString().slice(0, 10);

  return (
    <div className="min-h-[100dvh] flex flex-col bg-gradient-to-br from-slate-50 via-white to-indigo-50/50 portal-safe-bottom dark:bg-black dark:from-black dark:via-[#04060d] dark:to-[#080d1e]">
      {/* Compact Centered Pill-Shaped Floating Navbar */}
      <div className="sticky top-0 z-30 px-3 pt-3 sm:px-6">
        <header className="mx-auto flex h-13 max-w-3xl items-center justify-between gap-2 rounded-full border border-slate-200/85 bg-white/85 px-3 sm:px-4 glass-chrome shadow-[0_8px_30px_-14px_rgba(15,23,42,0.18)] dark:border-white/[0.12] dark:bg-[#0A0D18]/85 dark:shadow-[0_12px_36px_-14px_rgba(0,0,0,0.85)]">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-slate-200/80 bg-white p-0.5 shadow-xs">
              <Image
                src="/assets/exam-logo.jpg"
                alt="Online Examination System logo"
                width={32}
                height={32}
                unoptimized
                priority
                className="h-full w-full rounded-full object-contain"
              />
            </div>
            <span className="truncate text-sm font-bold tracking-tight text-slate-900 dark:text-white sm:text-base">
              Online Examination System
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <HelpSupportButton />
            <ThemeToggle className="h-9 w-9 rounded-full" />
          </div>
        </header>
      </div>

      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col justify-center gap-8 px-4 py-6 sm:px-6 lg:grid lg:grid-cols-12 lg:items-center lg:gap-12 lg:px-8 lg:py-10">
        {/* Left Academic Overview & Highlights */}
        <section className="space-y-6 lg:col-span-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-indigo-200/80 bg-indigo-50/80 px-3 py-1 text-xs font-semibold text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200">
            <ShieldCheck className="h-3.5 w-3.5" />
            Academic Assessment &amp; Integrity Suite
          </div>

          <div className="space-y-3">
            <h1 className="portal-display text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-4xl lg:text-5xl">
              Scheduled, proctored exams built for{" "}
              <span className="bg-gradient-to-r from-indigo-600 via-blue-600 to-teal-500 bg-clip-text text-transparent dark:from-indigo-400 dark:via-blue-400 dark:to-teal-300">
                real classrooms.
              </span>
            </h1>
            <p className="max-w-xl text-sm leading-relaxed text-slate-600 dark:text-slate-400 sm:text-base">
              Organize verified classes, schedule timed examination windows with
              automatic expiry submission, monitor integrity via biometric Face
              ID and live AI vision, and track longitudinal progress in Grand
              Reports.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {[
              {
                icon: BookOpenCheck,
                tone: "indigo",
                title: "Timed Exam Windows",
                desc: "Enforce exact open and expiry schedules with automatic saving.",
              },
              {
                icon: ScanFace,
                tone: "blue",
                title: "5-Pose Face Enrollment",
                desc: "Verified student identity checks before and during active attempts.",
              },
              {
                icon: Eye,
                tone: "teal",
                title: "Live Proctoring War Room",
                desc: "Real-time head posture, multi-person, device, and voice integrity.",
              },
              {
                icon: BarChart3,
                tone: "emerald",
                title: "Subject-Wise Grand Reports",
                desc: "Finalized cohort and student progress rings across every subject.",
              },
            ].map((item) => (
              <div
                key={item.title}
                className="flex items-start gap-3 rounded-2xl border border-slate-200/85 bg-white/90 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_6px_18px_-12px_rgba(15,23,42,0.14)] dark:border-white/[0.10] dark:bg-[#0A0D18]/90 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-200/70 bg-gradient-to-br from-indigo-50 to-teal-50 text-indigo-600 dark:border-indigo-500/30 dark:from-indigo-500/20 dark:to-teal-500/15 dark:text-indigo-300">
                  <item.icon className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
                    {item.title}
                  </h2>
                  <p className="mt-0.5 text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
                    {item.desc}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Right Sign-In & Multi-Role Registration Card */}
        <section className="lg:col-span-6">
          <div className="mx-auto w-full max-w-xl space-y-4">
            {!isConfigured && <SetupBanner />}

            {loading ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center py-16">
                  <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
                  <p className="mt-3 text-sm text-slate-500">
                    Restoring your session...
                  </p>
                </CardContent>
              </Card>
            ) : profile ? (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                    Signed in as {profile.name}
                  </CardTitle>
                  <CardDescription>
                    Role: <strong className="capitalize">{profile.role}</strong> ·{" "}
                    {profile.email}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 sm:flex-row">
                  <Button
                    className="flex-1"
                    onClick={() => router.push(getPostAuthDestination(profile))}
                  >
                    Continue to Portal
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                  <Button variant="outline" onClick={signOut}>
                    Sign Out
                  </Button>
                </CardContent>
              </Card>
            ) : firebaseUser ? (
              <Card className="border-amber-200/90 shadow-sm dark:border-amber-500/30 dark:bg-[#0A0D16]">
                <CardHeader className="space-y-2">
                  <CardTitle className="text-xl text-slate-900 dark:text-white">
                    Unable to Load Account Profile
                  </CardTitle>
                  <CardDescription className="text-sm leading-relaxed">
                    Signed in as{" "}
                    <span className="font-medium text-slate-900 dark:text-zinc-100">
                      {firebaseUser.email || firebaseUser.uid}
                    </span>
                    . Your stored role and portal permissions could not be loaded automatically.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="rounded-xl border border-amber-200 bg-amber-50/90 p-3.5 text-xs leading-relaxed text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                    {profileError ||
                      "No registered profile record was returned for this account. Retry loading your profile or sign out to switch accounts."}
                  </div>

                  <div className="flex flex-col gap-2.5 sm:flex-row">
                    <Button
                      type="button"
                      disabled={retryingProfile || clearingSession}
                      onClick={async () => {
                        setRetryingProfile(true);
                        try {
                          await refreshProfile();
                        } finally {
                          setRetryingProfile(false);
                        }
                      }}
                      className="min-h-[44px] flex-1 whitespace-nowrap"
                    >
                      {retryingProfile ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Retrying...
                        </>
                      ) : (
                        <>
                          <RotateCcw className="h-4 w-4" />
                          Retry Session
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={clearingSession || retryingProfile}
                      onClick={handleResetAll}
                      className="min-h-[44px] whitespace-nowrap"
                    >
                      {clearingSession ? "Signing Out..." : "Sign Out"}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <Card className="border-slate-200/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_20px_50px_-24px_rgba(15,23,42,0.2)] dark:border-white/[0.10] dark:bg-[#0A0D16] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_24px_60px_-26px_rgba(0,0,0,0.95)]">
                <CardHeader className="space-y-4 pb-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="text-xl">
                        {mode === "login"
                          ? "Sign In to Your Portal"
                          : "Create Your Account"}
                      </CardTitle>
                      <CardDescription>
                        {mode === "login"
                          ? "Your role and permissions load automatically upon sign in"
                          : "Register as a Student or Teacher"}
                      </CardDescription>
                    </div>
                  </div>

                  {/* Mode Switcher: Sign In vs Create Account */}
                  <div className="flex rounded-xl border border-slate-200 bg-slate-100/80 p-1 dark:border-white/[0.10] dark:bg-[#121624]">
                    <button
                      type="button"
                      onClick={() => handleModeChange("login")}
                      className={`min-h-[44px] flex-1 rounded-lg py-2 text-xs font-semibold transition-all cursor-pointer touch-manipulation ${
                        mode === "login"
                          ? "bg-white text-indigo-600 shadow-xs dark:bg-[#1C2236] dark:text-indigo-300 dark:ring-1 dark:ring-white/10"
                          : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                      }`}
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => handleModeChange("register")}
                      className={`min-h-[44px] flex-1 rounded-lg py-2 text-xs font-semibold transition-all cursor-pointer touch-manipulation ${
                        mode === "register"
                          ? "bg-white text-indigo-600 shadow-xs dark:bg-[#1C2236] dark:text-indigo-300 dark:ring-1 dark:ring-white/10"
                          : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                      }`}
                    >
                      Create Account
                    </button>
                  </div>

                  {/* Role selector strictly in registration mode — NEVER lists Admin */}
                  {mode === "register" && (
                    <Tabs value={regRole} onValueChange={handleRoleTabChange}>
                      <TabsList className="grid h-auto w-full grid-cols-2 p-1">
                        <TabsTrigger
                          value="student"
                          className="min-h-[44px] gap-1.5 py-2"
                        >
                          <GraduationCap className="h-4 w-4" />
                          Student Registration
                        </TabsTrigger>
                        <TabsTrigger
                          value="teacher"
                          className="min-h-[44px] gap-1.5 py-2"
                        >
                          <UserCheck className="h-4 w-4" />
                          Teacher Registration
                        </TabsTrigger>
                      </TabsList>
                    </Tabs>
                  )}
                </CardHeader>

                <CardContent className="space-y-4">
                  {notice && (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
                      {notice}
                    </div>
                  )}

                  {error && (
                    <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                      {error}
                    </div>
                  )}

                  {/* SIGN IN FORM */}
                  {mode === "login" ? (
                    forgotOpen ? (
                      <form onSubmit={handleForgotPassword} className="space-y-4">
                        <div className="space-y-1.5">
                          <Label htmlFor="reset-email">Registered Email Address</Label>
                          <div className="relative">
                            <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                            <Input
                              id="reset-email"
                              type="email"
                              required
                              placeholder="you@institute.edu"
                              value={resetEmail || email}
                              onChange={(e) => setResetEmail(e.target.value)}
                              className="pl-9"
                            />
                          </div>
                        </div>

                        <div className="flex flex-col gap-2 sm:flex-row">
                          <Button
                            type="submit"
                            disabled={resetSending}
                            className="flex-1"
                          >
                            {resetSending ? (
                              <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                Sending Reset Link...
                              </>
                            ) : (
                              "Send Password Reset Email"
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => setForgotOpen(false)}
                          >
                            Back to Sign In
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <form onSubmit={handleLoginSubmit} className="space-y-4">
                        <div className="space-y-1.5">
                          <Label htmlFor="login-email">Email Address</Label>
                          <div className="relative">
                            <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                            <Input
                              id="login-email"
                              type="email"
                              required
                              autoComplete="email"
                              placeholder="you@institute.edu"
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              className="pl-9"
                            />
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <Label htmlFor="login-password">Password</Label>
                            <button
                              type="button"
                              onClick={() => {
                                setResetEmail(email);
                                setForgotOpen(true);
                                setError(null);
                              }}
                              className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer"
                            >
                              Forgot password?
                            </button>
                          </div>
                          <PasswordInput
                            id="login-password"
                            required
                            autoComplete="current-password"
                            placeholder="Enter your password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                          />
                        </div>

                        <Button
                          type="submit"
                          disabled={submitting}
                          className="w-full"
                          size="lg"
                        >
                          {submitting ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" />
                              Signing In...
                            </>
                          ) : (
                            <>
                              <Lock className="h-4 w-4" />
                              Sign In
                            </>
                          )}
                        </Button>
                      </form>
                    )
                  ) : regRole === "teacher" ? (
                    /* TEACHER REGISTRATION — EXACT FIELD ORDER */
                    <form onSubmit={handleTeacherRegister} className="space-y-3.5">
                      <div className="rounded-xl border border-indigo-200/70 bg-indigo-50/70 px-3 py-2 text-[11px] font-medium text-indigo-800 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-200">
                        New faculty registrations require administrator approval before portal access is activated.
                      </div>

                      {/* 1. Teacher Name */}
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-teacher-name">
                          Teacher Name <span className="text-rose-500">*</span>
                        </Label>
                        <Input
                          id="reg-teacher-name"
                          required
                          placeholder="Prof. Ayesha Khan"
                          value={teacherName}
                          onChange={(e) => setTeacherName(e.target.value)}
                        />
                      </div>

                      {/* 2. Phone Number */}
                      <PhoneInputField
                        id="reg-teacher-phone"
                        label="Phone Number"
                        value={teacherPhone}
                        country={teacherPhoneCountry}
                        onValueChange={setTeacherPhone}
                        onCountryChange={setTeacherPhoneCountry}
                      />

                      {/* 3. Subjects */}
                      <SubjectChipInput
                        id="reg-teacher-subjects"
                        label="Subjects"
                        subjects={teacherSubjects}
                        onChange={setTeacherSubjects}
                      />

                      {/* 4. Email Address */}
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-teacher-email">
                          Email Address <span className="text-rose-500">*</span>
                        </Label>
                        <Input
                          id="reg-teacher-email"
                          type="email"
                          required
                          autoComplete="email"
                          placeholder="faculty@institute.edu"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </div>

                      {/* 5. Password */}
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-teacher-password">
                          Password <span className="text-rose-500">*</span>
                        </Label>
                        <PasswordInput
                          id="reg-teacher-password"
                          required
                          minLength={6}
                          autoComplete="new-password"
                          placeholder="Minimum 6 characters"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </div>

                      <Button
                        type="submit"
                        disabled={submitting}
                        className="w-full"
                        size="lg"
                      >
                        {submitting ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Submitting Teacher Application...
                          </>
                        ) : (
                          <>
                            <UserCheck className="h-4 w-4" />
                            Submit Teacher Registration
                          </>
                        )}
                      </Button>
                    </form>
                  ) : studentStep === 1 ? (
                    /* STUDENT REGISTRATION STEP 1 — EXACT 8-FIELD ORDER */
                    <form onSubmit={handleStudentStep1Continue} className="space-y-3.5">
                      <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                          Step 1 of 2: Student Profile Details
                        </span>
                        <Badge variant="outline">Next: Live Face ID</Badge>
                      </div>

                      {/* 1. Student Full Name */}
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-student-name">
                          Student Full Name <span className="text-rose-500">*</span>
                        </Label>
                        <Input
                          id="reg-student-name"
                          required
                          placeholder="Muhammad Ali"
                          value={studentName}
                          onChange={(e) => setStudentName(e.target.value)}
                        />
                      </div>

                      {/* 2. Student Phone Number */}
                      <PhoneInputField
                        id="reg-student-phone"
                        label="Student Phone Number"
                        value={studentPhone}
                        country={studentPhoneCountry}
                        onValueChange={setStudentPhone}
                        onCountryChange={setStudentPhoneCountry}
                      />

                      {/* 3. Father / Guardian Name */}
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-father-name">
                          Father / Guardian Name <span className="text-rose-500">*</span>
                        </Label>
                        <Input
                          id="reg-father-name"
                          required
                          placeholder="Tariq Mahmood"
                          value={fatherName}
                          onChange={(e) => setFatherName(e.target.value)}
                        />
                      </div>

                      {/* 4. Father / Guardian Phone Number */}
                      <PhoneInputField
                        id="reg-father-phone"
                        label="Father / Guardian Phone Number"
                        value={fatherPhone}
                        country={fatherPhoneCountry}
                        onValueChange={setFatherPhone}
                        onCountryChange={setFatherPhoneCountry}
                      />

                      {/* 5. Student Class */}
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-student-class">
                          Student Class <span className="text-rose-500">*</span>
                        </Label>
                        {classesLoading ? (
                          <div className="flex h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs text-slate-500 dark:border-white/[0.12]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Loading available classes...
                          </div>
                        ) : classes.length === 0 ? (
                          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                            No classes have been created yet. Ask an administrator to create a class in the Admin Portal before registering.
                          </div>
                        ) : (
                          <select
                            id="reg-student-class"
                            required
                            value={classId}
                            onChange={(e) => setClassId(e.target.value)}
                            className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 shadow-xs outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-white/[0.12] dark:bg-[#121624] dark:text-zinc-100"
                          >
                            <option value="">Select your enrolled class...</option>
                            {classes.map((cls) => (
                              <option key={cls.id} value={cls.id}>
                                {cls.name}
                                {cls.section ? ` — ${cls.section}` : ""}
                                {cls.academicYear ? ` (${cls.academicYear})` : ""}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      {/* 6. Email Address */}
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-student-email">
                          Email Address <span className="text-rose-500">*</span>
                        </Label>
                        <Input
                          id="reg-student-email"
                          type="email"
                          required
                          autoComplete="email"
                          placeholder="student@institute.edu"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </div>

                      {/* 7. Date of Birth */}
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-student-dob">
                          Date of Birth <span className="text-rose-500">*</span>
                        </Label>
                        <div className="relative">
                          <Calendar className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                          <Input
                            id="reg-student-dob"
                            type="date"
                            required
                            max={todayIso}
                            value={dob}
                            onChange={(e) => setDob(e.target.value)}
                            className="pl-9 font-mono text-sm"
                          />
                        </div>
                      </div>

                      {/* 8. Account Password */}
                      <div className="space-y-1.5">
                        <Label htmlFor="reg-student-password">
                          Account Password <span className="text-rose-500">*</span>
                        </Label>
                        <PasswordInput
                          id="reg-student-password"
                          required
                          minLength={6}
                          autoComplete="new-password"
                          placeholder="Minimum 6 characters"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </div>

                      <Button
                        type="submit"
                        disabled={classes.length === 0}
                        className="w-full"
                        size="lg"
                      >
                        Continue to 5-Pose Face ID Setup
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </form>
                  ) : (
                    /* STUDENT REGISTRATION STEP 2 — LIVE 5-POSE FACE ENROLLMENT */
                    <form onSubmit={handleStudentRegister} className="space-y-4">
                      <div className="flex items-center justify-between text-xs">
                        <button
                          type="button"
                          onClick={() => setStudentStep(1)}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer touch-manipulation"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                          Back to Profile Details
                        </button>
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                          Step 2 of 2: Biometric Face Enrollment
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        Your reference photo and 128-point facial vector are saved
                        securely for exam-day identity checks.
                      </p>

                      <FaceCaptureCard
                        capturedPreview={capturedFace?.photoDataUrl ?? null}
                        onCaptured={(res) => {
                          setError(null);
                          setCapturedFace(res);
                        }}
                        onReset={() => setCapturedFace(null)}
                      />

                      <Button
                        type="submit"
                        disabled={!capturedFace || submitting}
                        className="w-full"
                        size="lg"
                      >
                        {submitting ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Creating Student Account...
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="h-4 w-4" />
                            Complete Student Registration
                          </>
                        )}
                      </Button>
                    </form>
                  )}

                  <div className="border-t border-slate-100 pt-3 dark:border-white/[0.08]">
                    <Button
                      type="button"
                      variant="ghost"
                      size="default"
                      disabled={clearingSession}
                      onClick={handleResetAll}
                      className="min-h-[42px] w-full text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {clearingSession
                        ? "Clearing Session & Cache..."
                        : "Clear Cached Session & Reset Form"}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
