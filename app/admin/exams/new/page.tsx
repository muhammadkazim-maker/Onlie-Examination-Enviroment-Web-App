"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { ExamPublisher } from "@/components/teacher/exam-publisher";

function AdminNewDelegatedExamInner() {
  const searchParams = useSearchParams();
  const initialTeacherId = searchParams.get("teacherId")?.trim() || undefined;

  return (
    <AdminShell
      title="Publish Exam on Behalf of Teacher"
      subtitle="Upload an exam PDF or author questions, assign an approved teacher owner, configure Asia/Karachi (PKT) expiry windows, and publish."
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Exams", href: "/admin/exams" },
        { label: "Publish Delegated Exam" },
      ]}
    >
      <ExamPublisher
        adminDelegationMode
        initialOwnerTeacherId={initialTeacherId}
        redirectBasePath="/admin/exams"
      />
    </AdminShell>
  );
}

export default function AdminNewDelegatedExamPage() {
  return (
    <React.Suspense
      fallback={
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-7 w-7 animate-spin text-indigo-600" />
        </div>
      }
    >
      <AdminNewDelegatedExamInner />
    </React.Suspense>
  );
}
