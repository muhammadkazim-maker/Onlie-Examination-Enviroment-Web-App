"use client";

import { AdminShell } from "@/components/admin/admin-shell";
import { ExamPublisher } from "@/components/teacher/exam-publisher";

export default function AdminNewDelegatedExamPage() {
  return (
    <AdminShell
      title="Publish Exam on Behalf of Teacher"
      subtitle="Upload an exam PDF or author questions, assign an approved teacher owner, configure expiry windows, and publish."
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Exams", href: "/admin/exams" },
        { label: "Publish Delegated Exam" },
      ]}
    >
      <ExamPublisher adminDelegationMode redirectBasePath="/admin/exams" />
    </AdminShell>
  );
}
