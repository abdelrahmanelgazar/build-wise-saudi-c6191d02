/**
 * Multi-Workbook Report Export Module (M5):
 * Generates formula-injection-safe CSV (UTF-8 BOM), JSON, HTML, and colored XLSX exports
 * directly from `MultiWorkbookAlignment`. Preserves hidden panes, formulas, addresses, and scope.
 */

import type {
  MultiWorkbookAlignment,
  MultiWorkbookDiffItem,
  MultiWorkbookPaneConfig,
} from "../engine/multiWorkbookAlignment";

export type MultiReportScope = "all" | "filtered";

function escapeCsvCell(raw: string): string {
  const safe = /^[\t\r\n ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pickItems(
  alignment: MultiWorkbookAlignment,
  scope: MultiReportScope,
  filteredItems?: MultiWorkbookDiffItem[],
): MultiWorkbookDiffItem[] {
  return scope === "filtered" && filteredItems ? filteredItems : alignment.diffItems;
}

export function buildMultiDiffCsv(
  panes: MultiWorkbookPaneConfig[],
  alignment: MultiWorkbookAlignment,
  options?: { scope?: MultiReportScope; filteredItems?: MultiWorkbookDiffItem[] },
): string {
  const items = pickItems(alignment, options?.scope ?? "all", options?.filteredItems);
  const header = [
    "المعرف",
    "المفتاح",
    "العمود",
    "النوع",
    "الأعلام",
    ...panes.flatMap((p) => [
      `${p.workbook.fileName} - الخلية`,
      `${p.workbook.fileName} - القيمة`,
      `${p.workbook.fileName} - المعادلة`,
    ]),
  ];
  const rows = items.map((d) => [
    d.id,
    d.keyValue,
    d.colLabel,
    d.kind,
    (d.flags ?? [d.kind]).join("|"),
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
  options?: { scope?: MultiReportScope; filteredItems?: MultiWorkbookDiffItem[]; referencePaneIdx?: number },
): string {
  const items = pickItems(alignment, options?.scope ?? "all", options?.filteredItems);
  return JSON.stringify(
    {
      schemaVersion: "3.2.2",
      exportedAt: new Date().toISOString(),
      scope: options?.scope ?? "all",
      referenceFile: panes[options?.referencePaneIdx ?? 0]?.workbook.fileName ?? null,
      sources: panes.map((p, idx) => ({
        index: idx,
        id: p.id,
        fileName: p.workbook.fileName,
        sheetName: p.sheetName,
        keyCols: p.keyCols,
        valueCol: p.valueCol,
        sha256: p.workbook.sha256 ?? null,
      })),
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
  options?: { scope?: MultiReportScope; filteredItems?: MultiWorkbookDiffItem[] },
): string {
  const items = pickItems(alignment, options?.scope ?? "all", options?.filteredItems);
  const headCols = panes
    .map((p) => `<th dir="ltr">${escapeHtml(p.workbook.fileName)}</th>`)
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
      return `<tr><td>${escapeHtml(d.keyValue)}</td><td>${escapeHtml(d.colLabel)}</td><td>${escapeHtml(d.kind)}</td>${cols}</tr>`;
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
  .meta { font-size: 12px; color: #475569; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; background: #fff; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: start; vertical-align: top; }
  th { background: #e2e8f0; }
  code { font-size: 11px; color: #1d4ed8; }
</style>
</head>
<body>
  <h1>تقديري — تقرير مقارنة المصنفات المتعددة</h1>
  <div class="meta">النطاق: ${escapeHtml(options?.scope ?? "all")} | عدد الفروق: ${items.length} | عدد المصنفات: ${panes.length}</div>
  <table>
    <thead><tr><th>المفتاح</th><th>العمود</th><th>النوع</th>${headCols}</tr></thead>
    <tbody>${bodyRows}</tbody>
  </table>
</body>
</html>`;
}

export async function buildMultiDiffXlsxBuffer(
  panes: MultiWorkbookPaneConfig[],
  alignment: MultiWorkbookAlignment,
  options?: { scope?: MultiReportScope; filteredItems?: MultiWorkbookDiffItem[] },
): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const items = pickItems(alignment, options?.scope ?? "all", options?.filteredItems);

  const summary = wb.addWorksheet("Summary");
  summary.addRow(["Metric", "Value"]);
  summary.addRow(["Sources", panes.length]);
  summary.addRow(["Total Slots", alignment.counters.totalSlots]);
  summary.addRow(["Identical", alignment.counters.identical]);
  summary.addRow(["Modified", alignment.counters.modified]);
  summary.addRow(["Added", alignment.counters.added]);
  summary.addRow(["Missing", alignment.counters.missing]);
  summary.addRow(["Ambiguous (Manual Review)", alignment.counters.ambiguous]);
  summary.addRow(["Formula Diffs", alignment.counters.formulaDiffs]);
  summary.addRow(["Exported Diff Items", items.length]);
  summary.getRow(1).font = { bold: true };

  const ws = wb.addWorksheet("Differences");
  const header = [
    "ID",
    "Key",
    "Column",
    "Kind",
    "Flags",
    ...panes.flatMap((p) => [
      `${p.workbook.fileName} Cell`,
      `${p.workbook.fileName} Value`,
      `${p.workbook.fileName} Formula`,
    ]),
  ];
  ws.addRow(header);
  ws.getRow(1).font = { bold: true };

  for (const d of items) {
    const rowVals = [
      d.id,
      d.keyValue,
      d.colLabel,
      d.kind,
      (d.flags ?? [d.kind]).join("|"),
      ...panes.flatMap((_, i) => [
        d.cellAddresses[i] ?? "",
        (() => {
          const v = d.displayValues[i] ?? "";
          return /^[\t\r\n ]*[=+\-@]/.test(v) ? `'${v}` : v;
        })(),
        d.formulas[i] ? `'${d.formulas[i]}` : "",
      ]),
    ];
    ws.addRow(rowVals);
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
