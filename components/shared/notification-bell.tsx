"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Bell,
  CheckCheck,
  CheckCircle2,
  FilePlus2,
  Play,
  RefreshCw,
  Settings,
  ShieldAlert,
  X,
} from "lucide-react";
import { useNotifications } from "@/hooks/use-notifications";
import {
  formatNotificationRelativeTime,
  HES_NOTIFICATION_BRAND,
  resolveNotificationHref,
  type AppNotification,
  type NotificationRole,
} from "@/lib/notifications";

interface NotificationBellProps {
  uid?: string | null;
  role: NotificationRole;
  settingsHref?: string;
  controller?: ReturnType<typeof useNotifications>;
}

function EventIcon({ eventType }: { eventType: AppNotification["eventType"] }) {
  if (eventType === "violation_detected") {
    return (
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-red-500/15 text-red-600 dark:text-red-400">
        <ShieldAlert className="h-4 w-4" />
      </span>
    );
  }
  if (eventType === "exam_completed") {
    return (
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="h-4 w-4" />
      </span>
    );
  }
  if (eventType === "exam_published") {
    return (
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
        <FilePlus2 className="h-4 w-4" />
      </span>
    );
  }
  return (
    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
      <Play className="h-4 w-4" />
    </span>
  );
}

export function NotificationBell({
  uid,
  role,
  settingsHref,
  controller,
}: NotificationBellProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  const internalController = useNotifications({
    uid,
    role,
    enabled: Boolean(uid) && !controller,
  });

  const {
    notifications,
    unreadCount,
    loading,
    latestToast,
    dismissToast,
    markRead,
    markAllRead,
    refresh,
  } = controller ?? internalController;

  const resolvedSettingsHref =
    settingsHref || `/${role}/settings?tab=notifications`;

  React.useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const handleItemClick = (item: AppNotification) => {
    setOpen(false);
    if (!item.isRead) {
      void markRead(item.id);
    }
    const href = resolveNotificationHref(item, role);
    router.push(href);
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Notifications (${unreadCount} unread)`}
        aria-expanded={open}
        aria-haspopup="menu"
        className="relative flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1 py-0.5 text-[10px] font-bold leading-none text-white tabular-nums shadow-sm">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {/* Dropdown Feed */}
      {open && (
        <div
          role="menu"
          className="absolute right-0 z-50 mt-2 w-[min(92vw,380px)] overflow-hidden rounded-2xl border border-border bg-card text-foreground shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div className="min-w-0">
              <p className="truncate text-xs font-bold uppercase tracking-wider text-primary">
                {HES_NOTIFICATION_BRAND}
              </p>
              <p className="text-sm font-bold text-foreground">
                Notifications{" "}
                {unreadCount > 0 && (
                  <span className="ml-1 text-xs font-semibold text-muted-foreground tabular-nums">
                    ({unreadCount} unread)
                  </span>
                )}
              </p>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={refresh}
                disabled={loading}
                title="Refresh notifications"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                />
              </button>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllRead()}
                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-primary transition-colors hover:bg-primary/10 cursor-pointer"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  Mark all read
                </button>
              )}
            </div>
          </div>

          <div className="max-h-[360px] overflow-y-auto divide-y divide-border">
            {notifications.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <Bell className="mx-auto mb-2 h-6 w-6 text-muted-foreground/60" />
                <p className="text-sm font-semibold text-foreground">
                  You&apos;re all caught up
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  New alerts from {HES_NOTIFICATION_BRAND} will appear here.
                </p>
              </div>
            ) : (
              notifications.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleItemClick(item)}
                  className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/70 cursor-pointer ${
                    item.isRead ? "opacity-80" : "bg-primary/[0.04]"
                  }`}
                >
                  <EventIcon eventType={item.eventType} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-bold leading-snug text-foreground">
                        {item.title}
                      </p>
                      {!item.isRead && (
                        <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-primary" />
                      )}
                    </div>
                    <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                      {item.body}
                    </p>
                    <p className="mt-1 text-[11px] font-medium text-muted-foreground/80">
                      {formatNotificationRelativeTime(item.createdAt)}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="flex items-center justify-between border-t border-border bg-muted/30 px-4 py-2.5">
            <Link
              href={resolvedSettingsHref}
              onClick={() => setOpen(false)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
            >
              <Settings className="h-3.5 w-3.5" />
              Notification Settings
            </Link>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* Lightweight In-App Live Alert Toast when a new event arrives */}
      {latestToast && !open && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-[70] w-[min(92vw,360px)] rounded-2xl border border-border bg-card p-3.5 text-foreground shadow-2xl"
        >
          <div className="flex items-start gap-3">
            <EventIcon eventType={latestToast.eventType} />
            <button
              type="button"
              onClick={() => {
                dismissToast();
                handleItemClick(latestToast);
              }}
              className="min-w-0 flex-1 text-left cursor-pointer"
            >
              <p className="text-[11px] font-bold uppercase tracking-wider text-primary">
                {HES_NOTIFICATION_BRAND}
              </p>
              <p className="mt-0.5 text-xs font-bold text-foreground">
                {latestToast.title}
              </p>
              <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                {latestToast.body}
              </p>
            </button>
            <button
              type="button"
              onClick={dismissToast}
              aria-label="Dismiss notification"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
