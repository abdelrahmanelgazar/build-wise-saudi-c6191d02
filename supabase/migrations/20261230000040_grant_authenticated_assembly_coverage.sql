-- Fix missing table-level GRANT for authenticated role on assembly_coverage_records
-- caught by live browser inspection of /price-analysis (HTTP 403 code 42501).
-- RLS remains enabled.

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.assembly_coverage_records TO authenticated;
