"use client";

import * as React from "react";

const INTERACTIVE_SELECTOR =
  'button, a[href], [role="button"], [role="tab"], [role="option"], [data-tactile="true"]';

export function TactileRippleLayer() {
  const layerRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const layer = layerRef.current;
    if (!layer || typeof window === "undefined") return;

    const activeTimers = new Set<number>();

    const spawnRipple = (
      targetEl: HTMLElement,
      clientX: number,
      clientY: number
    ) => {
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        return;
      }
      if (targetEl.closest(".exam-lockdown-surface")) {
        return;
      }
      if (
        targetEl.hasAttribute("disabled") ||
        targetEl.getAttribute("aria-disabled") === "true" ||
        targetEl.dataset.noRipple === "true"
      ) {
        return;
      }

      const rect = targetEl.getBoundingClientRect();
      if (rect.width < 6 || rect.height < 6) return;

      const computed = window.getComputedStyle(targetEl);
      if (computed.display === "inline") {
        // Inline text links get subtle press opacity without a rectangular box ripple
        return;
      }

      const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
      const maxDist = Math.hypot(
        Math.max(x, rect.width - x),
        Math.max(y, rect.height - y)
      );
      const diameter = Math.max(28, Math.ceil(maxDist * 2.1));

      const clipBox = document.createElement("div");
      clipBox.style.position = "fixed";
      clipBox.style.left = `${rect.left}px`;
      clipBox.style.top = `${rect.top}px`;
      clipBox.style.width = `${rect.width}px`;
      clipBox.style.height = `${rect.height}px`;
      clipBox.style.borderRadius = computed.borderRadius || "12px";
      clipBox.style.overflow = "hidden";
      clipBox.style.pointerEvents = "none";

      const circle = document.createElement("span");
      circle.style.position = "absolute";
      circle.style.left = `${x}px`;
      circle.style.top = `${y}px`;
      circle.style.width = `${diameter}px`;
      circle.style.height = `${diameter}px`;
      circle.style.borderRadius = "9999px";
      circle.style.backgroundColor = computed.color || "currentColor";
      circle.style.pointerEvents = "none";
      circle.style.willChange = "transform, opacity";
      circle.style.transform = "translate(-50%, -50%) scale(0)";
      circle.style.opacity = "0";

      clipBox.appendChild(circle);
      layer.appendChild(clipBox);

      let removed = false;
      const cleanup = () => {
        if (removed) return;
        removed = true;
        clipBox.remove();
      };

      const timerId = window.setTimeout(() => {
        activeTimers.delete(timerId);
        cleanup();
      }, 320);
      activeTimers.add(timerId);

      if (typeof circle.animate === "function") {
        const anim = circle.animate(
          [
            { transform: "translate(-50%, -50%) scale(0.08)", opacity: 0.18 },
            { transform: "translate(-50%, -50%) scale(1)", opacity: 0 },
          ],
          {
            duration: 210,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "forwards",
          }
        );
        anim.onfinish = () => {
          window.clearTimeout(timerId);
          activeTimers.delete(timerId);
          cleanup();
        };
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const rawTarget = e.target;
      if (!(rawTarget instanceof Element)) return;
      const el = rawTarget.closest(INTERACTIVE_SELECTOR);
      if (!(el instanceof HTMLElement)) return;
      spawnRipple(el, e.clientX, e.clientY);
    };

    document.addEventListener("pointerdown", handlePointerDown, {
      passive: true,
      capture: true,
    });

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, {
        capture: true,
      });
      activeTimers.forEach((id) => window.clearTimeout(id));
      activeTimers.clear();
      layer.replaceChildren();
    };
  }, []);

  return (
    <div
      ref={layerRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[120]"
    />
  );
}
