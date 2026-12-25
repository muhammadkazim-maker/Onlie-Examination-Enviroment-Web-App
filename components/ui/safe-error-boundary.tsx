"use client";

import * as React from "react";
import { RotateCcw, ShieldAlert } from "lucide-react";

interface SafeErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  description?: string;
  className?: string;
}

interface SafeErrorBoundaryState {
  hasError: boolean;
}

/**
 * Lightweight, zero-dependency React Error Boundary that keeps users safe from
 * blank white/black screens on unexpected browser or rendering quirks.
 * Never exposes raw stack traces, technical errors, or internal system names.
 */
export class SafeErrorBoundary extends React.Component<
  SafeErrorBoundaryProps,
  SafeErrorBoundaryState
> {
  constructor(props: SafeErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): SafeErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    // Log silently for diagnostics without surfacing technical details in UI
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn("[SafeErrorBoundary] Recovered from view error:", error.name);
    }
  }

  handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    } else {
      this.setState({ hasError: false });
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const title = this.props.title ?? "Display Interrupted";
    const description =
      this.props.description ??
      "Something interrupted this screen on your device. Please reload the page to continue safely.";

    return (
      <div
        role="alert"
        className={
          this.props.className ??
          "mx-auto flex w-full max-w-lg flex-col items-center justify-center rounded-[16px] border border-border bg-card p-6 text-center text-card-foreground shadow-[var(--shadow-resting)] sm:p-8"
        }
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-warning-border bg-warning-soft text-warning-text">
          <ShieldAlert className="h-6 w-6" />
        </div>
        <h2 className="portal-display mt-4 text-lg font-bold text-foreground">
          {title}
        </h2>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">
          {description}
        </p>
        <button
          type="button"
          onClick={this.handleReload}
          className="mt-5 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors duration-150 hover:bg-primary-hover active:scale-[0.98] cursor-pointer touch-manipulation"
        >
          <RotateCcw className="h-4 w-4" />
          Reload Page
        </button>
      </div>
    );
  }
}
