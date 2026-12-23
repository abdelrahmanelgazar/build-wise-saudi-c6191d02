/**
 * Color-coded report exports (ExcelJS styled .xlsx, self-contained HTML, and TSV clipboard).
 * ExcelJS is lazy-imported so initial page load stays light.
 */

import type { CompareResult, DiffGroup } from "../types/diff";

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const STATUS_LABELS: Record<DiffGroup["status"], string> = {
  unchanged: "مطابق",
  added: "مضاف",
  deleted: "محذوف",
  modified: "معدّل",
  formula_changed: "معادلة معدّلة",
  moved: "منقول",
  ambiguous: "ملتبس",
  conflict: "تعارض",
};

const STATUS_FILL_ARGB: Record<DiffGroup["status"], string> = {
  unchanged: "FFFFFFFF",
  added: "FFD1FAE5",
  deleted: "FFFEE2E2",
  modified: "FFFEF3C7",
  formula_changed: "FFEDE9FE",
  moved: "FFDBEAFE",
  ambiguous: "FFFDE68A",
  conflict: "FFFECACA",
};

export function buildDiffTsv(result: CompareResult): string {
  const header = ["الحالة", "المفتاح", "أثر الكمية", "أثر السعر", "الإضافة", "الحذف", "صافي الفرق", "الوسوم"];
  const lines = [header.join("\t")];
  for (const g of result.groups) {
    lines.push(
      [
        STATUS_LABELS[g.status],
        g.keyValue,
        g.quantityImpact,
        g.priceImpact,
        g.additionImpact,
        g.deletionImpact,
        g.netDelta,
        g.tags.join(", "),
      ].join("\t"),
    );
  }
  return lines.join("\n");
}

