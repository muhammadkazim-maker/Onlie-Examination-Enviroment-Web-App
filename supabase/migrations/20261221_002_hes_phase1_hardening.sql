-- Phase 1 Hardening Migration (Idempotent & Non-Destructive)
-- 1. Preserves all existing users, 128-D face descriptors, exams, attempts, and results.
-- 2. Cleanly separates profile metadata columns from face_descriptor biometric vectors.
-- 3. Ensures email_verified, role backfill (preserving stored role, else student), and bootstrap state consistency.

BEGIN;

-- 1. Ensure email_verified and updated_at exist cleanly on public.student_profiles
ALTER TABLE public.student_profiles
  ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 2. Backfill all remaining institutional profile columns from legacy packed face_descriptor JSON
--    BEFORE unwrapping pure 128-D face_descriptor vectors. Preserves any stored valid role;
--    defaults unlabelled accounts safely to 'student'.
UPDATE public.student_profiles
SET
  role = CASE
    WHEN role IN ('student', 'teacher', 'admin') THEN role
    WHEN jsonb_typeof(face_descriptor) = 'object'
      AND (face_descriptor->>'role') IN ('student', 'teacher', 'admin')
      THEN face_descriptor->>'role'
    ELSE 'student'
  END,
  approval_status = CASE
    WHEN approval_status IN ('approved', 'pending_approval', 'rejected', 'suspended')
      AND jsonb_typeof(face_descriptor) = 'object'
      AND (face_descriptor->>'approvalStatus') IN ('approved', 'pending_approval', 'rejected', 'suspended')
      AND approval_status = 'approved'
      THEN face_descriptor->>'approvalStatus'
    WHEN approval_status IN ('approved', 'pending_approval', 'rejected', 'suspended')
      THEN approval_status
    ELSE 'approved'
  END,
  must_change_password = COALESCE(
    must_change_password,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        AND (face_descriptor ? 'mustChangePassword')
        THEN COALESCE((face_descriptor->>'mustChangePassword')::boolean, FALSE)
      ELSE FALSE
    END
  ),
  phone = COALESCE(
    phone,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        THEN NULLIF(BTRIM(face_descriptor->>'phone'), '')
      ELSE NULL
    END
  ),
  phone_verified = COALESCE(
    phone_verified,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        AND (face_descriptor ? 'phoneVerified')
        THEN COALESCE((face_descriptor->>'phoneVerified')::boolean, FALSE)
      ELSE FALSE
    END
  ),
  father_name = COALESCE(
    father_name,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        THEN NULLIF(BTRIM(face_descriptor->>'fatherName'), '')
      ELSE NULL
    END
  ),
  father_phone = COALESCE(
    father_phone,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        THEN NULLIF(BTRIM(face_descriptor->>'fatherPhone'), '')
      ELSE NULL
    END
  ),
  father_phone_verified = COALESCE(
    father_phone_verified,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        AND (face_descriptor ? 'fatherPhoneVerified')
        THEN COALESCE((face_descriptor->>'fatherPhoneVerified')::boolean, FALSE)
      ELSE FALSE
    END
  ),
  dob = COALESCE(
    dob,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        AND (face_descriptor->>'dob') ~ '^\d{4}-\d{2}-\d{2}$'
        THEN (face_descriptor->>'dob')::date
      ELSE NULL
    END
  ),
  class_id = COALESCE(
    class_id,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        THEN NULLIF(BTRIM(face_descriptor->>'classId'), '')
      ELSE NULL
    END
  ),
  class_name = COALESCE(
    class_name,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        THEN NULLIF(BTRIM(face_descriptor->>'className'), '')
      ELSE NULL
    END
  ),
  student_code = COALESCE(
    student_code,
    CASE
      WHEN jsonb_typeof(face_descriptor) = 'object'
        THEN NULLIF(BTRIM(face_descriptor->>'studentCode'), '')
      ELSE NULL
    END
  ),
  subjects = CASE
    WHEN jsonb_typeof(subjects) = 'array' AND jsonb_array_length(subjects) > 0 THEN subjects
    WHEN jsonb_typeof(face_descriptor) = 'object'
      AND jsonb_typeof(face_descriptor->'subjects') = 'array'
      THEN face_descriptor->'subjects'
    ELSE '[]'::jsonb
  END,
  authorized_class_ids = CASE
    WHEN jsonb_typeof(authorized_class_ids) = 'array' AND jsonb_array_length(authorized_class_ids) > 0 THEN authorized_class_ids
    WHEN jsonb_typeof(face_descriptor) = 'object'
      AND jsonb_typeof(face_descriptor->'authorizedClassIds') = 'array'
      THEN face_descriptor->'authorizedClassIds'
    ELSE '[]'::jsonb
  END
WHERE face_descriptor IS NOT NULL;

-- 3. Cleanly unwrap legacy packed face_descriptor JSON objects back to pure 128-D arrays (or NULL)
--    so routine profile updates never intermingle profile attributes with facial biometrics.
UPDATE public.student_profiles
SET face_descriptor = CASE
  WHEN jsonb_typeof(face_descriptor->'descriptor') = 'array' THEN face_descriptor->'descriptor'
  ELSE NULL
END
WHERE jsonb_typeof(face_descriptor) = 'object'
  AND (face_descriptor ? '__packedProfile' OR face_descriptor ? 'descriptor');

-- 4. Backfill owner_teacher_name & scheduling columns on public.exams safely
UPDATE public.exams
SET
  owner_teacher_id = COALESCE(NULLIF(BTRIM(owner_teacher_id), ''), created_by),
  subject = COALESCE(NULLIF(BTRIM(subject), ''), 'General')
WHERE owner_teacher_id IS NULL OR subject IS NULL;

-- 5. Align system_bootstrap_state columns idempotently
ALTER TABLE public.system_bootstrap_state
  ADD COLUMN IF NOT EXISTS primary_admin_uid TEXT,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS bootstrap_secret_hash TEXT;

-- Lock singleton bootstrap automatically if any active admin already exists
UPDATE public.system_bootstrap_state s
SET
  bootstrap_locked = TRUE,
  primary_admin_uid = COALESCE(
    s.primary_admin_uid,
    (
      SELECT p.uid
      FROM public.student_profiles p
      WHERE p.role = 'admin' AND p.approval_status = 'approved'
      ORDER BY p.created_at ASC
      LIMIT 1
    )
  ),
  claimed_at = COALESCE(s.claimed_at, NOW()),
  updated_at = NOW()
WHERE s.id = 'singleton'
  AND EXISTS (
    SELECT 1
    FROM public.student_profiles p
    WHERE p.role = 'admin' AND p.approval_status = 'approved'
  );

-- 6. Helpful indexes & RLS policy alignment
CREATE INDEX IF NOT EXISTS idx_student_profiles_email ON public.student_profiles (email);
CREATE INDEX IF NOT EXISTS idx_student_profiles_student_code ON public.student_profiles (student_code);
CREATE INDEX IF NOT EXISTS idx_attempts_exam_student ON public.attempts (exam_id, student_uid);
CREATE INDEX IF NOT EXISTS idx_violations_exam_attempt ON public.violations (exam_id, attempt_id);

-- Ensure audit_logs & system_bootstrap_state stay protected behind RLS (accessible only via server service role)
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_bootstrap_state ENABLE ROW LEVEL SECURITY;

COMMIT;
