"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export interface AnchoredPortalOverlayProps {
  open: boolean;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLElement | null>;
  align?: "left"| "right";
  ariaLabel: string;
  desktopWidthPx?: number;
  className?: string;
  backdropClassName?: string;
  dataHelpSupport?: boolean;
  children: React.ReactNode;
}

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

  const dataAttrs = dataHelpSupport ? {"data-help-support" : "true"} : {};

  return createPortal(
    <>
      <div
        aria-hidden="true" onClick={onClose}
        {...dataAttrs}
        className={cn(
        "backdrop-fade fixed inset-0 z-[60] bg-nav/60 sm:bg-transparent dark:bg-black/70 dark:sm:bg-transparent",
          backdropClassName
        )}
      />

      <div
        role="dialog" aria-modal={!isDesktop ? "true" : "false"}
        aria-label={ariaLabel}
        style={isDesktop ? anchorStyle : undefined}
        {...dataAttrs}
        className={cn(
        "popover-enter fixed z-[70] flex flex-col overflow-hidden rounded-[20px] border border-border bg-popover text-popover-foreground shadow-[var(--shadow-floating)]",
          !isDesktop &&
          "inset-x-3 top-[calc(env(safe-area-inset-top,0px)+4.75rem)] max-h-[75dvh] overflow-y-auto overscroll-y-contain",
          className
        )}
      >
        {children}
      </div>
    </>,
    document.body
  );
}
