/**
 * Supplier Quote Document Registry, Legacy Attachment Backfill & MVP Rollout Gates
 * Implements docs/design/supplier-quotation-data-model.svg & Plan §8-§10:
 * - Multi-document registry per quote revision (`supplier_quote_documents`)
 * - Legacy `delivery_terms` attachment inventory & missing-original flagging
 * - Inferred resource_type classification (`material` | `labor` | `equipment` | `subcontractor` | `quality_control`)
 * - Rollout feature flags keeping translation & auto-recall behind explicit gates
 */

import { estimationClient } from "@/lib/estimation-client";
import { isLocalDevelopment } from "@/lib/local-development";
import { resolveActiveWorkspaceContext } from "@/lib/workspace-company-service";
import { uploadQuoteDocumentAttachment, readLocalArtifactBytes, computeSha256Hex } from "@/lib/submission-storage";
import { readWorkspaceSetting, writeWorkspaceSetting } from "@/lib/workspace-settings";
import {
  detectAndRedactBankAccount,
  validateTriageLineForFinancialSave,
  type ConditionalCharge,
  type ExtractedQuoteDraftLine,
  type QuoteFieldEvidence,
  type QuoteTriageLine,
  type TriageLineDecision,
} from "@/lib/quote-document-extractor";
import type { QuoteTranslationResult } from "@/lib/quote-translator";
import type { Database } from "@/integrations/supabase/types";

export type ResourceType = Database["public"]["Enums"]["resource_type"];
export type QuoteFileRole =
  | "primary_quote"
  | "stamped_pdf"
  | "boq_breakdown_xlsx"
  | "supporting_evidence"
  | "legacy_migrated";

export interface RolloutFeatureGates {
  quoteTranslationEnabled: boolean;
  boqAutoRecallEnabled: boolean;
  quoteExtractionEnabled: boolean;
}

const DEFAULT_ROLLOUT_GATES: RolloutFeatureGates = {
  quoteTranslationEnabled: true,
  boqAutoRecallEnabled: false, // Enabled per category after acceptance sign-off (§10 line 135)
  quoteExtractionEnabled: true,
};

export function readRolloutFeatureGates(): RolloutFeatureGates {
  try {
    const raw = readWorkspaceSetting("mvp_rollout_gates");
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<RolloutFeatureGates>;
      return { ...DEFAULT_ROLLOUT_GATES, ...parsed };
    }
  } catch {
    // ignore parse error
  }
  return { ...DEFAULT_ROLLOUT_GATES };
}

export function writeRolloutFeatureGates(patch: Partial<RolloutFeatureGates>): RolloutFeatureGates {
  const next = { ...readRolloutFeatureGates(), ...patch };
  void writeWorkspaceSetting("mvp_rollout_gates", JSON.stringify(next));
  return next;
}

/**
 * Infer resource_type for extracted quote rows so mixed quotes (material + equipment + QC + subcontractor)
 * aren't blindly forced into `material` (§2 line 34 & G1).
 */
export function inferResourceTypeFromText(description: string): ResourceType {
  const txt = String(description ?? "").toLowerCase();
  if (/(فحص|اختبار|مكعبات|مختبر|ضبط\s*جودة|quality\s*control|cube\s*test|lab\s*test|core\s*test|slump)/i.test(txt)) {
    return "quality_control";
  }
  if (/(مقاول|باطن|مصنعية|توريد\s*وتركيب|subcontract|workmanship|installation|erection)/i.test(txt)) {
    return "subcontractor";
  }
  if (/(مضخة|بمب|رافعة|كرين|حفار|لودر|مولد|شاحنة|معدة|إيجار|pump|crane|excavator|loader|generator|equipment|rental)/i.test(txt)) {
    return "equipment";
  }
  if (/(عمالة|عامل|فني|حداد|نجار|بناء|يومية|طاقم|labor|labour|worker|carpenter|steel\s*fixer|crew)/i.test(txt)) {
    return "labor";
  }
  return "material";
}

export interface LegacyQuoteInventoryItem {
  quoteId: string;
  legacyStoragePath: string | null;
  legacyShortSha: string | null;
  status: "verified_local" | "cloud_object" | "missing_original" | "no_attachment";
  statusLabelAr: string;
}

