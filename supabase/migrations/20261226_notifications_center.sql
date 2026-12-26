-- ============================================================================
-- HES Examination System — Notification Center & Role Preferences (Idempotent)
-- Safe to run multiple times; ZERO destructive operations, ZERO data loss.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_uid TEXT NOT NULL,
  target_role TEXT NOT NULL CHECK (target_role IN ('admin', 'teacher', 'student')),
  target_class_id TEXT,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('exam_started', 'violation_detected', 'exam_completed', 'exam_published')
  ),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  exam_id TEXT,
  attempt_id TEXT,
  violation_id TEXT,
  student_name TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_created
  ON public.notifications (recipient_uid, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_class_created
  ON public.notifications (target_class_id, created_at DESC)
  WHERE target_class_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
  ON public.notifications (recipient_uid, is_read, created_at DESC);

ALTER TABLE public.student_profiles
  ADD COLUMN IF NOT EXISTS notification_preferences JSONB NOT NULL DEFAULT '{}'::jsonb;
