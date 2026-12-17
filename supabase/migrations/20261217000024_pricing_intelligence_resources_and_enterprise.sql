-- Phases 1-5: Canonical Resource Identity, Pricing Scenarios, Crews/Productivity, RFQ Portal, Bid/No-Bid & Tender Outcomes

-- ── 1. Extend existing resources table with canonical identity fields ─────────
ALTER TABLE public.resources
  ADD COLUMN IF NOT EXISTS resource_code text,
  ADD COLUMN IF NOT EXISTS canonical_name text,
  ADD COLUMN IF NOT EXISTS base_unit text,
  ADD COLUMN IF NOT EXISTS specification text,
  ADD COLUMN IF NOT EXISTS grade text,
  ADD COLUMN IF NOT EXISTS csi_code text,
  ADD COLUMN IF NOT EXISTS aliases jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS verification_status text NOT NULL DEFAULT 'proposed'
    CHECK (verification_status IN ('proposed', 'approved'));

-- ── 2. Pricing Scenarios & Overrides (Phase 1C/1D) ────────────────────────────
CREATE TABLE IF NOT EXISTS public.pricing_scenarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  tender_id uuid,
  name text NOT NULL,
  base_input_hash text NOT NULL,
  indirect_pct_override numeric(8,4),
  overhead_pct_override numeric(8,4),
  risk_pct_override numeric(8,4),
  profit_pct_override numeric(8,4),
  resource_multipliers jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'archived')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.pricing_scenarios ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pricing_scenarios_tenant_all ON public.pricing_scenarios;
CREATE POLICY pricing_scenarios_tenant_all ON public.pricing_scenarios
FOR ALL USING (
  workspace_id = auth.uid()
  OR created_by = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = pricing_scenarios.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR created_by = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = pricing_scenarios.workspace_id AND m.user_id = auth.uid())
);

CREATE TABLE IF NOT EXISTS public.pricing_scenario_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id uuid NOT NULL REFERENCES public.pricing_scenarios(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  boq_item_id uuid NOT NULL,
  manual_unit_price numeric(14,4),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scenario_id, boq_item_id)
);

ALTER TABLE public.pricing_scenario_overrides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pricing_scenario_overrides_tenant_all ON public.pricing_scenario_overrides;
CREATE POLICY pricing_scenario_overrides_tenant_all ON public.pricing_scenario_overrides
FOR ALL USING (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = pricing_scenario_overrides.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = pricing_scenario_overrides.workspace_id AND m.user_id = auth.uid())
);

-- ── 3. Crews & Productivity Library (Phase 3) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS public.crews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  code text NOT NULL,
  name_ar text NOT NULL,
  name_en text,
  trade text NOT NULL,
  members_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  daily_cost_sar numeric(14,2) NOT NULL DEFAULT 0,
  is_reference boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.crews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS crews_tenant_all ON public.crews;
CREATE POLICY crews_tenant_all ON public.crews
FOR ALL USING (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = crews.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = crews.workspace_id AND m.user_id = auth.uid())
);

CREATE TABLE IF NOT EXISTS public.productivity_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  crew_id uuid REFERENCES public.crews(id) ON DELETE SET NULL,
  activity_name_ar text NOT NULL,
  activity_name_en text,
  csi_code text,
  unit text NOT NULL,
  daily_output numeric(14,4) NOT NULL CHECK (daily_output > 0),
  difficulty_factor numeric(8,4) NOT NULL DEFAULT 1.0,
  source_label text NOT NULL DEFAULT 'indicative',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.productivity_rates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS productivity_rates_tenant_all ON public.productivity_rates;
CREATE POLICY productivity_rates_tenant_all ON public.productivity_rates
FOR ALL USING (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = productivity_rates.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = productivity_rates.workspace_id AND m.user_id = auth.uid())
);

-- ── 4. Supplier RFQ Portal (Phase 4) ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.rfq_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  tender_id uuid,
  title text NOT NULL,
  due_date timestamptz,
  hide_owner_name boolean NOT NULL DEFAULT true,
  hide_sensitive_quantities boolean NOT NULL DEFAULT false,
  items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'awarded')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.rfq_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rfq_requests_tenant_all ON public.rfq_requests;
CREATE POLICY rfq_requests_tenant_all ON public.rfq_requests
FOR ALL USING (
  workspace_id = auth.uid()
  OR created_by = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = rfq_requests.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR created_by = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = rfq_requests.workspace_id AND m.user_id = auth.uid())
);

CREATE TABLE IF NOT EXISTS public.rfq_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id uuid NOT NULL REFERENCES public.rfq_requests(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  supplier_name text NOT NULL,
  unit_prices_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  transport_cost_sar numeric(14,2) NOT NULL DEFAULT 0,
  delivery_days integer NOT NULL DEFAULT 7,
  payment_terms text,
  validity_days integer NOT NULL DEFAULT 30,
  is_awarded boolean NOT NULL DEFAULT false,
  award_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.rfq_quotes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rfq_quotes_tenant_all ON public.rfq_quotes;
CREATE POLICY rfq_quotes_tenant_all ON public.rfq_quotes
FOR ALL USING (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = rfq_quotes.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = rfq_quotes.workspace_id AND m.user_id = auth.uid())
);

-- ── 5. Enterprise Bid/No-Bid & Tender Outcomes (Phase 5) ────────────────────
CREATE TABLE IF NOT EXISTS public.bid_no_bid_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  criteria_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_score numeric(6,2) NOT NULL DEFAULT 0,
  decision text NOT NULL CHECK (decision IN ('bid', 'no_bid', 'conditional')),
  notes text,
  approved_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.bid_no_bid_assessments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bid_no_bid_tenant_all ON public.bid_no_bid_assessments;
CREATE POLICY bid_no_bid_tenant_all ON public.bid_no_bid_assessments
FOR ALL USING (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = bid_no_bid_assessments.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = bid_no_bid_assessments.workspace_id AND m.user_id = auth.uid())
);

CREATE TABLE IF NOT EXISTS public.tender_outcomes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  tender_id uuid,
  our_bid_sar numeric(16,2) NOT NULL,
  winning_bid_sar numeric(16,2),
  our_rank integer,
  competitor_count integer,
  outcome text NOT NULL CHECK (outcome IN ('won', 'lost', 'cancelled', 'pending')),
  reason text,
  key_divisions jsonb NOT NULL DEFAULT '[]'::jsonb,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.tender_outcomes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tender_outcomes_tenant_all ON public.tender_outcomes;
CREATE POLICY tender_outcomes_tenant_all ON public.tender_outcomes
FOR ALL USING (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = tender_outcomes.workspace_id AND m.user_id = auth.uid())
)
WITH CHECK (
  workspace_id = auth.uid()
  OR EXISTS (SELECT 1 FROM public.workspace_memberships m WHERE m.workspace_id = tender_outcomes.workspace_id AND m.user_id = auth.uid())
);
