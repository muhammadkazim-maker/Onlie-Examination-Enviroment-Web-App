"use client";

import * as React from "react";
import Link from "next/link";
import {
  Bell,
  CheckCircle2,
  KeyRound,
  Lock,
  Phone,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { useAuth } from "@/components/providers/auth-provider";
import { NotificationSettingsPanel } from "@/components/shared/notification-settings-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

type AdminSettingsTab = "general" | "notifications";

function readInitialAdminTab(): AdminSettingsTab {
  if (typeof window === "undefined") return "general";
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get("tab") === "notifications" ? "notifications" : "general";
  } catch {
    return "general";
  }
}

export default function AdminSettingsPage() {
  const { profile } = useAuth();
  const [activeTab, setActiveTab] = React.useState<AdminSettingsTab>(
    readInitialAdminTab
  );
  const [bootstrapStatus, setBootstrapStatus] = React.useState<{
    hasAdmin?: boolean;
    secretConfigured?: boolean;
    supabaseConfigured?: boolean;
  } | null>(null);

  React.useEffect(() => {
    fetch("/api/admin/bootstrap", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => setBootstrapStatus(d))
      .catch(() => {});
  }, []);

  return (
    <AdminShell
      title="Institutional Governance & Settings"
      subtitle="Manage platform security defaults and HES Examination System notification preferences."
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Settings" },
      ]}
    >
      <div className="mb-5 flex flex-wrap items-center gap-2 border-b border-border pb-3">
        <button
          type="button"
          onClick={() => setActiveTab("general")}
          className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
            activeTab === "general"
              ? "bg-primary text-primary-foreground shadow-sm"
              : "border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          General &amp; Governance
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("notifications")}
          className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
            activeTab === "notifications"
              ? "bg-primary text-primary-foreground shadow-sm"
              : "border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
          }`}
        >
          <Bell className="h-3.5 w-3.5" />
          Notifications
        </button>
      </div>

      {activeTab === "notifications" ? (
        <div className="max-w-3xl">
          <NotificationSettingsPanel uid={profile?.uid} role="admin" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Card className="border-slate-200 dark:border-white/[0.10] dark:bg-background">
            <CardContent className="p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <UserCheck className="h-5 w-5 text-primary" />
                  <h2 className="portal-display text-base font-bold text-slate-900 dark:text-white">
                    Teacher Self-Registration Policy
                  </h2>
                </div>
                <Badge variant="success">Enforced</Badge>
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                All self-registered teachers start in{" "}
                <span className="font-mono font-semibold">pending_approval</span> and
                are routed to <span className="font-mono">/pending-approval</span> until
                an administrator reviews and approves their account. Admin-provisioned
                teachers activate immediately with a mandatory temporary password reset.
              </p>
              <Button asChild variant="outline" size="sm">
                <Link href="/admin/teachers">Review Teacher Queue</Link>
              </Button>
            </CardContent>
          </Card>

          <Card className="border-slate-200 dark:border-white/[0.10] dark:bg-background">
            <CardContent className="p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <Phone className="h-5 w-5 text-sky-600 dark:text-sky-400" />
                  <h2 className="portal-display text-base font-bold text-slate-900 dark:text-white">
                    International Phone Validation
                  </h2>
                </div>
                <Badge variant="secondary">E.164 Normalized</Badge>
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                Phone numbers are strictly validated via libphonenumber-js E.164 rules on
                signup and profile updates. Numbers begin unverified until verified by an
                administrator or external OTP gateway; editing a number automatically clears
                its verification badge.
              </p>
              <Button asChild variant="outline" size="sm">
                <Link href="/admin/students">Inspect Student Contacts</Link>
              </Button>
            </CardContent>
          </Card>

          <Card className="border-slate-200 dark:border-white/[0.10] dark:bg-background">
            <CardContent className="p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <Lock className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                  <h2 className="portal-display text-base font-bold text-slate-900 dark:text-white">
                    First-Run Admin Bootstrap
                  </h2>
                </div>
                <Badge variant={bootstrapStatus?.hasAdmin ? "success" : "warning"}>
                  {bootstrapStatus?.hasAdmin ? "Locked (Admin Active)" : "Unlocked"}
                </Badge>
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                The one-time <span className="font-mono">/admin/setup</span> route locks
                permanently as soon as the first institutional administrator exists. Public
                signup never exposes an administrator registration option.
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                  Signed in as {profile?.email}
                </span>
              </div>
            </CardContent>
          </Card>

          <Card className="border-slate-200 dark:border-white/[0.10] dark:bg-background">
            <CardContent className="p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <KeyRound className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                  <h2 className="portal-display text-base font-bold text-slate-900 dark:text-white">
                    Server Authorization &amp; Exam Isolation
                  </h2>
                </div>
                <Badge variant="success">Server-Verified</Badge>
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                Teacher exam libraries isolate by{" "}
                <span className="font-mono">ownerTeacherId</span>, student profiles lock
                direct class changes behind Admin review, and active exams enforce{" "}
                <span className="font-mono">scheduledEndAt</span> expiry with immediate
                idempotent auto-submission.
              </p>
              <Button asChild variant="outline" size="sm">
                <Link href="/admin/audit-logs">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  View Audit Trail
                </Link>
              </Button>
            </CardContent>
          </Card>
        </div>
      )}
    </AdminShell>
  );
}
