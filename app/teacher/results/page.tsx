import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import { ResultsAnalyticsContent } from "@/components/teacher/results-analytics";

export default function TeacherResultsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[100dvh] flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        </div>
      }
    >
      <ResultsAnalyticsContent />
    </Suspense>
  );
}