/**
 * §9 Line 122 Legacy Attachment Inventory:
 * Reads existing `delivery_terms` note (`| مرفق: <path> (<shortSha>)`) without altering `delivery_terms`,
 * verifying local artifacts and flagging missing dev-only objects as "يتطلب استعادة الأصل".
 */
export function inspectLegacyQuoteAttachment(deliveryTerms: string | null | undefined, quoteId: string): LegacyQuoteInventoryItem {
  const text = String(deliveryTerms ?? "");
  const m = text.match(/مرفق:\s*([^\s(]+)(?:\s*\(([^)]+)\))?/);
  if (!m) {
    return {
      quoteId,
      legacyStoragePath: null,
      legacyShortSha: null,
      status: "no_attachment",
      statusLabelAr: "بدون مرفق",
    };
  }
  const path = m[1]!;
  const shortSha = m[2] ?? null;

  if (path.startsWith("local://")) {
    const localBytes = readLocalArtifactBytes(path);
    if (localBytes) {
      return {
        quoteId,
        legacyStoragePath: path,
        legacyShortSha: shortSha,
        status: "verified_local",
        statusLabelAr: "ملف محلي متحقق البصمة",
      };
    }
    return {
      quoteId,
      legacyStoragePath: path,
      legacyShortSha: shortSha,
      status: "missing_original",
      statusLabelAr: "يتطلب استعادة الأصل",
    };
  }

  return {
    quoteId,
    legacyStoragePath: path,
    legacyShortSha: shortSha,
    status: "cloud_object",
    statusLabelAr: "مستند محفوظ في المخزن الخاص",
  };
}

/**
 * Upload & register a quote document record in `supplier_quote_documents` (when quoteId is supplied)
 * alongside private storage bytes and SHA-256 verification.
 */
export async function uploadAndRegisterQuoteDocument(params: {
  projectId: string;
  quoteId: string;
  workspaceId: string;
  userId: string;
  file: File;
  fileRole?: QuoteFileRole;
}): Promise<{
  documentId: string | null;
  storagePath: string;
  sha256: string;
  byteSize: number;
  uploadedToCloudStorage: boolean;
}> {
  const stored = await uploadQuoteDocumentAttachment({
    projectId: params.projectId,
    quoteId: params.quoteId,
    file: params.file,
  });

  const inferredRole: QuoteFileRole =
    params.fileRole ??
    (params.file.name.toLowerCase().endsWith(".xlsx") || params.file.name.toLowerCase().endsWith(".xls")
      ? "boq_breakdown_xlsx"
      : "primary_quote");

  let documentId: string | null = null;
  try {
    const { data, error } = await estimationClient
      .from("supplier_quote_documents")
      .insert({
        workspace_id: params.workspaceId,
        project_id: params.projectId,
        quote_id: params.quoteId,
        object_key: stored.storagePath,
        original_file_name: params.file.name,
        mime_type: params.file.type || "application/octet-stream",
        file_size_bytes: stored.byteSize,
        file_sha256: stored.sha256,
        file_role: inferredRole,
        upload_status: "committed",
        uploaded_by: params.userId,
      })
      .select("id")
      .single();

    if (!error && data?.id) {
      documentId = data.id;
    }
  } catch {
    // Graceful fallback if table hasn't been pushed to remote Postgres yet (G0 check)
  }

  return {
    documentId,
    storagePath: stored.storagePath,
    sha256: stored.sha256,
    byteSize: stored.byteSize,
    uploadedToCloudStorage: stored.uploadedToCloudStorage,
  };
}

// ----------------------------------------------------------------------------
// §3 & §4 Unified Resource + Quote + Document + Triage + Translation Save
// ----------------------------------------------------------------------------

