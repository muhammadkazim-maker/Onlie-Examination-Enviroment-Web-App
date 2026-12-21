import Link from "next/link";
import { FileQuestion, Home } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function NotFoundPage() {
  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-slate-50 px-4 py-12 portal-safe-top portal-safe-bottom dark:bg-[#020617]">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-slate-200/90 bg-white p-6 text-center shadow-[0_12px_40px_-16px_rgba(15,23,42,0.2)] dark:border-slate-800/90 dark:bg-slate-900/95">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50 to-violet-100/80 text-indigo-600 shadow-xs dark:border-indigo-500/25 dark:from-indigo-500/15 dark:to-violet-500/10 dark:text-indigo-400">
          <FileQuestion className="h-7 w-7" />
        </div>
        <div className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            404 • Page Not Found
          </p>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Exam or page does not exist
          </h1>
          <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            Verify the exam link shared by your instructor or return to the Online Examination System portal.
          </p>
        </div>
        <Button asChild size="lg" className="min-h-[44px] w-full">
          <Link href="/">
            <Home className="h-4 w-4" />
            Return to Portal
          </Link>
        </Button>
      </div>
    </div>
  );
}
