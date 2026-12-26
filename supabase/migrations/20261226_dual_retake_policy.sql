-- Dual Exam Retake Policy & Terminated-Exam Resume Schema Upgrade
-- Safe, idempotent migration: zero data loss, zero destructive operations.
-- Preserves all existing student profiles, photos, face descriptors, exams, attempts, marks, violations, and logs.

ALTER TABLE public.exams
  ADD COLUMN IF NOT EXISTS completion_retakes_allowed INTEGER,
  ADD COLUMN IF NOT EXISTS termination_retakes_allowed INTEGER,
  ADD COLUMN IF NOT EXISTS resume_from_terminated_question BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.attempts
  ADD COLUMN IF NOT EXISTS retake_reason TEXT,
  ADD COLUMN IF NOT EXISTS last_question_index INTEGER,
  ADD COLUMN IF NOT EXISTS remaining_seconds INTEGER,
  ADD COLUMN IF NOT EXISTS resumed_from_attempt_id TEXT;

CREATE INDEX IF NOT EXISTS idx_attempts_exam_student_started
  ON public.attempts (exam_id, student_uid, started_at);
