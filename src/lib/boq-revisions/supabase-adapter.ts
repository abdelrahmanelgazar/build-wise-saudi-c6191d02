/**
 * Supabase persistence adapter for BOQ Revision Management (`20261221000028_boq_revisions_architecture.sql`).
 * Relies on PostgreSQL RLS policies for ownership & isolation — browser filters are never access boundaries.
 */

import { estimationClient } from "@/lib/estimation-client";
import { scopeRowsByTender } from "@/lib/tender-pricing-scope";
import { formatRevLabel } from "./scope";
import { computeRevisionContentHash } from "./service";
import { computeRevisionTotals } from "./variance-engine";
import type {
  BoqRevisionCreationMode,
  BoqRevisionItemSnapshot,
  BoqRevisionRecord,
} from "./types";

function mapDbRevision(row: Record<string, any>, items: BoqRevisionItemSnapshot[] = []): BoqRevisionRecord {
  const revNo = Number(row["rev_no"] ?? 0);
  return {
    id: String(row["id"]),
    scopeId: String(row["scope_id"]),
    workspaceId: String(row["workspace_id"] ?? row["owner_id"] ?? ""),
    projectId: String(row["project_id"]),
    tenderId: row["tender_id"] ? String(row["tender_id"]) : null,
    revNo,
    revLabel: formatRevLabel(revNo),
    parentRevisionId: row["parent_revision_id"] ? String(row["parent_revision_id"]) : null,
    creationMode: (row["creation_mode"] as BoqRevisionCreationMode) || "baseline",
    reason: String(row["reason"] ?? ""),
    ownerRef: row["owner_ref"] ? String(row["owner_ref"]) : null,
    ownerRefDate: row["owner_ref_date"] ? String(row["owner_ref_date"]) : null,
    state: (row["state"] as BoqRevisionRecord["state"]) || "draft",
    rowVersion: Number(row["row_version"] ?? 1),
    contentHash: String(row["content_hash"] ?? ""),
    calcEngineVersion: String(row["calc_engine_version"] ?? "v1"),
    currency: String(row["currency"] ?? "SAR"),
    vatRate: Number(row["vat_rate"] ?? 15),
    roundingPolicy: (row["rounding_policy"] as BoqRevisionRecord["roundingPolicy"]) || "round_2",
    sourceScenarioId: row["source_scenario_id"] ? String(row["source_scenario_id"]) : null,
    ownerFileSha256: row["owner_file_sha256"] ? String(row["owner_file_sha256"]) : null,
    ownerFileName: row["owner_file_name"] ? String(row["owner_file_name"]) : null,
    totalDirectCost: Number(row["total_direct_cost"] ?? 0),
    totalSellingPrice: Number(row["total_selling_price"] ?? 0),
    totalVat: Number(row["total_vat"] ?? 0),
    totalGrossPrice: Number(row["total_gross_price"] ?? 0),
    createdBy: String(row["created_by"] ?? ""),
    createdAt: String(row["created_at"] ?? ""),
    updatedAt: String(row["updated_at"] ?? ""),
    frozenAt: row["frozen_at"] ? String(row["frozen_at"]) : null,
    submittedAt: row["submitted_at"] ? String(row["submitted_at"]) : null,
    items,
  };
}

function mapBoqRowToSnapshot(row: Record<string, any>, boqRevisionId: string): BoqRevisionItemSnapshot {
  const unitPriceRaw = row["unit_price"] ?? row["selling_rate"] ?? null;
  const directRaw = row["direct_unit_cost"] ?? null;
  return {
    id: String(row["id"]),
    boqRevisionId,
    lineageId: String(row["lineage_id"] ?? row["id"]),
    sourceItemId: row["source_item_id"] ? String(row["source_item_id"]) : null,
    itemCode: String(row["item_code"] ?? row["item_number"] ?? row["id"].slice(0, 8)),
    section: row["section"] ? String(row["section"]) : "",
    descriptionAr: String(row["description"] ?? row["description_ar"] ?? ""),
    descriptionEn: row["description_en"] ? String(row["description_en"]) : "",
    unit: String(row["unit"] ?? ""),
    quantity: Number(row["quantity"] ?? 0),
    unitPrice: unitPriceRaw === null || unitPriceRaw === undefined ? null : Number(unitPriceRaw),
    directUnitCost: directRaw === null || directRaw === undefined ? null : Number(directRaw),
    pricingMethod: unitPriceRaw === null || unitPriceRaw === undefined ? "unpriced" : "manual",
  };
}

