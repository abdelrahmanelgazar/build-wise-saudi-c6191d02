import * as XLSX from "xlsx";

export type BoqFormatPattern =
  | "horizontal_categories"
  | "vertical_subrows"
  | "cross_sheet_or_block_detail"
  | "flat_resource_table"
  | "values_or_selling_only";

export type ColumnSemanticRole =
  | "item_code"
  | "description"
  | "unit"
  | "quantity"
  | "material"
  | "accessories"
  | "reinforcement"
  | "labor"
  | "equipment"
  | "transport_or_other"
  | "subcontract"
  | "quality_control"
  | "direct_unit"
  | "selling_rate"
  | "markup_factor"
  | "direct_amount"
  | "selling_amount"
  | "check"
  | "seq"
  | "rate"
  | "amount"
  | "waste_pct";

export interface AmbiguityCandidate {
  columnLetter: string;
  headerLabel: string;
  interpretationA: ColumnSemanticRole;
  interpretationB: ColumnSemanticRole;
  sampleValue: unknown;
  sarImpactSample?: number | undefined;
}

export interface DiscoveredTableBlock {
  sheetName: string;
  headerStartRow: number; // 0-based
  headerEndRow: number; // 0-based
  startCol: number;
  endCol: number;
  kind: "boq_table" | "detail_resources" | "flat_resource_table";
  columns: Partial<Record<ColumnSemanticRole, string>>;
  headersByCol: Record<string, string>;
  structuralFingerprint: string;
  direction: "rtl" | "ltr";
  ambiguities: AmbiguityCandidate[];
}

export interface SavedColumnMapping {
  fingerprint: string;
  sheetName: string;
  overrides: Partial<Record<ColumnSemanticRole, string>>;
  savedAt: string;
}

const STORAGE_KEY = "taqdiri_saved_boq_column_mappings_v1";

export function loadSavedColumnMappings(): Record<string, SavedColumnMapping> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, SavedColumnMapping>) : {};
  } catch {
    return {};
  }
}

export function saveColumnMappingOverride(mapping: SavedColumnMapping): void {
  if (typeof localStorage === "undefined") return;
  try {
    const all = loadSavedColumnMappings();
    all[mapping.fingerprint] = mapping;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore
  }
}

