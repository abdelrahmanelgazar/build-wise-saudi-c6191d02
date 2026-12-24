import { computeDirectUnitCost } from "../src/lib/estimation-calc";
import { validComparisonRows, type ComparisonDraft } from "../src/lib/boq-comparison-draft";

export type Row = Record<string, unknown>;

export type LocalFilterOp = "eq" | "neq" | "is" | "in";
export type LocalFilter = [string, unknown] | [string, LocalFilterOp, unknown];

const defaults = {
  workspaces: { mode: "freelance" },
  legacy_migration_audit: {},
  projects: { status: "studying", estimated_value: 0, budget: 0 },
  resources: { unit_price: null },
  boq_items: {
    quantity: 0,
    material_cost: 0,
    labor_cost: 0,
    equipment_cost: 0,
    subcontractor_cost: 0,
    quality_control_cost: 0,
    is_group: false,
    level: 0,
    sort_order: 0,
    row_kind: "item",
  },
  boq_excel_versions: { sheet_names: [], writeback_map: {}, imported_count: 0, status: "active" },
  project_rfi_addenda: { entry_type: "rfi", impacted_boq_item_ids: [], cost_impact_sar: 0, status: "draft" },
  tender_evaluations: {
    technical_fit_score: 3,
    commercial_capacity_score: 3,
    client_relationship_score: 3,
    margin_attractiveness_score: 3,
    risk_exposure_score: 3,
    overall_score: 60,
    decision: "pending",
  },
  price_analysis_items: { quantity: 0, unit_price: 0, sort_order: 0 },
  price_analysis_markup: { indirect_pct: 0, overhead_pct: 0, risk_pct: 0, profit_pct: 0 },
  project_files: {},
  clients: { status: "active", type: "government" },
  tenders: { status: "studying", estimated_value: 0 },
  tender_transitions: {},
  companies: {},
  company_client_links: {},
  supplier_quotes: { currency: "SAR", version_no: 1, status: "quoted", vat_included: false, transport_included: true },
  supplier_quote_items: {
    pack_size: 1,
    pack_price: 0,
    unit_price: 0,
    waste_pct: 0,
    unit_conversion_factor: 1,
    vat_included: false,
    transport_included: true,
    min_order_qty: 0,
    min_order_charge: 0,
    shift_hours: 8,
    resource_type: "material",
    tax_basis: "unknown",
    fixed_order_fee: 0,
    conditional_charges: [],
    delivery_scope: "supply_only",
    is_lump_sum: false,
  },
  supplier_quote_documents: { file_size_bytes: 0, file_role: "primary_quote", upload_status: "staged" },
  supplier_quotation_audit_events: { metadata: {} },
  quote_scan_triage_lines: { file_version: 1, is_bank_redacted: false, reviewer_decision: "pending" },
  quote_line_translations: { glossary_version: "glossary-v1.0", verification_status: "verified" },
  boq_matching_decisions: { candidates: [], match_reasons: [], conflict_flags: [], decision_status: "needs_review" },
  ai_chat_sessions: { estimate_version_no: 1, title: "محادثة تسعير جديدة" },
  ai_chat_messages: { referenced_item_ids: [], tool_results: [], diagnostics: {} },
  ai_pricing_batches: { estimate_version_no: 1, status: "preview", ready_count: 0, missing_price_count: 0, excluded_count: 0, applied_count: 0 },
  ai_pricing_batch_items: { status: "ready", direct_unit_cost: 0, selling_unit_rate: 0, line_total_selling: 0, price_sources: [], conflict_reasons: [] },
  ai_provider_diagnostics: { error_category: "ok", latency_ms: 0, token_usage: {} },
  ai_provider_profiles: { display_label: "", model: "", is_active: false, has_api_key: false },
  ai_model_catalog_entries: { scope_key: "workspace", display_name: "", capabilities: {}, pricing_summary: {}, is_available: true },
  ai_task_routing_policies: { version_no: 1, status: "draft", allowed_providers: ["gemini", "openrouter"], primary_provider: "gemini", primary_model_id: "gemini-2.5-flash", free_only_mode: false, allow_data_sharing_with_provider: true, anonymize_parties: true, prompt_version: "v1.0", schema_version: "boq-match-v1", last_qualification_result: {} },
  boq_comparison_batches: { estimate_version_no: 1, source: "chat", task_policy_version: 1, pinned_provider: "taqdiri-server-engine", pinned_model_id: "deterministic-matcher-v1", status: "awaiting_review", total_items: 0, requests_planned: 0, requests_completed: 0 },
  boq_comparison_items: { sheet_order: 0, item_no: "", owner_description: "", owner_unit: "", owner_quantity: 0, owner_spec: "", section_name: "", match_status: "NO_MATCH_FOUND", alternatives: [], evidence_ids: [], differences_ar: [], confidence_score: 0, uom_conflict: false, scope_conflict: false, missing_price_count: 0, incomplete_pricing: false, price_sources: [], snapshot_hash: "", review_decision: "pending_decision", replace_existing_analysis: false, allow_incomplete_pricing: false, apply_status: "not_applied" },
  assembly_coverage_records: { assembly_version: 1, coverage_status: "matched", included_scopes: [], excluded_scopes: [] },
  tender_submissions: { currency: "SAR", pricing_policy: "additive_v2", vat_rate: 15 },
  workspace_memberships: {},
  knowledge_item_templates: { category_type: "project_item", scope: "project", status: "draft" },
  knowledge_template_versions: { version_no: 1, basis: "direct_cost", direct_unit_cost: 0, included_scopes: [], excluded_scopes: [], source_context_snapshot: {}, resources_snapshot: [], status: "draft" },
  knowledge_price_evidence: { conversion_factor: 1, currency: "SAR", tax_basis: "unknown", price_basis: "reference", confidence: "C", verification_status: "draft", reusable: false, scope: "project", source_context_snapshot: {} },
  estimate_versions: { version_no: 1, state: "draft", engine_version: "v3.0", rounding_policy: "roundup_integer_sar", row_version: 1 },
  indirect_cost_lines: { recovery_mode: "preliminaries_boq", periods: [], unit_cost: 0, total_cost: 0, allocations: [], status: "draft" },
  tender_holds: { severity: "high", impact_type: "unknown", included_in_current_price: false, currency: "SAR", target_boq_item_ids: [], target_packages: [], evidence_links: [], status: "Open" },
  readiness_runs: { rule_version: "v3.0", blockers_count: 0, warnings_count: 0, findings: [] },
  comparison_packages: { work_quantity: 1, scope_baseline: {}, offers_snapshot: [], status: "draft", version_no: 1 },
  boq_diff_runs: { mappings: [], summary: {}, status: "draft" },
  knowledge_audit_logs: { metadata: {} },
  knowledge_template_components: { waste_pct: 0, sort_order: 0 },
  submission_stagings: { estimate_version_no: 1, workbook_mode: "taqdiri_standard", byte_size: 0, reconciliation_report: {}, server_pricing_summary: {}, status: "staged" },
  analysis_import_mappings: { mapping_version: 1, header_row_index: 0, column_map: {}, parameter_regions: [] },
  project_cost_baselines: { resource_baselines: [] },
  cost_control_measurements: { completed_work_qty: 0, actual_resources: [], consumption_variance_sar: 0, price_variance_sar: 0, total_variance_sar: 0 },
  boq_operation_receipts: { status: "completed", receipt_payload: {} },
};
export type Table = keyof typeof defaults;
export type LocalQueryRequest = {
  table: Table;
  filters: LocalFilter[];
  orders: { column: string; ascending?: boolean; nullsFirst?: boolean }[];
  operation: "read" | "insert" | "upsert" | "update" | "delete";
  values: Row[];
  conflict: string[];
  columns?: string;
  head: boolean;
  count: boolean;
  cardinality: "many" | "single" | "optional";
};
type Tables = Partial<Record<Table, Row[]>>;