export interface UnifiedQuoteLinePayload {
  id: string;
  decision: TriageLineDecision;
  specification: string;
  pricingUnit: string;
  resourceType: ResourceType;
  packSize: number;
  packPrice: number;
  originalUnitPrice: number | null;
  comparisonUnitRate?: number | null;
  fixedOrderFee?: number;
  conditionalCharges?: ConditionalCharge[];
  minOrderCharge?: number;
  deliveryScope?: "supply_only" | "install_only" | "supply_and_install";
  taxBasis: "included" | "excluded" | "unknown";
  isLumpSum?: boolean;
  evidence: QuoteFieldEvidence;
  translation?: QuoteTranslationResult | null;
}

export interface UnifiedSaveRequest {
  projectId: string;
  workspaceId?: string;
  companyId?: string | null;
  userId: string;
  idempotencyKey: string;
  resource?: {
    id?: string;
    type: ResourceType;
    division?: string | null;
    code?: string | null;
    nameAr: string;
    unit: string;
    unitPrice: number;
  } | null;
  quote: {
    id?: string;
    supplierName: string;
    quoteNo?: string | null;
    city?: string | null;
    quoteDate?: string | null;
    validityDate?: string | null;
    status?: "quoted" | "reference" | "expired";
    vatIncluded?: boolean;
    transportIncluded?: boolean;
    deliveryTerms?: string;
    workType?: string | null;
    versionNo?: number;
  };
  stagedDocument?: {
    storagePath: string;
    sha256: string;
    byteSize: number;
    fileName: string;
    mimeType?: string;
    fileRole?: QuoteFileRole;
  } | null;
  items: UnifiedQuoteLinePayload[];
  triageLines?: QuoteTriageLine[];
}

export interface UnifiedSaveResult {
  quoteId: string;
  documentId: string | null;
  resourceId: string | null;
  savedItemsCount: number;
  idempotentReplay: boolean;
  payloadHash: string;
}

const localIdempotencyLedger = new Map<string, { payloadHash: string; result: UnifiedSaveResult }>();

export function clearLocalIdempotencyLedgerForTest(): void {
  localIdempotencyLedger.clear();
}

export async function computeUnifiedPayloadHash(req: UnifiedSaveRequest): Promise<string> {
  const canonical = JSON.stringify({
    projectId: req.projectId,
    resource: req.resource ?? null,
    quote: req.quote,
    fileSha: req.stagedDocument?.sha256 ?? null,
    items: req.items
      .filter((i) => i.decision === "approved")
      .map((i) => ({
        specification: i.specification,
        pricingUnit: i.pricingUnit,
        resourceType: i.resourceType,
        originalUnitPrice: i.originalUnitPrice,
        packSize: i.packSize,
        fixedOrderFee: i.fixedOrderFee ?? 0,
        taxBasis: i.taxBasis,
      })),
  });
  return computeSha256Hex(canonical);
}

/**
 * §2/§3/§5 Unified Save Contract:
 * - Requires explicit `decision === "approved"` + valid price, unit, scope & source location
 * - Preserves `original_unit_price` separately from comparison rates and `fixed_order_fee`
 * - Persists translations separately in `quote_line_translations` (never appending to `specification`)
 * - Enforces idempotency + conflict detection (`same key + different payload => IDEMPOTENCY_CONFLICT`)
 * - Invokes `save_quote_with_triage_atomic` RPC in PostgreSQL, with parity in local SQLite dev store
 */
