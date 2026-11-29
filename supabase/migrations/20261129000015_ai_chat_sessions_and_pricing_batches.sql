-- ============================================================================
-- Migration 000015: AI Chat Sessions, Full-BOQ Pricing Batches & Diagnostics
-- Implements AI_CHAT_BOQ_PRICING_ARCHITECTURE.md
-- ============================================================================

-- 1. Project-scoped AI Chat Sessions & Messages
CREATE TABLE IF NOT EXISTS public.ai_chat_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  tender_id uuid,
  estimate_version_no integer NOT NULL DEFAULT 1,
  title text NOT NULL DEFAULT 'محادثة تسعير جديدة',
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_chat_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_chat_sessions_owner_all" ON public.ai_chat_sessions;
CREATE POLICY "ai_chat_sessions_owner_all"
  ON public.ai_chat_sessions
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = ai_chat_sessions.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = ai_chat_sessions.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

CREATE TABLE IF NOT EXISTS public.ai_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.ai_chat_sessions(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  sender text NOT NULL CHECK (sender IN ('user', 'ai', 'system')),
  body text NOT NULL,
  provider text,
  request_id text,
  referenced_item_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  preview_batch_id uuid,
  tool_results jsonb NOT NULL DEFAULT '[]'::jsonb,
  diagnostics jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_session
  ON public.ai_chat_messages (session_id, created_at);

ALTER TABLE public.ai_chat_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_chat_messages_owner_all" ON public.ai_chat_messages;
CREATE POLICY "ai_chat_messages_owner_all"
  ON public.ai_chat_messages
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = ai_chat_messages.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = ai_chat_messages.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

-- 2. AI Batch Pricing Previews, Resumable Execution & Rollback Ledger
CREATE TABLE IF NOT EXISTS public.ai_pricing_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  tender_id uuid,
  estimate_version_no integer NOT NULL DEFAULT 1,
  session_id uuid REFERENCES public.ai_chat_sessions(id) ON DELETE SET NULL,
  preview_id uuid NOT NULL DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'preview' CHECK (status IN (
    'preview',
    'applying',
    'completed',
    'partial_failed',
    'rolled_back'
  )),
  ready_count integer NOT NULL DEFAULT 0,
  missing_price_count integer NOT NULL DEFAULT 0,
  excluded_count integer NOT NULL DEFAULT 0,
  applied_count integer NOT NULL DEFAULT 0,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  rolled_back_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_pricing_batches_idempotency
  ON public.ai_pricing_batches (project_id, idempotency_key);

ALTER TABLE public.ai_pricing_batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_pricing_batches_owner_all" ON public.ai_pricing_batches;
CREATE POLICY "ai_pricing_batches_owner_all"
  ON public.ai_pricing_batches
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = ai_pricing_batches.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = ai_pricing_batches.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

CREATE TABLE IF NOT EXISTS public.ai_pricing_batch_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES public.ai_pricing_batches(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  boq_item_id uuid NOT NULL REFERENCES public.boq_items(id) ON DELETE CASCADE,
  template_code text,
  template_version integer DEFAULT 1,
  status text NOT NULL DEFAULT 'ready' CHECK (status IN (
    'ready',
    'missing_price',
    'excluded_manual_or_submitted',
    'applied',
    'failed',
    'rolled_back'
  )),
  direct_unit_cost numeric(18,4) DEFAULT 0,
  selling_unit_rate numeric(18,4) DEFAULT 0,
  line_total_selling numeric(18,4) DEFAULT 0,
  price_sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  conflict_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  recall_batch_id uuid,
  error_message text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_pricing_batch_items_batch
  ON public.ai_pricing_batch_items (batch_id, status);

ALTER TABLE public.ai_pricing_batch_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_pricing_batch_items_owner_all" ON public.ai_pricing_batch_items;
CREATE POLICY "ai_pricing_batch_items_owner_all"
  ON public.ai_pricing_batch_items
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = ai_pricing_batch_items.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = ai_pricing_batch_items.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );

-- 3. AI Provider Call Diagnostics & Usage Telemetry (no secrets stored)
CREATE TABLE IF NOT EXISTS public.ai_provider_diagnostics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  request_id text NOT NULL,
  provider text NOT NULL,
  model text,
  status_code integer,
  error_category text NOT NULL DEFAULT 'ok' CHECK (error_category IN (
    'ok',
    'auth_expired',
    'forbidden_project',
    'provider_key_rejected',
    'quota_exceeded',
    'timeout',
    'tool_error'
  )),
  latency_ms integer NOT NULL DEFAULT 0,
  token_usage jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_provider_diagnostics ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_provider_diagnostics_owner_all" ON public.ai_provider_diagnostics;
CREATE POLICY "ai_provider_diagnostics_owner_all"
  ON public.ai_provider_diagnostics
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = ai_provider_diagnostics.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = ai_provider_diagnostics.project_id
        AND (p.user_id = auth.uid() OR p.workspace_id = auth.uid())
    )
  );
