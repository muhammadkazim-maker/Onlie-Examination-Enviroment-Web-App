"use client";

import * as React from "react";
import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  subtitle?: string;
  preserveHint?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: null,
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage:
        error?.message || "An unexpected client error interrupted this view.",
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error("[Online Examination System ErrorBoundary] Caught runtime error:", error, info);
  }

  private handleResetView = () => {
    this.setState({ hasError: false, errorMessage: null });
  };

  private handleSafeReload = () => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const title =
      this.props.title || "Something went wrong — Reload without losing answers";
    const subtitle =
      this.props.subtitle ||
      "A temporary display error occurred. Your local exam progress and saved answers remain safely stored in your browser.";

    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4 py-10 dark:bg-slate-950">
        <Card className="w-full max-w-lg border-amber-300/80 shadow-xl dark:border-amber-800/70">
          <CardHeader className="text-center space-y-3">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400">
              <AlertTriangle className="h-7 w-7" />
            </div>
            <CardTitle className="text-xl text-slate-900 dark:text-white">
              {title}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-center">
            <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              {subtitle}
            </p>
            {this.props.preserveHint && (
              <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
                {this.props.preserveHint}
              </p>
            )}
            {this.state.errorMessage && (
              <p className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-mono text-slate-600 dark:bg-slate-900 dark:text-slate-400 break-words">
                {this.state.errorMessage}
              </p>
            )}
            <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
              <Button
                type="button"
                className="flex-1 min-h-[44px]"
                onClick={this.handleSafeReload}
              >
                <RefreshCw className="h-4 w-4" />
                Reload without losing answers
              </Button>
              <Button
                type="button"
                variant="outline"
                className="flex-1 min-h-[44px]"
                onClick={this.handleResetView}
              >
                <RotateCcw className="h-4 w-4" />
                Try Recovering View
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }
}
