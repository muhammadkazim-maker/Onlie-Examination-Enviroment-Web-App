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
  Sun,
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
import { compressAvatarForStorage } from "@/lib/utils/compress-avatar";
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
import { SafeErrorBoundary } from "@/components/ui/safe-error-boundary";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import {
  fetchPublicClassesPayloadCached,
  getSwrEntry,
  type PublicClassesPayload,
} from "@/lib/client-swr-cache";
import { saveLocalEnrolledFace } from "@/lib/fast-face-engine";
import { saveStudentFaceProfileSync } from "@/lib/proctoring/face-registration-store";
import {
  normalizeEmail,
  validateAndCheckEmailTypo,
} from "@/lib/utils/email-validation";
import {
  DARK_PHOTO_BLOCK_MESSAGE,
  LIGHTING_TIP_TEXT,
  analyzeDataUrlLighting,
} from "@/lib/utils/lighting-check";
import { sanitizeUserError } from "@/lib/utils/safe-error-message";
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

  const [mode, setMode] = React.useState<"login"| "register">("login");
  const [regRole, setRegRole] = React.useState<"student"| "teacher">("student");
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
  "classes-payload");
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
  const [checkingDuplicate, setCheckingDuplicate] = React.useState(false);
  const studentSubmitLockRef = React.useRef(false);
  const [clearingSession, setClearingSession] = React.useState(false);
  const [retryingProfile, setRetryingProfile] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const studentEmailCheck = React.useMemo(() => {
    if (!email.trim()) return null;
    return validateAndCheckEmailTypo(email);
  }, [email]);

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

  const handleModeChange = (next: "login"| "register") => {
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
          : "Unable to sign in. Please check your email and password.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetEmail = (resetEmail || email).trim().toLowerCase();
    if (!isValidEmailFormat(targetEmail)) {
      setError("Enter a valid registered email address to send a reset link.");
      return;
    }
    setResetEmail(targetEmail);
    setResetSending(true);
    setError(null);
    setNotice(null);
    const adminHint =
      "If you don't receive the reset email within 2 minutes (check Spam/Junk too), contact your HES Admin to reset your password instantly.";
    try {
      await resetPassword(targetEmail);
      setNotice(`Reset link requested for ${targetEmail}. ${adminHint}`);
      setForgotOpen(false);
    } catch (err) {
      const raw = err instanceof Error ? err.message : "";
      const isRateLimited = /too many|429|rate/i.test(raw);
      setError(
        isRateLimited
          ? `Too many reset requests right now. ${adminHint}`
          : raw
            ? `${raw} ${adminHint}`
            : `Unable to send password reset email. ${adminHint}`
      );
    } finally {
      setResetSending(false);
    }
  };

  const handleStudentStep1Continue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (checkingDuplicate) return;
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
        fatherPhoneCheck.error || "Enter a valid Father / Guardian Phone Number.");
      return;
    }
    if (!classId.trim()) {
      setError("Select your Student Class before continuing.");
      return;
    }

    const normalizedEmail = normalizeEmail(email);
    setEmail(normalizedEmail);
    const emailCheck = validateAndCheckEmailTypo(normalizedEmail);
    if (!emailCheck.valid) {
      setError(emailCheck.error || "Enter a valid Student Email Address.");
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

    // Server-side pre-signup duplicate check (returns masked email only)
    setCheckingDuplicate(true);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const matchedClass = classes.find((c) => c.id === classId);
      const res = await fetch("/api/auth/check-duplicate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: normalizedEmail,
          name: studentName.trim(),
          classId: classId.trim(),
          className: matchedClass?.name ?? "",
        }),
        signal: controller.signal,
      });
      if (res.status === 400 || res.status === 409) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(
          body.error ||
            "An account with similar details already exists. Please sign in instead."
        );
        return;
      }
    } catch {
      // Allow continuing on transient network timeout; register-profile re-validates server-side.
    } finally {
      window.clearTimeout(timeoutId);
      setCheckingDuplicate(false);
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
      setError(sanitizeUserError(err, "auth"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleStudentRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (studentSubmitLockRef.current || submitting) return;
    if (!isConfigured) {
      setError("Please configure Firebase environment variables first.");
      return;
    }
    if (!capturedFace) {
      setError("Complete 5-pose live Face ID verification before submitting.");
      return;
    }

    const normalizedEmail = normalizeEmail(email);
    setEmail(normalizedEmail);
    const emailCheck = validateAndCheckEmailTypo(normalizedEmail);
    if (!emailCheck.valid) {
      setError(emailCheck.error || "Enter a valid Student Email Address.");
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

    studentSubmitLockRef.current = true;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      if (capturedFace.photoDataUrl) {
        const lighting = await analyzeDataUrlLighting(capturedFace.photoDataUrl);
        if (lighting.status === "too_dark") {
          setCapturedFace(null);
          setError(DARK_PHOTO_BLOCK_MESSAGE);
          return;
        }
      }

      // Descriptor extraction already ran on the clean canvas; compress only the saved avatar.
      const compressedPhotoDataUrl = capturedFace.photoDataUrl
        ? await compressAvatarForStorage(capturedFace.photoDataUrl, 256, 0.72)
        : "";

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
        email: normalizedEmail,
        password,
        photoDataUrl: compressedPhotoDataUrl || capturedFace.photoDataUrl,
        faceDescriptor: capturedFace.faceDescriptor,
      });

      const savedPhoto = compressedPhotoDataUrl || capturedFace.photoDataUrl;
      if (savedPhoto) {
        const registeredAt = capturedFace.registeredAt ?? Date.now();
        saveLocalEnrolledFace(created.uid, {
          photoDataUrl: savedPhoto,
          faceDescriptor: capturedFace.faceDescriptor,
          confidence: capturedFace.confidence,
          poses: capturedFace.poses,
          neutralBaseline: capturedFace.neutralBaseline,
        });
        saveStudentFaceProfileSync(created.uid, {
          photoDataUrl: savedPhoto,
          referenceFacePhoto: savedPhoto,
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
      setError(sanitizeUserError(err, "auth"));
    } finally {
      studentSubmitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const todayIso = getLocalTodayIso();

  return (
    <div className="portal-shell min-h-screen min-h-[100dvh] flex flex-col bg-background pt-3 sm:pt-4 text-foreground portal-safe-bottom">
      {/* Curved Frosted Floating Pill Navbar */}
      <header className="pointer-events-none sticky top-[calc(env(safe-area-inset-top,0px)+0.75rem)] sm:top-[calc(env(safe-area-inset-top,0px)+1rem)] z-40 px-3 sm:px-6 lg:px-8 before:pointer-events-none before:absolute before:inset-x-0 before:top-[calc(-1*(env(safe-area-inset-top,0px)+1.5rem))] before:bottom-1/2 before:bg-gradient-to-b before:from-background before:via-background/92 before:to-transparent">
        <div className="pointer-events-auto relative mx-auto flex min-h-[58px] max-w-7xl items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white/85 px-4 py-2 shadow-[var(--shadow-floating)] floating-nav-glass dark:border-slate-800/80 dark:bg-[#0A101D]/85 sm:min-h-[62px] sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-blue-200/80 bg-white p-0.5 dark:border-blue-500/30">
              <Image
                src="/assets/exam-logo.jpg"
                alt="HES Examination System logo"
                width={36}
                height={36}
                unoptimized
                priority
                className="h-full w-full rounded-[8px] object-contain"
              />
            </div>
            <span className="portal-display truncate text-base font-bold tracking-[-0.02em] text-foreground sm:hidden">
              HES Exam
            </span>
            <span className="portal-display hidden truncate text-base font-bold tracking-[-0.02em] text-foreground sm:inline">
              HES Examination System
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <HelpSupportButton />
            <ThemeToggle className="h-11 w-11 min-h-[44px] min-w-[44px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] rounded-[10px]" />
          </div>
        </div>
      </header>

      <main className="mx-auto grid w-full min-w-0 max-w-7xl flex-1 grid-cols-1 gap-8 px-4 pt-8 pb-[calc(6rem+env(safe-area-inset-bottom,0px))] sm:px-6 sm:pb-12 lg:grid-cols-12 lg:items-stretch lg:gap-10 lg:px-8 lg:py-10">
        {/* Left Brand Panel (Midnight Navy Surface) */}
        <section className="flex min-w-0 flex-col justify-between gap-8 rounded-[20px] border border-blue-500/20 bg-nav p-6 text-nav-foreground shadow-[var(--shadow-floating)] sm:p-8 lg:col-span-6 lg:p-10">
          <div className="space-y-5">
            <div className="inline-flex items-center gap-2 rounded-[8px] border border-blue-500/40 bg-blue-600/20 px-3 py-1 text-xs font-semibold text-sky-300">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>HES Examination System</span>
            </div>

            <div className="space-y-3">
              <h1 className="portal-display text-balance text-2xl sm:text-[32px] lg:text-4xl font-bold leading-tight tracking-[-0.025em] text-white">
                Fair, scheduled exams built for focused classrooms.
              </h1>
              <p className="max-w-lg text-sm sm:text-base leading-relaxed text-nav-foreground/90">
                Enroll students into verified class cohorts, deliver timed assessments
                with automatic saving, confirm identity before entry, and review complete
                subject records in one calm workspace.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            {[
              {
                icon: BookOpenCheck,
                title: "Timed Exam Delivery",
                desc: "Scheduled windows with continuous local and server answer saving.",
              },
              {
                icon: ScanFace,
                title: "Identity Verification",
                desc: "Five-angle baseline photo check confirms the right student enters.",
              },
              {
                icon: Eye,
                title: "Quiet Proctoring",
                desc: "Consistent focus monitoring keeps remote and campus exams fair.",
              },
              {
                icon: BarChart3,
                title: "Structured Records",
                desc: "Subject-level analytics and printable Grand Reports per class.",
              },
            ].map((item) => (
              <div
                key={item.title}
                className="flex min-w-0 items-start gap-3 rounded-[14px] border border-nav-border bg-nav-hover/60 p-4">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-blue-500/30 bg-blue-600/15 text-sky-300">
                  <item.icon className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-white">
                    {item.title}
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-nav-muted">
                    {item.desc}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Right Sign-In & Registration Form */}
        <section className="flex min-w-0 flex-col justify-center lg:col-span-6">
          <div className="mx-auto w-full max-w-lg space-y-4">
            {!isConfigured && <SetupBanner />}

            <SafeErrorBoundary
              title="Sign-In Screen Interrupted"
              description="Something interrupted the sign-in form on your device. Please reload the page to try again."
            >
            {profile ? (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <CheckCircle2 className="h-5 w-5 text-success"/>
                    Signed in as {profile.name}
                  </CardTitle>
                  <CardDescription>
                    Role: <strong className="capitalize text-foreground">{profile.role}</strong> ·{" "}
                    {profile.email}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 sm:flex-row">
                  <Button
                    className="flex-1" onClick={() => router.push(getPostAuthDestination(profile))}
                  >
                    Continue to Portal
                    <ArrowRight className="h-4 w-4"/>
                  </Button>
                  <Button variant="outline" onClick={signOut}>
                    Sign Out
                  </Button>
                </CardContent>
              </Card>
            ) : firebaseUser ? (
              <Card className="border-warning-border">
                <CardHeader className="space-y-2">
                  <CardTitle className="text-xl">
                    Unable to Load Account Profile
                  </CardTitle>
                  <CardDescription className="text-sm leading-relaxed">
                    Signed in as{" "}
                    <span className="font-medium text-foreground">
                      {firebaseUser.email || firebaseUser.uid}
                    </span>
                    . Your stored role and portal permissions could not be loaded automatically.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="rounded-[10px] border border-warning-border bg-warning-soft p-3.5 text-xs leading-relaxed text-warning-text">
                    {profileError ||
                    "No registered profile record was returned for this account. Retry loading your profile or sign out to switch accounts."}
                  </div>

                  <div className="flex flex-col gap-2.5 sm:flex-row">
                    <Button
                      type="button" disabled={retryingProfile || clearingSession}
                      onClick={async () => {
                        setRetryingProfile(true);
                        try {
                          await refreshProfile();
                        } finally {
                          setRetryingProfile(false);
                        }
                      }}
                      className="min-h-[44px] flex-1 whitespace-nowrap">
                      {retryingProfile ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin"/>
                          Retrying...
                        </>
                      ) : (
                        <>
                          <RotateCcw className="h-4 w-4"/>
                          Retry Session
                        </>
                      )}
                    </Button>
                    <Button
                      type="button" variant="outline" disabled={clearingSession || retryingProfile}
                      onClick={handleResetAll}
                      className="min-h-[44px] whitespace-nowrap">
                      {clearingSession ? "Signing Out..." : "Sign Out"}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <Card className="shadow-[var(--shadow-floating)]">
                <CardHeader className="space-y-4 pb-4">
                  <div className="space-y-1">
                    <CardTitle className="text-xl">
                      {mode === "login" ? "Sign In to HES Examination System" : "Create Your Account"}
                    </CardTitle>
                    <CardDescription>
                      {mode === "login" ? "Enter your email and password to open your dashboard" : "Choose Student Portal or Teacher Portal to register"}
                    </CardDescription>
                  </div>

                  {/* Mode Switcher: Sign In vs Create Account */}
                  <div className="flex rounded-[10px] border border-border bg-muted p-1">
                    <button
                      type="button"
                      onClick={() => handleModeChange("login")}
                      className={`min-h-[42px] flex-1 rounded-[8px] py-2 text-sm font-semibold whitespace-nowrap transition-[transform,background-color,color,box-shadow] duration-[180ms] active:scale-[0.98] cursor-pointer touch-manipulation ${
                        mode === "login"
                          ? "bg-gradient-to-r from-blue-600 to-sky-500 text-white shadow-md shadow-blue-600/20"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => handleModeChange("register")}
                      className={`min-h-[42px] flex-1 rounded-[8px] py-2 text-sm font-semibold whitespace-nowrap transition-[transform,background-color,color,box-shadow] duration-[180ms] active:scale-[0.98] cursor-pointer touch-manipulation ${
                        mode === "register"
                          ? "bg-gradient-to-r from-blue-600 to-sky-500 text-white shadow-md shadow-blue-600/20"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      Create Account
                    </button>
                  </div>

                  {mode === "register" && (
                    <Tabs value={regRole} onValueChange={handleRoleTabChange}>
                      <TabsList className="grid h-auto w-full grid-cols-2 p-1">
                        <TabsTrigger
                          value="student" className="min-h-[42px] gap-1.5 py-2 whitespace-nowrap">
                          <GraduationCap className="h-4 w-4 shrink-0"/>
                          <span>Student Portal</span>
                        </TabsTrigger>
                        <TabsTrigger
                          value="teacher" className="min-h-[42px] gap-1.5 py-2 whitespace-nowrap">
                          <UserCheck className="h-4 w-4 shrink-0"/>
                          <span>Teacher Portal</span>
                        </TabsTrigger>
                      </TabsList>
                    </Tabs>
                  )}
                </CardHeader>

                <CardContent className="space-y-4">
                  {notice && (
                    <div
                      role="status" className="rounded-[10px] border border-success-border bg-success-soft px-3.5 py-2.5 text-xs font-medium text-success-text">
                      {notice}
                    </div>
                  )}

                  {error && (
                    <div
                      role="alert" className="rounded-[10px] border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger-text">
                      {error}
                    </div>
                  )}

                  {mode === "login" ? (
                    forgotOpen ? (
                      <form key="forgot-form" onSubmit={handleForgotPassword} className="space-y-4">
                        <div className="space-y-1.5">
                          <Label htmlFor="reset-email">
                            Registered Email Address <span className="text-danger-text">*</span>
                          </Label>
                          <div className="relative">
                            <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"/>
                            <Input
                              id="reset-email" type="email" required
                              inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                              autoComplete="email"
                              placeholder="you@institute.edu" value={resetEmail || email}
                              onChange={(e) => setResetEmail(e.target.value)}
                              className="pl-9"/>
                          </div>
                        </div>

                        <div className="flex flex-col gap-2 sm:flex-row">
                          <Button
                            type="submit" disabled={resetSending}
                            className="flex-1">
                            {resetSending ? (
                              <>
                                <Loader2 className="h-4 w-4 animate-spin"/>
                                Sending Reset Link...
                              </>
                            ) : (
                            "Send Password Reset Email")}
                          </Button>
                          <Button
                            type="button" variant="outline" onClick={() => setForgotOpen(false)}
                          >
                            Back to Sign In
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <form key="login-form" onSubmit={handleLoginSubmit} className="space-y-4">
                        <div className="space-y-1.5">
                          <Label htmlFor="login-email">
                            Email Address <span className="text-danger-text">*</span>
                          </Label>
                          <div className="relative">
                            <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"/>
                            <Input
                              id="login-email" type="email" required
                              inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                              autoComplete="email" placeholder="you@institute.edu" value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              className="pl-9"/>
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <Label htmlFor="login-password">
                              Password <span className="text-danger-text">*</span>
                            </Label>
                            <button
                              type="button" onClick={() => {
                                setResetEmail(email);
                                setForgotOpen(true);
                                setError(null);
                              }}
                              className="rounded-[6px] px-1.5 py-1 text-xs font-semibold text-primary transition-colors hover:underline cursor-pointer touch-manipulation">
                              Forgot password?
                            </button>
                          </div>
                          <PasswordInput
                            id="login-password" required
                            autoComplete="current-password" placeholder="Enter your password" value={password}
                            onChange={(e) => setPassword(e.target.value)}
                          />
                        </div>

                        <Button
                          type="submit" disabled={submitting}
                          className="w-full" size="lg">
                          {submitting ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin"/>
                              Signing In...
                            </>
                          ) : (
                            <>
                              <Lock className="h-4 w-4"/>
                              Sign In
                            </>
                          )}
                        </Button>

                        {loading && (
                          <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
                            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                            <span>Checking for an existing session...</span>
                          </p>
                        )}
                      </form>
                    )
                  ) : regRole === "teacher" ? (
                    <form key="teacher-reg-form" onSubmit={handleTeacherRegister} className="space-y-3.5">
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        New faculty accounts await administrator approval before access to exam creation and records is enabled.
                      </p>

                      <div className="space-y-1.5">
                        <Label htmlFor="reg-teacher-name">
                          Teacher Name <span className="text-danger-text">*</span>
                        </Label>
                        <Input
                          id="reg-teacher-name" required
                          placeholder="Prof. Ayesha Khan" value={teacherName}
                          onChange={(e) => setTeacherName(e.target.value)}
                        />
                      </div>

                      <PhoneInputField
                        id="reg-teacher-phone" label="Phone Number" value={teacherPhone}
                        country={teacherPhoneCountry}
                        onValueChange={setTeacherPhone}
                        onCountryChange={setTeacherPhoneCountry}
                      />

                      <SubjectChipInput
                        id="reg-teacher-subjects" label="Subjects" subjects={teacherSubjects}
                        suggestions={schoolSubjects}
                        onChange={setTeacherSubjects}
                      />

                      <div className="space-y-1.5">
                        <Label htmlFor="reg-teacher-email">
                          Email Address <span className="text-danger-text">*</span>
                        </Label>
                        <Input
                          id="reg-teacher-email" type="email" required
                          inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                          autoComplete="email" placeholder="faculty@institute.edu" value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="reg-teacher-password">
                          Password <span className="text-danger-text">*</span>
                        </Label>
                        <PasswordInput
                          id="reg-teacher-password" required
                          minLength={6}
                          autoComplete="new-password" placeholder="Minimum 6 characters" value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </div>

                      <Button
                        type="submit" disabled={submitting}
                        className="w-full" size="lg">
                        {submitting ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin"/>
                            Submitting Teacher Application...
                          </>
                        ) : (
                          <>
                            <UserCheck className="h-4 w-4"/>
                            Submit Teacher Registration
                          </>
                        )}
                      </Button>
                    </form>
                  ) : studentStep === 1 ? (
                    <form key="student-step1-form" onSubmit={handleStudentStep1Continue} className="space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="font-semibold text-primary">
                          Step 1 of 2 · Student Details
                        </span>
                        <span>Next: 5-Angle Photo Setup</span>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="reg-student-name">
                          Student Full Name <span className="text-danger-text">*</span>
                        </Label>
                        <Input
                          id="reg-student-name" required
                          placeholder="Muhammad Ali" value={studentName}
                          onChange={(e) => setStudentName(e.target.value)}
                        />
                      </div>

                      <PhoneInputField
                        id="reg-student-phone" label="Student Phone Number" value={studentPhone}
                        country={studentPhoneCountry}
                        onValueChange={setStudentPhone}
                        onCountryChange={setStudentPhoneCountry}
                      />

                      <div className="space-y-1.5">
                        <Label htmlFor="reg-father-name">
                          Father / Guardian Name <span className="text-danger-text">*</span>
                        </Label>
                        <Input
                          id="reg-father-name" required
                          placeholder="Tariq Mahmood" value={fatherName}
                          onChange={(e) => setFatherName(e.target.value)}
                        />
                      </div>

                      <PhoneInputField
                        id="reg-father-phone" label="Father / Guardian Phone Number" value={fatherPhone}
                        country={fatherPhoneCountry}
                        onValueChange={setFatherPhone}
                        onCountryChange={setFatherPhoneCountry}
                      />

                      <SearchableClassPicker
                        id="reg-student-class"
                        label="Student Class"
                        classes={classes}
                        loading={classesLoading}
                        value={classId}
                        disabled={submitting}
                        error={Boolean(error && !classId.trim() && /class/i.test(error))}
                        onChange={(nextId) => {
                          setClassId(nextId);
                          setError(null);
                        }}
                      />

                      <div className="space-y-1.5">
                        <Label htmlFor="reg-student-email">
                          Email Address <span className="text-danger-text">*</span>
                        </Label>
                        <Input
                          id="reg-student-email" type="email" required
                          inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                          autoComplete="email" placeholder="student@gmail.com" value={email}
                          onChange={(e) => {
                            setEmail(e.target.value);
                            setError(null);
                          }}
                          onBlur={() => {
                            if (email.trim()) setEmail(normalizeEmail(email));
                          }}
                        />
                        {studentEmailCheck &&
                          !studentEmailCheck.valid &&
                          (studentEmailCheck.reason === "typo_domain" ||
                            studentEmailCheck.reason === "double_domain") && (
                            <div
                              role="alert"
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200"
                            >
                              <span className="min-w-0 leading-snug">
                                {studentEmailCheck.error}
                              </span>
                              {studentEmailCheck.suggestedEmail && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEmail(studentEmailCheck.suggestedEmail!);
                                    setError(null);
                                  }}
                                  className="shrink-0 rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 cursor-pointer"
                                >
                                  Fix to @{studentEmailCheck.suggestedDomain || "gmail.com"}
                                </button>
                              )}
                            </div>
                          )}
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="reg-student-dob">
                          Date of Birth <span className="text-danger-text">*</span>
                        </Label>
                        <div className="relative">
                          <Calendar className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"/>
                          <Input
                            id="reg-student-dob" type="date" required
                            max={todayIso}
                            value={dob}
                            onChange={(e) => setDob(e.target.value)}
                            className="pl-9 font-mono text-base sm:text-sm tabular-nums"/>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="reg-student-password">
                          Account Password <span className="text-danger-text">*</span>
                        </Label>
                        <PasswordInput
                          id="reg-student-password" required
                          minLength={6}
                          autoComplete="new-password" placeholder="Minimum 6 characters" value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </div>

                      <Button
                        type="submit"
                        disabled={
                          classes.length === 0 ||
                          checkingDuplicate ||
                          Boolean(
                            studentEmailCheck &&
                              (studentEmailCheck.reason === "typo_domain" ||
                                studentEmailCheck.reason === "double_domain")
                          )
                        }
                        className="w-full" size="lg">
                        {checkingDuplicate ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin"/>
                            Checking Account Details...
                          </>
                        ) : (
                          <>
                            Continue to Live Face ID Setup
                            <ArrowRight className="h-4 w-4"/>
                          </>
                        )}
                      </Button>
                    </form>
                  ) : (
                    <form key="student-step2-form" onSubmit={handleStudentRegister} className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <button
                          type="button" onClick={() => setStudentStep(1)}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-[8px] px-2 font-semibold text-muted-foreground hover:text-foreground cursor-pointer touch-manipulation">
                          <ArrowLeft className="h-3.5 w-3.5"/>
                          Back to Profile Details
                        </button>
                        <span className="font-semibold text-primary">
                          Step 2 of 2 · Face ID Enrollment
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-muted-foreground">
                        Your verification baseline photo is stored securely for exam-day check-in.
                      </p>

                      <div className="flex w-full max-w-full items-start gap-2.5 overflow-hidden break-words rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
                        <Sun className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                        <span className="min-w-0 flex-1 break-words">{LIGHTING_TIP_TEXT}</span>
                      </div>

                      <FaceCaptureCard
                        capturedPreview={capturedFace?.photoDataUrl ?? null}
                        onCaptured={(res) => {
                          setError(null);
                          void analyzeDataUrlLighting(res.photoDataUrl).then(
                            (lighting) => {
                              if (lighting.status === "too_dark") {
                                setCapturedFace(null);
                                setError(DARK_PHOTO_BLOCK_MESSAGE);
                                return;
                              }
                              setCapturedFace(res);
                            }
                          );
                        }}
                        onReset={() => {
                          setError(null);
                          setCapturedFace(null);
                        }}
                      />

                      <Button
                        type="submit"
                        variant={capturedFace ? "success" : "default"}
                        disabled={!capturedFace || submitting}
                        className="min-h-[48px] w-full transition-colors active:scale-[0.99]"
                        size="lg"
                      >
                        {submitting ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin"/>
                            Creating Student Account...
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="h-4 w-4"/>
                            Complete Student Registration
                          </>
                        )}
                      </Button>
                    </form>
                  )}

                  <div className="border-t border-border pt-3">
                    <Button
                      type="button" variant="ghost" size="default" disabled={clearingSession}
                      onClick={handleResetAll}
                      className="min-h-[42px] w-full text-xs text-muted-foreground hover:text-foreground">
                      <RotateCcw className="h-3.5 w-3.5"/>
                      {clearingSession
                        ? "Clearing Session & Cache..." : "Clear Cached Session & Reset Form"}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}
            </SafeErrorBoundary>
          </div>
        </section>
      </main>
    </div>
  );
}
