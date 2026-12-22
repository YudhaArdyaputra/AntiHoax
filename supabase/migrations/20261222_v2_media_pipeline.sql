-- Migration: AntiHoax v2 media & granular classification columns
-- Run this SQL in your Supabase SQL Editor if you want to persist v2 fields.

ALTER TABLE public.fact_checks
  ADD COLUMN IF NOT EXISTS pipeline_version text DEFAULT 'v2.0',
  ADD COLUMN IF NOT EXISTS evidence_strength text,
  ADD COLUMN IF NOT EXISTS needs_human_review boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS media_manipulation jsonb,
  ADD COLUMN IF NOT EXISTS claim_results jsonb,
  ADD COLUMN IF NOT EXISTS fact_check_matches jsonb,
  ADD COLUMN IF NOT EXISTS media_metadata jsonb,
  ADD COLUMN IF NOT EXISTS extracted_text text;

CREATE INDEX IF NOT EXISTS idx_fact_checks_content_hash
  ON public.fact_checks (content_hash);