function deleteRelatedRows(database: Tables, table: Table, rows: Row[]) {
  const ids = new Set(rows.map((row) => row["id"]));
  function remove(table: Table, column: string, values: Set<unknown>) {
    database[table] = (database[table] ?? []).filter((row) => !values.has(row[column]));
  }
  if (table === "projects") {
    for (const child of Object.keys(defaults) as Table[]) {
      if (child !== "projects") remove(child, "project_id", ids);
    }
  }
  if (table === "boq_items") {
    const items = database.boq_items ?? [];
    for (let size = -1; size !== ids.size;) {
      size = ids.size;
      for (const item of items) if (ids.has(item["parent_id"])) ids.add(item["id"]);
    }
    remove("boq_items", "id", ids);
    remove("price_analysis_items", "boq_item_id", ids);
    remove("price_analysis_markup", "boq_item_id", ids);
    remove("assembly_coverage_records", "boq_item_id", ids);
  }
  if (table === "resources") {
    for (const item of database.price_analysis_items ?? []) {
      if (ids.has(item["resource_id"])) item["resource_id"] = null;
    }
  }
  if (table === "tenders") {
    remove("tender_transitions", "tender_id", ids);
  }
}

function matchesFilter(row: Row, filter: LocalFilter): boolean {
  if (filter.length === 2) {
    const [column, value] = filter;
    return row[column] === value;
  }
  const [column, op, value] = filter;
  if (op === "eq") return row[column] === value;
  if (op === "neq") return value === null ? row[column] != null : row[column] !== value;
  if (op === "is") return value === null ? row[column] == null : row[column] === value;
  if (op === "in") return Array.isArray(value) && value.includes(row[column]);
  return false;
}

