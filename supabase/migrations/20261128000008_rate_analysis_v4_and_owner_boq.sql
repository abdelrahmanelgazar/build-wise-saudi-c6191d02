-- Taqdiri V4.0 Rate Analysis Editor, Parameterized Formulas, Import Maps,
-- Dual-Mode Owner BOQ Delivery, Unified Search Index & Cost-Control Variance (2026-11-28)
-- Implements RATE_ANALYSIS_AND_OWNER_BOQ_DELIVERY_PLAN.md.

-- ── 1. Extend BOQ, Price Analysis & Markups for Revisions, Parameters & 6-Markup Support ──
ALTER TABLE public.boq_items
  ADD COLUMN IF NOT EXISTS analysis_revision integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS template_version_id uuid,
  ADD COLUMN IF NOT EXISTS execution_mode text NOT NULL DEFAULT 'self_performed'
    CHECK (execution_mode IN ('self_performed', 'subcontracted', 'mixed')),
  ADD COLUMN IF NOT EXISTS analysis_parameters jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.price_analysis_items
  ADD COLUMN IF NOT EXISTS purchase_unit text,
  ADD COLUMN IF NOT EXISTS unit_conversion_factor numeric(14,6) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS formula_expression text,
  ADD COLUMN IF NOT EXISTS execution_mode text NOT NULL DEFAULT 'self_performed'
    CHECK (execution_mode IN ('self_performed', 'subcontracted', 'mixed')),
  ADD COLUMN IF NOT EXISTS source_ref jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.price_analysis_markup
  ADD COLUMN IF NOT EXISTS financing_pct numeric(10,6) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS insurance_pct numeric(10,6) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cascade_mode text NOT NULL DEFAULT 'additive_v2'
    CHECK (cascade_mode IN ('additive_v2', 'cascaded_sheet_v1'));

-- ── 2. Reusable Versioned Excel Analysis Import Mappings ─────────────────────
CREATE TABLE IF NOT EXISTS public.analysis_import_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid REFERENCES public.projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  mapping_version integer NOT NULL DEFAULT 1,
  header_fingerprint text NOT NULL,
  sheet_name text,
  header_row_index integer NOT NULL,
  column_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  parameter_regions jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_file_sha256 text,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.analysis_import_mappings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS analysis_import_mappings_scoped_all ON public.analysis_import_mappings;
CREATE POLICY analysis_import_mappings_scoped_all ON public.analysis_import_mappings
FOR ALL USING (
  workspace_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.projects p
    WHERE p.id = analysis_import_mappings.project_id AND p.user_id = auth.uid()
  )
  OR EXISTS (
    SELECT 1 FROM public.workspace_memberships m
    WHERE m.workspace_id = analysis_import_mappings.workspace_id AND m.user_id = auth.uid()
  )
)
WITH CHECK (
  workspace_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.projects p
    WHERE p.id = analysis_import_mappings.project_id AND p.user_id = auth.uid()
  )
  OR EXISTS (
    SELECT 1 FROM public.workspace_memberships m
    WHERE m.workspace_id = analysis_import_mappings.workspace_id
      AND m.user_id = auth.uid()
      AND m.role IN ('pricing_engineer', 'discipline_reviewer', 'approver', 'data_admin')
  )
);

-- ── 3. Cost-Control Baseline & Variance Measurements ──────────────────────────
CREATE TABLE IF NOT EXISTS public.project_cost_baselines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  boq_item_id uuid NOT NULL REFERENCES public.boq_items(id) ON DELETE CASCADE,
  work_unit text NOT NULL,
  resource_baselines jsonb NOT NULL DEFAULT '[]'::jsonb,
  approved_by uuid,
  approved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cost_control_measurements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  baseline_id uuid NOT NULL REFERENCES public.project_cost_baselines(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  period_label text NOT NULL,
  completed_work_qty numeric(14,4) NOT NULL CHECK (completed_work_qty >= 0),
  actual_resources jsonb NOT NULL DEFAULT '[]'::jsonb,
  consumption_variance_sar numeric(16,2) NOT NULL DEFAULT 0,
  price_variance_sar numeric(16,2) NOT NULL DEFAULT 0,
  total_variance_sar numeric(16,2) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.project_cost_baselines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cost_control_measurements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS project_cost_baselines_owner_all ON public.project_cost_baselines;
CREATE POLICY project_cost_baselines_owner_all ON public.project_cost_baselines
FOR ALL USING (
  EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_cost_baselines.project_id AND p.user_id = auth.uid())
)
WITH CHECK (
  EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_cost_baselines.project_id AND p.user_id = auth.uid())
);

DROP POLICY IF EXISTS cost_control_measurements_owner_all ON public.cost_control_measurements;
CREATE POLICY cost_control_measurements_owner_all ON public.cost_control_measurements
FOR ALL USING (
  EXISTS (SELECT 1 FROM public.projects p WHERE p.id = cost_control_measurements.project_id AND p.user_id = auth.uid())
)
WITH CHECK (
  EXISTS (SELECT 1 FROM public.projects p WHERE p.id = cost_control_measurements.project_id AND p.user_id = auth.uid())
);

CREATE INDEX IF NOT EXISTS idx_analysis_import_mappings_lookup
  ON public.analysis_import_mappings (workspace_id, header_fingerprint);
CREATE INDEX IF NOT EXISTS idx_cost_baselines_project
  ON public.project_cost_baselines (project_id, boq_item_id);
