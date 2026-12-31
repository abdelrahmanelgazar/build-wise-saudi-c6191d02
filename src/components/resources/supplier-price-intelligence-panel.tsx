import { useMemo, useState } from "react";
import { TrendingDown, BarChart3, Paperclip, ChevronDown, ChevronUp, ShieldCheck, AlertTriangle, Clock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fmtSAR } from "@/lib/format";
import { getShortItemTypeLabel } from "@/lib/item-type-label";
import { normalizeSearchText } from "@/lib/unified-search";
import type { Database } from "@/integrations/supabase/types";

type SupplierQuote = Database["public"]["Tables"]["supplier_quotes"]["Row"];
type SupplierQuoteItem = Database["public"]["Tables"]["supplier_quote_items"]["Row"];

interface IntelRow {
  item: SupplierQuoteItem;
  quote: SupplierQuote;
  companyName: string;
  projectName: string;
  itemType: string;
  unit: string;
  normalizedPriceExclVat: number;
  vatNormalized: boolean;
  isValidQuoted: boolean;
}

interface IntelGroup {
  key: string;
  itemType: string;
  unit: string;
  rows: IntelRow[];
  supplierCount: number;
  validLowest: number | null;
  referenceLowest: number | null;
  avgPrice: number;
  maxPrice: number;
  spreadPct: number;
}