function assertNoRestrictReferences(database: Tables, table: Table, rows: Row[]) {
  if (rows.length === 0) return;
  const ids = new Set(rows.map((row) => row["id"]));
  if (table === "companies") {
    const hasRef =
      (database.company_client_links ?? []).some((r) => ids.has(r["company_id"])) ||
      (database.projects ?? []).some((r) => ids.has(r["company_id"])) ||
      (database.resources ?? []).some((r) => ids.has(r["company_id"])) ||
      (database.supplier_quotes ?? []).some((r) => ids.has(r["company_id"]));
    if (hasRef) {
      throw new Error(
        "ON DELETE RESTRICT: لا يمكن حذف الشركة لوجود عملاء أو مشاريع أو موارد أو عروض أسعار مرتبطة بها؛ استخدم الأرشفة بدلاً من الحذف.",
      );
    }
  } else if (table === "clients") {
    const hasRef =
      (database.company_client_links ?? []).some((r) => ids.has(r["client_id"])) ||
      (database.projects ?? []).some((r) => ids.has(r["client_id"])) ||
      (database.tenders ?? []).some((r) => ids.has(r["client_id"]));
    if (hasRef) {
      throw new Error(
        "ON DELETE RESTRICT: لا يمكن حذف العميل لوجود علاقات شركات أو مشاريع أو عطاءات مرتبطة به؛ استخدم الأرشفة بدلاً من الحذف.",
      );
    }
  } else if (table === "company_client_links") {
    const hasRef = (database.projects ?? []).some((r) => ids.has(r["company_client_link_id"]));
    if (hasRef) {
      throw new Error(
        "ON DELETE RESTRICT: لا يمكن حذف رابط الشركة والعميل لوجود مشاريع مرتبطة به.",
      );
    }
  }
}

