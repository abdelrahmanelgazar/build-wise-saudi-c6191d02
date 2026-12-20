import { roundTo } from "./estimation-calc";

export interface CommercialQuoteInput {
  quoteRef: string;
  companyName: string;
  clientName: string;
  projectName: string;
  validityDays: number;
  vatRatePct: number;
  paymentTerms: string[];
  inclusions: string[];
  exclusions: string[];
  items: Array<{
    itemNo: string;
    descriptionAr: string;
    unit: string;
    quantity: number;
    approvedSellingUnitRate: number;
  }>;
}

export interface CommercialQuoteDocument {
  quoteRef: string;
  issuedAt: string;
  subtotalSar: number;
  vatAmountSar: number;
  grandTotalSar: number;
  lineCount: number;
  containsInternalMarkupLeakage: false;
  html: string;
}

/**
 * Generates a branded commercial quote document (HTML ready for browser print-to-PDF).
 * Strictly excludes internal direct cost, indirects, risk, and profit margins.
 */
export function buildCommercialQuoteDocument(input: CommercialQuoteInput): CommercialQuoteDocument {
  const safeRows = input.items.map((item) => {
    const qty = Number(item.quantity) || 0;
    const rate = roundTo(Number(item.approvedSellingUnitRate) || 0, 2);
    const total = roundTo(qty * rate, 2);
    return { ...item, qty, rate, total };
  });

  const subtotalSar = roundTo(safeRows.reduce((s, r) => s + r.total, 0), 2);
  const vatAmountSar = roundTo((subtotalSar * (input.vatRatePct || 0)) / 100, 2);
  const grandTotalSar = roundTo(subtotalSar + vatAmountSar, 2);
  const issuedAt = new Date().toISOString().slice(0, 10);

  const escapeHtml = (str: string) =>
    str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const rowsHtml = safeRows
    .map(
      (r) =>
        `<tr><td>${escapeHtml(r.itemNo)}</td><td>${escapeHtml(r.descriptionAr)}</td><td>${escapeHtml(r.unit)}</td><td>${r.qty.toLocaleString()}</td><td>${r.rate.toLocaleString()}</td><td>${r.total.toLocaleString()}</td></tr>`,
    )
    .join("");

  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escapeHtml(input.quoteRef)}</title>
<style>body{font-family:Cairo,Tahoma,sans-serif;padding:24px;color:#0f172a}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border:1px solid #cbd5e1;padding:6px 8px;font-size:12px;text-align:right}th{background:#f1f5f9}.totals{margin-top:16px;text-align:left;font-size:14px}</style>
</head><body>
<h1>${escapeHtml(input.companyName)}</h1>
<h2>عرض سعر تجاري — ${escapeHtml(input.quoteRef)}</h2>
<p><strong>إلى:</strong> ${escapeHtml(input.clientName)} | <strong>المشروع:</strong> ${escapeHtml(input.projectName)} | <strong>التاريخ:</strong> ${issuedAt} | <strong>الصلاحية:</strong> ${input.validityDays} يوماً</p>
<table><thead><tr><th>م</th><th>الوصف</th><th>الوحدة</th><th>الكمية</th><th>سعر الوحدة (ريال)</th><th>الإجمالي (ريال)</th></tr></thead><tbody>${rowsHtml}</tbody></table>
<div class="totals"><p>الإجمالي قبل الضريبة: <strong>${subtotalSar.toLocaleString()} ريال</strong></p><p>ضريبة القيمة المضافة (${input.vatRatePct}%): <strong>${vatAmountSar.toLocaleString()} ريال</strong></p><p>الإجمالي النهائي: <strong>${grandTotalSar.toLocaleString()} ريال</strong></p></div>
<h3>شروط الدفع</h3><ul>${input.paymentTerms.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>
<h3>نطاق المشمول</h3><ul>${input.inclusions.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>
<h3>الاستثناءات</h3><ul>${input.exclusions.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>
</body></html>`;

  return {
    quoteRef: input.quoteRef,
    issuedAt,
    subtotalSar,
    vatAmountSar,
    grandTotalSar,
    lineCount: safeRows.length,
    containsInternalMarkupLeakage: false,
    html,
  };
}
