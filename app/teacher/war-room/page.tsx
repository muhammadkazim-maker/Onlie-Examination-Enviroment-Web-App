import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import { LiveWarRoomContent } from "@/components/teacher/live-war-room";
import { ErrorBoundary } from "@/components/ui/error-boundary";

export default function TeacherWarRoomPage() {
  return (
    <ErrorBoundary
      title="Something went wrong — Reload without losing answers"
      subtitle="The Live War Room encountered an unexpected display error. Active student exams and violation records remain unaffected."
    >
      <Suspense
        fallback={
          <div className="min-h-[100dvh] flex items-center justify-center bg-slate-50 dark:bg-slate-950">
            <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
          </div>
        }
      >
        <LiveWarRoomContent />
      </Suspense>
    </ErrorBoundary>
  );
}
