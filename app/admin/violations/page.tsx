"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { BookOpenCheck, Loader2 } from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { AdminViolationsPanel } from "@/components/admin/admin-violations-panel";
import { Button } from "@/components/ui/button";

function AdminViolationsContent() {
  const searchParams = useSearchParams();
  const initialExamId = searchParams?.get("examId")?.trim() || "";

  return (
    <AdminViolationsPanel
      initialExamId={initialExamId}
      title="Institutional Proctoring Violations"
      subtitle="Inspect student violations and click View Snapshot to load edge-cached evidence photos on demand across all teacher and admin exams."
    />
  );
}

export default function AdminViolationsPage() {
  return (
    <AdminShell
      title="Proctoring Violations & Snapshots"
      subtitle="Audit student violations across every exam, filter by class or violation type, and inspect evidence snapshots on demand."
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Violations" },
      ]}
      actions={
        <Button asChild variant="outline" size="sm" className="whitespace-nowrap shrink-0">
          <Link href="/admin/exams">
            <BookOpenCheck className="h-4 w-4" />
            All Exams
          </Link>
        </Button>
      }
    >
      <React.Suspense
        fallback={
          <div className="flex items-center justify-center py-20">
            <Loader2 className="h-7 w-7 animate-spin text-primary" />
          </div>
        }
      >
        <AdminViolationsContent />
      </React.Suspense>
    </AdminShell>
  );
}
