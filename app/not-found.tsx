import Link from "next/link";
import { FileQuestion, Home } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function NotFoundPage() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4 py-12 dark:bg-slate-950">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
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
            Verify the exam link shared by your instructor or return to the SentinelExam portal.
          </p>
        </div>
        <Button asChild size="lg" className="min-h-[44px] w-full">
          <Link href="/">
            <Home className="h-4 w-4" />
            Return to SentinelExam Portal
          </Link>
        </Button>
      </div>
    </div>
  );
}
