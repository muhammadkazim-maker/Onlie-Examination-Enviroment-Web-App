-- ============================================================================
-- Migration: Add multi-class targeting to public.exams
-- Date: 2026-12-23
-- Description: Adds target_class_ids jsonb column, GIN index, and backfills from legacy class_id if present.
-- ============================================================================

-- 1. Add target_class_ids column if not exists
DO $$ 
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' 
          AND table_name = 'exams' 
          AND column_name = 'target_class_ids'
    ) THEN
        ALTER TABLE public.exams ADD COLUMN target_class_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
    END IF;
END $$;

-- 2. Create GIN index for fast class membership queries
CREATE INDEX IF NOT EXISTS idx_exams_target_class_ids ON public.exams USING gin (target_class_ids);

-- 3. Backfill target_class_ids from legacy class_id column if legacy column exists and target_class_ids is empty
DO $$ 
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_schema = 'public' 
          AND table_name = 'exams' 
          AND column_name = 'class_id'
    ) THEN
        EXECUTE 'UPDATE public.exams SET target_class_ids = jsonb_build_array(class_id) WHERE (target_class_ids IS NULL OR target_class_ids = ''[]''::jsonb) AND class_id IS NOT NULL AND class_id != ''''';
    END IF;
END $$;
