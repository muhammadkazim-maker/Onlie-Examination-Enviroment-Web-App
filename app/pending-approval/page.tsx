"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  Ban,
  Clock3,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useAuth, getPostAuthDestination } from "@/components/providers/auth-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function PendingApprovalPage() {
  const router = useRouter();
  const { profile, loading, refreshProfile, signOut } = useAuth();
  const [refreshing, setRefreshing] = React.useState(false);

  React.useEffect(() => {
    if (!loading) {
      if (!profile) {
        router.replace("/");
      } else if ((profile.approvalStatus ?? "approved") === "approved") {
        router.replace(getPostAuthDestination(profile));
      }
    }
  }, [loading, profile, router]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const updated = await refreshProfile();
      if (updated && (updated.approvalStatus ?? "approved") === "approved") {
        router.replace(getPostAuthDestination(updated));
      }
    } finally {
      setRefreshing(false);
    }
  };

  if (loading || !profile) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-slate-50 dark:bg-black">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600 dark:text-indigo-400" />
      </div>
    );
  }

  const status = profile.approvalStatus ?? "pending_approval";
  const isRejected = status === "rejected";
  const isSuspended = status === "suspended";

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-gradient-to-b from-slate-50 via-white to-indigo-50/40 px-4 py-10 dark:bg-black dark:from-black dark:via-black dark:to-[#090914]">
      <Card className="modal-enter w-full max-w-lg min-w-0 border-slate-200/90 shadow-xl dark:border-zinc-800 dark:bg-[#0A0A0E]">
        <CardHeader className="space-y-3 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-indigo-200 bg-indigo-50 text-indigo-600 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300">
            {isRejected || isSuspended ? (
              <Ban className="h-7 w-7 text-rose-500" />
            ) : (
              <Clock3 className="h-7 w-7 text-amber-500" />
            )}
          </div>
          <div className="flex justify-center">
            <Badge
              variant={
                isRejected || isSuspended ? "destructive" : "warning"
              }
            >
              {isRejected
                ? "Application Not Approved"
                : isSuspended
                  ? "Account Suspended"
                  : "Pending Administrator Approval"}
            </Badge>
          </div>
          <CardTitle className="text-xl">
            {isRejected
              ? "Teacher Registration Not Approved"
              : isSuspended
                ? "Account Access Suspended"
                : "Your Teacher Account Is Under Review"}
          </CardTitle>
          <CardDescription className="text-sm leading-relaxed">
            {isRejected
              ? "An administrator has reviewed and declined this faculty access request. Contact the institute administrator if you believe this was an error."
              : isSuspended
                ? "Your portal access has been temporarily suspended by an administrator."
                : "Your faculty registration has been saved securely. Once an institute administrator approves your account, you will unlock full access to Exam Creation, Published Exams, and Grand Records."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="rounded-2xl border border-slate-200/80 bg-slate-50/80 p-4 text-xs space-y-2 dark:border-white/[0.08] dark:bg-[#12121A]">
            <div className="flex min-w-0 items-start justify-between gap-3">
              <span className="shrink-0 text-slate-500 dark:text-slate-400">Name</span>
              <span className="min-w-0 text-right font-semibold text-slate-900 dark:text-white break-words">{profile.name}</span>
            </div>
            <div className="flex min-w-0 items-start justify-between gap-3">
              <span className="shrink-0 text-slate-500 dark:text-slate-400">Email</span>
              <span className="min-w-0 text-right font-mono text-slate-800 dark:text-slate-200 break-all">{profile.email}</span>
            </div>
            {profile.phone && (
              <div className="flex min-w-0 items-start justify-between gap-3">
                <span className="shrink-0 text-slate-500 dark:text-slate-400">Phone</span>
                <span className="min-w-0 text-right font-mono text-slate-800 dark:text-slate-200 break-all">{profile.phone}</span>
              </div>
            )}
            {profile.subjects && profile.subjects.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-white/[0.06]">
                <span className="text-slate-500 dark:text-slate-400">Subjects</span>
                <div className="flex flex-wrap justify-end gap-1">
                  {profile.subjects.map((sub) => (
                    <Badge key={sub} variant="secondary" className="text-[11px]">
                      {sub}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>

          {!isRejected && !isSuspended && (
            <div className="flex items-start gap-2.5 rounded-xl border border-indigo-200/70 bg-indigo-50/60 p-3 text-xs text-indigo-800 dark:border-indigo-500/25 dark:bg-indigo-500/10 dark:text-indigo-200">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
              <p>
                Teachers cannot create or publish exams until verified and approved by the Admin Portal.
              </p>
            </div>
          )}

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="flex-1"
            >
              {refreshing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              Check Approval Status
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void signOut().then(() => router.replace("/"))}
            >
              <LogOut className="h-4 w-4" />
              Sign Out
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
