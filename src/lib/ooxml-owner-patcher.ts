import JSZip from "jszip";
import * as XLSX from "xlsx";
import {
  computeDirectUnitCost,
  resolveBoqItemPricing,
  roundTo,
  roundUpRate,
  type MarkupSettings,
  type ResourceCostInput,
} from "./estimation-calc";
import {
  base64ToUint8Array,
  type OwnerDeliveryMode,
  type WritebackRowInput,
} from "./excel-roundtrip";
import { computeFileSha256 } from "./excel-roundtrip";
import { isMvpOperationalGateEnabled } from "./workspace-settings";
import {
  processSheetTotalsAndSummaryInZip,
  type SheetTotalsPreviewReport,
} from "./ooxml-sheet-totals";

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(text: string): string {
  return text
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function colIndexFromRef(ref: string): number {
  const m = /^([A-Z]+)\d+$/i.exec(ref.trim());
  if (!m) return 0;
  let col = 0;
  const letters = m[1]!.toUpperCase();
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col;
}

function rowIndexFromRef(ref: string): number {
  const m = /^[A-Z]+(\d+)$/i.exec(ref.trim());
  return m ? Number(m[1]) : 0;
}

function resolveRowPricing(
  row: WritebackRowInput,
  paSellingRates: Map<string, number>,
  paItemsByItemId?: Map<string, ResourceCostInput[]>,
  markupsByItemId?: Map<string, MarkupSettings>,
): { cleanRate: number; cleanTotal: number } {
  if (paItemsByItemId || markupsByItemId) {
    const resolved = resolveBoqItemPricing({
      item: row,
      ...(paItemsByItemId?.get(row.id) ? { paLines: paItemsByItemId.get(row.id)! } : {}),
      ...(markupsByItemId?.get(row.id) ? { markup: markupsByItemId.get(row.id)! } : {}),
    });
    return { cleanRate: resolved.approvedUnitRate, cleanTotal: resolved.lineSellingPrice };
  }
  const fromPa = paSellingRates.get(row.id);
  let cleanRate = 0;
  if (row.is_included_elsewhere) {
    cleanRate = 0;
  } else if (Number(row.manual_unit_price ?? 0) > 0) {
    cleanRate = roundUpRate(Number(row.manual_unit_price));
  } else if (row.rate_source === "analysis" || paSellingRates.has(row.id)) {
    cleanRate = roundUpRate(typeof fromPa === "number" ? fromPa : 0);
  } else {
    const stored =
      Number(row.material_cost ?? 0) +
      Number(row.labor_cost ?? 0) +
      Number(row.equipment_cost ?? 0) +
      Number(row.subcontractor_cost ?? 0);
    cleanRate = roundUpRate(stored);
  }
  return {
    cleanRate,
    cleanTotal: roundTo(cleanRate * Number(row.quantity ?? 0), 2),
  };
}

/**
 * Patches a single cell inside an OOXML worksheet XML string while keeping
 * its style attribute (`s="..."`), row attributes, merged cells, page setup,
 * column widths, and any existing `<f>` formula intact.
 */
function patchWorksheetCellXml(
  xml: string,
  cellRef: string,
  patch: { kind: "number"; value: number } | { kind: "text"; value: string },
): { xml: string; status: "updated" | "preserved_formula" | "skipped" } {
  const rowNum = rowIndexFromRef(cellRef);
  if (!rowNum) return { xml, status: "skipped" };

  // Check if the cell already exists anywhere in the worksheet
  const escapedRef = cellRef.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cellRegex = new RegExp(
    `<c\\b([^>]*\\br="${escapedRef}"[^>]*)\\/>|<c\\b([^>]*\\br="${escapedRef}"[^>]*)>([\\s\\S]*?)<\\/c>`,
  );
  const cellMatch = cellRegex.exec(xml);

  if (cellMatch) {
    const attrs = cellMatch[1] ?? cellMatch[2] ?? "";
    const inner = cellMatch[3] ?? "";
    const styleMatch = /\bs="([^"]+)"/.exec(attrs);
    const styleAttr = styleMatch ? ` s="${styleMatch[1]}"` : "";

    const formulaMatch = /<f\b[^>]*>[\s\S]*?<\/f>|<f\b[^>]*\/>/.exec(inner);
    if (formulaMatch && patch.kind === "number") {
      // Preserve formula verbatim and update cached <v>
      const newInner = `${formulaMatch[0]}<v>${patch.value}</v>`;
      const cleanAttrs = attrs.replace(/\s*\bt="[^"]*"/g, "");
      const replacement = `<c${cleanAttrs}>${newInner}</c>`;
      return {
        xml: xml.slice(0, cellMatch.index) + replacement + xml.slice(cellMatch.index + cellMatch[0].length),
        status: "preserved_formula",
      };
    }

    const replacement =
      patch.kind === "number"
        ? `<c r="${cellRef}"${styleAttr}><v>${patch.value}</v></c>`
        : `<c r="${cellRef}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(patch.value)}</t></is></c>`;

    return {
      xml: xml.slice(0, cellMatch.index) + replacement + xml.slice(cellMatch.index + cellMatch[0].length),
      status: "updated",
    };
  }

  // Cell does not exist yet: insert into the target <row r="rowNum">...</row>
  const newCellXml =
    patch.kind === "number"
      ? `<c r="${cellRef}"><v>${patch.value}</v></c>`
      : `<c r="${cellRef}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(patch.value)}</t></is></c>`;

  const rowRegex = new RegExp(`(<row\\b[^>]*\\br="${rowNum}"[^>]*>)([\\s\\S]*?)(<\\/row>)`);
  const rowMatch = rowRegex.exec(xml);
  if (rowMatch) {
    const targetCol = colIndexFromRef(cellRef);
    const rowBody = rowMatch[2]!;
    // Find first cell with column index > targetCol so OOXML cell ordering remains valid
    const siblingRegex = /<c\b[^>]*\br="([A-Z]+\d+)"[^>]*>/g;
    let insertAt = rowBody.length;
    let sib: RegExpExecArray | null;
    while ((sib = siblingRegex.exec(rowBody)) !== null) {
      if (colIndexFromRef(sib[1]!) > targetCol) {
        insertAt = sib.index;
        break;
      }
    }
    const updatedRowBody = rowBody.slice(0, insertAt) + newCellXml + rowBody.slice(insertAt);
    const updatedRow = rowMatch[1]! + updatedRowBody + rowMatch[3]!;
    return {
      xml: xml.slice(0, rowMatch.index) + updatedRow + xml.slice(rowMatch.index + rowMatch[0].length),
      status: "updated",
    };
  }

  // Row itself doesn't exist: append before </sheetData>
  const closeIdx = xml.indexOf("</sheetData>");
  if (closeIdx === -1) return { xml, status: "skipped" };
  const newRow = `<row r="${rowNum}">${newCellXml}</row>`;
  return {
    xml: xml.slice(0, closeIdx) + newRow + xml.slice(closeIdx),
    status: "updated",
  };
}

