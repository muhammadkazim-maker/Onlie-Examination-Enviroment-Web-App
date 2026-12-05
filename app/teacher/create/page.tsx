"use client";

import { PdfExamEditor } from "@/components/teacher/pdf-exam-editor";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { ErrorBoundary } from "@/components/ui/error-boundary";

export default function CreateExamPage() {
  return (
    <ErrorBoundary
      title="Something went wrong — Reload without losing answers"
      subtitle="The Exam Generator encountered an unexpected error. Reload to restore your workspace."
    >
      <TeacherShell
        title="PDF-to-MCQ Exam Generator"
        subtitle="Upload a question paper PDF or compose and customize your assessment"
      >
        <PdfExamEditor />
      </TeacherShell>
    </ErrorBoundary>
  );
}