export function SupplierPriceIntelligencePanel({
  quotes,
  quoteItems,
  companyNameById,
  projectNameById,
  searchQuery = "",
  onOpenAttachments,
}: {
  quotes: SupplierQuote[];
  quoteItems: SupplierQuoteItem[];
  companyNameById: Map<string, string>;
  projectNameById: Map<string, string>;
  searchQuery?: string;
  onOpenAttachments: (q: SupplierQuote) => void;
}) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [onlyMultiSupplier, setOnlyMultiSupplier] = useState(false);

  const groups = useMemo<IntelGroup[]>(() => {
    const qMap = new Map(quotes.map((q) => [q.id, q]));
    const qNorm = normalizeSearchText(searchQuery);
    const byKey = new Map<string, IntelRow[]>();

    for (const item of quoteItems) {
      const quote = qMap.get(item.quote_id);
      if (!quote) continue;
      const price = Number(item.unit_price) || 0;
      if (price <= 0) continue;

      const itemType = getShortItemTypeLabel({
        text: item.specification,
        workType: quote.work_type,
        resourceType: item.resource_type,
      });
      const unit = (item.pricing_unit || item.base_unit || "—").trim();
      const companyName = quote.company_id ? (companyNameById.get(quote.company_id) ?? "—") : "—";
      const projectName = quote.project_id ? (projectNameById.get(quote.project_id) ?? "عام") : "عام (على مستوى الشركة)";

      if (qNorm) {
        const hay = normalizeSearchText(
          `${itemType} ${unit} ${item.specification} ${quote.supplier_name} ${quote.quote_no ?? ""} ${quote.work_type ?? ""} ${companyName} ${projectName}`,
        );
        if (!hay.includes(qNorm)) continue;
      }

      const vatIncluded = Boolean(item.vat_included || quote.vat_included);
      const normalizedPriceExclVat = vatIncluded ? Math.round((price / 1.15) * 100) / 100 : price;
      const key = `${itemType}||${unit}`;
      const list = byKey.get(key) ?? [];
      list.push({
        item,
        quote,
        companyName,
        projectName,
        itemType,
        unit,
        normalizedPriceExclVat,
        vatNormalized: vatIncluded,
        isValidQuoted: quote.status === "quoted",
      });
      byKey.set(key, list);
    }

    const result: IntelGroup[] = [];
    for (const [key, rows] of byKey.entries()) {
      const sorted = [...rows].sort((a, b) => a.normalizedPriceExclVat - b.normalizedPriceExclVat);
      const suppliers = new Set(sorted.map((r) => r.quote.supplier_name));
      if (onlyMultiSupplier && suppliers.size < 2) continue;

      const validRows = sorted.filter((r) => r.isValidQuoted);
      const validLowest = validRows.length > 0 ? validRows[0]!.normalizedPriceExclVat : null;
      const referenceLowest = sorted[0]!.normalizedPriceExclVat;
      const maxPrice = sorted[sorted.length - 1]!.normalizedPriceExclVat;
      const avgPrice =
        Math.round((sorted.reduce((acc, r) => acc + r.normalizedPriceExclVat, 0) / sorted.length) * 100) / 100;
      const spreadPct =
        referenceLowest > 0 ? Math.round(((maxPrice - referenceLowest) / referenceLowest) * 1000) / 10 : 0;

      result.push({
        key,
        itemType: sorted[0]!.itemType,
        unit: sorted[0]!.unit,
        rows: sorted,
        supplierCount: suppliers.size,
        validLowest,
        referenceLowest,
        avgPrice,
        maxPrice,
        spreadPct,
      });
    }

    return result.sort((a, b) => {
      if (b.supplierCount !== a.supplierCount) return b.supplierCount - a.supplierCount;
      return b.rows.length - a.rows.length;
    });
  }, [quotes, quoteItems, companyNameById, projectNameById, searchQuery, onlyMultiSupplier]);

  const totalOffers = useMemo(() => groups.reduce((acc, g) => acc + g.rows.length, 0), [groups]);
  const multiSupplierCount = useMemo(() => groups.filter((g) => g.supplierCount >= 2).length, [groups]);

  function toggleKey(k: string) {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <BarChart3 className="h-4 w-4 text-primary" />
            <span>مركز ذكاء مقارنة أسعار الموردين</span>
          </div>
          <Badge variant="outline" className="text-[10px]">
            {groups.length} مجموعة أصناف (حسب النوع + الوحدة)
          </Badge>
          <Badge variant="secondary" className="text-[10px]">
            {totalOffers} سعر موحّد قبل الضريبة
          </Badge>
          <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 text-[10px]">
            {multiSupplierCount} مجموعة بأكثر من مورد
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
            <input
              type="checkbox"
              checked={onlyMultiSupplier}
              onChange={(e) => setOnlyMultiSupplier(e.target.checked)}
            />
            <span>إظهار الأصناف ذات موردين فأكثر فقط</span>
          </label>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 px-2 text-[10px]"
            onClick={() => {
              if (expandedKeys.size === groups.length) setExpandedKeys(new Set());
              else setExpandedKeys(new Set(groups.map((g) => g.key)));
            }}
          >
            {expandedKeys.size === groups.length && groups.length > 0 ? "طي الكل" : "توسيع الكل"}
          </Button>
        </div>
      </div>

      <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-2">
        <ShieldCheck className="h-4 w-4 shrink-0" />
        <span>
          يتم توحيد الأسعار <strong>قبل الضريبة (÷ 1.15 عند شمول الضريبة)</strong> وتجميعها حسب <strong>نوع الصنف + نفس وحدة القياس فقط</strong>.
          لا تُحتسب العروض المنتهية أو المرجعية كـ«أقل سعر سارٍ معتمد» دون قرار مراجعة موثّق.
        </span>
      </div>

      {groups.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-xs text-muted-foreground">
          لا توجد أصناف مطابقة للبحث أو الفلتر الحالي.
        </div>
      ) : (
        <div className="space-y-2">
          {groups.map((g) => {
            const isOpen = expandedKeys.has(g.key);
            const benchmark = g.validLowest ?? g.referenceLowest ?? 0;
            return (
              <div key={g.key} className="rounded-lg border border-border bg-card overflow-hidden">
                <button
                  type="button"
                  onClick={() => toggleKey(g.key)}
                  className="w-full p-3 flex flex-wrap items-center justify-between gap-2 text-start hover:bg-muted/30 transition-colors"
                >
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    {isOpen ? (
                      <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                    )}
                    <span className="font-bold text-sm">{g.itemType}</span>
                    <Badge variant="outline" className="text-[10px] font-mono">{g.unit}</Badge>
                    <Badge variant="secondary" className="text-[10px]">
                      {g.rows.length} بند · {g.supplierCount} {g.supplierCount === 1 ? "مورد" : "موردين"}
                    </Badge>
                    {g.spreadPct > 0 && (
                      <Badge variant="outline" className="text-[10px] text-amber-600 border-amber-500/30">
                        فرق {g.spreadPct}%
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums">
                    {g.validLowest !== null ? (
                      <div className="flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-bold">
                        <TrendingDown className="h-3.5 w-3.5" />
                        <span>أقل سارٍ: {fmtSAR(g.validLowest)}</span>
                      </div>
                    ) : (
                      <div className="text-muted-foreground">
                        أقل مرجعي: <strong className="text-foreground">{fmtSAR(g.referenceLowest ?? 0)}</strong>
                      </div>
                    )}
                    <span className="text-muted-foreground">المتوسط: {fmtSAR(g.avgPrice)}</span>
                    <span className="text-muted-foreground">الأعلى: {fmtSAR(g.maxPrice)}</span>
                  </div>
                </button>

                {isOpen && (
                  <div className="overflow-x-auto border-t border-border">
                    <table className="w-full text-xs">
                      <thead className="bg-muted/30 text-[10px]">
                        <tr>
                          <th className="p-2 text-start">المورد</th>
                          <th className="p-2 text-start">الشركة / المشروع</th>
                          <th className="p-2 text-start">المواصفة</th>
                          <th className="p-2 text-center">النطاق</th>
                          <th className="p-2 text-center">التاريخ</th>
                          <th className="p-2 text-center">الضريبة</th>
                          <th className="p-2 text-center">السعر الموحد</th>
                          <th className="p-2 text-center">عن الأقل</th>
                          <th className="p-2 text-center">الحالة</th>
                          <th className="p-2 text-center">المصدر</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {g.rows.map((r) => {
                          const deltaPct =
                            benchmark > 0
                              ? Math.round(((r.normalizedPriceExclVat - benchmark) / benchmark) * 1000) / 10
                              : 0;
                          const isBestValid =
                            g.validLowest !== null &&
                            r.isValidQuoted &&
                            r.normalizedPriceExclVat === g.validLowest;
                          return (
                            <tr
                              key={r.item.id}
                              className={isBestValid ? "bg-emerald-500/5" : "hover:bg-muted/20"}
                            >
                              <td className="p-2 font-medium whitespace-nowrap">
                                <div>{r.quote.supplier_name}</div>
                                <div className="text-[10px] font-mono text-muted-foreground">{r.quote.quote_no ?? "—"}</div>
                              </td>
                              <td className="p-2 text-[11px] max-w-[170px] truncate" title={`${r.companyName} — ${r.projectName}`}>
                                <div className="truncate font-medium">{r.companyName}</div>
                                <div className="truncate text-[10px] text-muted-foreground">{r.projectName}</div>
                              </td>
                              <td className="p-2 max-w-[260px]">{r.item.specification}</td>
                              <td className="p-2 text-center whitespace-nowrap">
                                <Badge variant="outline" className="text-[10px]">
                                  {r.item.delivery_scope === "supply_and_install"
                                    ? "توريد وتركيب"
                                    : r.item.delivery_scope === "install_only"
                                      ? "تركيب فقط"
                                      : "توريد فقط"}
                                </Badge>
                              </td>
                              <td className="p-2 text-center font-mono text-[10px] whitespace-nowrap text-muted-foreground">
                                {r.quote.quote_date ?? "—"}
                              </td>
                              <td className="p-2 text-center text-[10px] whitespace-nowrap">
                                {r.vatNormalized ? (
                                  <span className="text-amber-600">مُعدَّل (-15%)</span>
                                ) : (
                                  <span className="text-muted-foreground">قبل الضريبة</span>
                                )}
                              </td>
                              <td className="p-2 text-center font-bold tabular-nums whitespace-nowrap text-primary">
                                {fmtSAR(r.normalizedPriceExclVat)}
                              </td>
                              <td className="p-2 text-center font-mono text-[10px] whitespace-nowrap">
                                {isBestValid ? (
                                  <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 text-[10px]">
                                    الأقل الساري
                                  </Badge>
                                ) : deltaPct === 0 ? (
                                  <span className="text-muted-foreground">—</span>
                                ) : (
                                  <span className={deltaPct > 0 ? "text-amber-600" : "text-emerald-600"}>
                                    {deltaPct > 0 ? `+${deltaPct}%` : `${deltaPct}%`}
                                  </span>
                                )}
                              </td>
                              <td className="p-2 text-center whitespace-nowrap">
                                {r.quote.status === "quoted" && (
                                  <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 text-[10px]">
                                    معتمد
                                  </Badge>
                                )}
                                {r.quote.status === "reference" && (
                                  <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 text-[10px] gap-0.5">
                                    <AlertTriangle className="h-2.5 w-2.5" /> مرجعي
                                  </Badge>
                                )}
                                {r.quote.status === "expired" && (
                                  <Badge variant="destructive" className="text-[10px] gap-0.5">
                                    <Clock className="h-2.5 w-2.5" /> منتهي
                                  </Badge>
                                )}
                              </td>
                              <td className="p-2 text-center whitespace-nowrap">
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-6 w-6 text-muted-foreground hover:text-primary"
                                  title="فتح / تحميل المرفق"
                                  onClick={() => onOpenAttachments(r.quote)}
                                >
                                  <Paperclip className="h-3.5 w-3.5" />
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
