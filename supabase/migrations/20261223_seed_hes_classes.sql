-- =============================================================================
-- HES Examination System — Safe Idempotent Seed for All 8 Standard Classes
-- Academic Year: 2026–2027
-- Preserves any existing "grade 6th" record and all linked student enrollments!
-- =============================================================================

BEGIN;

-- 1. Safely normalize an existing "grade 6th" class in place (if present)
--    without deleting the row or breaking any linked student_ids / teacher_ids.
UPDATE public.school_classes
SET
  name          = 'Grade 6th',
  academic_year = '2026–2027',
  color_tone    = 'indigo',
  is_active     = TRUE,
  updated_at    = NOW()
WHERE LOWER(BTRIM(name)) = 'grade 6th';

-- 2. Insert each missing standard HES class using case-insensitive NOT EXISTS
--    guards so this migration can be re-run safely with zero duplicates.

INSERT INTO public.school_classes (
  id, name, section, academic_year, color_tone,
  teacher_ids, subject_ids, student_ids, is_active,
  created_by, created_at, updated_at
)
SELECT
  'cls_hes_grade_6th', 'Grade 6th', NULL, '2026–2027', 'indigo',
  '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, TRUE,
  'system_seed', NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM public.school_classes WHERE LOWER(BTRIM(name)) = 'grade 6th'
);

INSERT INTO public.school_classes (
  id, name, section, academic_year, color_tone,
  teacher_ids, subject_ids, student_ids, is_active,
  created_by, created_at, updated_at
)
SELECT
  'cls_hes_grade_7th', 'Grade 7th', NULL, '2026–2027', 'teal',
  '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, TRUE,
  'system_seed', NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM public.school_classes WHERE LOWER(BTRIM(name)) = 'grade 7th'
);

INSERT INTO public.school_classes (
  id, name, section, academic_year, color_tone,
  teacher_ids, subject_ids, student_ids, is_active,
  created_by, created_at, updated_at
)
SELECT
  'cls_hes_pre_9th', 'Pre 9th', NULL, '2026–2027', 'emerald',
  '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, TRUE,
  'system_seed', NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM public.school_classes WHERE LOWER(BTRIM(name)) = 'pre 9th'
);

INSERT INTO public.school_classes (
  id, name, section, academic_year, color_tone,
  teacher_ids, subject_ids, student_ids, is_active,
  created_by, created_at, updated_at
)
SELECT
  'cls_hes_9th_a', '9th A', NULL, '2026–2027', 'blue',
  '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, TRUE,
  'system_seed', NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM public.school_classes WHERE LOWER(BTRIM(name)) = '9th a'
);

INSERT INTO public.school_classes (
  id, name, section, academic_year, color_tone,
  teacher_ids, subject_ids, student_ids, is_active,
  created_by, created_at, updated_at
)
SELECT
  'cls_hes_9th_b', '9th B', NULL, '2026–2027', 'teal',
  '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, TRUE,
  'system_seed', NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM public.school_classes WHERE LOWER(BTRIM(name)) = '9th b'
);

INSERT INTO public.school_classes (
  id, name, section, academic_year, color_tone,
  teacher_ids, subject_ids, student_ids, is_active,
  created_by, created_at, updated_at
)
SELECT
  'cls_hes_10th', '10th', NULL, '2026–2027', 'blue',
  '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, TRUE,
  'system_seed', NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM public.school_classes WHERE LOWER(BTRIM(name)) = '10th'
);

INSERT INTO public.school_classes (
  id, name, section, academic_year, color_tone,
  teacher_ids, subject_ids, student_ids, is_active,
  created_by, created_at, updated_at
)
SELECT
  'cls_hes_11th', '11th', NULL, '2026–2027', 'indigo',
  '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, TRUE,
  'system_seed', NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM public.school_classes WHERE LOWER(BTRIM(name)) = '11th'
);

INSERT INTO public.school_classes (
  id, name, section, academic_year, color_tone,
  teacher_ids, subject_ids, student_ids, is_active,
  created_by, created_at, updated_at
)
SELECT
  'cls_hes_12th', '12th', NULL, '2026–2027', 'violet',
  '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, TRUE,
  'system_seed', NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM public.school_classes WHERE LOWER(BTRIM(name)) = '12th'
);

COMMIT;
