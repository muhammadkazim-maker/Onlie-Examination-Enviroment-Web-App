"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { KeyRound, Loader2, LogOut, ShieldCheck } from "lucide-react";
import {
  getPostAuthDestination,
  useAuth,
} from "@/components/providers/auth-provider";
import { PasswordInput } from "@/components/shared/password-input";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";

export default function ForcePasswordChangePage() {
  const router = useRouter();
  const { profile, loading, completeForcedPasswordChange, signOut } = useAuth();
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!loading) {
      if (!profile) {
        router.replace("/");
      } else if (!profile.mustChangePassword) {
        router.replace(getPostAuthDestination(profile));
      }
    }
  }, [loading, profile, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError("Please choose a strong personal password of at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const updated = await completeForcedPasswordChange(newPassword);
      router.replace(getPostAuthDestination(updated));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update your password."
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading || !profile) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-slate-50 dark:bg-black">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600 dark:text-indigo-400" />
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-gradient-to-b from-slate-50 via-white to-indigo-50/40 px-4 py-10 dark:bg-black dark:from-black dark:via-black dark:to-[#090914]">
      <Card className="modal-enter w-full max-w-md min-w-0 border-slate-200/90 shadow-xl dark:border-zinc-800 dark:bg-[#0A0A0E]">
        <CardHeader className="space-y-2">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-indigo-200 bg-indigo-50 text-indigo-600 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300">
            <KeyRound className="h-6 w-6" />
          </div>
          <CardTitle className="text-xl">Set Your Personal Password</CardTitle>
          <CardDescription>
            An administrator provisioned your faculty account ({profile.email}).
            Create your own private password before entering the Teacher Portal.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                {error}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="new-personal-pass">New Personal Password</Label>
              <PasswordInput
                id="new-personal-pass"
                required
                minLength={8}
                placeholder="At least 8 characters"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="confirm-personal-pass">Confirm Password</Label>
              <PasswordInput
                id="confirm-personal-pass"
                required
                minLength={8}
                placeholder="Re-enter your new password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-2.5 pt-2">
              <Button type="submit" disabled={submitting} size="lg" className="w-full">
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Activating Account...
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-4 w-4" />
                    Save Password &amp; Enter Portal
                  </>
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => void signOut().then(() => router.replace("/"))}
              >
                <LogOut className="h-4 w-4" />
                Sign Out
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