const normHeader = (v: unknown) =>
  String(v ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ");

const ROLE_PATTERNS: Array<[ColumnSemanticRole, RegExp]> = [
  ["item_code", /^(?:item|item\s*no\.?|item\s*code|code|البند\s*[-–—/]\s*item|رقم\s*البند|رمز\s*البند|البند|كود(?:\s*البند)?)$/i],
  ["seq", /^(?:seq\.?|s\.?n\.?|no\.?|#|م|تسلسل|الرقم\s*التسلسلي)$/i],
  ["description", /(?:item\s*description|description|resource\s*(?:name|desc)|البيان|التوصيف|الوصف|وصف\s*(?:البند|المورد))/i],
  ["unit", /^(?:unit|uom|الوحدة|وحدة(?:\s*القياس)?(?:\s*[-–—/]\s*(?:unit|uom))?)$/i],
  ["quantity", /^(?:qty|quantity|الكمية(?:\s*[-–—/]\s*(?:qty|quantity))?|كمية|الاستهلاك|consumption)$/i],
  ["material", /^(?:material|materials|مواد(?:\s*أساسية)?|تكلفة\s*المواد)$/i],
  ["accessories", /^(?:acc\.?|accessories|إكسسوارات|اكسسوارات|ملحقات)$/i],
  ["reinforcement", /^(?:rft|rebar|reinforcement|حديد(?:\s*التسليح)?)$/i],
  ["labor", /^(?:labor|labour|عمالة|تكلفة\s*العمالة)$/i],
  ["equipment", /^(?:equip\.?|equipment|معدات|تكلفة\s*المعدات)$/i],
  ["transport_or_other", /(?:transp\.?\s*and\s*other|transport|other|نقل|أخرى|عمالة\s*ومعدات)/i],
  ["subcontract", /^(?:sub\.?|subcontract|subcontractor|مقاول\s*(?:ال)?باطن)$/i],
  ["quality_control", /^(?:qc|quality\s*control|testing|اختبارات|ضبط\s*الجودة)$/i],
  ["direct_unit", /^(?:total|direct\s*(?:cost|rate|unit)(?:\s*per\s*unit)?|التكلفة\s*المباشرة(?:\s*للوحدة)?|سعر\s*التكلفة)$/i],
  ["selling_rate", /(?:total\s*\*\s*overhead|selling\s*rate|unit\s*rate|unit\s*price|فئة\s*البيع|سعر\s*(?:الوحدة|البيع))/i],
  ["markup_factor", /(?:company\s*mark-?up|mark-?up|factor|معامل\s*(?:الربح|التحميل|البيع))/i],
  ["direct_amount", /^(?:cost|direct\s*amount|إجمالي\s*التكلفة(?:\s*المباشرة)?)$/i],
  ["selling_amount", /^(?:price|total\s*price|selling\s*amount|الإجمالي|إجمالي\s*السعر|القيمة)$/i],
  ["rate", /^(?:rate|rate\s*\(sar\)|unit\s*rate|unit\s*price|السعر|سعر\s*الوحدة|فئة)$/i],
  ["amount", /^(?:amount|total|line\s*total|الإجمالي|القيمة|المبلغ)$/i],
  ["waste_pct", /(?:waste|هالك|نسبة\s*الهالك)/i],
  ["check", /(?:true\s*or\s*false|check|المطابقة|تحقق)/i],
];

function classifyHeaderLabel(label: string, context: "boq" | "detail"): ColumnSemanticRole | null {
  if (!label) return null;
  for (const [role, regex] of ROLE_PATTERNS) {
    if (context === "detail" && (role === "direct_unit" || role === "selling_amount" || role === "selling_rate")) {
      continue;
    }
    if (context === "boq" && (role === "rate" || role === "amount")) continue;
    if (regex.test(label)) return role;
  }
  return null;
}

function buildEffectiveCellGrid(sheet: XLSX.WorkSheet): {
  maxRow: number;
  maxCol: number;
  textAt: (r: number, c: number) => string;
  rawAt: (r: number, c: number) => XLSX.CellObject | undefined;
  hasMergeAtRow: (r: number) => boolean;
} {
  const ref = sheet["!ref"];
  const range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
  const mergeParent = new Map<string, { r: number; c: number }>();
  const mergedRows = new Set<number>();
  for (const m of sheet["!merges"] ?? []) {
    for (let r = m.s.r; r <= m.e.r; r++) {
      mergedRows.add(r);
      for (let c = m.s.c; c <= m.e.c; c++) {
        mergeParent.set(`${r},${c}`, { r: m.s.r, c: m.s.c });
      }
    }
  }
  const rawAt = (r: number, c: number) => {
    const parent = mergeParent.get(`${r},${c}`) ?? { r, c };
    const addr = XLSX.utils.encode_cell(parent);
    return sheet[addr] as XLSX.CellObject | undefined;
  };
  const textAt = (r: number, c: number) => normHeader(rawAt(r, c)?.v);
  return { maxRow: range.e.r, maxCol: range.e.c, textAt, rawAt, hasMergeAtRow: (r) => mergedRows.has(r) };
}

export function discoverSheetBlocks(
  sheet: XLSX.WorkSheet,
  sheetName: string,
  savedMappings: Record<string, SavedColumnMapping> = {},
): DiscoveredTableBlock[] {
  const { maxRow, maxCol, textAt, rawAt, hasMergeAtRow } = buildEffectiveCellGrid(sheet);
  const blocks: DiscoveredTableBlock[] = [];
  const rtl = Boolean((sheet as unknown as { "!views"?: Array<{ rightToLeft?: boolean }> })["!views"]?.[0]?.rightToLeft);

  let r = 0;
  while (r <= Math.min(maxRow, 500)) {
    const rowLabels: Array<{ c: number; col: string; label: string }> = [];
    for (let c = 0; c <= Math.min(maxCol, 40); c++) {
      const txt = textAt(r, c);
      if (txt) rowLabels.push({ c, col: XLSX.utils.encode_col(c), label: txt });
    }
    if (rowLabels.length < 3) {
      r++;
      continue;
    }

    const scanRow = (useTwoRows: boolean) => {
      const boqCols: Partial<Record<ColumnSemanticRole, string>> = {};
      const detailCols: Partial<Record<ColumnSemanticRole, string>> = {};
      const headersByCol: Record<string, string> = {};

      for (let c = 0; c <= Math.min(maxCol, 40); c++) {
        const col = XLSX.utils.encode_col(c);
        const top = textAt(r, c);
        const next = useTwoRows && r + 1 <= maxRow ? textAt(r + 1, c) : "";
        const label = next && top !== next ? `${top} ${next}`.trim() : top;
        if (!label) continue;
        headersByCol[col] = label;

        const bRole = classifyHeaderLabel(label, "boq") ?? classifyHeaderLabel(top, "boq");
        if (bRole && !boqCols[bRole]) boqCols[bRole] = col;

        const dRole = classifyHeaderLabel(label, "detail") ?? classifyHeaderLabel(top, "detail");
        if (dRole && !detailCols[dRole]) detailCols[dRole] = col;
      }
      return { boqCols, detailCols, headersByCol };
    };

    // First try single-row header (never swallow data row r+1!)
    let usedTwoRows = false;
    let { boqCols, detailCols, headersByCol } = scanRow(false);

    const hasFlatShape = (d: Partial<Record<ColumnSemanticRole, string>>, b: Partial<Record<ColumnSemanticRole, string>>) =>
      Boolean(d.item_code && d.description && d.quantity && d.rate && d.amount) &&
      !b.markup_factor &&
      !b.selling_rate &&
      !b.direct_unit &&
      !b.material &&
      !b.subcontract;

    const hasBoqShape = (b: Partial<Record<ColumnSemanticRole, string>>, d: Partial<Record<ColumnSemanticRole, string>>) =>
      !hasFlatShape(d, b) &&
      Boolean(b.item_code && b.quantity) &&
      Boolean(
        b.direct_unit ||
          b.selling_rate ||
          b.selling_amount ||
          b.markup_factor ||
          b.material ||
          b.subcontract ||
          b.labor ||
          b.equipment,
      );

    const hasDetailShape = (d: Partial<Record<ColumnSemanticRole, string>>, b: Partial<Record<ColumnSemanticRole, string>>) =>
      !hasBoqShape(b, d) &&
      Boolean(d.description && d.quantity && (d.rate || d.amount));

    // Only try 2-row merged/multi-row header if row `r` alone is NOT already a valid table header
    // and row `r+1` contains non-numeric sub-header text (no numeric data cells).
    if (!hasBoqShape(boqCols, detailCols) && !hasDetailShape(detailCols, boqCols) && r + 1 <= maxRow) {
      let nextHasNumeric = false;
      for (let c = 0; c <= Math.min(maxCol, 40); c++) {
        if (typeof rawAt(r + 1, c)?.v === "number") {
          nextHasNumeric = true;
          break;
        }
      }
      if (!nextHasNumeric || hasMergeAtRow(r)) {
        const twoRow = scanRow(true);
        if (hasBoqShape(twoRow.boqCols, twoRow.detailCols) || hasDetailShape(twoRow.detailCols, twoRow.boqCols)) {
          usedTwoRows = true;
          boqCols = twoRow.boqCols;
          detailCols = twoRow.detailCols;
          headersByCol = twoRow.headersByCol;
        }
      }
    }

    // If `Total` appeared without `markup_factor` or any category cost column, it is a selling total, not direct_unit
    if (
      boqCols.direct_unit &&
      headersByCol[boqCols.direct_unit] === "total" &&
      !boqCols.markup_factor &&
      !boqCols.material &&
      !boqCols.labor &&
      !boqCols.equipment &&
      !boqCols.subcontract
    ) {
      delete boqCols.direct_unit;
    }

    const isFlat = hasFlatShape(detailCols, boqCols);
    const isBoq = hasBoqShape(boqCols, detailCols);
    const isDetail = hasDetailShape(detailCols, boqCols);

    if (isBoq || isDetail || isFlat) {
      const headerEndRow = usedTwoRows ? r + 1 : r;
      const kind: DiscoveredTableBlock["kind"] = isBoq
        ? "boq_table"
        : isFlat
          ? "flat_resource_table"
          : "detail_resources";

      const baseCols = isBoq ? boqCols : detailCols;
      const sigParts = Object.entries(headersByCol)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([col, lbl]) => `${col}:${lbl}`);
      const structuralFingerprint = `${kind}|${sigParts.join("|")}`;

      const saved = savedMappings[structuralFingerprint];
      const finalCols = saved ? { ...baseCols, ...saved.overrides } : baseCols;

      const ambiguities: AmbiguityCandidate[] = [];
      if (isBoq && finalCols.selling_rate && !finalCols.direct_unit && !finalCols.markup_factor) {
        const sampleCell = rawAt(headerEndRow + 1, XLSX.utils.decode_col(finalCols.selling_rate));
        ambiguities.push({
          columnLetter: finalCols.selling_rate,
          headerLabel: headersByCol[finalCols.selling_rate] ?? finalCols.selling_rate,
          interpretationA: "selling_rate",
          interpretationB: "direct_unit",
          sampleValue: sampleCell?.v ?? null,
        });
      }

      blocks.push({
        sheetName,
        headerStartRow: r,
        headerEndRow,
        startCol: rowLabels[0]!.c,
        endCol: rowLabels[rowLabels.length - 1]!.c,
        kind,
        columns: finalCols,
        headersByCol,
        structuralFingerprint,
        direction: rtl ? "rtl" : "ltr",
        ambiguities,
      });

      r = headerEndRow + 1;
      continue;
    }

    r++;
  }

  return blocks;
}