/**
 * Resolves sheet name -> zip internal path (e.g. `xl/worksheets/sheet1.xml`)
 * from `xl/workbook.xml` and `xl/_rels/workbook.xml.rels`.
 */
async function resolveSheetPaths(zip: JSZip): Promise<Map<string, string>> {
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  const map = new Map<string, string>();
  if (!wbXml || !relsXml) return map;

  const relTargetById = new Map<string, string>();
  const relRegex = /<Relationship\b([^>]+)\/?>/g;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    const attrs = relMatch[1]!;
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
    if (id && target) {
      const normalized = target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target}`;
      relTargetById.set(id, normalized);
    }
  }

  const sheetRegex = /<sheet\b([^>]+)\/?>/g;
  let sheetMatch: RegExpExecArray | null;
  while ((sheetMatch = sheetRegex.exec(wbXml)) !== null) {
    const attrs = sheetMatch[1]!;
    const name = /\bname="([^"]+)"/.exec(attrs)?.[1];
    const rId = /\br:id="([^"]+)"/.exec(attrs)?.[1];
    if (name && rId) {
      const target = relTargetById.get(rId);
      if (target) map.set(unescapeXml(name), target);
    }
  }
  return map;
}

/**
 * Appends a SheetJS-built worksheet (`ws`) cleanly into an existing OOXML JSZip package
 * without touching any existing owner worksheets, styles, or print setup.
 */
async function appendSheetToOoxmlZip(zip: JSZip, sheetName: string, ws: XLSX.WorkSheet): Promise<void> {
  const tempWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(tempWb, ws, sheetName);
  const tempBytes = new Uint8Array(XLSX.write(tempWb, { type: "array", bookType: "xlsx" }));
  const tempZip = await JSZip.loadAsync(tempBytes);
  const newSheetXml = await tempZip.file("xl/worksheets/sheet1.xml")?.async("string");
  if (!newSheetXml) return;

  // Pick next free sheetN.xml filename
  let nextSheetNum = 1;
  while (zip.file(`xl/worksheets/sheet${nextSheetNum}.xml`)) {
    nextSheetNum++;
  }
  const newSheetPath = `xl/worksheets/sheet${nextSheetNum}.xml`;
  // Strip any style references (`s="..."`) from the generated sheet so it never conflicts with owner xl/styles.xml
  const cleanSheetXml = newSheetXml.replace(/\s+s="[^"]*"/g, "");
  zip.file(newSheetPath, cleanSheetXml);

  // Register in [Content_Types].xml
  const ctXml = await zip.file("[Content_Types].xml")?.async("string");
  if (ctXml && !ctXml.includes(`/xl/worksheets/sheet${nextSheetNum}.xml`)) {
    const override = `<Override PartName="/xl/worksheets/sheet${nextSheetNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`;
    zip.file("[Content_Types].xml", ctXml.replace("</Types>", `${override}</Types>`));
  }

  // Register in xl/_rels/workbook.xml.rels
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  let nextRelNum = 1;
  if (relsXml) {
    while (relsXml.includes(`Id="rId${nextRelNum}"`)) nextRelNum++;
    const rel = `<Relationship Id="rId${nextRelNum}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${nextSheetNum}.xml"/>`;
    zip.file("xl/_rels/workbook.xml.rels", relsXml.replace("</Relationships>", `${rel}</Relationships>`));
  }

  // Register in xl/workbook.xml
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  if (wbXml) {
    let maxSheetId = 0;
    const idRegex = /\bsheetId="(\d+)"/g;
    let m: RegExpExecArray | null;
    while ((m = idRegex.exec(wbXml)) !== null) {
      maxSheetId = Math.max(maxSheetId, Number(m[1]));
    }
    const sheetEntry = `<sheet name="${escapeXml(sheetName)}" sheetId="${maxSheetId + 1}" r:id="rId${nextRelNum}"/>`;
    zip.file("xl/workbook.xml", wbXml.replace("</sheets>", `${sheetEntry}</sheets>`));
  }
}

