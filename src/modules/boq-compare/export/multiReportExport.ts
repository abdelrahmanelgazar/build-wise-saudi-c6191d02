/**
 * Multi-Workbook Report Export Module (M5 / V3.2.3 R5):
 * Generates formula-injection-safe CSV (UTF-8 BOM), JSON, HTML, and color-coded XLSX exports
 * directly from `MultiWorkbookAlignment`. Preserves hidden panes, formulas, raw cell addresses,
 * mapping/reference metadata, and `"all" | "filtered" | "selected"` scopes.
 */

import type {
  MultiWorkbookAlignment,
  MultiWorkbookDiffItem,
  MultiWorkbookPaneConfig,
} from "../engine/multiWorkbookAlignment";
import type { WorkbookColumnMapping } from "../types/config";

export type MultiReportScope = "all" | "filtered" | "selected";

export interface MultiReportOptions {
  scope?: MultiReportScope;
  filteredItems?: MultiWorkbookDiffItem[];
  selectedIds?: Set<string> | string[];
  referencePaneIdx?: number;
}

type PaneWithOptionalMapping = MultiWorkbookPaneConfig & {
  columnMapping?: WorkbookColumnMapping;
  unitCol?: number | null;
  currency?: string;
};

export function neutralizeFormulaCell(raw: string): string {
  const str = String(raw ?? "");
  return /^[=+\-@\t\r]/.test(str) || /^[\t\r\n ]*[=+\-@]/.test(str) ? `'${str}` : str;
}

function escapeCsvCell(raw: string): string {
  const safe = neutralizeFormulaCell(raw);
  return `"${safe.replace(/"/g, '""')}"`;
}

function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pickItems(
  alignment: MultiWorkbookAlignment,
  options?: MultiReportOptions,
): MultiWorkbookDiffItem[] {
  const scope = options?.scope ?? "all";
  if (scope === "selected") {
    const idSet =
      options?.selectedIds instanceof Set
        ? options.selectedIds
        : new Set(options?.selectedIds ?? []);
    if (idSet.size === 0) return [];
    return alignment.diffItems.filter((item) => idSet.has(item.id));
  }
  if (scope === "filtered" && options?.filteredItems) {
    return options.filteredItems;
  }
  return alignment.diffItems;
}

function describePaneMetadata(
  pane: PaneWithOptionalMapping,
  idx: number,
  refIdx: number,
  resolvedMapping?: WorkbookColumnMapping,
) {
  const sheetObj =
    pane.workbook.sheets.find((s) => s.name === pane.sheetName) ?? pane.workbook.sheets[0];
  const hiddenSheet = Boolean(sheetObj?.isHidden);
  const hiddenInViewport = idx >= 4;
  return {
    index: idx,
    id: pane.id,
    isReference: idx === refIdx,
    fileName: pane.workbook.fileName,
    sheetName: pane.sheetName,
    isHiddenSheet: hiddenSheet,
    isHiddenViewportPane: hiddenInViewport,
    keyCols: pane.keyCols,
    valueCol: pane.valueCol,
    unitCol: pane.unitCol ?? null,
    currency: pane.currency ?? null,
    columnMapping: pane.columnMapping ?? resolvedMapping ?? null,
    sha256: pane.workbook.sha256 ?? null,
  };
}

const KIND_FILL_ARGB: Record<string, string> = {
  added: "FFD1FAE5",
  missing: "FFFEE2E2",
  formula: "FFEDE9FE",
  format: "FFDBEAFE",
  comment: "FFE0F2FE",
  ambiguous: "FFFDE68A",
  value: "FFFEF3C7",
};

export function buildMultiDiffCsv(
  panes: MultiWorkbookPaneConfig[],
  alignment: MultiWorkbookAlignment,
  options?: MultiReportOptions,
): string {
  const items = pickItems(alignment, options);
  const refIdx = Math.max(0, Math.min(Math.max(0, panes.length - 1), options?.referencePaneIdx ?? 0));
  const refName = panes[refIdx]?.workbook.fileName ?? "";
  const header = [
    "المعرف",
    "المفتاح",
    "العمود",
    "النوع",
    "الأعلام",
    "المرجع",
    ...panes.flatMap((p, idx) => {
      const sheetObj = p.workbook.sheets.find((s) => s.name === p.sheetName) ?? p.workbook.sheets[0];
      const hiddenTag = sheetObj?.isHidden || idx >= 4 ? " [مخفي]" : "";
      return [
        `${p.workbook.fileName}${hiddenTag} - الخلية`,
        `${p.workbook.fileName}${hiddenTag} - القيمة`,
        `${p.workbook.fileName}${hiddenTag} - المعادلة`,
      ];
    }),
  ];
  const rows = items.map((d) => [
    d.id,
    d.keyValue,
    d.colLabel,
    d.kind,
    (d.flags ?? [d.kind]).join("|"),
    refName,
    ...panes.flatMap((_, i) => [
      d.cellAddresses[i] ?? "",
      d.displayValues[i] ?? "",
      d.formulas[i] ?? "",
    ]),
  ]);
  return "\uFEFF" + [header, ...rows].map((r) => r.map(escapeCsvCell).join(",")).join("\r\n");
}

