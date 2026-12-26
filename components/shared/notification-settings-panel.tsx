"use client";

import * as React from "react";
import {
  Bell,
  BellOff,
  BellRing,
  CheckCircle2,
  Info,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getFirebaseAuth } from "@/lib/firebase";
import {
  getDefaultNotificationPreferences,
  HES_NOTIFICATION_BRAND,
  normalizeNotificationPreferences,
  ROLE_NOTIFICATION_OPTIONS,
  type NotificationEventType,
  type NotificationPreferences,
  type NotificationRole,
} from "@/lib/notifications";
import { safeStorageGet, safeStorageSet } from "@/lib/utils/safe-storage";

type BrowserPermissionState =
  | "granted"
  | "denied"
  | "default"
  | "unsupported";

function readBrowserPermission(): BrowserPermissionState {
  if (typeof window === "undefined") return "unsupported";
  if (!("Notification" in window)) return "unsupported";
  const perm = window.Notification.permission;
  if (perm === "granted" || perm === "denied" || perm === "default") {
    return perm;
  }
  return "unsupported";
}

interface NotificationSettingsPanelProps {
  uid?: string | null;
  role: NotificationRole;
}

export function NotificationSettingsPanel({
  uid,
  role,
}: NotificationSettingsPanelProps) {
  const storageKey = uid ? `hes_notif_prefs_v1:${uid}` : null;
  const roleOptions = ROLE_NOTIFICATION_OPTIONS[role];

  const [prefs, setPrefs] = React.useState<NotificationPreferences>(() =>
    getDefaultNotificationPreferences(role)
  );
  const [loading, setLoading] = React.useState<boolean>(true);
  const [savingKey, setSavingKey] = React.useState<NotificationEventType | null>(
    null
  );
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [schemaReady, setSchemaReady] = React.useState<boolean>(true);
  const [permission, setPermission] = React.useState<BrowserPermissionState>(
    readBrowserPermission
  );
  const [requestingPermission, setRequestingPermission] =
    React.useState<boolean>(false);

  React.useEffect(() => {
    let active = true;

    async function loadPreferences() {
      // Seed immediately from local storage cache if present
      if (storageKey) {
        try {
          const cached = safeStorageGet(storageKey);
          if (cached && active) {
            setPrefs(normalizeNotificationPreferences(JSON.parse(cached), role));
          }
        } catch {
          // Ignore invalid cache
        }
      }

      try {
        const token = await getFirebaseAuth()?.currentUser?.getIdToken();
        if (!token) {
          if (active) setLoading(false);
          return;
        }
        const res = await fetch("/api/notifications/preferences", {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!res.ok) {
          if (active) setLoading(false);
          return;
        }
        const data = (await res.json()) as {
          preferences?: Partial<NotificationPreferences>;
          schemaReady?: boolean;
        };
        if (!active) return;
        const normalized = normalizeNotificationPreferences(
          data.preferences,
          role
        );
        setPrefs(normalized);
        if (typeof data.schemaReady === "boolean") {
          setSchemaReady(data.schemaReady);
        }
        if (storageKey) {
          safeStorageSet(storageKey, JSON.stringify(normalized));
        }
      } catch {
        // Fallback to cached/defaults
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadPreferences();
    return () => {
      active = false;
    };
  }, [role, storageKey]);

  const handleToggle = async (key: NotificationEventType) => {
    const nextPrefs: NotificationPreferences = {
      ...prefs,
      [key]: !prefs[key],
    };
    setPrefs(nextPrefs);
    setSavingKey(key);
    setStatusMessage(null);

    if (storageKey) {
      safeStorageSet(storageKey, JSON.stringify(nextPrefs));
    }

    try {
      const token = await getFirebaseAuth()?.currentUser?.getIdToken();
      if (!token) {
        setStatusMessage("Preferences saved on this device.");
        return;
      }
      const res = await fetch("/api/notifications/preferences", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ preferences: nextPrefs }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          persisted?: boolean;
          schemaReady?: boolean;
        };
        if (typeof data.schemaReady === "boolean") {
          setSchemaReady(data.schemaReady);
        }
        setStatusMessage(
          data.persisted
            ? "Notification preferences saved."
            : "Saved locally on this device."
        );
      } else {
        setStatusMessage("Saved locally on this device.");
      }
    } catch {
      setStatusMessage("Saved locally on this device.");
    } finally {
      setSavingKey(null);
    }
  };

  const handleRequestPermission = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setPermission("unsupported");
      return;
    }
    setRequestingPermission(true);
    try {
      const result = await window.Notification.requestPermission();
      if (result === "granted" || result === "denied" || result === "default") {
        setPermission(result);
      }
      if (result === "granted") {
        try {
          new window.Notification(HES_NOTIFICATION_BRAND, {
            body: "System notifications are now enabled for your account.",
            tag: "hes-permission-confirm",
          });
        } catch {
          // Ignore browser-specific constructor limits
        }
      }
    } catch {
      setPermission(readBrowserPermission());
    } finally {
      setRequestingPermission(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. Browser / OS Notification Permission Card */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <BellRing className="h-4 w-4 text-primary" />
            Browser &amp; System Notifications
          </CardTitle>
          <CardDescription>
            Receive desktop and mobile alerts from {HES_NOTIFICATION_BRAND} even
            when another tab is active.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {permission === "granted" ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span className="font-semibold">
                  System alerts are enabled for {HES_NOTIFICATION_BRAND}.
                </span>
              </div>
              <span className="text-xs font-medium opacity-80">Active</span>
            </div>
          ) : permission === "default" ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 px-4 py-3">
              <div className="flex items-center gap-2.5 text-sm text-foreground">
                <Bell className="h-4 w-4 shrink-0 text-primary" />
                <span>
                  Allow browser notifications to get instant system alerts from{" "}
                  <span className="font-semibold">{HES_NOTIFICATION_BRAND}</span>.
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => void handleRequestPermission()}
                disabled={requestingPermission}
                className="min-h-[40px] cursor-pointer"
              >
                {requestingPermission ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <BellRing className="h-4 w-4" />
                )}
                Enable System Notifications
              </Button>
            </div>
          ) : permission === "denied" ? (
            <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
              <BellOff className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-1">
                <p className="font-semibold">
                  System notifications are currently blocked in your browser.
                </p>
                <p className="text-xs leading-relaxed opacity-90">
                  To turn them on, open your browser site settings (click the
                  lock or settings icon next to the address bar) and set
                  Notifications to <strong>Allow</strong>. In-app alerts in the
                  Notification Bell continue to work normally.
                </p>
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="text-xs leading-relaxed">
                This browser or private browsing session does not support native
                system notifications. You will still receive all real-time
                alerts directly in the {HES_NOTIFICATION_BRAND} Notification
                Bell.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 2. Role-Specific Granular Notification Checkboxes */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <ShieldCheck className="h-4 w-4 text-primary" />
                Alert Preferences
              </CardTitle>
              <CardDescription className="mt-1">
                Choose which {HES_NOTIFICATION_BRAND} events notify your account.
              </CardDescription>
            </div>
            {statusMessage && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {statusMessage}
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {loading ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading notification preferences...
            </div>
          ) : (
            roleOptions.map((option) => {
              const checked = Boolean(prefs[option.key]);
              const isSaving = savingKey === option.key;
              return (
                <label
                  key={option.key}
                  className="flex cursor-pointer items-start gap-3.5 rounded-xl border border-border bg-card p-4 transition-colors hover:bg-muted/40"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={isSaving}
                    onChange={() => void handleToggle(option.key)}
                    className="mt-0.5 h-5 w-5 shrink-0 rounded border-border accent-primary cursor-pointer"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">
                        {option.label}
                      </span>
                      {isSaving && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                      )}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {option.description}
                    </p>
                  </div>
                </label>
              );
            })
          )}

          {!schemaReady && (
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
              Your choices are active on this device. Run the Notification
              Center SQL migration in Supabase to sync notifications and
              preferences across all devices.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
