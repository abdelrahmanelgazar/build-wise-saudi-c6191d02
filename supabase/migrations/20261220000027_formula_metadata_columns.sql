-- FORMULA_EDITOR_AR V1.1 — Stage 3
-- Adds structured per-field formula metadata (`formulas` JSONB) to
-- `price_analysis_items` and `knowledge_template_components` while keeping
-- legacy `formula_expression` intact for backward compatibility.

ALTER TABLE public.price_analysis_items
  ADD COLUMN IF NOT EXISTS formulas jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.price_analysis_items.formulas IS
  'Per-field formula metadata map (e.g. unit_price, quantity, waste_pct, reuse_cycles) containing source, refs, percentMode, and engineVersion.';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'knowledge_template_components'
  ) THEN
    ALTER TABLE public.knowledge_template_components
      ADD COLUMN IF NOT EXISTS formulas jsonb NOT NULL DEFAULT '{}'::jsonb;
    COMMENT ON COLUMN public.knowledge_template_components.formulas IS
      'Per-field formula metadata map for library template components.';
  END IF;
END $$;
