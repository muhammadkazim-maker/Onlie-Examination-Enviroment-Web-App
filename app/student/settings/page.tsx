"use client";

import * as React from "react";
import Link from "next/link";
import { Bell, Mail, User } from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { NotificationSettingsPanel } from "@/components/shared/notification-settings-panel";
import { StudentShell } from "@/components/student/student-shell";
import { Button } from "@/components/ui/button";

type StudentSettingsTab = "notifications" | "account";

function readInitialStudentTab(): StudentSettingsTab {
  if (typeof window === "undefined") return "notifications";
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get("tab") === "account" ? "account" : "notifications";
  } catch {
    return "notifications";
  }
}

export default function StudentSettingsPage() {
  const { profile } = useAuth();
  const [activeTab, setActiveTab] = React.useState<StudentSettingsTab>(
    readInitialStudentTab
  );

  return (
    <StudentShell
      title="Student Settings"
      subtitle="Choose how you receive HES Examination System exam announcements."
      breadcrumbs={[
        { label: "Dashboard", href: "/student" },
        { label: "Settings" },
      ]}
    >
      <div className="mb-5 flex flex-wrap items-center gap-2 border-b border-border pb-3">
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
        <button
          type="button"
          onClick={() => setActiveTab("account")}
          className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
            activeTab === "account"
              ? "bg-primary text-primary-foreground shadow-sm"
              : "border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
          }`}
        >
          <User className="h-3.5 w-3.5" />
          Account &amp; Profile
        </button>
      </div>

      {activeTab === "notifications" ? (
        <div className="max-w-3xl">
          <NotificationSettingsPanel uid={profile?.uid} role="student" />
        </div>
      ) : (
        <div className="max-w-2xl rounded-2xl border border-border bg-card p-5 space-y-4">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <User className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-foreground">
                {profile?.name || "Student"}
              </h2>
              <p className="text-xs text-muted-foreground">
                {profile?.className
                  ? `Class: ${profile.className}`
                  : "Student Account"}
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-muted/30 p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Email Address
            </p>
            <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-foreground break-all">
              <Mail className="h-3.5 w-3.5 shrink-0 text-primary" />
              {profile?.email || "—"}
            </p>
          </div>

          <Button asChild variant="outline" size="sm">
            <Link href="/student/profile">Manage Student Profile &amp; Photo</Link>
          </Button>
        </div>
      )}
    </StudentShell>
  );
}
