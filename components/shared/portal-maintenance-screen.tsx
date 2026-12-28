"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, LogOut, Phone, Wrench } from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { MAINTENANCE_COPY } from "@/lib/maintenance-config";
import { sanitizeUserError } from "@/lib/utils/safe-error-message";

export function PortalMaintenanceScreen() {
  const router = useRouter();
  const { signOut } = useAuth();
  const [isSigningOut, setIsSigningOut] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleSignOut = React.useCallback(async () => {
    if (isSigningOut) return;
    setError(null);
    setIsSigningOut(true);

    try {
      await signOut();
      router.replace("/");
      if (typeof window !== "undefined") {
        window.setTimeout(() => {
          if (window.location.pathname !== "/") {
            window.location.assign("/");
          }
        }, 250);
      }
    } catch (err) {
      setError(sanitizeUserError(err, "auth"));
    } finally {
      setIsSigningOut(false);
    }
  }, [isSigningOut, router, signOut]);

  return (
    <div className="min-h-screen min-h-[100dvh] flex flex-col bg-background text-foreground">
      <div className="flex w-full items-center justify-end px-4 pt-4 sm:px-6 sm:pt-5">
        <ThemeToggle className="h-11 w-11 min-h-[44px] min-w-[44px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] rounded-[10px] shrink-0" />
      </div>

      <main className="flex flex-1 items-center justify-center px-4 pb-10 pt-4">
        <Card className="w-full max-w-xl min-w-0 border-border bg-card shadow-[var(--shadow-floating)]">
          <CardHeader className="items-center space-y-4 px-6 pb-4 pt-8 text-center sm:px-10 sm:pt-10">
            <div className="flex h-14 w-14 items-center justify-center rounded-[16px] border border-warning-border bg-warning-soft text-warning-text">
              <Wrench className="h-7 w-7" aria-hidden="true" />
            </div>

            <StatusBadge tone="warning" label={MAINTENANCE_COPY.badge} />

            <div className="space-y-2.5">
              <CardTitle className="portal-display text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                {MAINTENANCE_COPY.title}
              </CardTitle>
              <CardDescription className="mx-auto max-w-md text-sm font-medium leading-relaxed text-foreground/85 sm:text-[15px]">
                {MAINTENANCE_COPY.headline}
              </CardDescription>
            </div>
          </CardHeader>

          <CardContent className="space-y-6 px-6 pb-8 pt-2 sm:px-10 sm:pb-10">
            <p className="text-center text-sm leading-relaxed text-muted-foreground">
              {MAINTENANCE_COPY.body}
            </p>

            {error && (
              <div
                role="alert"
                className="rounded-[10px] border border-danger-border bg-danger-soft px-3.5 py-2.5 text-center text-xs font-medium text-danger-text"
              >
                {error}
              </div>
            )}

            <div className="flex justify-center pt-1">
              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled={isSigningOut}
                onClick={() => void handleSignOut()}
                className="min-h-[44px] min-w-[160px] w-full sm:w-auto"
              >
                {isSigningOut ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Signing Out...
                  </>
                ) : (
                  <>
                    <LogOut className="h-4 w-4" />
                    Sign Out
                  </>
                )}
              </Button>
            </div>

            <div className="border-t border-border pt-5 text-center space-y-1.5">
              <p className="text-xs font-semibold tracking-wide text-foreground">
                {MAINTENANCE_COPY.signature}
              </p>
              <p className="text-xs text-muted-foreground inline-flex flex-wrap items-center justify-center gap-1.5">
                <Phone className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>{MAINTENANCE_COPY.helplineLabel}:</span>
                <a
                  href={`tel:${MAINTENANCE_COPY.helplineNumber}`}
                  className="font-mono font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-[4px] tabular-nums"
                >
                  {MAINTENANCE_COPY.helplineNumber}
                </a>
              </p>
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
