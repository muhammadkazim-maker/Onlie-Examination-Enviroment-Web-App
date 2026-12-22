"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Loader2 } from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import {
  GrandAttemptReportContent,
  useGrandAttemptReportData,
} from "@/components/records/grand-attempt-report-view";
import { Button } from "@/components/ui/button";

export default function AdminGrandAttemptReportPage() {
  const params = useParams<{ attemptId: string }>();
  const attemptId = params?.attemptId ?? "";
  const { attempt, exam, student, canEditGrades, loading, error } =
    useGrandAttemptReportData(attemptId);

  if (loading) {
    return (
      <AdminShell
        title="Attempt Report"
        breadcrumbs={[
          { label: "Overview", href: "/admin" },
          { label: "Grand Records", href: "/admin/records" },
          { label: "Attempt Report" },
        ]}
      >
        <div className="flex items-center justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        </div>
      </AdminShell>
    );
  }

  if (error || !attempt || !exam) {
    return (
      <AdminShell
        title="Report Unavailable"
        breadcrumbs={[
          { label: "Overview", href: "/admin" },
          { label: "Grand Records", href: "/admin/records" },
          { label: "Unavailable" },
        ]}
      >
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-8 text-center text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200 space-y-4">
          <p>{error || "This examination attempt report could not be located."}</p>
          <Button asChild variant="outline">
            <Link href="/admin/records">
              <ArrowLeft className="h-4 w-4" />
              Back to Grand Records
            </Link>
          </Button>
        </div>
      </AdminShell>
    );
  }

  const backHref = student?.id
    ? `/admin/records/students/${student.id}`
    : "/admin/records";

  return (
    <AdminShell
      title={`${student?.name || attempt.studentName} — Attempt Report`}
      subtitle={`${exam.title} · ${exam.subject || "General"}`}
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Grand Records", href: "/admin/records" },
        ...(student?.classId
          ? [
              {
                label: student.className,
                href: `/admin/records/classes/${student.classId}`,
              },
            ]
          : []),
        ...(student?.id ? [{ label: student.name, href: backHref }] : []),
        { label: exam.title },
      ]}
    >
      <GrandAttemptReportContent
        attempt={attempt}
        exam={exam}
        student={student}
        canEditGrades={canEditGrades}
        isTeacherPortal={false}
        backHref={backHref}
      />
    </AdminShell>
  );
}
