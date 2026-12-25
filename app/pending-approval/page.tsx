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
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";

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
      <div className="min-h-[100dvh] flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary"/>
      </div>
    );
  }

  const status = profile.approvalStatus ?? "pending_approval";
  const isRejected = status === "rejected";
  const isSuspended = status === "suspended";

  return (
    <div className="min-h-screen min-h-[100dvh] flex items-center justify-center bg-background px-4 py-10 text-foreground">
      <Card className="modal-enter w-full max-w-lg min-w-0 shadow-[var(--shadow-floating)]">
        <CardHeader className="space-y-3 text-center">
          <div
            className={`mx-auto flex h-12 w-12 items-center justify-center rounded-[14px] border ${
              isRejected || isSuspended
                ? "border-danger-border bg-danger-soft text-danger-text" : "border-warning-border bg-warning-soft text-warning-text"}`}
          >
            {isRejected || isSuspended ? (
              <Ban className="h-6 w-6"/>
            ) : (
              <Clock3 className="h-6 w-6"/>
            )}
          </div>
          <div className="flex justify-center">
            <StatusBadge
              tone={isRejected || isSuspended ? "danger" : "warning"}
              label={
                isRejected
                  ? "Application Not Approved" : isSuspended
                    ? "Account Suspended" : "Pending Administrator Approval"}
            />
          </div>
          <CardTitle className="text-xl">
            {isRejected
              ? "Teacher Registration Not Approved" : isSuspended
                ? "Account Access Suspended" : "Your Teacher Account Is Under Review"}
          </CardTitle>
          <CardDescription className="text-sm leading-relaxed">
            {isRejected
              ? "An administrator has reviewed and declined this faculty access request. Contact the institute administrator if you believe this was an error." : isSuspended
                ? "Your portal access has been temporarily suspended by an administrator." : "Your faculty registration has been saved securely. Once an institute administrator approves your account, you will unlock full access to Exam Creation, Published Exams, and Records."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="rounded-[12px] border border-border bg-muted/60 p-4 text-xs space-y-2.5">
            <div className="flex min-w-0 items-start justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">Name</span>
              <span className="min-w-0 text-right font-semibold text-foreground break-words">
                {profile.name}
              </span>
            </div>
            <div className="flex min-w-0 items-start justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">Email</span>
              <span className="min-w-0 text-right font-mono text-foreground break-all">
                {profile.email}
              </span>
            </div>
            {profile.phone && (
              <div className="flex min-w-0 items-start justify-between gap-3">
                <span className="shrink-0 text-muted-foreground">Phone</span>
                <span className="min-w-0 text-right font-mono text-foreground break-all tabular-nums">
                  {profile.phone}
                </span>
              </div>
            )}
            {profile.subjects && profile.subjects.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
                <span className="text-muted-foreground">Subjects</span>
                <div className="flex flex-wrap justify-end gap-1.5">
                  {profile.subjects.map((sub) => (
                    <span
                      key={sub}
                      className="rounded-[8px] border border-border bg-card px-2 py-0.5 text-xs font-medium text-foreground">
                      {sub}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {!isRejected && !isSuspended && (
            <div className="flex items-start gap-2.5 rounded-[10px] border border-info-border bg-info-soft p-3 text-xs text-info-text">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5"/>
              <p className="leading-relaxed">
                Teachers cannot create or publish exams until verified and approved by the Admin Portal.
              </p>
            </div>
          )}

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button
              type="button" onClick={handleRefresh}
              disabled={refreshing}
              className="flex-1">
              {refreshing ? (
                <Loader2 className="h-4 w-4 animate-spin"/>
              ) : (
                <RefreshCw className="h-4 w-4"/>
              )}
              Check Approval Status
            </Button>
            <Button
              type="button" variant="outline" onClick={() => void signOut().then(() => router.replace("/"))}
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
