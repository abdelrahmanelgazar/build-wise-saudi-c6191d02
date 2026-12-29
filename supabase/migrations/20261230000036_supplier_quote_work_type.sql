-- Add work_type ("نوع الأعمال / عنوان الصنف") to supplier_quotes
-- Supports hierarchy: Company -> Project -> Work Type (e.g. "قواطع وأبواب فينوليك HPL") -> Supplier Quotes

ALTER TABLE public.supplier_quotes
  ADD COLUMN IF NOT EXISTS work_type text;

COMMENT ON COLUMN public.supplier_quotes.work_type IS
  'نوع الأعمال أو عنوان الصنف للعرض (مثال: قواطع وأبواب فينوليك HPL، أعمال معدنية، تركيب أرضيات تيرازو)';

CREATE INDEX IF NOT EXISTS idx_supplier_quotes_company_project_work_type
  ON public.supplier_quotes (company_id, project_id, work_type);
