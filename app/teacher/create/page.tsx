"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

export default function TeacherCreateRedirectPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/teacher/exams/new");
  }, [router]);

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-slate-50 dark:bg-slate-950">
      <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
        <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
        Redirecting to Publish Exam workflow...
      </div>
    </div>
  );
}