export function executeLocalQuery(
  query: LocalQueryRequest,
  read: () => string,
  write: (data: string) => void,
) {
  try {
    if (!Object.hasOwn(defaults, query.table)) throw new Error("Unsupported local table");
    const database: Tables = JSON.parse(read());
    const tableRows = database[query.table] ?? [];
    let rows = tableRows.filter((row) =>
      query.filters.every((filter) => matchesFilter(row, filter)),
    );
    const now = new Date().toISOString();

    if (query.operation === "insert" || query.operation === "upsert") {
      rows = query.values.map((value) => {
        const existing =
          query.operation === "upsert" &&
          tableRows.find((row) =>
            query.conflict.every(
              (column) => value[column] != null && row[column] === value[column],
            ),
          );
        if (existing) return Object.assign(existing, value, { updated_at: now });
        // Markup is keyed by the BOQ item in the hosted schema.
        const id =
          query.table === "price_analysis_markup"
            ? value["boq_item_id"]
            : value["id"] ?? crypto.randomUUID();
        const row = { id, created_at: now, updated_at: now, ...defaults[query.table], ...value };
        if (tableRows.some((entry) => entry["id"] === row["id"]))
          throw new Error("Duplicate row ID");
        tableRows.push(row);
        return row;
      });
      database[query.table] = tableRows;
    } else if (query.operation === "update") {
      if (query.table === "tender_submissions") {
        throw new Error("Submitted tender versions are immutable");
      }
      const patch = query.values[0] ?? {};
      if (
        (query.table === "companies" ||
          query.table === "company_client_links" ||
          query.table === "clients") &&
        patch["workspace_id"] !== undefined
      ) {
        for (const row of rows) {
          if (row["workspace_id"] != null && patch["workspace_id"] !== row["workspace_id"]) {
            throw new Error("IMMUTABLE_WORKSPACE_ID: لا يمكن تعديل workspace_id بعد الإنشاء.");
          }
        }
      }
      for (const row of rows) Object.assign(row, patch, { updated_at: now });
    } else if (query.operation === "delete") {
      if (query.table === "tender_submissions") {
        throw new Error("Submitted tender versions cannot be deleted");
      }
      assertNoRestrictReferences(database, query.table, rows);
      const removed = new Set(rows);
      database[query.table] = tableRows.filter((row) => !removed.has(row));
      deleteRelatedRows(database, query.table, rows);
    }

    rows.sort((left, right) => {
      for (const { column, ascending = true, nullsFirst = !ascending } of query.orders) {
        const a = left[column];
        const b = right[column];
        if (a === b || (a == null && b == null)) continue;
        if (a == null) return nullsFirst ? -1 : 1;
        if (b == null) return nullsFirst ? 1 : -1;
        const direction = ascending ? 1 : -1;
        return (
          direction *
          (typeof a === "number" && typeof b === "number"
            ? a - b
            : String(a).localeCompare(String(b)))
        );
      }
      return 0;
    });
    if (
      query.cardinality !== "many" &&
      (rows.length > 1 || (query.cardinality === "single" && !rows.length))
    ) {
      throw new Error("Expected exactly one row");
    }

    const count = query.count ? rows.length : null;
    if (query.operation !== "read") write(JSON.stringify(database));
    if (query.columns && query.columns !== "*") {
      const columns = query.columns.split(",").map((column) => column.trim());
      rows = rows.map((row) =>
        Object.fromEntries(columns.map((column) => [column, row[column] ?? null])),
      );
    }
    const data =
      query.head || (query.operation !== "read" && !query.columns)
        ? null
        : query.cardinality === "many"
          ? rows
          : (rows[0] ?? null);
    return { data, count, error: null };
  } catch (error) {
    return { data: null, count: null, error };
  }
}

export function applyLocalDraft(databaseJson: string, itemId: string, expectedUpdatedAt: string): string {
  const db: Tables = JSON.parse(databaseJson);
  const item = db.boq_comparison_items?.find((row) => row["id"] === itemId);
  const draft = item?.["comparison_draft"] as ComparisonDraft | undefined;
  if (item?.["apply_status"] === "applied") return databaseJson;
  if (!item || item["updated_at"] !== expectedUpdatedAt || item["review_decision"] !== "approved" || !draft || !validComparisonRows(draft.rows)) throw new Error("Draft approval changed or the resource list is incomplete.");
  const owner = db.boq_items?.find((row) => row["id"] === item["boq_item_id"] && row["project_id"] === item["project_id"]);
  if (!owner || owner["updated_at"] !== draft.boqUpdatedAt || Number(owner["analysis_revision"] ?? 1) !== draft.analysisRevision) throw new Error("The BOQ item changed. Review its current analysis before applying.");
  if (Number(owner["manual_unit_price"] ?? 0) > 0 || owner["is_included_elsewhere"]) throw new Error("Resolve the manual rate or included-elsewhere status before application.");
  const batch = db.boq_comparison_batches?.find((row) => row["id"] === item["batch_id"]);
  if (batch?.["tender_id"] && db.tender_submissions?.some((row) => row["tender_id"] === batch["tender_id"] && row["version_no"] === batch["estimate_version_no"])) throw new Error("This estimate version has already been submitted.");
  if ((item["uom_conflict"] || item["scope_conflict"] || item["match_status"] !== "EXACT_MATCH") && !draft.scopeNote.trim()) throw new Error("Document how the unit or scope difference was resolved.");
  const previous = db.price_analysis_items ?? [];
  if (!item["replace_existing_analysis"] && previous.some((row) => row["boq_item_id"] === owner["id"])) throw new Error("Explicit approval to replace the existing analysis is required.");
  const now = new Date().toISOString();
  const inserted = draft.rows.map((row, index) => ({
    ...defaults.price_analysis_items, id: crypto.randomUUID(), project_id: item["project_id"], boq_item_id: owner["id"],
    user_id: owner["user_id"], resource_type: row.resource_type, description_ar: row.description_ar, unit: row.unit,
    quantity: row.quantity, unit_price: row.unit_price, waste_pct: row.waste_pct ?? 0, sort_order: index + 1,
    cell_styles: { is_waste_inclusive: !!row.is_waste_inclusive }, line_note: row.notes ?? null,
    material_category: row.material_category ?? "primary", recall_batch_id: item["id"], created_at: now, updated_at: now,
  }));
  const totals = computeDirectUnitCost(draft.rows);
  db.price_analysis_items = [...previous.filter((row) => row["boq_item_id"] !== owner["id"]), ...inserted];
  Object.assign(owner, {
    material_cost: totals.materialCost, labor_cost: totals.laborCost, equipment_cost: totals.equipmentCost,
    subcontractor_cost: totals.subcontractorCost, quality_control_cost: totals.qualityControlCost,
    analysis_revision: draft.analysisRevision + 1, rate_source: "analysis", pricing_status: "priced", updated_at: now,
  });
  Object.assign(item, { apply_status: "applied", apply_idempotency_key: item["batch_id"] + ":" + owner["id"], applied_recall_batch_id: item["id"], applied_at: now, updated_at: now, apply_error: null });
  return JSON.stringify(db);
}

