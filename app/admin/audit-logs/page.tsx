"use client";

import { formatResilientFetchError, resilientFetch } from "@/lib/utils/resilient-fetch";

import * as React from "react";
import { ScrollText, Search } from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { useAuth } from "@/components/providers/auth-provider";
import { AnimatedSelect } from "@/components/ui/animated-select";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { fetchSwrDeduped, getSwrEntry } from "@/lib/client-swr-cache";
import { formatPktDateTime } from "@/lib/exam-availability";
import type { AuditLogEntry } from "@/types/teacher-portal";

const AUDIT_LOGS_KEY = "admin-audit-logs";

export default function AdminAuditLogsPage() {
  const { profile, getIdToken } = useAuth();
  const uidScope = profile?.uid ?? "";
  const initialLogs = uidScope
    ? getSwrEntry<AuditLogEntry[]>(uidScope, AUDIT_LOGS_KEY)
    : undefined;

  const [logs, setLogs] = React.useState<AuditLogEntry[]>(() => initialLogs ?? []);
  const [loading, setLoading] = React.useState(() => !initialLogs);
  const [error, setError] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState("");
  const [roleFilter, setRoleFilter] = React.useState<string>("all");

  React.useEffect(() => {
    if (!uidScope) return;
    let active = true;
    const cached = getSwrEntry<AuditLogEntry[]>(uidScope, AUDIT_LOGS_KEY);
    queueMicrotask(() => {
      if (!active) return;
      if (cached) {
        setLogs(cached);
        setLoading(false);
      } else {
        setLoading(true);
      }
      setError(null);
    });

    fetchSwrDeduped<AuditLogEntry[]>(
      uidScope,
      AUDIT_LOGS_KEY,
      async () => {
        const token = await getIdToken();
        if (!token) return [];
        const res = await resilientFetch("/api/admin/audit-logs?limit=250", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const body = (await res.json().catch(() => ({}))) as {
          logs?: AuditLogEntry[];
          error?: string;
        };
        if (!res.ok) {
          throw new Error(body.error || "Failed to load audit logs.");
        }
        return body.logs ?? [];
      },
      { force: Boolean(cached), ttlMs: 12_000 }
    )
      .then((next) => {
        if (active) setLogs(next);
      })
      .catch((err) => {
        if (active && !cached) {
          setError(formatResilientFetchError(err, "Failed to load audit logs."));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [uidScope, getIdToken]);

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((l) => {
      if (roleFilter !== "all" && l.actorRole !== roleFilter) return false;
      if (q) {
        const hay = `${l.action} ${l.actorName ?? ""} ${l.actorUid} ${l.targetType} ${l.targetId ?? ""} ${l.summary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, search, roleFilter]);

  return (
    <AdminShell
      title="Governance Audit Trail" subtitle="Chronological server-logged actions across user approvals, class transfers, class CRUD, and delegated exam publishing." breadcrumbs={[
        { label: "Overview", href: "/admin"},
        { label: "Audit Logs"},
      ]}
    >
      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
          {error}
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/[0.10] dark:bg-background">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/>
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search action, actor name, target ID, or summary..." className="pl-9"/>
          </div>
          <AnimatedSelect
            value={roleFilter}
            onChange={setRoleFilter}
            ariaLabel="Filter audit logs by actor role"
            className="w-full sm:w-52 shrink-0"
            fullWidth
            options={[
              { value: "all", label: "All Actor Roles", count: logs.length },
              {
                value: "admin",
                label: "Admin Actions",
                count: logs.filter((l) => l.actorRole === "admin").length,
              },
              {
                value: "teacher",
                label: "Teacher Actions",
                count: logs.filter((l) => l.actorRole === "teacher").length,
              },
              {
                value: "student",
                label: "Student Actions",
                count: logs.filter((l) => l.actorRole === "student").length,
              },
            ]}
          />
        </div>
      </div>

      {loading ? (
        <div className="space-y-2.5">
          {[1, 2, 3, 4, 5].map((n) => (
            <div
              key={n}
              className="h-16 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60"/>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center space-y-2">
            <ScrollText className="mx-auto h-8 w-8 text-slate-400"/>
            <p className="text-sm font-semibold text-slate-800 dark:text-white">
              No audit log entries match
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card className="border-slate-200 dark:border-white/[0.10] dark:bg-background">
          <CardContent className="divide-y divide-slate-100 p-0 dark:divide-white/[0.06]">
            {filtered.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="font-mono text-xs">
                      {entry.action}
                    </Badge>
                    <span className="text-xs font-semibold text-slate-900 dark:text-white">
                      {entry.actorName || entry.actorUid}
                    </span>
                    <span className="text-xs uppercase tracking-wider text-slate-400">
                      {entry.actorRole}
                    </span>
                  </div>
                  <p className="text-sm text-slate-700 dark:text-slate-200">
                    {entry.summary}
                  </p>
                  <p className="font-mono text-xs text-slate-400">
                    {entry.targetType}
                    {entry.targetId ? `:${entry.targetId}` : ""}
                  </p>
                </div>
                <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {formatPktDateTime(entry.createdAt)}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </AdminShell>
  );
}
