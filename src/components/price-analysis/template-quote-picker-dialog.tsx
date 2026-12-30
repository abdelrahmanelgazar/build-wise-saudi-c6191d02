import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, ShoppingBag, Check } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ExcelColumnFilter, type ExcelFilterOption } from "@/components/ui/excel-column-filter";
import { estimationClient } from "@/lib/estimation-client";
import { fmtSAR } from "@/lib/format";
import { getShortItemTypeLabel } from "@/lib/item-type-label";
import type { Database } from "@/integrations/supabase/types";

type SupplierQuote = Database["public"]["Tables"]["supplier_quotes"]["Row"];
type SupplierQuoteItem = Database["public"]["Tables"]["supplier_quote_items"]["Row"];

export interface PickedQuoteForTemplate {
  supplierQuoteId: string;
  quoteItemId: string;
  supplierName: string;
  quoteNo: string | null;
  quoteStatus: string;
  resourceType: string;
  descriptionAr: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  expiredOverrideReason?: string;
}

export function TemplateQuotePickerDialog({
  open,
  onOpenChange,
  targetLabel,
  defaultResourceType,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetLabel?: string | null;
  defaultResourceType?: string | null;
  onSelect: (picked: PickedQuoteForTemplate) => void;
}) {
  const [search, setSearch] = useState("");
  const [supplierFilter, setSupplierFilter] = useState<string[]>([]);
  const [itemTypeFilter, setItemTypeFilter] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<string[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [allowExpired, setAllowExpired] = useState(false);
  const [expiredReason, setExpiredReason] = useState("");
  const [customUnit, setCustomUnit] = useState("");
  const [customQty, setCustomQty] = useState<number>(1);

  const { data: quotes = [], isLoading: loadingQ } = useQuery({
    queryKey: ["template_picker_quotes"],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await estimationClient
        .from("supplier_quotes")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) return [];
      return (((data as unknown) as Array<SupplierQuote & { archived_at?: string | null }> | null) ?? []).filter(
        (q) => !q.archived_at,
      );
    },
  });

  const { data: items = [], isLoading: loadingI } = useQuery({
    queryKey: ["template_picker_items", quotes.map((q) => q.id).join(",")],
    enabled: open && quotes.length > 0,
    queryFn: async () => {
      const ids = new Set(quotes.map((q) => q.id));
      const { data, error } = await estimationClient.from("supplier_quote_items").select("*");
      if (error) return [];
      return ((data as SupplierQuoteItem[]) ?? []).filter((it) => ids.has(it.quote_id));
    },
  });

  const rows = useMemo(() => {
    const qMap = new Map(quotes.map((q) => [q.id, q]));
    return items
      .map((it) => {
        const q = qMap.get(it.quote_id);
        if (!q) return null;
        const itemTypeLabel = getShortItemTypeLabel({
          text: it.specification,
          workType: q.work_type,
          resourceType: it.resource_type,
        });
        const statusLabel =
          q.status === "quoted"
            ? "عرض معتمد"
            : q.status === "reference"
              ? "مرجعي"
              : q.status === "expired"
                ? "منتهي"
                : q.status;
        return { it, q, itemTypeLabel, statusLabel };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
  }, [quotes, items]);

  const countOptions = (values: string[]): ExcelFilterOption[] => {
    const m = new Map<string, number>();
    for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
    return Array.from(m.entries())
      .sort(([a], [b]) => a.localeCompare(b, "ar"))
      .map(([value, count]) => ({ value, count }));
  };

  const options = useMemo(
    () => ({
      suppliers: countOptions(rows.map((r) => r.q.supplier_name).filter(Boolean)),
      itemTypes: countOptions(rows.map((r) => r.itemTypeLabel).filter(Boolean)),
      statuses: countOptions(rows.map((r) => r.statusLabel).filter(Boolean)),
    }),
    [rows],
  );

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (supplierFilter.length > 0 && !supplierFilter.includes(r.q.supplier_name)) return false;
      if (itemTypeFilter.length > 0 && !itemTypeFilter.includes(r.itemTypeLabel)) return false;
      if (statusFilter.length > 0 && !statusFilter.includes(r.statusLabel)) return false;
      if (needle && !`${r.it.specification} ${r.q.supplier_name} ${r.itemTypeLabel} ${r.q.quote_no ?? ""}`.toLowerCase().includes(needle)) {
        return false;
      }
      return true;
    });
  }, [rows, supplierFilter, itemTypeFilter, statusFilter, search]);

  const selectedRow = useMemo(() => filtered.find((r) => r.it.id === selectedKey) ?? null, [filtered, selectedKey]);
  const isExpired = selectedRow?.q.status === "expired";
  const typeMismatch = Boolean(selectedRow && defaultResourceType && selectedRow.it.resource_type !== defaultResourceType);

  function handleConfirm() {
    if (!selectedRow) return;
    if (isExpired && (!allowExpired || !expiredReason.trim())) return;
    onSelect({
      supplierQuoteId: selectedRow.q.id,
      quoteItemId: selectedRow.it.id,
      supplierName: selectedRow.q.supplier_name,
      quoteNo: selectedRow.q.quote_no,
      quoteStatus: selectedRow.q.status,
      resourceType: selectedRow.it.resource_type,
      descriptionAr: `${selectedRow.it.specification} (${selectedRow.q.supplier_name})`,
      unit: customUnit.trim() || selectedRow.it.pricing_unit || "وحدة",
      quantity: Number.isFinite(customQty) && customQty > 0 ? customQty : 1,
      unitPrice: Number(selectedRow.it.unit_price ?? 0),
      ...(isExpired ? { expiredOverrideReason: expiredReason.trim() } : {}),
    });
    setSelectedKey(null);
    setAllowExpired(false);
    setExpiredReason("");
    setCustomUnit("");
    setCustomQty(1);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-4xl max-h-[88vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            <ShoppingBag className="h-4 w-4 text-primary" />
            <span>استدعاء بند من مكتبة عروض الأسعار (بالسعر والوحدة)</span>
            {targetLabel && (
              <Badge variant="outline" className="text-[10px] font-normal max-w-[260px] truncate">
                تحديث: {targetLabel}
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-2 text-xs">
          <div className="relative">
            <Search className="absolute start-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث بالوصف أو المورد أو نوع الصنف..."
              className="h-8 ps-8 text-xs"
            />
          </div>

          {typeMismatch && (
            <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
              تنبيه تصنيف: البند المختار نوعه الأصلي <strong>{selectedRow?.it.resource_type}</strong> ويختلف عن نوع الصف الحالي ({defaultResourceType}).
            </div>
          )}

          {isExpired && (
            <div className="space-y-1.5 rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] text-destructive">
              <label className="flex items-center gap-2 font-medium">
                <input type="checkbox" checked={allowExpired} onChange={(e) => setAllowExpired(e.target.checked)} />
                <span>أقر بأن هذا العرض منتهي الصلاحية وأستورده كمرجع تاريخي فقط</span>
              </label>
              {allowExpired && (
                <Input
                  value={expiredReason}
                  onChange={(e) => setExpiredReason(e.target.value)}
                  placeholder="مبرر الاستخدام (إلزامي)..."
                  className="h-7 bg-background text-[11px] text-foreground"
                />
              )}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-auto rounded border border-border">
          {loadingQ || loadingI ? (
            <div className="p-8 text-center text-xs text-muted-foreground">جاري تحميل عروض الأسعار…</div>
          ) : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-muted/90 text-[11px] font-semibold">
                <tr>
                  <th className="w-8 p-2" />
                  <th className="p-2 text-start whitespace-nowrap">
                    <div className="flex items-center gap-1">
                      <span>المورد</span>
                      <ExcelColumnFilter label="المورد" options={options.suppliers} selected={supplierFilter} onChange={setSupplierFilter} />
                    </div>
                  </th>
                  <th className="p-2 text-start whitespace-nowrap">
                    <div className="flex items-center gap-1">
                      <span>نوع الصنف</span>
                      <ExcelColumnFilter label="نوع الصنف" options={options.itemTypes} selected={itemTypeFilter} onChange={setItemTypeFilter} />
                    </div>
                  </th>
                  <th className="p-2 text-start">المواصفة / الوصف</th>
                  <th className="p-2 text-center whitespace-nowrap">الوحدة</th>
                  <th className="p-2 text-center whitespace-nowrap">السعر</th>
                  <th className="p-2 text-center whitespace-nowrap">
                    <div className="flex items-center justify-center gap-1">
                      <span>الحالة</span>
                      <ExcelColumnFilter label="الحالة" options={options.statuses} selected={statusFilter} onChange={setStatusFilter} />
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-muted-foreground">
                      لا توجد بنود مطابقة للبحث.
                    </td>
                  </tr>
                ) : (
                  filtered.map(({ it, q, itemTypeLabel, statusLabel }) => {
                    const active = selectedKey === it.id;
                    return (
                      <tr
                        key={it.id}
                        onClick={() => {
                          setSelectedKey(it.id);
                          setCustomUnit(it.pricing_unit || "وحدة");
                          setCustomQty(1);
                          setAllowExpired(false);
                          setExpiredReason("");
                        }}
                        className={`cursor-pointer hover:bg-muted/30 ${active ? "bg-primary/10" : ""}`}
                      >
                        <td className="p-2 text-center">
                          {active && <Check className="h-3.5 w-3.5 text-primary mx-auto" />}
                        </td>
                        <td className="p-2 whitespace-nowrap font-medium">{q.supplier_name}</td>
                        <td className="p-2 whitespace-nowrap">
                          <Badge variant="secondary" className="text-[10px] whitespace-nowrap">{itemTypeLabel}</Badge>
                        </td>
                        <td className="p-2">{it.specification}</td>
                        <td className="p-2 text-center whitespace-nowrap">{it.pricing_unit}</td>
                        <td className="p-2 text-center font-bold text-primary whitespace-nowrap">{fmtSAR(it.unit_price)}</td>
                        <td className="p-2 text-center whitespace-nowrap">
                          <Badge
                            variant={q.status === "expired" ? "destructive" : q.status === "reference" ? "outline" : "default"}
                            className="text-[10px] whitespace-nowrap"
                          >
                            {statusLabel}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>

        {selectedRow && (
          <div className="flex flex-wrap items-center gap-3 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
            <span className="font-semibold text-primary">تعديل الكمية والوحدة قبل الاستيراد:</span>
            <label className="flex items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">وحدة القياس:</span>
              <Input
                value={customUnit}
                onChange={(e) => setCustomUnit(e.target.value)}
                className="h-7 w-24 bg-background text-center text-xs"
              />
            </label>
            <label className="flex items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">الكمية (لكل 1 وحدة بند):</span>
              <Input
                type="number"
                step="any"
                min="0"
                value={customQty}
                onChange={(e) => setCustomQty(Number(e.target.value) || 0)}
                className="h-7 w-24 bg-background text-center text-xs font-mono"
              />
            </label>
            <span className="text-[11px] text-muted-foreground">
              السعر المستورد: <strong className="text-foreground">{fmtSAR(selectedRow.it.unit_price)}</strong> / {selectedRow.it.pricing_unit}
            </span>
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            إلغاء
          </Button>
          <Button
            size="sm"
            disabled={!selectedRow || (isExpired && (!allowExpired || !expiredReason.trim()))}
            onClick={handleConfirm}
          >
            استيراد السعر والوحدة للصف
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