export interface OoxmlPreservationReport {
  preserved: boolean;
  nonWorksheetFilesChanged: string[];
  structuralDiffs: string[];
  unauthorizedCellChanges: string[];
  leakedTokens: string[];
  diffReport: {
    changedParts: string[];
    changedCellsBySheet: Record<string, string[]>;
  };
}

/**
 * Verifies that an OOXML-patched workbook kept 100% of original styles, themes,
 * definedNames, comments, docProps, hidden sheets, page setup, print margins,
 * merged cells, column widths, and untouched cells.
 */
export async function verifyOoxmlOwnerPreservation(params: {
  originalBytes: Uint8Array;
  patchedBytes: Uint8Array;
  allowedCellsBySheetPath: Map<string, Set<string>>;
  mode: OwnerDeliveryMode;
  extraForbiddenTokens?: string[] | undefined;
  allowSummarySheet?: boolean | undefined;
}): Promise<OoxmlPreservationReport> {
  const origZip = await JSZip.loadAsync(params.originalBytes);
  const patchedZip = await JSZip.loadAsync(params.patchedBytes);
  const nonWorksheetFilesChanged: string[] = [];
  const structuralDiffs: string[] = [];
  const unauthorizedCellChanges: string[] = [];
  const leakedTokens: string[] = [];
  const changedParts: string[] = [];
  const changedCellsBySheet: Record<string, string[]> = {};

  for (const [name, origEntry] of Object.entries(origZip.files)) {
    if (origEntry.dir) continue;
    const patchedEntry = patchedZip.files[name];
    if (!patchedEntry) {
      structuralDiffs.push(`missing_part:${name}`);
      continue;
    }
    if (name.startsWith("xl/worksheets/sheet") && name.endsWith(".xml")) {
      const origXml = await origEntry.async("string");
      const patchedXml = await patchedEntry.async("string");
      if (origXml !== patchedXml) changedParts.push(name);
      for (const tag of ["sheetViews", "cols", "mergeCells", "pageMargins", "pageSetup"]) {
        const tagRe = new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>|<${tag}\\b[^>]*\\/>`);
        const a = tagRe.exec(origXml)?.[0] ?? "";
        const b = tagRe.exec(patchedXml)?.[0] ?? "";
        if (a !== b) structuralDiffs.push(`${name}:${tag}`);
      }
      const allowed = params.allowedCellsBySheetPath.get(name) ?? new Set<string>();
      const cellMap = (xml: string) => {
        const out = new Map<string, string>();
        const re = /<c\b[^>]*\br="([A-Z]+\d+)"[^>]*\/>|<c\b[^>]*\br="([A-Z]+\d+)"[^>]*>[\s\S]*?<\/c>/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(xml)) !== null) {
          out.set((m[1] ?? m[2])!, m[0]);
        }
        return out;
      };
      const origCells = cellMap(origXml);
      const patchedCells = cellMap(patchedXml);
      const changedRefs: string[] = [];
      for (const [ref, pCell] of patchedCells) {
        if (origCells.get(ref) !== pCell) {
          changedRefs.push(ref);
          if (!allowed.has(ref)) {
            unauthorizedCellChanges.push(`${name}!${ref}`);
          }
        }
      }
      if (changedRefs.length > 0) changedCellsBySheet[name] = changedRefs;
    } else if (
      name !== "xl/workbook.xml" &&
      !(params.allowSummarySheet && (name === "[Content_Types].xml" || name === "xl/_rels/workbook.xml.rels"))
    ) {
      const origBuf = await origEntry.async("uint8array");
      const patchedBuf = await patchedEntry.async("uint8array");
      if (origBuf.length !== patchedBuf.length || origBuf.some((v, i) => v !== patchedBuf[i])) {
        nonWorksheetFilesChanged.push(name);
        changedParts.push(name);
      }
    }
  }

  // Verify <definedNames> in xl/workbook.xml stayed intact
  const origWbXml = await origZip.file("xl/workbook.xml")?.async("string");
  const patchedWbXml = await patchedZip.file("xl/workbook.xml")?.async("string");
  if (origWbXml !== patchedWbXml) changedParts.push("xl/workbook.xml");
  const dnRe = /<definedNames\b[\s\S]*?<\/definedNames>|<definedNames\b[^>]*\/>/;
  if ((dnRe.exec(origWbXml ?? "")?.[0] ?? "") !== (dnRe.exec(patchedWbXml ?? "")?.[0] ?? "")) {
    structuralDiffs.push("xl/workbook.xml:definedNames");
  }

  if (params.mode === "owner_only") {
    const countSheets = (wb: string | undefined) => (wb?.match(/<sheet\b/g) ?? []).length;
    const origSheets = countSheets(origWbXml);
    const patchedSheets = countSheets(patchedWbXml);
    const allowedExtra = params.allowSummarySheet ? 1 : 0;
    if (patchedSheets > origSheets + allowedExtra || patchedSheets < origSheets) {
      structuralDiffs.push("extra_sheet_added_in_owner_only");
    }
    const forbidden = [
      "Rate_Analysis_Appendix",
      "Direct_Cost_Summary",
      "تكلفة غير مباشرة",
      "هامش الربح",
      ...(params.extraForbiddenTokens ?? []),
    ];
    for (const [name, entry] of Object.entries(patchedZip.files)) {
      if (entry.dir || !name.endsWith(".xml")) continue;
      const content = await entry.async("string");
      for (const tok of forbidden) {
        if (tok && content.includes(tok)) leakedTokens.push(`${name}:${tok}`);
      }
    }
  }

  return {
    preserved:
      nonWorksheetFilesChanged.length === 0 &&
      structuralDiffs.length === 0 &&
      unauthorizedCellChanges.length === 0 &&
      leakedTokens.length === 0,
    nonWorksheetFilesChanged,
    structuralDiffs,
    unauthorizedCellChanges,
    leakedTokens,
    diffReport: {
      changedParts,
      changedCellsBySheet,
    },
  };
}

/**
 * Builds an OOXML-preserved owner delivery workbook (`.xlsx` bytes) by patching
 * only authorized pricing cells in the original workbook archive, optionally
 * appending `Rate_Analysis_Appendix` or `Direct_Cost_Summary`.
 */
export interface OwnerExportReceipt {
  originalSha256: string;
  outputSha256: string;
  mode: OwnerDeliveryMode;
  completeSheetTotalsAndSummary: boolean;
  reconciliationPassed: boolean;
  summarySheetName: string | null;
  baseProjectTotal: number | null;
}

export async function buildOoxmlPreservedOwnerWorkbook(params: {
  originalWorkbookB64: string;
  rows: WritebackRowInput[];
  paSellingRates: Map<string, number>;
  paItemsByItemId?: Map<string, ResourceCostInput[]>;
  markupsByItemId?: Map<string, MarkupSettings>;
  paRawRowsByItemId?: Map<string, Array<ResourceCostInput & { description_ar?: string; unit?: string }>>;
  mode: OwnerDeliveryMode;
  completeSheetTotalsAndSummary?: boolean | undefined;
  summaryPlacementOverrides?: Record<string, string> | undefined;
}): Promise<{
  bytes: Uint8Array;
  updatedCells: number;
  preservedFormulaCells: number;
  appendixRowsCount: number;
  preservation: OoxmlPreservationReport;
  sheetTotalsReport?: SheetTotalsPreviewReport | undefined;
  receipt?: OwnerExportReceipt | undefined;
}> {
  if (!isMvpOperationalGateEnabled("ownerOoxmlExport")) {
    throw new Error("OPERATIONAL_GATE_PAUSED: تم إيقاف تصدير ملف المالك مؤقتاً بقرار التشغيل.");
  }
  const originalBytes = base64ToUint8Array(params.originalWorkbookB64);
  const zip = await JSZip.loadAsync(originalBytes);
  const sheetPaths = await resolveSheetPaths(zip);
  const firstSheetName = Array.from(sheetPaths.keys())[0];

  const sheetXmlCache = new Map<string, string>();
  const allowedCellsBySheetPath = new Map<string, Set<string>>();
  const resolvedLineTotalsByRowId = new Map<string, { rate: number; total: number }>();
  let updatedCells = 0;
  let preservedFormulaCells = 0;

  for (const row of params.rows) {
    if (row.is_group) continue;
    if (row.row_kind && row.row_kind !== "item") continue;
    const sheetName = row.sheet_name || firstSheetName;
    if (!sheetName) continue;
    const sheetPath = sheetPaths.get(sheetName);
    if (!sheetPath) continue;

    let xml = sheetXmlCache.get(sheetPath) ?? (await zip.file(sheetPath)?.async("string"));
    if (!xml) continue;

    const allowed = allowedCellsBySheetPath.get(sheetPath) ?? new Set<string>();
    allowedCellsBySheetPath.set(sheetPath, allowed);

    const { cleanRate, cleanTotal } = resolveRowPricing(
      row,
      params.paSellingRates,
      params.paItemsByItemId,
      params.markupsByItemId,
    );
    resolvedLineTotalsByRowId.set(row.id, { rate: cleanRate, total: cleanTotal });

    if (row.rate_cell_ref) {
      allowed.add(row.rate_cell_ref);
      const res = patchWorksheetCellXml(xml, row.rate_cell_ref, { kind: "number", value: cleanRate });
      xml = res.xml;
      if (res.status === "preserved_formula") preservedFormulaCells++;
      else if (res.status === "updated") updatedCells++;
    }

    if (row.total_cell_ref) {
      allowed.add(row.total_cell_ref);
      const res = patchWorksheetCellXml(xml, row.total_cell_ref, { kind: "number", value: cleanTotal });
      xml = res.xml;
      if (res.status === "preserved_formula") preservedFormulaCells++;
      else if (res.status === "updated") updatedCells++;
    }

    if (row.note_cell_ref && row.note) {
      allowed.add(row.note_cell_ref);
      const res = patchWorksheetCellXml(xml, row.note_cell_ref, { kind: "text", value: row.note });
      xml = res.xml;
      if (res.status === "updated") updatedCells++;
    }

    sheetXmlCache.set(sheetPath, xml);
  }

  for (const [sheetPath, xml] of sheetXmlCache) {
    zip.file(sheetPath, xml);
  }

  // Ensure Excel recalculates dependent totals/tafqeet when opened
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  if (wbXml) {
    const updatedWbXml = /<calcPr\b/.test(wbXml)
      ? wbXml.replace(/<calcPr\b([^>]*?)\/?>/, (full, attrs) =>
          /\bfullCalcOnLoad=/.test(attrs)
            ? full.replace(/\bfullCalcOnLoad="[^"]*"/, 'fullCalcOnLoad="1"')
            : `<calcPr${attrs} fullCalcOnLoad="1"/>`,
        )
      : wbXml.replace("</workbook>", '<calcPr fullCalcOnLoad="1"/></workbook>');
    zip.file("xl/workbook.xml", updatedWbXml);
  }

  let appendixRowsCount = 0;

  if (params.mode === "owner_with_summary") {
    const data: Array<Array<string | number>> = [
      ["الورقة", "رقم البند", "توصيف المالك", "الكمية", "مواد أساسية / وحدة", "إكسسوارات / وحدة", "عمالة / وحدة", "معدات / وحدة", "مقاول باطن / وحدة", "اختبارات / وحدة", "التكلفة المباشرة / وحدة", "إجمالي التكلفة المباشرة", "حالة التحليل"],
    ];
    for (const row of params.rows) {
      if (row.is_group || (row.row_kind && row.row_kind !== "item")) continue;
      const quantity = Number(row.quantity ?? 0);
      const values: Array<string | number> = [row.sheet_name ?? "", row.item_no, row.description_ar, quantity];
      const lines = params.paItemsByItemId?.get(row.id);
      if (lines?.length) {
        const costs = computeDirectUnitCost(lines);
        values.push(
          costs.primaryMaterialCost,
          costs.accessoryMaterialCost,
          costs.laborCost,
          costs.equipmentCost,
          costs.subcontractorCost,
          costs.qualityControlCost,
          costs.directUnitCost,
          roundTo(costs.directUnitCost * quantity, 2),
          "توجد موارد",
        );
      } else {
        values.push("", "", "", "", "", "", "", "", "لا توجد موارد تحليل");
      }
      data.push(values);
    }
    await appendSheetToOoxmlZip(zip, "Direct_Cost_Summary", XLSX.utils.aoa_to_sheet(data));
    appendixRowsCount = data.length - 1;
  } else if (params.mode === "owner_with_appendix") {
    const aoa: (string | number)[][] = [
      ["ملحق تحليل الأسعار (Rate Analysis Appendix — Linked to Owner BOQ)"],
      ["رقم البند", "الورقة المصدر", "صف المالك", "النوع / الوصف", "الوحدة", "الكمية", "سعر الوحدة المباشر", "الإجمالي المباشر / فئة البيع"],
    ];
    const rowMeta: Array<{ level?: number; hidden?: boolean }> = [{}, {}];
    for (const row of params.rows) {
      if (row.is_group || (row.row_kind && row.row_kind !== "item")) continue;
      const paLines = params.paRawRowsByItemId?.get(row.id) ?? params.paItemsByItemId?.get(row.id) ?? [];
      const directSum = computeDirectUnitCost(paLines as ResourceCostInput[]).directUnitCost;
      const { cleanRate } = resolveRowPricing(row, params.paSellingRates, params.paItemsByItemId, params.markupsByItemId);
      aoa.push([
        row.item_no,
        row.sheet_name || "",
        row.excel_row_index ?? "",
        row.description_ar,
        (row as WritebackRowInput & { unit?: string | null }).unit || "",
        Number(row.quantity ?? 0),
        directSum,
        cleanRate,
      ]);
      rowMeta.push({ level: 0, hidden: false });
      for (const ln of paLines as Array<ResourceCostInput & { description_ar?: string; unit?: string }>) {
        const qty = Number(ln.quantity ?? 0);
        const waste = Number(ln.waste_pct ?? 0);
        const rate = Number(ln.unit_price ?? 0);
        const lineDirect = roundTo(qty * (1 + waste / 100) * rate, 2);
        aoa.push(["", "", "", `   ↳ [${ln.resource_type}] ${ln.description_ar ?? ""}`, ln.unit ?? "", qty, rate, lineDirect]);
        rowMeta.push({ level: 1, hidden: true });
        appendixRowsCount++;
      }
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!rows"] = rowMeta;
    await appendSheetToOoxmlZip(zip, "Rate_Analysis_Appendix", ws);
  }

  let sheetTotalsReport: SheetTotalsPreviewReport | undefined;
  const shouldRunSheetTotals =
    Boolean(params.completeSheetTotalsAndSummary) && isMvpOperationalGateEnabled("ownerSheetTotalsAndSummary");

  if (shouldRunSheetTotals) {
    sheetTotalsReport = await processSheetTotalsAndSummaryInZip({
      zip,
      sheetPaths,
      rows: params.rows,
      resolvedLineTotalsByRowId,
      placementOverrides: params.summaryPlacementOverrides,
      appendSheetFn: appendSheetToOoxmlZip,
      writeChanges: true,
      allowedCellsBySheetPath,
    });
  }

  const outBytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  const preservation = await verifyOoxmlOwnerPreservation({
    originalBytes,
    patchedBytes: outBytes,
    allowedCellsBySheetPath,
    mode: params.mode,
    allowSummarySheet: Boolean(shouldRunSheetTotals && sheetTotalsReport?.summaryAction === "created_new"),
  });

  if (params.mode === "owner_only" && !preservation.preserved) {
    throw new Error(
      `فشل فحص سلامة ملف المالك: ${[
        ...preservation.structuralDiffs,
        ...preservation.unauthorizedCellChanges,
        ...preservation.leakedTokens,
      ].join(", ")}`,
    );
  }

  const originalSha256 = await computeFileSha256(originalBytes.buffer as ArrayBuffer);
  const outputSha256 = await computeFileSha256(outBytes.buffer as ArrayBuffer);

  return {
    bytes: outBytes,
    updatedCells,
    preservedFormulaCells,
    appendixRowsCount,
    preservation,
    sheetTotalsReport,
    receipt: {
      originalSha256,
      outputSha256,
      mode: params.mode,
      completeSheetTotalsAndSummary: shouldRunSheetTotals,
      reconciliationPassed: sheetTotalsReport ? sheetTotalsReport.reconciliationPassed : preservation.preserved,
      summarySheetName: sheetTotalsReport?.summarySheetName ?? null,
      baseProjectTotal: sheetTotalsReport?.baseProjectTotal ?? null,
    },
  };
}

export async function exportOoxmlPreservedOwnerWorkbookToFile(
  params: Parameters<typeof buildOoxmlPreservedOwnerWorkbook>[0] & { projectName: string },
) {
  const res = await buildOoxmlPreservedOwnerWorkbook(params);
  const cleanName = params.projectName.replace(/[\\/:*?"<>|]/g, "_");
  const tag =
    params.mode === "owner_only"
      ? "Owner_Only"
      : params.mode === "owner_with_summary"
        ? "Owner_Cost_Summary"
        : "Owner_With_Analysis";
  const blob = new Blob([res.bytes.buffer as ArrayBuffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${cleanName}_${tag}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
  return res;
}
