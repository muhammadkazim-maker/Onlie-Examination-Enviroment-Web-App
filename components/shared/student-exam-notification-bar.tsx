"use client";

import * as React from "react";
import Link from "next/link";
import { BellRing, ChevronRight, X } from "lucide-react";
import {
  HES_NOTIFICATION_BRAND,
  type AppNotification,
} from "@/lib/notifications";

interface StudentExamNotificationBarProps {
  notifications: AppNotification[];
  onMarkRead: (id: string) => Promise<void> | void;
}

export function StudentExamNotificationBar({
  notifications,
  onMarkRead,
}: StudentExamNotificationBarProps) {
  const latestUnreadExam = React.useMemo(
    () =>
      notifications.find(
        (n) => !n.isRead && n.eventType === "exam_published"
      ) ?? null,
    [notifications]
  );

  if (!latestUnreadExam) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/30 bg-primary/10 px-4 py-3 text-foreground"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <BellRing className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider text-primary">
            {HES_NOTIFICATION_BRAND}
          </p>
          <p className="text-sm font-bold text-foreground">
            {latestUnreadExam.title}
          </p>
          <p className="text-xs text-muted-foreground">
            {latestUnreadExam.body}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Link
          href="/student/exams"
          onClick={() => void onMarkRead(latestUnreadExam.id)}
          className="inline-flex min-h-[38px] items-center gap-1 rounded-xl bg-primary px-3.5 py-2 text-xs font-bold text-primary-foreground transition-opacity hover:opacity-90"
        >
          View Exam
          <ChevronRight className="h-3.5 w-3.5" />
        </Link>
        <button
          type="button"
          onClick={() => void onMarkRead(latestUnreadExam.id)}
          aria-label="Dismiss notification"
          className="flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