export async function saveUnifiedResourceAndQuote(req: UnifiedSaveRequest): Promise<UnifiedSaveResult> {
  const payloadHash = await computeUnifiedPayloadHash(req);
  const ledgerKey = `${req.projectId}:${req.idempotencyKey}`;

  // Filter strictly by explicit 'approved' decision + financial save gate (§5 line 46)
  const validItems: UnifiedQuoteLinePayload[] = [];
  for (const item of req.items) {
    if (item.decision !== "approved") continue;
    const bankCheck = detectAndRedactBankAccount(item.specification, { hasProductCodeAndPriceColumns: true });
    const check = validateTriageLineForFinancialSave({
      decision: item.decision,
      unitPrice: item.originalUnitPrice,
      pricingUnit: item.pricingUnit,
      ...(item.deliveryScope ? { deliveryScope: item.deliveryScope } : {}),
      evidence: item.evidence,
      isBankLine: bankCheck.isBankLine,
    });
    if (!check.ok) {
      throw new Error(`TRIAGE_VALIDATION_FAILED: ${check.reason ?? "سطر غير مؤهل للحفظ"}`);
    }
    validItems.push(item);
  }

  // Local idempotency & conflict check
  const existingLocal = localIdempotencyLedger.get(ledgerKey);
  if (existingLocal) {
    if (existingLocal.payloadHash !== payloadHash) {
      throw new Error("IDEMPOTENCY_CONFLICT: مفتاح العملية مستخدم مسبقاً بمحتوى مختلف — لم يتم الحفظ");
    }
    return { ...existingLocal.result, idempotentReplay: true };
  }

  let resolvedCompanyId: string | null = req.companyId ?? null;
  let resolvedWorkspaceId: string | null = req.workspaceId ?? null;

  if (req.projectId) {
    const { data: projRow, error: projErr } = await estimationClient
      .from("projects")
      .select("id, company_id, workspace_id")
      .eq("id", req.projectId)
      .maybeSingle();
    if (projErr) throw projErr;

    if (projRow) {
      const projCompanyId = (projRow as any).company_id ? String((projRow as any).company_id) : null;
      const projWorkspaceId = (projRow as any).workspace_id ? String((projRow as any).workspace_id) : null;

      if (req.companyId != null && projCompanyId != null && req.companyId !== projCompanyId) {
        throw new Error(
          "CROSS_COMPANY_VIOLATION: الشركة المحددة لعرض السعر لا تطابق شركة المشروع.",
        );
      }
      if (req.workspaceId != null && projWorkspaceId != null && req.workspaceId !== projWorkspaceId) {
        throw new Error(
          "CROSS_WORKSPACE_VIOLATION: مساحة العمل المحددة لا تطابق مساحة عمل المشروع.",
        );
      }

      if (req.companyId === undefined) {
        resolvedCompanyId = projCompanyId;
      }
      if (!resolvedWorkspaceId && projWorkspaceId) {
        resolvedWorkspaceId = projWorkspaceId;
      }
    }
  }

  if (!resolvedWorkspaceId) {
    resolvedWorkspaceId = (await resolveActiveWorkspaceContext()).workspaceId;
  }

  if (resolvedCompanyId) {
    const { data: compRow, error: compErr } = await estimationClient
      .from("companies")
      .select("id, workspace_id")
      .eq("id", resolvedCompanyId)
      .maybeSingle();
    if (compErr) throw compErr;
    if (
      compRow &&
      (compRow as any).workspace_id != null &&
      String((compRow as any).workspace_id) !== resolvedWorkspaceId
    ) {
      throw new Error(
        "CROSS_WORKSPACE_VIOLATION: الشركة المحددة لا تنتمي إلى مساحة العمل النشطة.",
      );
    }
  }

  const rpcQuotePayload = {
    id: req.quote.id ?? crypto.randomUUID(),
    company_id: resolvedCompanyId,
    workspace_id: resolvedWorkspaceId,
    supplier_name: req.quote.supplierName.trim(),
    quote_no: req.quote.quoteNo?.trim() || null,
    city: req.quote.city?.trim() || "الرياض",
    quote_date: req.quote.quoteDate || null,
    validity_date: req.quote.validityDate || null,
    status: req.quote.status ?? "quoted",
    vat_included: Boolean(req.quote.vatIncluded),
    transport_included: req.quote.transportIncluded ?? true,
    delivery_terms: req.quote.deliveryTerms ?? "تسليم موقع المشروع",
    version_no: req.quote.versionNo ?? 1,
    source_sha256: req.stagedDocument?.sha256 ?? null,
    request_payload_hash: payloadHash,
    triage_summary: {
      total_extracted: req.items.length,
      approved_count: validItems.length,
    },
  };

  const rpcItemsPayload = validItems.map((l) => ({
    decision: l.decision,
    resource_id: req.resource?.id ?? null,
    resource_type: l.resourceType,
    specification: l.specification,
    pricing_unit: l.pricingUnit,
    pack_size: l.packSize,
    pack_price: l.packPrice,
    unit_price: Number(l.originalUnitPrice ?? 0),
    original_unit_price: Number(l.originalUnitPrice ?? 0),
    fixed_order_fee: Number(l.fixedOrderFee ?? 0),
    conditional_charges: l.conditionalCharges ?? [],
    delivery_scope: l.deliveryScope ?? "supply_only",
    scope_tag:
      l.resourceType === "subcontractor"
        ? "subcontract_package"
        : l.resourceType === "equipment"
          ? "equipment_rental"
          : l.resourceType === "quality_control"
            ? "qc_testing"
            : "material_only",
    min_order_charge: Number(l.minOrderCharge ?? 0),
    tax_basis: l.taxBasis,
    is_lump_sum: Boolean(l.isLumpSum),
    source_page: l.evidence.pageNumber ?? null,
    source_cell_ref: l.evidence.cellRef ?? null,
  }));

  const rpcTriagePayload = (req.triageLines ?? []).map((t) => ({
    file_sha256: req.stagedDocument?.sha256 ?? "",
    page_number: t.evidence.pageNumber ?? null,
    row_number: t.evidence.rowNumber ?? null,
    cell_ref: t.evidence.cellRef ?? null,
    redacted_original_text: t.redactedOriginalText,
    is_bank_redacted: t.isBankAccountRedacted,
    bucket: t.bucket,
    bucket_reason: t.bucketReason,
    reviewer_decision: t.approvedForSave ? "approved" : "excluded",
  }));

  const rpcTranslationsPayload = validItems
    .filter((i) => i.translation && i.translation.verificationStatus === "verified" && !i.translation.blockedByBankRedaction)
    .map((i) => ({
      source_lang: i.translation!.sourceLang,
      target_lang: i.translation!.targetLang,
      source_text: i.translation!.sourceText,
      translated_text: i.translation!.translatedText,
      glossary_version: i.translation!.glossaryVersion,
      verification_status: i.translation!.verificationStatus,
    }));

  const rpcDocPayload = req.stagedDocument
    ? {
        object_key: req.stagedDocument.storagePath,
        original_file_name: req.stagedDocument.fileName,
        mime_type: req.stagedDocument.mimeType ?? "application/octet-stream",
        file_size_bytes: req.stagedDocument.byteSize,
        file_sha256: req.stagedDocument.sha256,
        file_role: req.stagedDocument.fileRole ?? "primary_quote",
      }
    : null;

  if (!isLocalDevelopment()) {
    const rpcClient = estimationClient as unknown as {
      rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: any; error: any }>;
    };
    const { data, error } = await rpcClient.rpc("save_quote_with_triage_atomic", {
      p_project_id: req.projectId,
      p_idempotency_key: req.idempotencyKey,
      p_quote: rpcQuotePayload,
      p_items: rpcItemsPayload,
      p_triage_lines: rpcTriagePayload,
      p_document: rpcDocPayload,
      p_translations: rpcTranslationsPayload,
      p_resource: req.resource
        ? {
            id: req.resource.id ?? null,
            workspace_id: resolvedWorkspaceId,
            company_id: resolvedCompanyId,
            type: req.resource.type,
            division: req.resource.division ?? null,
            code: req.resource.code ?? null,
            name_ar: req.resource.nameAr,
            unit: req.resource.unit,
            unit_price: req.resource.unitPrice,
          }
        : null,
    });
    if (error) throw new Error(error.message || "فشل الحفظ الذري في الخادم");
    const out: UnifiedSaveResult = {
      quoteId: data?.quote_id ?? rpcQuotePayload.id,
      documentId: data?.document_id ?? null,
      resourceId: data?.resource_id ?? req.resource?.id ?? null,
      savedItemsCount: Number(data?.saved_items_count ?? rpcItemsPayload.length),
      idempotentReplay: Boolean(data?.idempotent_replay),
      payloadHash,
    };
    localIdempotencyLedger.set(ledgerKey, { payloadHash, result: out });
    return out;
  }

  // Local SQLite / offline parity transaction path
  let resourceId: string | null = req.resource?.id ?? null;
  if (req.resource) {
    resourceId = resourceId ?? crypto.randomUUID();
    const { error: resErr } = await estimationClient.from("resources").insert({
      id: resourceId,
      workspace_id: resolvedWorkspaceId,
      company_id: resolvedCompanyId,
      user_id: req.userId,
      project_id: req.projectId,
      type: req.resource.type,
      division: req.resource.division ?? null,
      code: req.resource.code ?? null,
      name_ar: req.resource.nameAr,
      unit: req.resource.unit,
      unit_price: req.resource.unitPrice,
    });
    if (resErr) throw resErr;
  }

  const quoteId = rpcQuotePayload.id;
  const attachmentSuffix = req.stagedDocument
    ? ` | مرفق: ${req.stagedDocument.storagePath} (${req.stagedDocument.sha256.slice(0, 10)})`
    : "";

  const { error: qErr } = await estimationClient.from("supplier_quotes").insert({
    id: quoteId,
    workspace_id: resolvedWorkspaceId,
    company_id: resolvedCompanyId,
    project_id: req.projectId,
    supplier_name: rpcQuotePayload.supplier_name,
    quote_no: rpcQuotePayload.quote_no ?? `SQ-${Date.now().toString().slice(-5)}`,
    city: rpcQuotePayload.city,
    quote_date: rpcQuotePayload.quote_date,
    validity_date: rpcQuotePayload.validity_date,
    status: rpcQuotePayload.status,
    vat_included: rpcQuotePayload.vat_included,
    transport_included: rpcQuotePayload.transport_included,
    delivery_terms: `${rpcQuotePayload.delivery_terms}${attachmentSuffix}`,
    work_type: req.quote.workType?.trim() || null,
    created_by: req.userId,
    version_no: rpcQuotePayload.version_no,
    idempotency_key: req.idempotencyKey,
    source_sha256: rpcQuotePayload.source_sha256,
    request_payload_hash: payloadHash,
  });
  if (qErr) throw qErr;

  let documentId: string | null = null;
  if (req.stagedDocument) {
    try {
      const { data: docData } = await estimationClient
        .from("supplier_quote_documents")
        .insert({
          workspace_id: resolvedWorkspaceId,
          project_id: req.projectId,
          quote_id: quoteId,
          object_key: req.stagedDocument.storagePath,
          original_file_name: req.stagedDocument.fileName,
          mime_type: req.stagedDocument.mimeType ?? "application/octet-stream",
          file_size_bytes: req.stagedDocument.byteSize,
          file_sha256: req.stagedDocument.sha256,
          file_role: req.stagedDocument.fileRole ?? "primary_quote",
          upload_status: "committed",
          uploaded_by: req.userId,
        })
        .select("id")
        .single();
      documentId = docData?.id ?? null;
    } catch {
      // ignore if local store lacks table
    }
  }

  let savedItemsCount = 0;
  if (validItems.length > 0) {
    const itemRows = validItems.map((l) => ({
      quote_id: quoteId,
      document_id: documentId,
      resource_id: resourceId,
      resource_type: l.resourceType,
      tax_basis: l.taxBasis,
      source_page: l.evidence.pageNumber ?? null,
      source_cell_ref: l.evidence.cellRef ?? null,
      specification: l.specification,
      pricing_unit: l.pricingUnit,
      pack_size: l.packSize,
      pack_price: l.packPrice,
      unit_price: Number(l.originalUnitPrice ?? 0),
      original_unit_price: Number(l.originalUnitPrice ?? 0),
      fixed_order_fee: Number(l.fixedOrderFee ?? 0),
      conditional_charges: (l.conditionalCharges ?? []) as unknown as Database["public"]["Tables"]["supplier_quote_items"]["Row"]["conditional_charges"],
      delivery_scope: l.deliveryScope ?? "supply_only",
      scope_tag:
        l.resourceType === "subcontractor"
          ? "subcontract_package"
          : l.resourceType === "equipment"
            ? "equipment_rental"
            : l.resourceType === "quality_control"
              ? "qc_testing"
              : "material_only",
      min_order_charge: Number(l.minOrderCharge ?? 0),
    }));
    const { data: inserted, error: itemsErr } = await estimationClient
      .from("supplier_quote_items")
      .insert(itemRows)
      .select("id");
    if (itemsErr) throw itemsErr;
    savedItemsCount = inserted?.length ?? itemRows.length;
  }

  const out: UnifiedSaveResult = {
    quoteId,
    documentId,
    resourceId,
    savedItemsCount,
    idempotentReplay: false,
    payloadHash,
  };
  localIdempotencyLedger.set(ledgerKey, { payloadHash, result: out });
  return out;
}

