-- HES Registration Revamp, Admin Portal, Delegated Exam Ownership, Scheduling & Grand Reports Migration
-- Safe, idempotent, non-destructive migration preserving existing 128-D face vectors, exams, and attempts.

BEGIN;

-- 1. Expand public.student_profiles into unified institutional profiles
ALTER TABLE public.student_profiles
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'student',
  ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS phone TEXT,
  ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS father_name TEXT,
  ADD COLUMN IF NOT EXISTS father_phone TEXT,
  ADD COLUMN IF NOT EXISTS father_phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS dob DATE,
  ADD COLUMN IF NOT EXISTS class_id TEXT,
  ADD COLUMN IF NOT EXISTS class_name TEXT,
  ADD COLUMN IF NOT EXISTS student_code TEXT,
  ADD COLUMN IF NOT EXISTS subjects JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS authorized_class_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS institute_id TEXT,
  ADD COLUMN IF NOT EXISTS photo_url TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'student_profiles_role_check'
  ) THEN
    ALTER TABLE public.student_profiles
      ADD CONSTRAINT student_profiles_role_check
      CHECK (role IN ('student', 'teacher', 'admin'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'student_profiles_approval_status_check'
  ) THEN
    ALTER TABLE public.student_profiles
      ADD CONSTRAINT student_profiles_approval_status_check
      CHECK (approval_status IN ('approved', 'pending_approval', 'rejected', 'suspended'));
  END IF;
END $$;

-- Backfill role, institute_id, and photo_url cleanly from legacy packed face_descriptor JSON envelopes
-- without erasing or mutating any existing 128-D face_descriptor vector data.
UPDATE public.student_profiles
SET
  role = CASE
    WHEN jsonb_typeof(face_descriptor) = 'object'
      AND (face_descriptor->>'role') IN ('student', 'teacher', 'admin')
      THEN face_descriptor->>'role'
    ELSE role
  END,
  institute_id = COALESCE(
    institute_id,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        AND NULLIF(BTRIM(face_descriptor->>'instituteId'), '') IS NOT NULL
        THEN BTRIM(face_descriptor->>'instituteId')
      ELSE NULL
    END
  ),
  photo_url = COALESCE(
    photo_url,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        AND NULLIF(BTRIM(face_descriptor->>'photoUrl'), '') IS NOT NULL
        THEN face_descriptor->>'photoUrl'
      ELSE NULL
    END
  )
WHERE face_descriptor IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_student_profiles_role ON public.student_profiles (role);
CREATE INDEX IF NOT EXISTS idx_student_profiles_class_id ON public.student_profiles (class_id);
CREATE INDEX IF NOT EXISTS idx_student_profiles_approval ON public.student_profiles (role, approval_status);

-- 2. Institutional Classes table
CREATE TABLE IF NOT EXISTS public.school_classes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  section TEXT,
  academic_year TEXT,
  color_tone TEXT DEFAULT 'indigo',
  teacher_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  subject_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  student_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_classes_active ON public.school_classes (is_active, name);

-- 3. Teacher Subject Assignments table
CREATE TABLE IF NOT EXISTS public.teacher_subject_assignments (
  id TEXT PRIMARY KEY,
  teacher_uid TEXT NOT NULL,
  subject_name TEXT NOT NULL,
  class_id TEXT REFERENCES public.school_classes(id) ON DELETE CASCADE,
  assigned_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (teacher_uid, subject_name, class_id)
);

CREATE INDEX IF NOT EXISTS idx_teacher_subject_assignments_teacher ON public.teacher_subject_assignments (teacher_uid);
CREATE INDEX IF NOT EXISTS idx_teacher_subject_assignments_class ON public.teacher_subject_assignments (class_id);

-- 4. Student Class Change Requests table
CREATE TABLE IF NOT EXISTS public.class_change_requests (
  id TEXT PRIMARY KEY,
  student_uid TEXT NOT NULL,
  student_name TEXT,
  from_class_id TEXT,
  from_class_name TEXT,
  to_class_id TEXT NOT NULL,
  to_class_name TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by TEXT,
  reviewed_by_name TEXT,
  reviewed_at TIMESTAMPTZ,
  review_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT class_change_requests_status_check CHECK (status IN ('pending', 'approved', 'rejected'))
);

CREATE INDEX IF NOT EXISTS idx_class_change_requests_status ON public.class_change_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_class_change_requests_student ON public.class_change_requests (student_uid);

-- 5. Expand public.exams for explicit teacher ownership, admin delegation, and scheduling windows
ALTER TABLE public.exams
  ADD COLUMN IF NOT EXISTS owner_teacher_id TEXT,
  ADD COLUMN IF NOT EXISTS owner_teacher_name TEXT,
  ADD COLUMN IF NOT EXISTS created_by_admin_id TEXT,
  ADD COLUMN IF NOT EXISTS published_by_admin_id TEXT,
  ADD COLUMN IF NOT EXISTS published_on_behalf_of_teacher BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scheduled_end_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS subject TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS assigned_class_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'exams_schedule_window_check'
  ) THEN
    ALTER TABLE public.exams
      ADD CONSTRAINT exams_schedule_window_check
      CHECK (
        scheduled_end_at IS NULL
        OR scheduled_at IS NULL
        OR scheduled_end_at > scheduled_at
      );
  END IF;
END $$;

-- Backfill exam ownership cleanly so legacy exams remain owned by their original teacher
UPDATE public.exams
SET owner_teacher_id = created_by
WHERE owner_teacher_id IS NULL AND created_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_exams_owner_teacher ON public.exams (owner_teacher_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_exams_schedule_window ON public.exams (status, scheduled_at, scheduled_end_at);

-- 6. Audit Logs & System Bootstrap State (no secrets or plaintext passwords stored)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id TEXT PRIMARY KEY,
  actor_uid TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  actor_name TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs (actor_uid, created_at DESC);

CREATE TABLE IF NOT EXISTS public.system_bootstrap_state (
  id TEXT PRIMARY KEY,
  bootstrap_locked BOOLEAN NOT NULL DEFAULT FALSE,
  primary_admin_uid TEXT,
  claimed_at TIMESTAMPTZ,
  bootstrap_secret_hash TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.system_bootstrap_state (id, bootstrap_locked)
VALUES ('singleton', FALSE)
ON CONFLICT (id) DO NOTHING;

-- 7. Enforce row-level security safeguards when queried directly with Supabase JWTs
ALTER TABLE public.school_classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teacher_subject_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_bootstrap_state ENABLE ROW LEVEL SECURITY;

-- Service role bypasses RLS; explicit read policies allow authenticated portal queries
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'school_classes' AND policyname = 'school_classes_read_all'
  ) THEN
    CREATE POLICY school_classes_read_all ON public.school_classes FOR SELECT USING (is_active = TRUE);
  END IF;
END $$;

COMMIT;