export function exportStyledHtmlReport(result: CompareResult): string {
  const c = result.counters;
  const rowsHtml = result.groups
    .map((g) => {
      const bg =
        g.status === "added"
          ? "#d1fae5"
          : g.status === "deleted"
            ? "#fee2e2"
            : g.status === "modified"
              ? "#fef3c7"
              : g.status === "formula_changed"
                ? "#ede9fe"
                : g.status === "moved"
                  ? "#dbeafe"
                  : "#ffffff";
      return `<tr style="background:${bg}">
        <td>${STATUS_LABELS[g.status]}</td>
        <td style="font-family:monospace">${g.keyValue}</td>
        <td>${g.quantityImpact.toLocaleString("en-US")}</td>
        <td>${g.priceImpact.toLocaleString("en-US")}</td>
        <td>${g.netDelta.toLocaleString("en-US")}</td>
        <td>${g.tags.join(" · ")}</td>
      </tr>`;
    })
    .join("");

  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/>
    <title>تقرير مقارنة الملفات — ${result.leftFileName} vs ${result.rightFileName}</title>
    <style>body{font-family:Segoe UI,Tahoma,sans-serif;padding:24px;color:#0f172a}table{border-collapse:collapse;width:100%;margin-top:16px}th,td{border:1px solid #cbd5e1;padding:6px 10px;font-size:12px;text-align:right}th{background:#f1f5f9}.cards{display:flex;gap:12px;flex-wrap:wrap}.card{border:1px solid #cbd5e1;border-radius:8px;padding:10px 14px;min-width:130px}</style>
  </head><body>
    <h2>تقرير مقارنة المقايسات والملفات</h2>
    <p>${result.leftFileName} (${result.leftSheetName}) ⇄ ${result.rightFileName} (${result.rightSheetName})</p>
    <div class="cards">
      <div class="card">مطابق: <b>${c.unchangedRows}</b></div>
      <div class="card">مضاف: <b>${c.addedRows}</b></div>
      <div class="card">محذوف: <b>${c.deletedRows}</b></div>
      <div class="card">معدّل: <b>${c.modifiedRows}</b></div>
      <div class="card">صافي الفرق: <b>${c.netVariance.toLocaleString("en-US")}</b></div>
    </div>
    <table><thead><tr><th>الحالة</th><th>المفتاح</th><th>أثر الكمية</th><th>أثر السعر</th><th>صافي الفرق</th><th>الوسوم</th></tr></thead>
    <tbody>${rowsHtml}</tbody></table>
  </body></html>`;
}

export function downloadHtmlDiffReport(result: CompareResult): void {
  const html = exportStyledHtmlReport(result);
  triggerDownload(new Blob([html], { type: "text/html;charset=utf-8" }), `boq-compare-${Date.now()}.html`);
}

export function buildDiffCsv(result: CompareResult): string {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const header = ["Status", "Key", "QtyImpact", "PriceImpact", "Addition", "Deletion", "NetDelta", "Tags"];
  const lines = [header.map(esc).join(",")];
  for (const g of result.groups) {
    lines.push(
      [
        STATUS_LABELS[g.status],
        g.keyValue,
        g.quantityImpact,
        g.priceImpact,
        g.additionImpact,
        g.deletionImpact,
        g.netDelta,
        g.tags.join(" | "),
      ]
        .map(esc)
        .join(","),
    );
  }
  return `\uFEFF${lines.join("\n")}`;
}

export function downloadCsvDiffReport(result: CompareResult): void {
  triggerDownload(
    new Blob([buildDiffCsv(result)], { type: "text/csv;charset=utf-8" }),
    `boq-compare-${Date.now()}.csv`,
  );
}

export function downloadJsonDiffReport(result: CompareResult): void {
  triggerDownload(
    new Blob([JSON.stringify(result, null, 2)], { type: "application/json;charset=utf-8" }),
    `boq-compare-${Date.now()}.json`,
  );
}

export async function exportStyledExcelReport(result: CompareResult): Promise<void> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Taqdiri Compare Center";
  wb.created = new Date();

  const summarySheet = wb.addWorksheet("Summary", { views: [{ rightToLeft: true }] });
  summarySheet.columns = [
    { header: "المؤشر", key: "metric", width: 28 },
    { header: "القيمة", key: "value", width: 22 },
  ];
  const c = result.counters;
  summarySheet.addRows([
    { metric: "الملف المرجعي", value: `${result.leftFileName} (${result.leftSheetName})` },
    { metric: "الملف الجديد", value: `${result.rightFileName} (${result.rightSheetName})` },
    { metric: "إجمالي الصفوف المقارنة", value: c.totalGroups },
    { metric: "مطابق", value: c.unchangedRows },
    { metric: "مضاف", value: c.addedRows },
    { metric: "محذوف", value: c.deletedRows },
    { metric: "معدّل", value: c.modifiedRows },
    { metric: "معادلة معدّلة", value: c.formulaChangedRows },
    { metric: "منقول", value: c.movedRows },
    { metric: "أثر الكمية", value: c.quantityImpact },
    { metric: "أثر السعر", value: c.priceImpact },
    { metric: "البنود المضافة", value: c.additionImpact },
    { metric: "البنود المحذوفة", value: c.deletionImpact },
    { metric: "صافي الفرق", value: c.netVariance },
  ]);
  summarySheet.getRow(1).font = { bold: true };

  const diffSheet = wb.addWorksheet("Differences", { views: [{ rightToLeft: true }] });
  diffSheet.columns = [
    { header: "الحالة", key: "status", width: 16 },
    { header: "المفتاح", key: "key", width: 18 },
    { header: "أساس المطابقة", key: "basis", width: 14 },
    { header: "أثر الكمية", key: "qty", width: 15 },
    { header: "أثر السعر", key: "price", width: 15 },
    { header: "صافي الفرق", key: "net", width: 16 },
    { header: "الوسوم", key: "tags", width: 32 },
  ];
  diffSheet.getRow(1).font = { bold: true };
  diffSheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };

  for (const g of result.groups) {
    const row = diffSheet.addRow({
      status: STATUS_LABELS[g.status],
      key: g.keyValue,
      basis: g.matchBasis,
      qty: g.quantityImpact,
      price: g.priceImpact,
      net: g.netDelta,
      tags: g.tags.join(" | "),
    });
    const argb = STATUS_FILL_ARGB[g.status] ?? "FFFFFFFF";
    row.eachCell((cell) => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
    });
  }

  const buffer = await wb.xlsx.writeBuffer();
  triggerDownload(
    new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    `boq-compare-report-${Date.now()}.xlsx`,
  );
}
