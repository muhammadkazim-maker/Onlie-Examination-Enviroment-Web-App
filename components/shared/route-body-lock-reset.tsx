"use client";

import * as React from "react";
import { usePathname } from "next/navigation";

/**
 * Global mobile touch failsafe: guarantees Radix Dialog/Select/Popover or custom
 * drawer scroll locks can never leave document.body stuck with pointer-events:none
 * or overflow:hidden after a fast route transition on iOS Safari / Android Chrome.
 */
export function RouteBodyLockReset() {
  const pathname = usePathname();

  React.useEffect(() => {
    if (typeof document === "undefined") return;
    document.body.style.pointerEvents = "";
    document.body.style.overflow = "";
    document.documentElement.style.overflow = "";

    const raf = window.requestAnimationFrame(() => {
      document.body.style.pointerEvents = "";
      document.body.style.overflow = "";
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pathname]);

  return null;
}
