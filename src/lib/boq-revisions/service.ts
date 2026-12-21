/**
 * BOQ Revision Service Layer (BOQ_REVISION_MANAGEMENT_AR V1.0 §3.3)
 * Pure state-transition & persistence-ready service supporting:
 * - Scope creation (baseline vs tender)
 * - createRevision (reprice_same, owner_modified, fresh_zero, from_scenario, restore)
 * - Idempotency receipts (`operationId` + requestHash)
 * - Optimistic concurrency (`expectedRowVersion`)
 * - Strict immutability guard on frozen revisions (`approved`, `submitted`, `archived`)
 * - Append-only audit events
 */

import { compareBoqRevisionsV2 } from "./matcher";
import { buildRevisionScopeKey, findActiveDraftOrReview, formatRevLabel, isRevisionFrozen } from "./scope";
import { computeRevisionTotals } from "./variance-engine";
import type {
  BoqRevisionComparisonResult,
  BoqRevisionCreationMode,
  BoqRevisionEvent,
  BoqRevisionItemSnapshot,
  BoqRevisionReceipt,
  BoqRevisionRecord,
  BoqRevisionScopeRecord,
} from "./types";

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Deterministic FNV-1a 64-bit-like hex hash over sorted revision content (browser & Node safe). */
export function computeRevisionContentHash(items: BoqRevisionItemSnapshot[]): string {
  const canonical = JSON.stringify(
    [...items]
      .map((i) => [
        i.itemCode,
        i.descriptionAr,
        i.descriptionEn ?? "",
        i.unit,
        i.quantity,
        i.unitPrice,
        i.directUnitCost,
        i.pricingMethod ?? "",
        i.generalCondition ?? "",
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
  let h = 2166136261;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `revhash-${(h >>> 0).toString(16).padStart(8, "0")}-${items.length}`;
}

export class BoqRevisionStore {
  private scopes = new Map<string, BoqRevisionScopeRecord>();
  private revisions = new Map<string, BoqRevisionRecord>();
  private events: BoqRevisionEvent[] = [];
  private receipts = new Map<string, BoqRevisionReceipt>();
  private comparisons = new Map<string, BoqRevisionComparisonResult>();

  getOrCreateScope(params: {
    workspaceId: string;
    projectId: string;
    tenderId: string | null;
  }): BoqRevisionScopeRecord {
    const key = buildRevisionScopeKey(params.projectId, params.tenderId);
    let existing = this.scopes.get(key);
    if (!existing) {
      existing = {
        id: makeId("scope"),
        workspaceId: params.workspaceId,
        projectId: params.projectId,
        tenderId: params.tenderId,
        nextRevNo: 0,
      };
      this.scopes.set(key, existing);
    }
    return existing;
  }

  listRevisions(projectId: string, tenderId: string | null): BoqRevisionRecord[] {
    const key = buildRevisionScopeKey(projectId, tenderId);
    const scope = this.scopes.get(key);
    if (!scope) return [];
    return [...this.revisions.values()]
      .filter((r) => r.scopeId === scope.id)
      .sort((a, b) => a.revNo - b.revNo);
  }

  getRevision(revisionId: string, actorWorkspaceId?: string): BoqRevisionRecord | null {
    const rev = this.revisions.get(revisionId) ?? null;
    if (!rev) return null;
    if (actorWorkspaceId && rev.workspaceId !== actorWorkspaceId) {
      throw new Error("PERMISSION_DENIED: لا تملك صلاحية الوصول إلى هذا الإصدار.");
    }
    return rev;
  }

  listEvents(revisionId: string): BoqRevisionEvent[] {
    return this.events.filter((e) => e.revisionId === revisionId);
  }

  createBaselineRevision(params: {
    workspaceId: string;
    projectId: string;
    tenderId: string | null;
    items: Omit<BoqRevisionItemSnapshot, "id" | "boqRevisionId" | "lineageId">[];
    vatRate?: number;
    currency?: string;
    actorId: string;
    ownerFileSha256?: string | null;
    ownerFileName?: string | null;
    reason?: string;
  }): BoqRevisionRecord {
    const scope = this.getOrCreateScope({
      workspaceId: params.workspaceId,
      projectId: params.projectId,
      tenderId: params.tenderId,
    });
    const revId = makeId("rev");
    const revNo = scope.nextRevNo++;
    const now = new Date().toISOString();
    const clonedItems: BoqRevisionItemSnapshot[] = params.items.map((item) => ({
      ...item,
      id: makeId("bitem"),
      boqRevisionId: revId,
      lineageId: makeId("lin"),
    }));
    const vatRate = params.vatRate ?? 15;
    const totals = computeRevisionTotals(clonedItems, vatRate);
    const rev: BoqRevisionRecord = {
      id: revId,
      scopeId: scope.id,
      workspaceId: params.workspaceId,
      projectId: params.projectId,
      tenderId: params.tenderId,
      revNo,
      revLabel: formatRevLabel(revNo),
      parentRevisionId: null,
      creationMode: "baseline",
      reason: params.reason ?? "خط الأساس الأولي",
      state: "approved",
      rowVersion: 1,
      contentHash: computeRevisionContentHash(clonedItems),
      calcEngineVersion: "v1",
      currency: params.currency ?? "SAR",
      vatRate,
      roundingPolicy: "round_2",
      ownerFileSha256: params.ownerFileSha256 ?? null,
      ownerFileName: params.ownerFileName ?? null,
      ...totals,
      createdBy: params.actorId,
      createdAt: now,
      updatedAt: now,
      frozenAt: now,
      items: clonedItems,
    };
    this.revisions.set(rev.id, rev);
    this.events.push({
      id: makeId("evt"),
      revisionId: rev.id,
      actorId: params.actorId,
      eventType: "created",
      reason: rev.reason,
      createdAt: now,
    });
    return rev;
  }

  createRevision(params: {
    sourceRevisionId: string;
    mode: Exclude<BoqRevisionCreationMode, "baseline">;
    reason: string;
    actorId: string;
    actorWorkspaceId: string;
    operationId: string;
    expectedRowVersion?: number;
    ownerRef?: string | null;
    newOwnerItems?: Omit<BoqRevisionItemSnapshot, "id" | "boqRevisionId" | "lineageId">[];
    sourceScenarioId?: string | null;
    priceOverridesByItemCode?: Record<string, number>;
  }): BoqRevisionRecord {
    const source = this.getRevision(params.sourceRevisionId, params.actorWorkspaceId);
    if (!source) throw new Error("NOT_FOUND: الإصدار المصدر غير موجود.");

    const receiptKey = `${source.scopeId}::${params.operationId}`;
    const requestHash = JSON.stringify([params.sourceRevisionId, params.mode, params.reason, params.ownerRef ?? ""]);
    const existingReceipt = this.receipts.get(receiptKey);
    if (existingReceipt) {
      if (existingReceipt.requestHash !== requestHash) {
        throw new Error("IDEMPOTENCY_CONFLICT: تم استخدام نفس معرف العملية بحمولة مختلفة.");
      }
      return existingReceipt.result as BoqRevisionRecord;
    }

    if (params.expectedRowVersion !== undefined && source.rowVersion !== params.expectedRowVersion) {
      throw new Error("CONCURRENCY_CONFLICT: تم تعديل الإصدار المصدر من جلسة أخرى.");
    }

    const existingDraft = findActiveDraftOrReview(this.listRevisions(source.projectId, source.tenderId));
    if (existingDraft) {
      throw new Error(
        `ACTIVE_DRAFT_EXISTS: توجد مسودة نشطة بالفعل (${existingDraft.revLabel}). أغلقها أو أرشفها قبل إنشاء إصدار جديد.`,
      );
    }

    const scope = this.getOrCreateScope({
      workspaceId: source.workspaceId,
      projectId: source.projectId,
      tenderId: source.tenderId,
    });
    const revId = makeId("rev");
    const revNo = scope.nextRevNo++;
    const now = new Date().toISOString();

    const itemIdMap = new Map<string, string>();
    let items: BoqRevisionItemSnapshot[];

    if (params.mode === "owner_modified" && params.newOwnerItems) {
      items = params.newOwnerItems.map((item) => ({
        ...item,
        id: makeId("bitem"),
        boqRevisionId: revId,
        lineageId: makeId("lin"),
      }));
    } else {
      for (const oldItem of source.items) {
        itemIdMap.set(oldItem.id, makeId("bitem"));
      }
      items = source.items.map((oldItem) => {
        const newId = itemIdMap.get(oldItem.id)!;
        const overridePrice = params.priceOverridesByItemCode?.[oldItem.itemCode];
        if (params.mode === "fresh_zero") {
          return {
            ...oldItem,
            id: newId,
            boqRevisionId: revId,
            sourceItemId: oldItem.id,
            parentId: oldItem.parentId ? (itemIdMap.get(oldItem.parentId) ?? null) : null,
            unitPrice: null,
            directUnitCost: null,
            pricingMethod: "unpriced",
            analysisComponents: [],
          };
        }
        return {
          ...oldItem,
          id: newId,
          boqRevisionId: revId,
          sourceItemId: oldItem.id,
          parentId: oldItem.parentId ? (itemIdMap.get(oldItem.parentId) ?? null) : null,
          ...(overridePrice !== undefined ? { unitPrice: overridePrice } : {}),
          ...(oldItem.analysisComponents
            ? { analysisComponents: oldItem.analysisComponents.map((c) => ({ ...c, id: makeId("comp") })) }
            : {}),
        };
      });
    }

    const totals = computeRevisionTotals(items, source.vatRate);
    const created: BoqRevisionRecord = {
      id: revId,
      scopeId: scope.id,
      workspaceId: source.workspaceId,
      projectId: source.projectId,
      tenderId: source.tenderId,
      revNo,
      revLabel: formatRevLabel(revNo),
      parentRevisionId: source.id,
      creationMode: params.mode,
      reason: params.reason,
      ownerRef: params.ownerRef ?? source.ownerRef ?? null,
      state: "draft",
      rowVersion: 1,
      contentHash: computeRevisionContentHash(items),
      calcEngineVersion: source.calcEngineVersion,
      currency: source.currency,
      vatRate: source.vatRate,
      roundingPolicy: source.roundingPolicy,
      sourceScenarioId: params.sourceScenarioId ?? null,
      ...totals,
      createdBy: params.actorId,
      createdAt: now,
      updatedAt: now,
      items,
    };

    this.revisions.set(created.id, created);
    this.events.push({
      id: makeId("evt"),
      revisionId: created.id,
      actorId: params.actorId,
      eventType: params.mode === "restore" ? "restored_as_new" : "created",
      reason: params.reason,
      createdAt: now,
      beforeSummary: { parentRevLabel: source.revLabel, parentTotal: source.totalSellingPrice },
      afterSummary: { revLabel: created.revLabel, newTotal: created.totalSellingPrice },
    });
    this.receipts.set(receiptKey, {
      scopeId: scope.id,
      operationId: params.operationId,
      requestHash,
      result: created,
      createdAt: now,
    });
    return created;
  }

  updateDraftItem(params: {
    revisionId: string;
    itemCode: string;
    patch: Partial<Pick<BoqRevisionItemSnapshot, "quantity" | "unitPrice" | "directUnitCost" | "descriptionAr" | "descriptionEn" | "generalCondition" | "specs" | "analysisComponents" | "markupPct">>;
    expectedRowVersion?: number;
    actorId: string;
    actorWorkspaceId: string;
  }): BoqRevisionRecord {
    const rev = this.getRevision(params.revisionId, params.actorWorkspaceId);
    if (!rev) throw new Error("NOT_FOUND: الإصدار غير موجود.");
    if (isRevisionFrozen(rev.state)) {
      throw new Error(`FROZEN_REVISION_IMMUTABLE: لا يمكن تعديل إصدار مجمّد (${rev.revLabel} — ${rev.state}).`);
    }
    if (params.expectedRowVersion !== undefined && rev.rowVersion !== params.expectedRowVersion) {
      throw new Error("CONCURRENCY_CONFLICT: تم تعديل المسودة من جلسة أخرى.");
    }

    const updatedItems = rev.items.map((i) =>
      i.itemCode === params.itemCode ? { ...i, ...params.patch } : i,
    );
    const totals = computeRevisionTotals(updatedItems, rev.vatRate);
    const updated: BoqRevisionRecord = {
      ...rev,
      items: updatedItems,
      rowVersion: rev.rowVersion + 1,
      contentHash: computeRevisionContentHash(updatedItems),
      ...totals,
      updatedAt: new Date().toISOString(),
    };
    this.revisions.set(updated.id, updated);

    // Mark any prior comparisons involving this revision as stale
    for (const [k, cmp] of this.comparisons) {
      if (cmp.baseRevisionId === rev.id || cmp.newRevisionId === rev.id) {
        this.comparisons.set(k, { ...cmp, status: "stale" });
      }
    }

    this.events.push({
      id: makeId("evt"),
      revisionId: updated.id,
      actorId: params.actorId,
      eventType: "updated",
      reason: `تعديل البند ${params.itemCode}`,
      createdAt: updated.updatedAt,
    });
    return updated;
  }

  freezeRevision(params: {
    revisionId: string;
    actorId: string;
    actorWorkspaceId: string;
    reason?: string;
  }): BoqRevisionRecord {
    const rev = this.getRevision(params.revisionId, params.actorWorkspaceId);
    if (!rev) throw new Error("NOT_FOUND: الإصدار غير موجود.");
    if (isRevisionFrozen(rev.state)) return rev;

    const now = new Date().toISOString();
    const frozen: BoqRevisionRecord = {
      ...rev,
      state: "approved",
      rowVersion: rev.rowVersion + 1,
      frozenAt: now,
      updatedAt: now,
    };
    this.revisions.set(frozen.id, frozen);
    this.events.push({
      id: makeId("evt"),
      revisionId: frozen.id,
      actorId: params.actorId,
      eventType: "frozen",
      reason: params.reason ?? "اعتماد داخلي وتجميد الإصدار",
      createdAt: now,
    });
    return frozen;
  }

  recordSubmission(params: {
    revisionId: string;
    actorId: string;
    actorWorkspaceId: string;
    attachmentSha256: string;
    reason?: string;
  }): BoqRevisionRecord {
    const rev = this.getRevision(params.revisionId, params.actorWorkspaceId);
    if (!rev) throw new Error("NOT_FOUND: الإصدار غير موجود.");
    if (rev.state !== "approved") {
      throw new Error("INVALID_STATE: يجب اعتماد الإصدار وتجميده قبل تسجيل التقديم.");
    }
    const now = new Date().toISOString();
    const submitted: BoqRevisionRecord = {
      ...rev,
      state: "submitted",
      submittedAt: now,
      updatedAt: now,
    };
    this.revisions.set(submitted.id, submitted);
    this.events.push({
      id: makeId("evt"),
      revisionId: submitted.id,
      actorId: params.actorId,
      eventType: "submitted",
      reason: params.reason ?? "تقديم رسمي للعميل",
      attachmentSha256: params.attachmentSha256,
      createdAt: now,
    });
    return submitted;
  }

  compareRevisions(params: {
    baseRevisionId: string;
    newRevisionId: string;
    actorWorkspaceId: string;
    manualGroups?: Array<{ baseIds: string[]; newIds: string[]; reason?: string }>;
  }): BoqRevisionComparisonResult {
    const base = this.getRevision(params.baseRevisionId, params.actorWorkspaceId);
    const next = this.getRevision(params.newRevisionId, params.actorWorkspaceId);
    if (!base || !next) throw new Error("NOT_FOUND: أحد طرفي المقارنة غير موجود.");
    if (base.scopeId !== next.scopeId) {
      throw new Error("PERMISSION_DENIED: لا يمكن مقارنة إصدارين من نطاقين مختلفين.");
    }
    const result = compareBoqRevisionsV2({
      baseRevision: base,
      newRevision: next,
      ...(params.manualGroups ? { manualGroups: params.manualGroups } : {}),
    });
    this.comparisons.set(result.id, result);
    return result;
  }

  getComparison(comparisonId: string): BoqRevisionComparisonResult | null {
    return this.comparisons.get(comparisonId) ?? null;
  }
}
