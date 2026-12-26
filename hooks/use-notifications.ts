"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { getFirebaseAuth } from "@/lib/firebase";
import {
  HES_NOTIFICATION_BRAND,
  NOTIFICATION_POLLING_INTERVALS_MS,
  resolveNotificationHref,
  type AppNotification,
  type NotificationRole,
} from "@/lib/notifications";
import { safeStorageGet, safeStorageSet } from "@/lib/utils/safe-storage";

const SEEN_OS_IDS_KEY_PREFIX = "hes_seen_os_notif_ids_v1:";
const MAX_SEEN_IDS = 120;
const MAX_CACHED_NOTIFICATIONS = 40;

function readSeenOsIds(uid: string): Set<string> {
  try {
    const raw = safeStorageGet(`${SEEN_OS_IDS_KEY_PREFIX}${uid}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((x): x is string => typeof x === "string"));
  } catch {
    return new Set();
  }
}

function writeSeenOsIds(uid: string, set: Set<string>): void {
  try {
    const arr = Array.from(set).slice(-MAX_SEEN_IDS);
    safeStorageSet(`${SEEN_OS_IDS_KEY_PREFIX}${uid}`, JSON.stringify(arr));
  } catch {
    // Ignore storage write errors
  }
}

function triggerNativeOsNotification(
  item: AppNotification,
  role: NotificationRole
): void {
  if (typeof window === "undefined") return;
  if (!("Notification" in window)) return;
  if (window.Notification.permission !== "granted") return;

  try {
    const notif = new window.Notification(HES_NOTIFICATION_BRAND, {
      body: item.title ? `${item.title} — ${item.body}` : item.body,
      tag: item.id,
      silent: false,
    });
    notif.onclick = () => {
      try {
        window.focus();
        const href = resolveNotificationHref(item, role);
        if (href && typeof window !== "undefined") {
          window.location.assign(href);
        }
        notif.close();
      } catch {
        // Ignore navigation errors
      }
    };
  } catch {
    // Safari / strict browser fallback: ignore constructor restriction
  }
}

export interface UseNotificationsOptions {
  uid?: string | null;
  role: NotificationRole;
  enabled?: boolean;
}

export function useNotifications({
  uid,
  role,
  enabled = true,
}: UseNotificationsOptions) {
  const pathname = usePathname();
  const isLiveStudentExam =
    role === "student" &&
    Boolean(
      pathname &&
        (pathname.startsWith("/student/exam/") ||
          pathname.includes("/take-exam"))
    );

  const [notifications, setNotifications] = React.useState<AppNotification[]>([]);
  const [loading, setLoading] = React.useState<boolean>(false);
  const [schemaReady, setSchemaReady] = React.useState<boolean>(true);
  const [latestToast, setLatestToast] = React.useState<AppNotification | null>(
    null
  );

  const lastSeenIsoRef = React.useRef<string | null>(null);
  const lastFetchAtRef = React.useRef<number>(0);
  const initialLoadedRef = React.useRef<boolean>(false);
  const inFlightRef = React.useRef<boolean>(false);
  const toastTimerRef = React.useRef<number | null>(null);

  const unreadCount = React.useMemo(
    () => notifications.reduce((acc, n) => acc + (n.isRead ? 0 : 1), 0),
    [notifications]
  );

  const fetchBatch = React.useCallback(
    async (mode: "initial" | "incremental" | "manual") => {
      if (!enabled || !uid || isLiveStudentExam) return;
      if (inFlightRef.current) return;
      if (
        mode !== "manual" &&
        typeof document !== "undefined" &&
        document.hidden
      ) {
        return;
      }

      const auth = getFirebaseAuth();
      const user = auth?.currentUser;
      if (!user) return;

      inFlightRef.current = true;
      if (mode === "initial" || mode === "manual") {
        setLoading(true);
      }

      try {
        const token = await user.getIdToken();
        if (!token) return;

        const useSince =
          mode === "incremental" && Boolean(lastSeenIsoRef.current);
        const query = useSince
          ? `?since=${encodeURIComponent(lastSeenIsoRef.current!)}&limit=25`
          : `?limit=25`;

        const res = await fetch(`/api/notifications${query}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!res.ok) return;

        const data = (await res.json()) as {
          notifications?: AppNotification[];
          serverTime?: string;
          schemaReady?: boolean;
        };

        lastFetchAtRef.current = Date.now();
        if (typeof data.schemaReady === "boolean") {
          setSchemaReady(data.schemaReady);
        }

        const incoming = Array.isArray(data.notifications)
          ? data.notifications
          : [];

        if (incoming.length > 0) {
          const newestIso = incoming[0]?.createdAt;
          if (newestIso) {
            lastSeenIsoRef.current = newestIso;
          }
        } else if (!lastSeenIsoRef.current && data.serverTime) {
          lastSeenIsoRef.current = data.serverTime;
        }

        if (useSince) {
          if (incoming.length > 0) {
            setNotifications((prev) => {
              const map = new Map<string, AppNotification>();
              for (const item of incoming) map.set(item.id, item);
              for (const item of prev) {
                if (!map.has(item.id)) map.set(item.id, item);
              }
              return Array.from(map.values())
                .sort(
                  (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
                )
                .slice(0, MAX_CACHED_NOTIFICATIONS);
            });

            // Deliver deduplicated OS & in-app toast ONLY for newly arriving unread items
            const seenSet = readSeenOsIds(uid);
            const unseenNew = incoming.filter(
              (item) => !item.isRead && !seenSet.has(item.id)
            );
            if (unseenNew.length > 0) {
              for (const item of unseenNew.slice(0, 2)) {
                seenSet.add(item.id);
                triggerNativeOsNotification(item, role);
              }
              for (const item of unseenNew) {
                seenSet.add(item.id);
              }
              writeSeenOsIds(uid, seenSet);

              setLatestToast(unseenNew[0]!);
              if (toastTimerRef.current !== null) {
                window.clearTimeout(toastTimerRef.current);
              }
              toastTimerRef.current = window.setTimeout(() => {
                toastTimerRef.current = null;
                setLatestToast(null);
              }, 6500);
            }
          }
        } else {
          setNotifications(incoming.slice(0, MAX_CACHED_NOTIFICATIONS));
          // Seed seen IDs on first mount so historical items don't spam OS notifications on page reload
          if (!initialLoadedRef.current) {
            initialLoadedRef.current = true;
            const seenSet = readSeenOsIds(uid);
            let added = false;
            for (const item of incoming) {
              if (!seenSet.has(item.id)) {
                seenSet.add(item.id);
                added = true;
              }
            }
            if (added) {
              writeSeenOsIds(uid, seenSet);
            }
          }
        }
      } catch {
        // Silent best-effort polling; never break portal UI
      } finally {
        inFlightRef.current = false;
        setLoading(false);
      }
    },
    [enabled, isLiveStudentExam, role, uid]
  );

  // Initial mount fetch + strict Egress-Locked visible-tab incremental polling
  React.useEffect(() => {
    if (!enabled || !uid || isLiveStudentExam) return;

    let cancelled = false;
    const pollIntervalMs =
      role === "student"
        ? NOTIFICATION_POLLING_INTERVALS_MS.student
        : role === "admin"
          ? NOTIFICATION_POLLING_INTERVALS_MS.admin
          : NOTIFICATION_POLLING_INTERVALS_MS.teacher;
    const visibilityThrottleMs =
      role === "student"
        ? NOTIFICATION_POLLING_INTERVALS_MS.visibilityThrottleStudent
        : NOTIFICATION_POLLING_INTERVALS_MS.visibilityThrottleAdminTeacher;

    const initialTimerId = window.setTimeout(() => {
      if (!cancelled) {
        void fetchBatch("initial");
      }
    }, 0);

    const intervalId = window.setInterval(() => {
      if (cancelled || document.hidden) return;
      void fetchBatch("incremental");
    }, pollIntervalMs);

    const handleVisibility = () => {
      if (cancelled || document.hidden) return;
      if (Date.now() - lastFetchAtRef.current < visibilityThrottleMs) return;
      void fetchBatch("incremental");
    };

    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimerId);
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibility);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [enabled, fetchBatch, isLiveStudentExam, role, uid]);

  const markRead = React.useCallback(
    async (notificationId: string) => {
      if (!notificationId) return;
      setNotifications((prev) =>
        prev.map((n) => (n.id === notificationId ? { ...n, isRead: true } : n))
      );
      try {
        const token = await getFirebaseAuth()?.currentUser?.getIdToken();
        if (!token) return;
        await fetch("/api/notifications/read", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ notificationId }),
        });
      } catch {
        // Optimistic read state already applied
      }
    },
    []
  );

  const markAllRead = React.useCallback(async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    try {
      const token = await getFirebaseAuth()?.currentUser?.getIdToken();
      if (!token) return;
      await fetch("/api/notifications/read", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ markAll: true }),
      });
    } catch {
      // Optimistic read state already applied
    }
  }, []);

  const refresh = React.useCallback(() => {
    void fetchBatch("manual");
  }, [fetchBatch]);

  const dismissToast = React.useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setLatestToast(null);
  }, []);

  return {
    notifications,
    unreadCount,
    loading,
    schemaReady,
    latestToast,
    dismissToast,
    markRead,
    markAllRead,
    refresh,
  };
}
