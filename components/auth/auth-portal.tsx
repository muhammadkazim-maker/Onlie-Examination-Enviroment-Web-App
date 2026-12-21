"use client";

import * as React from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  Eye,
  GraduationCap,
  Loader2,
  Lock,
  Radio,
  RotateCcw,
  ScanFace,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import {
  FaceCaptureCard,
  type FaceCaptureResult,
} from "@/components/auth/face-capture-card";
import { HelpSupportButton } from "@/components/shared/help-support-button";
import { SetupBanner } from "@/components/shared/setup-banner";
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
import { saveLocalEnrolledFace } from "@/lib/fast-face-engine";
import { saveStudentFaceProfileSync } from "@/lib/proctoring/face-registration-store";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import {
  getCameraPermissionStatus,
  requestCameraStream,
  type CameraPermissionState,
} from "@/lib/proctoring/media";
import type { UserRole } from "@/types/exam";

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
    signOut,
    clearLocalSession,
  } = useAuth();

  const [role, setRole] = React.useState<UserRole>("student");
  const [mode, setMode] = React.useState<"login" | "register">("login");
  const [studentStep, setStudentStep] = React.useState<1 | 2>(1);

  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [instituteId, setInstituteId] = React.useState("");
  const [capturedFace, setCapturedFace] =
    React.useState<FaceCaptureResult | null>(null);

  const [submitting, setSubmitting] = React.useState(false);
  const [clearingSession, setClearingSession] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [cameraPermission, setCameraPermission] =
    React.useState<CameraPermissionState>("unknown");
  const [requestingCamera, setRequestingCamera] = React.useState(false);
  const [cameraError, setCameraError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    void getCameraPermissionStatus().then((status) => {
      if (active) setCameraPermission(status);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleRequestCameraPermission = React.useCallback(async (): Promise<boolean> => {
    setRequestingCamera(true);
    setCameraError(null);
    try {
      const stream = await requestCameraStream();
      stream.getTracks().forEach((t) => t.stop());
      setCameraPermission("granted");
      return true;
    } catch (err) {
      setCameraPermission("denied");
      setCameraError(
        err instanceof Error
          ? err.message
          : "Camera access denied. Allow camera permission in browser settings."
      );
      return false;
    } finally {
      setRequestingCamera(false);
    }
  }, []);

  const handleResetAll = React.useCallback(async () => {
    setClearingSession(true);
    setError(null);
    setNotice(null);
    try {
      await clearLocalSession();
      setName("");
      setEmail("");
      setPassword("");
      setInstituteId("");
      setCapturedFace(null);
      setStudentStep(1);
      setNotice("Browser session, Firebase IndexedDB cache, and form fields cleared.");
    } finally {
      setClearingSession(false);
    }
  }, [clearLocalSession]);

  const urlResetDoneRef = React.useRef(false);

  React.useEffect(() => {
    if (urlResetDoneRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("reset") !== "1") return;
    urlResetDoneRef.current = true;
    clearLocalSession().then(() => {
      setName("");
      setEmail("");
      setPassword("");
      setInstituteId("");
      setCapturedFace(null);
      setStudentStep(1);
      setError(null);
      setNotice("Browser session, Firebase IndexedDB cache, and form fields cleared.");
    });
  }, [clearLocalSession]);

  React.useEffect(() => {
    if (!loading && profile) {
      router.replace(profile.role === "teacher" ? "/teacher" : "/student");
    }
  }, [loading, profile, router]);

  const resetMessages = () => {
    setError(null);
  };

  const handleRoleChange = (nextRole: string) => {
    setRole(nextRole as UserRole);
    setStudentStep(1);
    setError(null);
  };

  const handleModeChange = (nextMode: "login" | "register") => {
    setMode(nextMode);
    setStudentStep(1);
    setError(null);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfigured) {
      setError("Please configure Firebase keys in .env.local first.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);

    // Trigger mobile/desktop browser camera permission right inside the user tap gesture on Student Sign In
    if (role === "student" && cameraPermission !== "granted") {
      await handleRequestCameraPermission();
    }

    try {
      const userProfile = await signIn(email, password, role);
      const targetRole = userProfile.role || role;
      router.push(targetRole === "teacher" ? "/teacher" : "/student");
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to sign in. Check credentials.";
      console.warn("Sign in error:", msg);
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleStudentStep1 = (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    if (!name.trim() || !email.trim() || password.length < 6) {
      setError("Enter your full name, valid email, and a password (6+ chars).");
      return;
    }
    setStudentStep(2);
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfigured) {
      setError("Please configure Firebase keys in .env.local first.");
      return;
    }
    if (role === "student" && !capturedFace) {
      setError("Please capture your live Face ID before completing registration.");
      return;
    }
    if (!name.trim() || !email.trim() || password.length < 6) {
      setError("Please fill all required fields (password min 6 characters).");
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const created = await register({
        name,
        email,
        password,
        role,
        instituteId,
        photoDataUrl: capturedFace?.photoDataUrl,
        faceDescriptor: capturedFace?.faceDescriptor,
      });
      if (role === "student" && capturedFace?.photoDataUrl) {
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
      router.push(created.role === "teacher" ? "/teacher" : "/student");
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Registration failed. Please try again.";
      console.warn("Account registration error:", msg);
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[100dvh] flex flex-col bg-gradient-to-b from-slate-50 via-white to-indigo-50/45 portal-safe-bottom dark:bg-black dark:from-black dark:via-black dark:to-[#090914]">
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/82 glass-chrome portal-safe-top dark:border-white/[0.10] dark:bg-[#0A0A0E]/88">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200/80 bg-white p-0.5 shadow-sm">
              <Image
                src="/assets/exam-logo.jpg"
                alt="Online Examination System logo"
                width={40}
                height={40}
                unoptimized
                priority
                className="h-full w-full object-contain"
              />
            </div>
            <div>
              <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white sm:text-lg">
                Online Examination System
              </span>
              <p className="hidden text-[11px] text-slate-500 dark:text-slate-400 sm:block">
                Automated Proctoring & Assessment Suite
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <Badge variant="default" className="hidden md:inline-flex">
              Web + Android Shared Firebase
            </Badge>
            <HelpSupportButton />
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col justify-center gap-8 px-4 py-8 sm:px-6 lg:grid lg:grid-cols-12 lg:items-center lg:gap-12 lg:px-8 lg:py-12">
        <section className="space-y-6 lg:col-span-6">
          <Badge variant="default" className="px-3 py-1 text-xs">
            <Sparkles className="h-3.5 w-3.5" />
            Next-Gen Institute Assessment Platform
          </Badge>

          <div className="space-y-3">
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-4xl lg:text-5xl">
              Fair, intelligent online exams on{" "}
              <span className="bg-gradient-to-r from-indigo-600 to-violet-600 bg-clip-text text-transparent dark:from-indigo-400 dark:to-violet-400">
                any device.
              </span>
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-slate-600 dark:text-slate-400">
              Convert exam PDFs to interactive assessments in seconds with Gemini
              AI, verify student identity via facial vectors, and monitor live
              sessions in a real-time WebRTC War Room.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {[
              {
                icon: Sparkles,
                title: "Gemini PDF-to-MCQ",
                desc: "Strict JSON extraction with interactive question editing.",
              },
              {
                icon: ScanFace,
                title: "Biometric Face Match",
                desc: "128-D face descriptors stored securely in shared Firestore.",
              },
              {
                icon: Eye,
                title: "Gaze & Object Vision",
                desc: "MediaPipe iris tracking + TensorFlow phone & person alerts.",
              },
              {
                icon: Radio,
                title: "LiveKit War Room",
                desc: "Real-time video feeds, selective audio listen & remote submit.",
              },
            ].map((item) => (
              <div
                key={item.title}
                className="flex items-start gap-3 rounded-2xl border border-slate-200/85 bg-white/88 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_4px_16px_-10px_rgba(15,23,42,0.12)] transition-[transform,border-color,box-shadow] duration-150 [@media(hover:hover)]:hover:-translate-y-px hover:border-indigo-200/90 dark:border-white/[0.10] dark:bg-[#0A0A0E] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] dark:hover:border-indigo-500/40"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-200/70 bg-gradient-to-br from-indigo-50 to-violet-100/70 text-indigo-600 shadow-xs dark:border-indigo-500/30 dark:from-indigo-500/20 dark:to-violet-500/15 dark:text-indigo-300">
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

        <section className="lg:col-span-6">
          <div className="mx-auto w-full max-w-lg space-y-4">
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
                    Role: <strong className="capitalize">{profile.role}</strong> (
                    {profile.email})
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 sm:flex-row">
                  <Button
                    className="flex-1"
                    onClick={() =>
                      router.push(
                        profile.role === "teacher" ? "/teacher" : "/student"
                      )
                    }
                  >
                    Open {profile.role === "teacher" ? "Teacher" : "Student"}{" "}
                    Portal
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                  <Button variant="outline" onClick={signOut}>
                    Sign Out
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <Card className="border-slate-200/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_20px_50px_-24px_rgba(15,23,42,0.18)] dark:border-white/[0.10] dark:bg-[#0A0A0E] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_24px_60px_-26px_rgba(0,0,0,0.95)]">
                <CardHeader className="space-y-4 pb-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <CardTitle className="text-xl">Portal Access</CardTitle>
                      <CardDescription>
                        Choose your institute role to sign in or register
                      </CardDescription>
                    </div>
                  </div>

                  <Tabs value={role} onValueChange={handleRoleChange}>
                    <TabsList className="grid h-auto w-full grid-cols-2 p-1">
                      <TabsTrigger value="student" className="min-h-[44px] gap-1.5 py-2">
                        <GraduationCap className="h-4 w-4" />
                        Student Portal
                      </TabsTrigger>
                      <TabsTrigger value="teacher" className="min-h-[44px] gap-1.5 py-2">
                        <UserCheck className="h-4 w-4" />
                        Teacher / Admin
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>

                  <div className="flex rounded-xl border border-slate-200 bg-slate-50 p-1 dark:border-white/[0.10] dark:bg-[#12121A]">
                    <button
                      type="button"
                      onClick={() => handleModeChange("login")}
                      className={`min-h-[44px] flex-1 rounded-lg py-2 text-xs font-semibold transition-all cursor-pointer touch-manipulation ${
                        mode === "login"
                          ? "bg-white text-indigo-600 shadow-xs dark:bg-[#1C1C26] dark:text-indigo-300 dark:ring-1 dark:ring-white/10"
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
                          ? "bg-white text-indigo-600 shadow-xs dark:bg-[#1C1C26] dark:text-indigo-300 dark:ring-1 dark:ring-white/10"
                          : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                      }`}
                    >
                      Create Account
                    </button>
                  </div>
                </CardHeader>

                <CardContent className="space-y-4">
                  {!submitting && !loading && firebaseUser && !profile && (
                    <div className="flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                      <p>
                        A previous browser session ({firebaseUser.email || firebaseUser.uid}) is still cached without a Firestore profile.
                      </p>
                      {profileError && (
                        <p className="font-medium text-red-700 dark:text-red-300">
                          {profileError}
                        </p>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={clearingSession}
                        onClick={handleResetAll}
                        className="min-h-[42px] w-fit"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Clear Cached Session & Start Fresh
                      </Button>
                    </div>
                  )}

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

                  {mode === "login" ? (
                    <form onSubmit={handleLogin} className="space-y-4">
                      <div className="space-y-1.5">
                        <Label htmlFor="login-email">Email Address</Label>
                        <Input
                          id="login-email"
                          type="email"
                          required
                          placeholder={
                            role === "teacher"
                              ? "faculty@institute.edu"
                              : "student@institute.edu"
                          }
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="login-password">Password</Label>
                        <Input
                          id="login-password"
                          type="password"
                          required
                          placeholder="Enter your password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </div>

                      {role === "student" && (
                        <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3 dark:border-white/[0.10] dark:bg-[#12121A]">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-xs">
                              <Camera
                                className={`h-4 w-4 shrink-0 ${
                                  cameraPermission === "granted"
                                    ? "text-emerald-500"
                                    : "text-indigo-500"
                                }`}
                              />
                              <span className="font-medium text-slate-700 dark:text-slate-200">
                                {cameraPermission === "granted"
                                  ? "Camera permission granted"
                                  : "Camera permission for AI proctoring"}
                              </span>
                            </div>
                            {cameraPermission === "granted" ? (
                              <Badge variant="success">Ready</Badge>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={requestingCamera}
                                onClick={handleRequestCameraPermission}
                                className="h-7 px-2.5 text-xs"
                              >
                                {requestingCamera ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  "Allow Camera"
                                )}
                              </Button>
                            )}
                          </div>
                          {cameraError && (
                            <p className="mt-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                              {cameraError}
                            </p>
                          )}
                        </div>
                      )}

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
                            Sign In to{" "}
                            {role === "teacher" ? "Teacher Portal" : "Student Portal"}
                          </>
                        )}
                      </Button>
                    </form>
                  ) : role === "student" && studentStep === 1 ? (
                    <form onSubmit={handleStudentStep1} className="space-y-3.5">
                      <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                          Step 1 of 2: Student Account Details
                        </span>
                        <span>Next: Live Face ID</span>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="reg-name">Full Name</Label>
                        <Input
                          id="reg-name"
                          required
                          placeholder="Aarav Sharma"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="reg-email">Student Email</Label>
                          <Input
                            id="reg-email"
                            type="email"
                            required
                            placeholder="student@institute.edu"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="reg-roll">Roll / ID (Optional)</Label>
                          <Input
                            id="reg-roll"
                            placeholder="CS-2026-041"
                            value={instituteId}
                            onChange={(e) => setInstituteId(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="reg-pass">Password</Label>
                        <Input
                          id="reg-pass"
                          type="password"
                          required
                          minLength={6}
                          placeholder="Minimum 6 characters"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                      </div>

                      <Button type="submit" className="w-full" size="lg">
                        Continue to Face ID Setup
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </form>
                  ) : role === "student" && studentStep === 2 ? (
                    <form onSubmit={handleRegisterSubmit} className="space-y-4">
                      <div className="flex items-center justify-between text-xs">
                        <button
                          type="button"
                          onClick={() => setStudentStep(1)}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer touch-manipulation"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                          Back to Details
                        </button>
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                          Step 2 of 2: Biometric Face Enrollment
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        Your compressed reference photo and 128-point facial
                        descriptor are saved securely in Firestore for exam-day
                        identity verification across Web &amp; Mobile.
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
                            Creating Student Profile...
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="h-4 w-4" />
                            Complete Student Registration
                          </>
                        )}
                      </Button>
                    </form>
                  ) : (
                    <form onSubmit={handleRegisterSubmit} className="space-y-3.5">
                      <div className="space-y-1.5">
                        <Label htmlFor="t-name">Instructor / Admin Name</Label>
                        <Input
                          id="t-name"
                          required
                          placeholder="Prof. Elena Vance"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="t-email">Faculty Email</Label>
                          <Input
                            id="t-email"
                            type="email"
                            required
                            placeholder="faculty@institute.edu"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="t-dept">Department (Optional)</Label>
                          <Input
                            id="t-dept"
                            placeholder="Computer Science"
                            value={instituteId}
                            onChange={(e) => setInstituteId(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="t-pass">Password</Label>
                        <Input
                          id="t-pass"
                          type="password"
                          required
                          minLength={6}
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
                            Creating Teacher Account...
                          </>
                        ) : (
                          <>
                            <UserCheck className="h-4 w-4" />
                            Register Teacher Account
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