export function buildDraftItemsForUnifiedSave(
  draftLines: ExtractedQuoteDraftLine[],
  decisions: Record<string, TriageLineDecision>,
  resourceTypes: Record<string, ResourceType>,
  translations: Record<string, QuoteTranslationResult>,
): UnifiedQuoteLinePayload[] {
  return draftLines.map((l) => ({
    id: l.id,
    decision: decisions[l.id] ?? "suggested",
    specification: l.description,
    pricingUnit: l.unit || "وحدة",
    resourceType: resourceTypes[l.id] ?? inferResourceTypeFromText(l.description),
    packSize: 1,
    packPrice: Number(l.rawUnitPrice ?? 0),
    originalUnitPrice: l.rawUnitPrice,
    comparisonUnitRate: l.effectiveComparisonRate ?? l.rawUnitPrice,
    fixedOrderFee: 0,
    conditionalCharges: l.conditionalCharges,
    minOrderCharge: 0,
    deliveryScope: "supply_only",
    taxBasis: l.taxBasis,
    isLumpSum: l.isLumpSum,
    evidence: l.evidence,
    translation: translations[l.id] ?? null,
  }));
}

// ----------------------------------------------------------------------------
// §3 Line 25 & 27: Orphan Staged Asset Cleanup & Legacy Attachment Backfill
// ----------------------------------------------------------------------------

