"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export interface AnchoredPortalOverlayProps {
  open: boolean;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLElement | null>;
  align?: "left" | "right";
  ariaLabel: string;
  desktopWidthPx?: number;
  className?: string;
  backdropClassName?: string;
  dataHelpSupport?: boolean;
  children: React.ReactNode;
}

/**
 * Renders a mobile-safe sheet/popover directly into document.body so it escapes
 * sticky/blurred header containing blocks on iOS Safari & Android Chrome.
 * - Mobile (< 640px): inset-x-3 top-16 max-h-[75dvh] with dim backdrop + body scroll lock.
 * - Desktop (640px+): anchored cleanly beneath triggerRef.current via getBoundingClientRect().
 */
const emptySubscribe = () => () => {};

export function AnchoredPortalOverlay({
  open,
  onClose,
  triggerRef,
  align = "right",
  ariaLabel,
  desktopWidthPx = 320,
  className,
  backdropClassName,
  dataHelpSupport,
  children,
}: AnchoredPortalOverlayProps) {
  const mounted = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const [isDesktop, setIsDesktop] = React.useState(false);
  const [anchorStyle, setAnchorStyle] = React.useState<React.CSSProperties>({});

  const updatePosition = React.useCallback(() => {
    if (typeof window === "undefined") return;
    const desktop = window.innerWidth >= 640;
    setIsDesktop(desktop);
    if (!desktop) {
      setAnchorStyle({});
      return;
    }
    const triggerEl = triggerRef.current;
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    const width = Math.min(desktopWidthPx, window.innerWidth - 24);
    const top = Math.min(
      Math.max(12, rect.bottom + 8),
      Math.max(12, window.innerHeight - 120)
    );
    if (align === "left") {
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      setAnchorStyle({ top, left, width });
    } else {
      const right = Math.max(
        12,
        Math.min(window.innerWidth - rect.right, window.innerWidth - width - 12)
      );
      setAnchorStyle({ top, right, width });
    }
  }, [align, desktopWidthPx, triggerRef]);

  React.useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(updatePosition);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, { passive: true, capture: true });
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, { capture: true });
    };
  }, [open, updatePosition]);

  // Body scroll lock on mobile (< 640px) while open
  React.useEffect(() => {
    if (!open || typeof window === "undefined") return;
    if (window.innerWidth >= 640) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.style.pointerEvents = "";
    };
  }, [open]);

  // Escape key dismissal & focus return
  React.useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        window.requestAnimationFrame(() => triggerRef.current?.focus());
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, triggerRef]);

  if (!mounted || !open || typeof document === "undefined") {
    return null;
  }

  const dataAttrs = dataHelpSupport ? { "data-help-support": "true" } : {};

  return createPortal(
    <>
      {/* Backdrop: dimmed on mobile (< sm), transparent outside-click catcher on sm+ */}
      <div
        aria-hidden="true"
        onClick={onClose}
        {...dataAttrs}
        className={cn(
          "backdrop-fade fixed inset-0 z-[60] bg-slate-950/55 sm:bg-transparent dark:bg-black/75 dark:sm:bg-transparent",
          backdropClassName
        )}
      />

      {/* Portal panel */}
      <div
        role="dialog"
        aria-modal={!isDesktop ? "true" : "false"}
        aria-label={ariaLabel}
        style={isDesktop ? anchorStyle : undefined}
        {...dataAttrs}
        className={cn(
          "popover-enter fixed z-[70] flex flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white/95 floating-nav-glass text-slate-900 shadow-[0_24px_60px_-16px_rgba(15,23,42,0.34)] dark:border-zinc-800 dark:bg-zinc-950/95 dark:text-zinc-50 dark:shadow-[0_28px_72px_-16px_rgba(0,0,0,0.94)]",
          !isDesktop &&
            "inset-x-3 top-[calc(env(safe-area-inset-top,0px)+5.25rem)] max-h-[75dvh] overflow-y-auto overscroll-y-contain",
          className
        )}
      >
        {children}
      </div>
    </>,
    document.body
  );
}
