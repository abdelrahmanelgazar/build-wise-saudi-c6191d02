-- Fix missing table-level GRANTs for authenticated role on revision & knowledge tables
-- spotted by live browser check (HTTP 403 on /resources?tab=by_project).
-- RLS remains enabled and strictly enforces workspace/project ownership.

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.boq_revisions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.knowledge_item_templates TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.knowledge_template_versions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.knowledge_price_evidence TO authenticated;
