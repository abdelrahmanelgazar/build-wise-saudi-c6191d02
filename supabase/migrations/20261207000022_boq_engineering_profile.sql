ALTER TABLE public.boq_comparison_items
  ADD COLUMN IF NOT EXISTS engineering_profile jsonb;