export async function listSupabaseBoqRevisions(params: {
  projectId: string;
  tenderId: string | null;
}): Promise<BoqRevisionRecord[]> {
  let query = estimationClient
    .from("boq_revisions")
    .select("*")
    .eq("project_id", params.projectId)
    .order("rev_no", { ascending: true });

  query = params.tenderId ? query.eq("tender_id", params.tenderId) : query.is("tender_id", null);
  const { data, error } = await query;
  if (error) throw error;
  return ((data as any[]) ?? []).map((row) => mapDbRevision(row));
}

export async function loadSupabaseRevisionWithItems(revisionId: string): Promise<BoqRevisionRecord | null> {
  const { data: revRow, error: revErr } = await estimationClient
    .from("boq_revisions")
    .select("*")
    .eq("id", revisionId)
    .maybeSingle();
  if (revErr) throw revErr;
  if (!revRow) return null;

  const { data: itemRows, error: itemErr } = await estimationClient
    .from("boq_items")
    .select("*")
    .eq("boq_revision_id" as any, revisionId);
  if (itemErr) throw itemErr;

  const mappedItems = ((itemRows as any[]) ?? []).map((r) => mapBoqRowToSnapshot(r, revisionId));
  return mapDbRevision(revRow as any, mappedItems);
}

export async function getOrCreateSupabaseRevisionScope(params: {
  projectId: string;
  tenderId: string | null;
}): Promise<{ id: string; next_rev_no: number }> {
  const { data: userData } = await estimationClient.auth.getUser();
  const userId = userData.user?.id;
  if (!userId) throw new Error("يجب تسجيل الدخول أولاً.");

  let findQ = estimationClient
    .from("boq_revision_scopes")
    .select("id, next_rev_no")
    .eq("project_id", params.projectId);
  findQ = params.tenderId ? findQ.eq("tender_id", params.tenderId) : findQ.is("tender_id", null);
  const { data: existing, error: findErr } = await findQ.maybeSingle();
  if (findErr) throw findErr;
  if (existing) return existing as { id: string; next_rev_no: number };

  const { data: created, error: insErr } = await estimationClient
    .from("boq_revision_scopes")
    .insert({
      owner_id: userId,
      project_id: params.projectId,
      tender_id: params.tenderId,
      next_rev_no: 0,
    })
    .select("id, next_rev_no")
    .single();
  if (insErr) throw insErr;
  return created as { id: string; next_rev_no: number };
}

export async function initializeBaselineRevisionFromProject(params: {
  projectId: string;
  tenderId: string | null;
  reason?: string;
}): Promise<BoqRevisionRecord> {
  const { data: userData } = await estimationClient.auth.getUser();
  const userId = userData.user?.id;
  if (!userId) throw new Error("يجب تسجيل الدخول أولاً.");

  const scope = await getOrCreateSupabaseRevisionScope({
    projectId: params.projectId,
    tenderId: params.tenderId,
  });

  const { data: allBoq, error: boqErr } = await estimationClient
    .from("boq_items")
    .select("*")
    .eq("project_id", params.projectId);
  if (boqErr) throw boqErr;

  const scoped = scopeRowsByTender((allBoq as any[]) ?? [], params.tenderId);
  const tempSnapshots = scoped.map((r) => mapBoqRowToSnapshot(r, "baseline"));
  const totals = computeRevisionTotals(tempSnapshots, 15);
  const contentHash = computeRevisionContentHash(tempSnapshots);

  const { data: revRow, error: revErr } = await estimationClient
    .from("boq_revisions")
    .insert({
      scope_id: scope.id,
      owner_id: userId,
      project_id: params.projectId,
      tender_id: params.tenderId,
      rev_no: scope.next_rev_no,
      creation_mode: "baseline",
      reason: params.reason || "تهيئة خط الأساس من المقايسة الحالية",
      state: "approved",
      content_hash: contentHash,
      total_direct_cost: totals.totalDirectCost,
      total_selling_price: totals.totalSellingPrice,
      total_vat: totals.totalVat,
      total_gross_price: totals.totalGrossPrice,
      created_by: userId,
      frozen_at: new Date().toISOString(),
    })
    .select("*")
    .single();
  if (revErr) throw revErr;

  const revId = String((revRow as any).id);
  await estimationClient
    .from("boq_revision_scopes")
    .update({ next_rev_no: scope.next_rev_no + 1, updated_at: new Date().toISOString() })
    .eq("id", scope.id);

  // Link unlinked scoped rows to this REV.00 baseline in place without altering prices
  const unlinkedIds = scoped.filter((r) => !r.boq_revision_id).map((r) => r.id);
  if (unlinkedIds.length > 0) {
    await estimationClient
      .from("boq_items")
      .update({ boq_revision_id: revId } as any)
      .in("id", unlinkedIds);
  }

  await estimationClient.from("boq_revision_events").insert({
    revision_id: revId,
    actor_id: userId,
    event_type: "created",
    reason: params.reason || "تهيئة خط الأساس REV.00",
    after_json: { itemCount: scoped.length, totalSellingPrice: totals.totalSellingPrice },
  });

  return mapDbRevision(revRow as any, tempSnapshots);
}

