"use client";

import { PdfExamEditor } from "@/components/teacher/pdf-exam-editor";
import { TeacherShell } from "@/components/teacher/teacher-shell";

export default function CreateExamPage() {
  return (
    <TeacherShell
      title="PDF-to-MCQ Exam Generator"
      subtitle="Upload a question paper PDF or compose and customize your assessment"
    >
      <PdfExamEditor />
    </TeacherShell>
  );
}