export function buildMultiDiffJson(
  panes: MultiWorkbookPaneConfig[],
  alignment: MultiWorkbookAlignment,
  options?: MultiReportOptions,
): string {
  const items = pickItems(alignment, options);
  const refIdx = Math.max(0, Math.min(Math.max(0, panes.length - 1), options?.referencePaneIdx ?? 0));
  const sources = panes.map((p, idx) =>
    describePaneMetadata(p as PaneWithOptionalMapping, idx, refIdx, alignment.resolvedMappings?.[idx]),
  );
  return JSON.stringify(
    {
      schemaVersion: "3.2.3",
      exportedAt: new Date().toISOString(),
      scope: options?.scope ?? "all",
      referencePaneIdx: refIdx,
      referenceFile: panes[refIdx]?.workbook.fileName ?? null,
      hiddenPaneCount: sources.filter((s) => s.isHiddenSheet || s.isHiddenViewportPane).length,
      sources,
      counters: alignment.counters,
      diffCount: items.length,
      diffs: items,
    },
    null,
    2,
  );
}

export function buildMultiDiffHtml(
  panes: MultiWorkbookPaneConfig[],
  alignment: MultiWorkbookAlignment,
  options?: MultiReportOptions,
): string {
  const items = pickItems(alignment, options);
  const refIdx = Math.max(0, Math.min(Math.max(0, panes.length - 1), options?.referencePaneIdx ?? 0));
  const sources = panes.map((p, idx) =>
    describePaneMetadata(p as PaneWithOptionalMapping, idx, refIdx, alignment.resolvedMappings?.[idx]),
  );
  const hiddenCount = sources.filter((s) => s.isHiddenSheet || s.isHiddenViewportPane).length;

  const headCols = sources
    .map((s) => {
      const tags: string[] = [];
      if (s.isReference) tags.push("المرجع");
      if (s.isHiddenSheet) tags.push("ورقة مخفية");
      if (s.isHiddenViewportPane) tags.push("مصنف مخفي");
      const badge = tags.length > 0 ? ` <small>[${escapeHtml(tags.join(" · "))}]</small>` : "";
      return `<th dir="ltr">${escapeHtml(s.fileName)}${badge}</th>`;
    })
    .join("");

  const mappingRows = sources
    .map(
      (s) =>
        `<tr><td>${escapeHtml(s.fileName)}</td><td>${escapeHtml(s.sheetName)}</td><td>${escapeHtml(s.keyCols.join(","))}</td><td>${s.valueCol}</td><td>${escapeHtml(s.currency ?? "—")}</td><td>${s.isReference ? "نعم" : "لا"}</td><td>${s.isHiddenSheet || s.isHiddenViewportPane ? "نعم" : "لا"}</td></tr>`,
    )
    .join("");

  const bodyRows = items
    .map((d) => {
      const cols = d.displayValues
        .map((v, i) => {
          const addr = d.cellAddresses[i] ? ` <small>(${escapeHtml(d.cellAddresses[i]!)})</small>` : "";
          const fx = d.formulas[i] ? `<br><code>${escapeHtml(d.formulas[i]!)}</code>` : "";
          return `<td>${escapeHtml(v)}${addr}${fx}</td>`;
        })
        .join("");
      return `<tr><td><code>${escapeHtml(d.id)}</code></td><td>${escapeHtml(d.keyValue)}</td><td>${escapeHtml(d.colLabel)}</td><td>${escapeHtml(d.kind)}</td>${cols}</tr>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<title>تقديري — تقرير مقارنة المصنفات المتعددة</title>
<style>
  body { font-family: system-ui, "Segoe UI", sans-serif; margin: 24px; background: #f8fafc; color: #0f172a; }
  h1 { font-size: 18px; margin-bottom: 6px; }
  .meta { font-size: 12px; color: #475569; margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; background: #fff; font-size: 12px; margin-bottom: 16px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: start; vertical-align: top; }
  th { background: #e2e8f0; }
  code { font-size: 11px; color: #1d4ed8; }
</style>
</head>
<body>
  <h1>تقديري — تقرير مقارنة المصنفات المتعددة</h1>
  <div class="meta">النطاق: ${escapeHtml(options?.scope ?? "all")} | عدد الفروق: ${items.length} | عدد المصنفات: ${panes.length} | المخفية: ${hiddenCount} | المرجع: ${escapeHtml(panes[refIdx]?.workbook.fileName ?? "—")}</div>
  <table>
    <thead><tr><th>المصنف</th><th>الورقة</th><th>أعمدة المفتاح</th><th>عمود القيمة</th><th>العملة</th><th>مرجع</th><th>مخفي</th></tr></thead>
    <tbody>${mappingRows}</tbody>
  </table>
  <table>
    <thead><tr><th>المعرف</th><th>المفتاح</th><th>العمود</th><th>النوع</th>${headCols}</tr></thead>
    <tbody>${bodyRows}</tbody>
  </table>
</body>
</html>`;
}

export async function buildMultiDiffXlsxBuffer(
  panes: MultiWorkbookPaneConfig[],
  alignment: MultiWorkbookAlignment,
  options?: MultiReportOptions,
): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const items = pickItems(alignment, options);
  const refIdx = Math.max(0, Math.min(Math.max(0, panes.length - 1), options?.referencePaneIdx ?? 0));
  const sources = panes.map((p, idx) =>
    describePaneMetadata(p as PaneWithOptionalMapping, idx, refIdx, alignment.resolvedMappings?.[idx]),
  );

  const summary = wb.addWorksheet("Summary");
  summary.addRow(["Metric", "Value"]);
  summary.addRow(["Scope", neutralizeFormulaCell(options?.scope ?? "all")]);
  summary.addRow(["Reference File", neutralizeFormulaCell(panes[refIdx]?.workbook.fileName ?? "")]);
  summary.addRow(["Sources", panes.length]);
  summary.addRow([
    "Hidden Panes/Sheets",
    sources.filter((s) => s.isHiddenSheet || s.isHiddenViewportPane).length,
  ]);
  summary.addRow(["Total Slots", alignment.counters.totalSlots]);
  summary.addRow(["Identical", alignment.counters.identical]);
  summary.addRow(["Modified", alignment.counters.modified]);
  summary.addRow(["Added", alignment.counters.added]);
  summary.addRow(["Missing", alignment.counters.missing]);
  summary.addRow(["Ambiguous (Manual Review)", alignment.counters.ambiguous]);
  summary.addRow(["Formula Diffs", alignment.counters.formulaDiffs]);
  summary.addRow(["Exported Diff Items", items.length]);
  for (const s of sources) {
    summary.addRow([
      neutralizeFormulaCell(`Pane ${s.index + 1} (${s.fileName})`),
      neutralizeFormulaCell(
        `sheet=${s.sheetName}; ref=${s.isReference}; hidden=${s.isHiddenSheet || s.isHiddenViewportPane}; keys=${s.keyCols.join(",")}; valueCol=${s.valueCol}; unitCol=${s.unitCol ?? "none"}; currency=${s.currency ?? "none"}`,
      ),
    ]);
  }
  summary.getRow(1).font = { bold: true };

  const ws = wb.addWorksheet("Differences");
  const header = [
    "ID",
    "Key",
    "Column",
    "Kind",
    "Flags",
    ...panes.flatMap((p) => [
      `${neutralizeFormulaCell(p.workbook.fileName)} Cell`,
      `${neutralizeFormulaCell(p.workbook.fileName)} Value`,
      `${neutralizeFormulaCell(p.workbook.fileName)} Formula`,
    ]),
  ];
  ws.addRow(header);
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };

  for (const d of items) {
    const rowVals = [
      neutralizeFormulaCell(d.id),
      neutralizeFormulaCell(d.keyValue),
      neutralizeFormulaCell(d.colLabel),
      neutralizeFormulaCell(d.kind),
      neutralizeFormulaCell((d.flags ?? [d.kind]).join("|")),
      ...panes.flatMap((_, i) => [
        neutralizeFormulaCell(d.cellAddresses[i] ?? ""),
        neutralizeFormulaCell(d.displayValues[i] ?? ""),
        neutralizeFormulaCell(d.formulas[i] ?? ""),
      ]),
    ];
    const row = ws.addRow(rowVals);
    const argb = KIND_FILL_ARGB[d.kind] ?? "FFFFFFFF";
    row.eachCell((cell) => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
    });
  }

  const out = await wb.xlsx.writeBuffer();
  return out instanceof ArrayBuffer ? out : new Uint8Array(out as ArrayBufferLike).slice().buffer;
}

export function triggerBlobDownload(content: string | ArrayBuffer, mimeType: string, fileName: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
