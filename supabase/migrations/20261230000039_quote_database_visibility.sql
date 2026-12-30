-- Optional visibility_scope on supplier_quotes for sharing selected quotes
-- as read-only global reference entries across scoped engineers in the same workspace.
-- Private company quotes ('company_only') remain strictly isolated by RLS.

ALTER TABLE public.supplier_quotes
  ADD COLUMN IF NOT EXISTS visibility_scope text NOT NULL DEFAULT 'company_only'
  CHECK (visibility_scope IN ('company_only', 'global_reference'));

COMMENT ON COLUMN public.supplier_quotes.visibility_scope IS
  'نطاق رؤية العرض: company_only (خاص بالشركة فقط) أو global_reference (مرجع عام للقراءة داخل المساحة)';
