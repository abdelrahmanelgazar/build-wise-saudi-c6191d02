/**
 * Taqdiri V4.0 Unified Permission-Aware Search Service
 * Searches Projects, Tenders, BOQ Items, Resources, Supplier Quotes, and Knowledge Templates
 * with strict authorization filtering and exact-code priority over normalized Arabic/English fuzzy matches.
 */

export type UnifiedSearchEntityKind =
  | "project"
  | "tender"
  | "boq_item"
  | "resource"
  | "quote"
  | "template"
  | "attachment";

export interface UnifiedSearchResult {
  id: string;
  kind: UnifiedSearchEntityKind;
  code: string;
  title: string;
  subtitle: string;
  projectId?: string | null;
  route: string;
  score: number;
}

export function normalizeSearchText(input: string): string {
  return String(input ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ");
}

function scoreMatch(queryNorm: string, code: string, textFields: string[]): number {
  const codeNorm = normalizeSearchText(code);
  if (codeNorm && codeNorm === queryNorm) return 1000;
  if (codeNorm && codeNorm.startsWith(queryNorm)) return 700;
  if (codeNorm && codeNorm.includes(queryNorm)) return 500;

  let best = 0;
  for (const field of textFields) {
    const fNorm = normalizeSearchText(field);
    if (!fNorm) continue;
    if (fNorm === queryNorm) best = Math.max(best, 400);
    else if (fNorm.startsWith(queryNorm)) best = Math.max(best, 250);
    else if (fNorm.includes(queryNorm)) best = Math.max(best, 120);
  }
  return best;
}

export function executeUnifiedSearch(params: {
  query: string;
  authorizedProjectIds: Set<string>;
  projects?: Array<{ id: string; name: string; code?: string | null; client_name?: string | null }>;
  tenders?: Array<{ id: string; project_id: string; tender_no: string; title: string }>;
  boqItems?: Array<{ id: string; project_id: string; item_no: string; description_ar: string; description_en?: string | null; sheet_name?: string | null }>;
  resources?: Array<{ id: string; project_id: string; code?: string | null; name_ar: string; name_en?: string | null; type?: string }>;
  quotes?: Array<{ id: string; project_id: string | null; quote_no?: string | null; supplier_name: string; work_type?: string | null }>;
  quoteItems?: Array<{ id: string; quote_id: string; project_id?: string | null; supplier_name?: string | null; quote_no?: string | null; specification: string; scope_tag?: string | null; pricing_unit?: string | null; unit_price?: number | null }>;
  templates?: Array<{ id: string; code: string; title_ar: string; title_en?: string | null; source_project_id?: string | null }>;
  attachments?: Array<{ id: string; project_id: string; file_name: string; sheet_or_page?: string | null; extracted_text: string }>;
  limit?: number;
}): UnifiedSearchResult[] {
  const qNorm = normalizeSearchText(params.query);
  if (!qNorm) return [];

  const results: UnifiedSearchResult[] = [];
  const auth = params.authorizedProjectIds;

  for (const p of params.projects ?? []) {
    if (!auth.has(p.id)) continue;
    const score = scoreMatch(qNorm, p.code ?? "", [p.name, p.client_name ?? ""]);
    if (score > 0) {
      results.push({
        id: `proj-${p.id}`,
        kind: "project",
        code: p.code ?? "PRJ",
        title: p.name,
        subtitle: p.client_name ? `مشروع · ${p.client_name}` : "مشروع",
        projectId: p.id,
        route: `/projects/${p.id}`,
        score,
      });
    }
  }

  for (const t of params.tenders ?? []) {
    if (!auth.has(t.project_id)) continue;
    const score = scoreMatch(qNorm, t.tender_no, [t.title]);
    if (score > 0) {
      results.push({
        id: `tnd-${t.id}`,
        kind: "tender",
        code: t.tender_no,
        title: t.title,
        subtitle: `منافسة · ${t.tender_no}`,
        projectId: t.project_id,
        route: `/projects/${t.project_id}`,
        score,
      });
    }
  }

  for (const b of params.boqItems ?? []) {
    if (!auth.has(b.project_id)) continue;
    const score = scoreMatch(qNorm, b.item_no, [b.description_ar, b.description_en ?? ""]);
    if (score > 0) {
      results.push({
        id: `boq-${b.id}`,
        kind: "boq_item",
        code: b.item_no,
        title: b.description_ar,
        subtitle: `بند مقايسة · ${b.sheet_name || "BOQ"}`,
        projectId: b.project_id,
        route: `/price-analysis?item=${encodeURIComponent(b.id)}`,
        score,
      });
    }
  }

  for (const r of params.resources ?? []) {
    if (!auth.has(r.project_id)) continue;
    const score = scoreMatch(qNorm, r.code ?? "", [r.name_ar, r.name_en ?? ""]);
    if (score > 0) {
      results.push({
        id: `res-${r.id}`,
        kind: "resource",
        code: r.code ?? "RES",
        title: r.name_ar,
        subtitle: `مورد · ${r.type ?? "material"}`,
        projectId: r.project_id,
        route: `/resources?tab=${r.type || "all"}`,
        score,
      });
    }
  }

  for (const q of params.quotes ?? []) {
    if (q.project_id && !auth.has(q.project_id)) continue;
    const score = scoreMatch(qNorm, q.quote_no ?? "", [q.supplier_name, q.work_type ?? ""]);
    if (score > 0) {
      results.push({
        id: `qt-${q.id}`,
        kind: "quote",
        code: q.quote_no ?? "QT",
        title: q.supplier_name,
        subtitle: `عرض سعر مورد${q.work_type ? ` · ${q.work_type}` : ""}${q.quote_no ? ` · ${q.quote_no}` : ""}`,
        projectId: q.project_id,
        route: `/resources?tab=supplier_quotes`,
        score,
      });
    }
  }

  for (const qi of params.quoteItems ?? []) {
    if (qi.project_id && !auth.has(qi.project_id)) continue;
    const score = scoreMatch(qNorm, qi.quote_no ?? "", [qi.specification, qi.scope_tag ?? "", qi.supplier_name ?? ""]);
    if (score > 0) {
      results.push({
        id: `qti-${qi.id}`,
        kind: "quote",
        code: qi.unit_price != null ? `${qi.unit_price} SAR` : (qi.quote_no ?? "QT"),
        title: qi.specification,
        subtitle: `بند عرض سعر · ${qi.supplier_name ?? "مورد"}${qi.pricing_unit ? ` (${qi.pricing_unit})` : ""}`,
        projectId: qi.project_id ?? null,
        route: `/resources?tab=supplier_quotes`,
        score: score + 10,
      });
    }
  }

  for (const tpl of params.templates ?? []) {
    if (tpl.source_project_id && !auth.has(tpl.source_project_id)) continue;
    const score = scoreMatch(qNorm, tpl.code, [tpl.title_ar, tpl.title_en ?? ""]);
    if (score > 0) {
      results.push({
        id: `tpl-${tpl.id}`,
        kind: "template",
        code: tpl.code,
        title: tpl.title_ar,
        subtitle: `نموذج مكتبة · ${tpl.code}`,
        projectId: tpl.source_project_id ?? null,
        route: `/item-breakdown-library`,
        score,
      });
    }
  }

  for (const att of params.attachments ?? []) {
    if (!auth.has(att.project_id)) continue;
    const score = scoreMatch(qNorm, att.file_name, [att.extracted_text]);
    if (score > 0) {
      results.push({
        id: `att-${att.id}`,
        kind: "attachment",
        code: att.sheet_or_page || "DOC",
        title: att.file_name,
        subtitle: att.sheet_or_page ? `مرفق · ${att.sheet_or_page}` : "مرفق مشروع مفهرس",
        projectId: att.project_id,
        route: `/projects/${att.project_id}`,
        score,
      });
    }
  }

  return results
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, params.limit ?? 20);
}
