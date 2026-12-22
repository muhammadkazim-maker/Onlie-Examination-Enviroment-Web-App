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
import {
  SearchableClassPicker,
  type ClassPickerOption,
} from "@/components/shared/searchable-class-picker";
import { SetupBanner } from "@/components/shared/setup-banner";
import { SubjectChipInput } from "@/components/shared/subject-chip-input";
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
import {
  fetchPublicClassesPayloadCached,
  getSwrEntry,
  type PublicClassesPayload,
} from "@/lib/client-swr-cache";
import { saveLocalEnrolledFace } from "@/lib/fast-face-engine";
import { saveStudentFaceProfileSync } from "@/lib/proctoring/face-registration-store";
import {
  isValidEmailFormat,
  normalizePhoneToE164,
  normalizeSubjectList,
  validateDateOfBirth,
} from "@/lib/validation";

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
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

  // Shared credentials (preserved across recoverable validation/auth errors)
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

  // Live classes and school subject suggestions from /api/classes (SWR cached)
  const cachedClassesPayload = getSwrEntry<PublicClassesPayload>(
    "public",
    "classes-payload"
  );
  const [classes, setClasses] = React.useState<ClassPickerOption[]>(
    () => (cachedClassesPayload?.classes as ClassPickerOption[] | undefined) ?? []
  );
  const [schoolSubjects, setSchoolSubjects] = React.useState<string[]>(
    () => cachedClassesPayload?.subjects ?? []
  );
  const [classesLoading, setClassesLoading] = React.useState(
    () => !cachedClassesPayload
  );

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
    fetchPublicClassesPayloadCached({ force: Boolean(cachedClassesPayload) })
      .then((payload) => {
        if (!active) return;
        setClasses(payload.classes as ClassPickerOption[]);
        setSchoolSubjects(payload.subjects);
      })
      .catch(() => {
        // Non-fatal in unconfigured environments
      })
      .finally(() => {
        if (active) setClassesLoading(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      setError("Enter Father / Guardian Name (at least 2 characters).");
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
      setError("Enter a valid Email Address.");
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

    if (
      !sPhone.valid ||
      !sPhone.e164 ||
      !fPhone.valid ||
      !fPhone.e164 ||
      !dobRes.valid ||
      !dobRes.isoDate
    ) {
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

  const todayIso = getLocalTodayIso();

  return (
    <div className="portal-shell min-h-[100dvh] flex flex-col bg-gradient-to-br from-slate-50 via-white to-indigo-50/45 portal-safe-bottom dark:bg-black dark:from-black dark:via-[#020307] dark:to-[#070b17]">
      {/* Unified Curved Frosted-Glass Floating Pill Top Bar */}
      <div className="pointer-events-none sticky top-0 z-40 px-3 pt-3 sm:px-6 sm:pt-4 portal-safe-top">
        <header className="pointer-events-auto floating-nav-glass mx-auto flex min-h-[56px] max-w-4xl items-center justify-between gap-2 rounded-2xl border border-slate-200/80 bg-white/85 px-3.5 py-2 shadow-[0_12px_32px_-14px_rgba(15,23,42,0.16),0_1px_2px_rgba(15,23,42,0.04)] transition-[box-shadow,border-color,background-color] duration-200 sm:min-h-[60px] sm:rounded-full sm:px-5 dark:border-zinc-800 dark:bg-zinc-950/85 dark:shadow-[0_16px_40px_-16px_rgba(0,0,0,0.92),inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-slate-200/90 bg-white p-0.5 shadow-xs dark:border-zinc-700/80">
              <Image
                src="/assets/exam-logo.jpg"
                alt="Online Examination System logo"
                width={36}
                height={36}
                unoptimized
                priority
                className="h-full w-full rounded-full object-contain"
              />
            </div>
            <span className="portal-display truncate text-sm font-bold tracking-tight text-slate-900 dark:text-white sm:text-base">
              Online Examination System
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <HelpSupportButton />
            <ThemeToggle className="h-10 w-10 min-h-[40px] min-w-[40px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] rounded-full" />
          </div>
        </header>
      </div>

      <main className="page-enter mx-auto flex w-full min-w-0 max-w-7xl flex-1 flex-col justify-start gap-8 px-4 pt-6 pb-10 sm:px-6 sm:pt-8 lg:grid lg:grid-cols-12 lg:items-center lg:gap-12 lg:px-8 lg:py-10">
        {/* Left Academic Overview & School Highlights */}
        <section className="min-w-0 space-y-6 lg:col-span-6">
          <p className="inline-flex items-center gap-2 text-xs font-semibold tracking-tight text-indigo-700 dark:text-indigo-300">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>Institutional Assessment Portal</span>
          </p>

          <div className="space-y-3">
            <h1 className="portal-display text-balance text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-4xl lg:text-5xl">
              Fair, scheduled exams built for{" "}
              <span className="bg-gradient-to-r from-indigo-600 via-blue-600 to-teal-500 bg-clip-text text-transparent dark:from-indigo-400 dark:via-blue-400 dark:to-teal-300">
                every classroom.
              </span>
            </h1>
            <p className="max-w-xl text-sm leading-relaxed text-slate-600 dark:text-zinc-400 sm:text-base">
              Enroll students into verified class cohorts, manage timed exam
              windows with automatic saving, confirm student identity before
              entry, and review subject-wise Grand Reports in one place.
            </p>
          </div>

          <div className="stagger-grid grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            {[
              {
                icon: BookOpenCheck,
                title: "Smart Assessment Delivery",
                desc: "Clear scheduled start and closing windows with continuous answer saving.",
              },
              {
                icon: ScanFace,
                title: "Verified Student Identity",
                desc: "Guided five-angle photo enrollment confirms the right student begins each exam.",
              },
              {
                icon: Eye,
                title: "Fair Proctored Testing",
                desc: "Quiet examination monitoring keeps remote and classroom assessments fair.",
              },
              {
                icon: BarChart3,
                title: "Instant Academic Reports",
                desc: "Complete subject-by-subject scorecards and Grand Records for every class.",
              },
            ].map((item) => (
              <div
                key={item.title}
                className="card-hover-lift flex min-w-0 items-start gap-3 rounded-2xl border border-slate-200/85 bg-white/95 p-4 dark:border-zinc-800 dark:bg-[#0A0D16]"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-200/70 bg-gradient-to-br from-indigo-50 to-teal-50 text-indigo-600 dark:border-indigo-500/30 dark:from-indigo-500/20 dark:to-teal-500/15 dark:text-indigo-300">
                  <item.icon className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-zinc-50">
                    {item.title}
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
                    {item.desc}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Right Unified Sign-In & Role Registration Card */}
        <section className="min-w-0 lg:col-span-6">
          <div className="mx-auto w-full max-w-xl space-y-4">
            {!isConfigured && <SetupBanner />}

            {loading ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center py-16">
                  <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
                  <p className="mt-3 text-sm text-slate-500 dark:text-zinc-400">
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
              <Card className="border-slate-200/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_20px_50px_-24px_rgba(15,23,42,0.18)] dark:border-white/[0.10] dark:bg-[#0A0D16] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_24px_60px_-26px_rgba(0,0,0,0.95)]">
                <CardHeader className="space-y-4 pb-4">
                  <div className="space-y-1">
                    <CardTitle className="portal-display text-xl">
                      {mode === "login"
                        ? "Sign In to Your Portal"
                        : "Create Your Account"}
                    </CardTitle>
                    <CardDescription>
                      {mode === "login"
                        ? "Enter your email and password to open your dashboard"
                        : "Choose Student Portal or Teacher Portal to register"}
                    </CardDescription>
                  </div>

                  {/* Mode Switcher: Sign In vs Create Account */}
                  <div className="flex rounded-xl border border-slate-200 bg-slate-100/80 p-1 dark:border-white/[0.10] dark:bg-[#121624]">
                    <button
                      type="button"
                      onClick={() => handleModeChange("login")}
                      className={`min-h-[44px] flex-1 rounded-lg py-2 text-xs font-semibold whitespace-nowrap transition-[transform,background-color,color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.97] cursor-pointer touch-manipulation ${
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
                      className={`min-h-[44px] flex-1 rounded-lg py-2 text-xs font-semibold whitespace-nowrap transition-[transform,background-color,color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.97] cursor-pointer touch-manipulation ${
                        mode === "register"
                          ? "bg-white text-indigo-600 shadow-xs dark:bg-[#1C2236] dark:text-indigo-300 dark:ring-1 dark:ring-white/10"
                          : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                      }`}
                    >
                      Create Account
                    </button>
                  </div>

                  {/* Portal selector shown ONLY in Create Account (never lists Admin) */}
                  {mode === "register" && (
                    <Tabs value={regRole} onValueChange={handleRoleTabChange}>
                      <TabsList className="grid h-auto w-full grid-cols-2 p-1">
                        <TabsTrigger
                          value="student"
                          className="min-h-[44px] gap-1.5 py-2 whitespace-nowrap"
                        >
                          <GraduationCap className="h-4 w-4 shrink-0" />
                          <span>Student Portal</span>
                        </TabsTrigger>
                        <TabsTrigger
                          value="teacher"
                          className="min-h-[44px] gap-1.5 py-2 whitespace-nowrap"
                        >
                          <UserCheck className="h-4 w-4 shrink-0" />
                          <span>Teacher Portal</span>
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

                  {/* UNIFIED SIGN IN FORM (no camera banner, auto-routes by stored DB role) */}
                  {mode === "login" ? (
                    forgotOpen ? (
                      <form key="forgot-form" onSubmit={handleForgotPassword} className="tab-enter space-y-4">
                        <div className="space-y-1.5">
                          <Label htmlFor="reset-email">
                            Registered Email Address <span className="text-rose-500">*</span>
                          </Label>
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
                      <form key="login-form" onSubmit={handleLoginSubmit} className="tab-enter space-y-4">
                        <div className="space-y-1.5">
                          <Label htmlFor="login-email">
                            Email Address <span className="text-rose-500">*</span>
                          </Label>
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
                          <div className="flex items-center justify-between gap-2">
                            <Label htmlFor="login-password">
                              Password <span className="text-rose-500">*</span>
                            </Label>
                            <button
                              type="button"
                              onClick={() => {
                                setResetEmail(email);
                                setForgotOpen(true);
                                setError(null);
                              }}
                              className="rounded-md px-1.5 py-1 text-xs font-medium text-indigo-600 transition-[transform,colors] duration-150 hover:underline active:scale-[0.97] dark:text-indigo-400 cursor-pointer touch-manipulation"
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
                    /* TEACHER REGISTRATION — EXACT 5-FIELD ORDER */
                    <form key="teacher-reg-form" onSubmit={handleTeacherRegister} className="tab-enter space-y-3.5">
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
                        New faculty accounts await administrator approval before access to exam creation and records is enabled.
                      </p>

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
                        suggestions={schoolSubjects}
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
                    <form key="student-step1-form" onSubmit={handleStudentStep1Continue} className="tab-enter space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-zinc-400">
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                          Step 1 of 2 · Student Details
                        </span>
                        <span>Next: 5-Angle Photo Setup</span>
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

                      {/* 5. Student Class (Searchable real class picker) */}
                      <SearchableClassPicker
                        id="reg-student-class"
                        label="Student Class"
                        classes={classes}
                        loading={classesLoading}
                        value={classId}
                        onChange={(nextId) => {
                          setClassId(nextId);
                          setError(null);
                        }}
                      />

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
                            className="pl-9 font-mono text-sm tabular-nums"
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
                        Continue to Live Face ID Setup
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </form>
                  ) : (
                    /* STUDENT REGISTRATION STEP 2 — PRESERVED 5-POSE LIVE FACE ENROLLMENT */
                    <form key="student-step2-form" onSubmit={handleStudentRegister} className="tab-enter space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => setStudentStep(1)}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 font-medium text-slate-600 transition-[transform,colors] duration-150 hover:text-slate-900 active:scale-[0.97] dark:text-zinc-400 dark:hover:text-white cursor-pointer touch-manipulation"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                          Back to Profile Details
                        </button>
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                          Step 2 of 2 · Face ID Enrollment
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
                        Your verification baseline photo is stored securely for exam-day check-in.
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
                      className="min-h-[42px] w-full text-xs text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100"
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
