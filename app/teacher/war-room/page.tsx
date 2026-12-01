import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import { LiveWarRoomContent } from "@/components/teacher/live-war-room";

export default function TeacherWarRoomPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        </div>
      }
    >
      <LiveWarRoomContent />
    </Suspense>
  );
}
