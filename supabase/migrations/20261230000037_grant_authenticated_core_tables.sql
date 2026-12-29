-- Fix missing table-level GRANTs for authenticated role on core RLS-protected tables.
-- RLS remains enabled and strictly enforces workspace/company ownership on every operation.

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspaces TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.companies TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.company_client_links TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.supplier_quotes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.supplier_quote_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.clients TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.projects TO authenticated;