export interface BackfillLegacySummary {
  scannedQuotesCount: number;
  migratedCount: number;
  missingOriginalCount: number;
  skippedAlreadyMigratedCount: number;
  missingOriginals: Array<{ quoteId: string; objectKey: string; label: string }>;
}

/**
 * §9 Lines 120-124 Batch Legacy Attachment Migration:
 * Inventories existing `supplier_quotes.delivery_terms` attachments without mutating `delivery_terms`,
 * verifies bytes + computes full SHA-256, and writes structured records into `supplier_quote_documents`
 * (`legacy_migrated` / `committed` or `missing_original` -> "يتطلب استعادة الأصل").
 */
export async function backfillLegacyQuoteDocuments(params: {
  projectId: string;
  workspaceId: string;
  userId: string;
}): Promise<BackfillLegacySummary> {
  const [{ data: quotes, error: qErr }, { data: existingDocs }] = await Promise.all([
    estimationClient
      .from("supplier_quotes")
      .select("id, delivery_terms, source_sha256")
      .eq("project_id", params.projectId),
    estimationClient
      .from("supplier_quote_documents")
      .select("id, quote_id")
      .eq("project_id", params.projectId),
  ]);

  if (qErr) throw qErr;

  const existingQuoteIds = new Set(
    ((existingDocs as Array<{ quote_id?: string | null }> | null) ?? [])
      .map((d) => d.quote_id)
      .filter((id): id is string => Boolean(id)),
  );

  let scannedQuotesCount = 0;
  let migratedCount = 0;
  let missingOriginalCount = 0;
  let skippedAlreadyMigratedCount = 0;
  const missingOriginals: Array<{ quoteId: string; objectKey: string; label: string }> = [];

  for (const q of (quotes as Array<{ id: string; delivery_terms?: string | null; source_sha256?: string | null }> | null) ?? []) {
    const inspected = inspectLegacyQuoteAttachment(q.delivery_terms, q.id);
    if (inspected.status === "no_attachment" || !inspected.legacyStoragePath) continue;

    scannedQuotesCount++;
    if (existingQuoteIds.has(q.id)) {
      skippedAlreadyMigratedCount++;
      continue;
    }

    const storagePath = inspected.legacyStoragePath;
    const fileName = storagePath.split("/").pop() || "legacy-quote-attachment";

    let fullSha256: string | null = null;
    let byteSize = 0;
    let contentType = "application/octet-stream";

    if (storagePath.startsWith("local://")) {
      const artifact = readLocalArtifactBytes(storagePath);
      if (artifact) {
        fullSha256 = await computeSha256Hex(artifact.bytes);
        byteSize = artifact.bytes.byteLength;
        contentType = artifact.contentType || contentType;
      }
    } else if (!isLocalDevelopment()) {
      try {
        const { supabase } = await import("@/integrations/supabase/client");
        const { data: blob, error: dlErr } = await supabase.storage
          .from("tender-documents")
          .download(storagePath);
        if (!dlErr && blob) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          fullSha256 = await computeSha256Hex(bytes);
          byteSize = bytes.byteLength;
          contentType = blob.type || contentType;
        }
      } catch {
        // Unable to read cloud object -> flag as missing_original
      }
    }

    const isFound = Boolean(fullSha256);
    const { error: insErr } = await estimationClient
      .from("supplier_quote_documents")
      .insert({
        workspace_id: params.workspaceId,
        project_id: params.projectId,
        quote_id: q.id,
        object_key: storagePath,
        original_file_name: fileName,
        mime_type: contentType,
        file_size_bytes: byteSize,
        file_sha256: fullSha256 ?? q.source_sha256 ?? inspected.legacyShortSha ?? "missing_original",
        file_role: "legacy_migrated",
        upload_status: isFound ? "committed" : "missing_original",
        uploaded_by: params.userId,
      });

    if (insErr) throw insErr;

    if (isFound) {
      migratedCount++;
    } else {
      missingOriginalCount++;
      missingOriginals.push({
        quoteId: q.id,
        objectKey: storagePath,
        label: "يتطلب استعادة الأصل",
      });
    }
  }

  return {
    scannedQuotesCount,
    migratedCount,
    missingOriginalCount,
    skippedAlreadyMigratedCount,
    missingOriginals,
  };
}