const sameScope = (row: Row, projectId: string, tenderId: string | null) =>
  row["project_id"] === projectId && (row["tender_id"] ?? null) === (tenderId ?? null);

export function clearBoqScopeAtomic(
  databaseJson: string,
  params: {
    projectId: string;
    tenderId: string | null;
    operationId: string;
    expectedCount?: number;
    expectedIds?: string[];
    replacement?: { rows: Row[]; workbook: Row };
    inputHash: string;
    injectFailureAfterDelete?: boolean;
  },
): { databaseJson: string; receipt: Record<string, unknown> } {
  const db: Tables = JSON.parse(databaseJson);
  const receipts = (db["boq_operation_receipts"] ?? []) as Row[];
  const existing = receipts.find(
    (r) =>
      r["project_id"] === params.projectId &&
      r["operation_id"] === params.operationId,
  );
  if (existing) {
    if (existing["input_hash"] !== params.inputHash) throw new Error("OPERATION_INPUT_CHANGED");
    return { databaseJson, receipt: existing["receipt_payload"] as Record<string, unknown> };
  }

  const targetBoq = (db.boq_items ?? []).filter((r) => sameScope(r, params.projectId, params.tenderId));
  if (params.expectedCount !== undefined && targetBoq.length !== params.expectedCount) {
    throw new Error(`SCOPE_COUNT_MISMATCH: expected ${params.expectedCount}, actual ${targetBoq.length}`);
  }

  const targetIds = new Set(targetBoq.map((r) => String(r["id"])));
  if (params.expectedIds && JSON.stringify([...targetIds].sort()) !== JSON.stringify(params.expectedIds)) {
    throw new Error("BOQ_SCOPE_CHANGED");
  }
  if ((db.boq_items ?? []).some(row => targetIds.has(String(row["parent_id"])) && !targetIds.has(String(row["id"])))) {
    throw new Error("BOQ_CHILD_OUTSIDE_SCOPE");
  }
  const prevPa = db.price_analysis_items ?? [];
  const nextPa = prevPa.filter((r) => !targetIds.has(String(r["boq_item_id"])));
  const nextBoq = (db.boq_items ?? []).filter((r) => !targetIds.has(String(r["id"])));

  if (params.injectFailureAfterDelete) {
    // Atomic rollback: caller receives error and original databaseJson remains untouched
    throw new Error("INJECTED_TRANSACTION_FAILURE");
  }

  const versions = db.boq_excel_versions ?? [];
  versions.forEach(version => {
    if (sameScope(version, params.projectId, params.tenderId) && version["status"] === "active") version["status"] = "archived";
  });
  if (params.replacement) {
    const { rows, workbook } = params.replacement;
    const ids = new Set(rows.map(row => row["id"]));
    if (!rows.length || ids.size !== rows.length || rows.some(row => row["parent_id"] && !ids.has(row["parent_id"]))) {
      throw new Error("INVALID_REPLACEMENT");
    }
    const versionId = crypto.randomUUID();
    const scope = { project_id: params.projectId, tender_id: params.tenderId };
    versions.push({ ...workbook, ...scope, id: versionId, status: "active", imported_count: rows.length, created_at: new Date().toISOString() });
    nextBoq.push(...rows.map(row => ({ ...defaults.boq_items, ...row, ...scope, excel_version_id: versionId })));
  }
  db.boq_excel_versions = versions;
  for (const table of ["price_analysis_markup", "assembly_coverage_records"] as const) {
    db[table] = (db[table] ?? []).filter(row => !targetIds.has(String(row["boq_item_id"])));
  }
  const receipt = {
    imported_count: params.replacement?.rows.length ?? 0,
    operation_id: params.operationId,
    project_id: params.projectId,
    tender_id: params.tenderId,
    deleted_boq_count: targetBoq.length,
    deleted_pa_count: prevPa.length - nextPa.length,
    status: "completed",
  };

  db.price_analysis_items = nextPa;
  db.boq_items = nextBoq;
  db["boq_operation_receipts"] = [
    ...receipts,
    {
      id: crypto.randomUUID(),
      operation_id: params.operationId,
      project_id: params.projectId,
      tender_id: params.tenderId,
      operation_type: params.replacement ? "replace_scope" : "clear_scope",
      input_hash: params.inputHash,
      status: "completed",
      receipt_payload: receipt,
      created_at: new Date().toISOString(),
    },
  ];
  return { databaseJson: JSON.stringify(db), receipt };
}