export async function freezeSupabaseRevision(revisionId: string, reason?: string): Promise<void> {
  const { data: userData } = await estimationClient.auth.getUser();
  const userId = userData.user?.id;
  if (!userId) throw new Error("يجب تسجيل الدخول أولاً.");

  const now = new Date().toISOString();
  const { error } = await estimationClient
    .from("boq_revisions")
    .update({ state: "approved", frozen_at: now, updated_at: now })
    .eq("id", revisionId);
  if (error) throw error;

  await estimationClient.from("boq_revision_events").insert({
    revision_id: revisionId,
    actor_id: userId,
    event_type: "frozen",
    reason: reason || "اعتماد داخلي وتجميد الإصدار",
  });
}

export async function createSupabaseRevisionFromSource(params: {
  source: BoqRevisionRecord;
  mode: Exclude<BoqRevisionCreationMode, "baseline">;
  reason: string;
  ownerRef?: string | null;
}): Promise<BoqRevisionRecord> {
  const { data: userData } = await estimationClient.auth.getUser();
  const userId = userData.user?.id;
  if (!userId) throw new Error("يجب تسجيل الدخول أولاً.");

  const scope = await getOrCreateSupabaseRevisionScope({
    projectId: params.source.projectId,
    tenderId: params.source.tenderId,
  });

  const { data: revRow, error: revErr } = await estimationClient
    .from("boq_revisions")
    .insert({
      scope_id: scope.id,
      owner_id: userId,
      project_id: params.source.projectId,
      tender_id: params.source.tenderId,
      rev_no: scope.next_rev_no,
      parent_revision_id: params.source.id,
      creation_mode: params.mode,
      reason: params.reason,
      owner_ref: params.ownerRef ?? null,
      state: "draft",
      content_hash: params.source.contentHash,
      total_direct_cost: params.mode === "fresh_zero" ? 0 : params.source.totalDirectCost,
      total_selling_price: params.mode === "fresh_zero" ? 0 : params.source.totalSellingPrice,
      total_vat: params.mode === "fresh_zero" ? 0 : params.source.totalVat,
      total_gross_price: params.mode === "fresh_zero" ? 0 : params.source.totalGrossPrice,
      created_by: userId,
    })
    .select("*")
    .single();
  if (revErr) throw revErr;

  const newRevId = String((revRow as any).id);
  await estimationClient
    .from("boq_revision_scopes")
    .update({ next_rev_no: scope.next_rev_no + 1, updated_at: new Date().toISOString() })
    .eq("id", scope.id);

  await estimationClient.from("boq_revision_events").insert({
    revision_id: newRevId,
    actor_id: userId,
    event_type: params.mode === "restore" ? "restored_as_new" : "created",
    reason: params.reason,
    before_json: { parentRevisionId: params.source.id, parentRevLabel: params.source.revLabel },
  });

  return mapDbRevision(revRow as any);
}
