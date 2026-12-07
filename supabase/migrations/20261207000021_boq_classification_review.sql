ALTER TABLE public.boq_comparison_items
  ADD COLUMN IF NOT EXISTS classification_override text,
  ADD COLUMN IF NOT EXISTS classification_reason text;