export function savePricedBoqBatchAtomic(
  databaseJson: string,
  params: {
    projectId: string;
    operationId: string;
    inputHash: string;
    items: Array<{
      boq_item_id: string;
      resources: Array<Record<string, unknown>>;
    }>;
    injectFailureAtIndex?: number;
  },
): { databaseJson: string; receipt: Record<string, unknown> } {
  const db: Tables = JSON.parse(databaseJson);
  const receipts = (db["boq_operation_receipts"] ?? []) as Row[];
  const existing = receipts.find(
    (r) =>
      r["project_id"] === params.projectId &&
      r["operation_id"] === params.operationId &&
      r["input_hash"] === params.inputHash,
  );
  if (existing) {
    return { databaseJson, receipt: existing["receipt_payload"] as Record<string, unknown> };
  }

  let nextPa = [...(db.price_analysis_items ?? [])];
  const nextBoq = (db.boq_items ?? []).map((r) => ({ ...r }));
  const now = new Date().toISOString();

  for (let i = 0; i < params.items.length; i++) {
    if (params.injectFailureAtIndex === i) {
      throw new Error("INJECTED_BATCH_FAILURE");
    }
    const entry = params.items[i]!;
    const boqRow = nextBoq.find((r) => r["id"] === entry.boq_item_id && r["project_id"] === params.projectId);
    if (!boqRow) {
      throw new Error(`BOQ_ITEM_NOT_IN_PROJECT: ${entry.boq_item_id}`);
    }
    nextPa = nextPa.filter((r) => r["boq_item_id"] !== entry.boq_item_id);
    const inserted = entry.resources.map((res, idx) => ({
      ...defaults.price_analysis_items,
      ...res,
      id: crypto.randomUUID(),
      project_id: params.projectId,
      boq_item_id: entry.boq_item_id,
      sort_order: idx,
      created_at: now,
      updated_at: now,
    }));
    nextPa.push(...inserted);

    const totals = computeDirectUnitCost(entry.resources as any);
    Object.assign(boqRow, {
      material_cost: totals.materialCost,
      labor_cost: totals.laborCost,
      equipment_cost: totals.equipmentCost,
      subcontractor_cost: totals.subcontractorCost,
      quality_control_cost: totals.qualityControlCost,
      rate_source: "analysis",
      analysis_revision: Number(boqRow["analysis_revision"] ?? 0) + 1,
      updated_at: now,
    });
  }

  const receipt = {
    operation_id: params.operationId,
    project_id: params.projectId,
    saved_count: params.items.length,
    status: "completed",
  };
  db.price_analysis_items = nextPa;
  db.boq_items = nextBoq;
  db["boq_operation_receipts"] = [
    ...receipts,
    {
      id: crypto.randomUUID(),
      operation_id: params.operationId,
      project_id: params.projectId,
      tender_id: null,
      operation_type: "save_pa_batch",
      input_hash: params.inputHash,
      status: "completed",
      receipt_payload: receipt,
      created_at: now,
    },
  ];
  return { databaseJson: JSON.stringify(db), receipt };
}
