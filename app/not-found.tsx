import Link from "next/link";
import { FileQuestion, Home } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function NotFoundPage() {
  return (
    <div className="min-h-screen min-h-[100dvh] flex items-center justify-center bg-background px-4 py-12 portal-safe-top portal-safe-bottom text-foreground">
      <div className="w-full max-w-md space-y-5 rounded-[14px] border border-border bg-card p-6 text-center shadow-[var(--shadow-floating)]">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[14px] border border-primary-border bg-primary-soft text-primary">
          <FileQuestion className="h-6 w-6"/>
        </div>
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">
            404 · Page Not Found
          </p>
          <h1 className="portal-display text-xl font-bold text-foreground">
            Exam or page does not exist
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Verify the exam link shared by your instructor or return to the HES Examination System portal.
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
