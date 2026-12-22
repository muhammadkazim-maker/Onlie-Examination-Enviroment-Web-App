"use client";

import * as React from "react";
import Link from "next/link";
import {
  CheckCircle2,
  KeyRound,
  Lock,
  Phone,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { useAuth } from "@/components/providers/auth-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

export default function AdminSettingsPage() {
  const { profile } = useAuth();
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
      title="Institutional Governance & Security Settings"
      subtitle="Active security posture, onboarding policies, and verification defaults across the platform."
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Settings" },
      ]}
    >
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="border-slate-200 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <CardContent className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <UserCheck className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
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

        <Card className="border-slate-200 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <CardContent className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Phone className="h-5 w-5 text-teal-600 dark:text-teal-400" />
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

        <Card className="border-slate-200 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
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

        <Card className="border-slate-200 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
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
    </AdminShell>
  );
}
