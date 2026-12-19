"use client";

import { ExamPublisher } from "@/components/teacher/exam-publisher";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { ErrorBoundary } from "@/components/ui/error-boundary";

export default function PublishNewExamPage() {
  return (
    <ErrorBoundary
      title="Something went wrong — Reload without losing your draft"
      subtitle="The Publish Exam workflow encountered an unexpected error."
    >
      <TeacherShell
        title="Publish Exam"
        subtitle="Upload an exam PDF, verify questions, configure shuffling & security, and publish"
        breadcrumbs={[
          { label: "Dashboard", href: "/teacher" },
          { label: "Published Exams", href: "/teacher/exams" },
          { label: "Publish Exam" },
        ]}
        hasStickyFooter
      >
        <ExamPublisher />
      </TeacherShell>
    </ErrorBoundary>
  );
}