export async function cleanupOrphanedQuoteDocuments(params: {
  projectId: string;
  olderThanHours?: number;
}): Promise<{ markedOrphanedCount: number; orphanedObjectKeys: string[] }> {
  const hours = Math.max(1, params.olderThanHours ?? 24);
  if (!isLocalDevelopment()) {
    const rpcClient = estimationClient as unknown as {
      rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: any; error: any }>;
    };
    const { data, error } = await rpcClient.rpc("cleanup_orphaned_quote_documents", {
      p_project_id: params.projectId,
      p_older_than_hours: hours,
    });
    if (error) throw new Error(error.message || "فشل تنظيف الملفات المؤقتة");
    return {
      markedOrphanedCount: Number(data?.marked_orphaned_count ?? 0),
      orphanedObjectKeys: Array.isArray(data?.orphaned_object_keys) ? data.orphaned_object_keys : [],
    };
  }

  // Local SQLite dev store parity
  const cutoffIso = new Date(Date.now() - hours * 3600_000).toISOString();
  const [{ data: docs }, { data: quotes }] = await Promise.all([
    estimationClient
      .from("supplier_quote_documents")
      .select("id, quote_id, object_key, upload_status, created_at")
      .eq("project_id", params.projectId),
    estimationClient
      .from("supplier_quotes")
      .select("id")
      .eq("project_id", params.projectId),
  ]);

  const liveQuoteIds = new Set(((quotes as Array<{ id: string }> | null) ?? []).map((q) => q.id));
  const orphanedKeys: string[] = [];

  for (const d of (docs as Array<{ id: string; quote_id?: string | null; object_key: string; upload_status: string; created_at?: string }> | null) ?? []) {
    const isExpired = !d.created_at || d.created_at < cutoffIso;
    const hasLiveQuote = Boolean(d.quote_id && liveQuoteIds.has(d.quote_id));
    if (d.upload_status === "staged" && isExpired && !hasLiveQuote) {
      await estimationClient
        .from("supplier_quote_documents")
        .update({ upload_status: "orphaned" })
        .eq("id", d.id);
      orphanedKeys.push(d.object_key);
    }
  }

  return {
    markedOrphanedCount: orphanedKeys.length,
    orphanedObjectKeys: orphanedKeys,
  };
}
