import { commitLocalBoqScope } from "./local-estimation-store";
import { supabase } from "@/integrations/supabase/client";
import { estimationClient } from "./estimation-client";
import { isLocalDevelopment } from "./local-development";
import { scopeRowsByTender } from "./tender-pricing-scope";

export async function readBoqScope(
  table: "boq_items" | "price_analysis_items" | "price_analysis_markup",
  columns: string,
  projectId: string,
  tenderId: string | null | undefined,
) {
  if (isLocalDevelopment()) {
    const { data, error } = await estimationClient.from(table).select(columns).eq("project_id", projectId);
    if (error) throw error;
    return scopeRowsByTender((data ?? []) as any[], tenderId);
  }
  const pageSize = 200;
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    let query = supabase.from(table).select(columns).eq("project_id", projectId);
    query = tenderId ? query.eq("tender_id", tenderId) : query.is("tender_id", null);
    const { data, error } = await query.order("id").range(offset, offset + pageSize - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) return rows;
  }
}

export async function commitBoqScope(args: Parameters<typeof commitLocalBoqScope>[0]) {
  if (isLocalDevelopment()) return commitLocalBoqScope(args);
  const request = () => (supabase as any).rpc("commit_boq_scope", args);
  const result = await request();
  return result.status === 0 ? request() : result;
}
