"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { PdfExamEditor } from "@/components/teacher/pdf-exam-editor";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { getExamById } from "@/lib/firebase-db";
import type { ExamDoc } from "@/types/exam";

export default function EditExamPage() {
  const params = useParams<{ examId: string }>();
  const examId = params.examId;
  const [exam, setExam] = React.useState<ExamDoc | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    (async () => {
      try {
        const fetched = await getExamById(examId);
        if (!active) return;
        if (!fetched) {
          setError("Exam not found.");
        } else {
          setExam(fetched);
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error ? err.message : "Failed to load exam."
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [examId]);

  return (
    <TeacherShell
      title={exam ? `Edit: ${exam.title}` : "Edit Exam"}
      subtitle="Modify questions, answers, timer, or proctoring thresholds"
    >
      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
          {error}
        </div>
      ) : (
        <PdfExamEditor initialExam={exam} />
      )}
    </TeacherShell>
  );
}
