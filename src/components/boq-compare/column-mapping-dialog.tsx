import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Columns3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { colIndexToLetter } from "@/modules/boq-compare/engine/alignmentIndex";
import type { MultiWorkbookPaneConfig } from "@/modules/boq-compare/engine/multiWorkbookAlignment";
import type { CanonicalSheet } from "@/modules/boq-compare/types/canonical";
import type { LogicalFieldId, WorkbookColumnMapping } from "@/modules/boq-compare/types/config";

export const STANDARD_LOGICAL_FIELDS: Array<{ id: LogicalFieldId; label: string }> = [
  { id: "item_code", label: "رمز / رقم البند (item_code)" },
  { id: "section", label: "القسم / الباب (section)" },
  { id: "description_ar", label: "البيان / الوصف العربي (description_ar)" },
  { id: "description_en", label: "الوصف الإنجليزي (description_en)" },
  { id: "unit", label: "وحدة القياس (unit)" },
  { id: "quantity", label: "الكمية (quantity)" },
  { id: "unit_price", label: "سعر الوحدة (unit_price)" },
  { id: "total", label: "الإجمالي (total)" },
  { id: "notes", label: "ملاحظات (notes)" },
];

const CURRENCY_OPTIONS = ["SAR", "USD", "EUR", "AED", "GBP", "KWD", "QAR"];

export interface ColumnMappingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pane: MultiWorkbookPaneConfig | null;
  sheet: CanonicalSheet | null;
  initialMapping: WorkbookColumnMapping | null;
  onSave: (paneId: string, mapping: WorkbookColumnMapping) => void;
}

export const ColumnMappingDialog = React.memo(function ColumnMappingDialog({
  open,
  onOpenChange,
  pane,
  sheet,
  initialMapping,
  onSave,
}: ColumnMappingDialogProps) {
  const [headerRow0, setHeaderRow0] = useState(0);
  const [byField, setByField] = useState<Record<string, number | null>>({});
  const [keyFields, setKeyFields] = useState<LogicalFieldId[]>(["item_code"]);
  const [unitField, setUnitField] = useState<LogicalFieldId | undefined>("unit");
  const [priceField, setPriceField] = useState<LogicalFieldId | undefined>("unit_price");
  const [currency, setCurrency] = useState<string>("SAR");
  const [confirmedDuplicateHeaders, setConfirmedDuplicateHeaders] = useState(false);

  useEffect(() => {
    if (!open || !pane || !sheet) return;
    if (initialMapping) {
      setHeaderRow0(initialMapping.headerRow0);
      setByField({ ...initialMapping.byField });
      setKeyFields(initialMapping.keyFields.length > 0 ? [...initialMapping.keyFields] : ["item_code"]);
      setUnitField(initialMapping.unitField ?? "unit");
      setPriceField(initialMapping.priceField ?? "unit_price");
      setCurrency(initialMapping.currency ?? "SAR");
      setConfirmedDuplicateHeaders(Boolean(initialMapping.confirmedDuplicateHeaders));
    } else {
      setHeaderRow0(sheet.headerRowIndex ?? 0);
      setByField({});
      setKeyFields(["item_code"]);
      setUnitField("unit");
      setPriceField("unit_price");
      setCurrency(pane.currency ?? "SAR");
      setConfirmedDuplicateHeaders(false);
    }
  }, [open, pane, sheet, initialMapping]);

  const previewHeaders = useMemo(() => {
    if (!sheet) return [];
    const colCount = Math.max(sheet.colCount, sheet.headers.length, 1);
    if (headerRow0 === (sheet.headerRowIndex ?? 0)) {
      return Array.from({ length: colCount }, (_, c) => sheet.headers[c] ?? `Col ${colIndexToLetter(c)}`);
    }
    const matchingRow = sheet.rows.find((r) => r.sourceRowIndex === headerRow0);
    if (matchingRow) {
      return Array.from({ length: colCount }, (_, c) => {
        const txt = matchingRow.cells[c]?.displayText?.trim();
        return txt || `Col ${colIndexToLetter(c)}`;
      });
    }
    return Array.from({ length: colCount }, (_, c) => sheet.headers[c] ?? `Col ${colIndexToLetter(c)}`);
  }, [sheet, headerRow0]);

  const duplicateHeaders = useMemo(() => {
    const counts = new Map<string, number[]>();
    previewHeaders.forEach((h, idx) => {
      const norm = h.trim().toLowerCase().replace(/\s+/g, " ");
      if (!norm) return;
      const arr = counts.get(norm) ?? [];
      arr.push(idx);
      counts.set(norm, arr);
    });
    const dups: Array<{ label: string; cols: number[] }> = [];
    for (const [, cols] of counts.entries()) {
      if (cols.length > 1) {
        dups.push({ label: previewHeaders[cols[0]!] ?? "", cols });
      }
    }
    return dups;
  }, [previewHeaders]);

  const extraCustomFields = useMemo(() => {
    const stdSet = new Set<string>(STANDARD_LOGICAL_FIELDS.map((f) => f.id));
    return Object.keys(byField)
      .filter((k) => !stdSet.has(k))
      .map((id) => ({ id: id as LogicalFieldId, label: id }));
  }, [byField]);

  const allFieldOptions = useMemo(
    () => [...STANDARD_LOGICAL_FIELDS, ...extraCustomFields],
    [extraCustomFields],
  );

  if (!pane || !sheet) return null;

  const setFieldColumn = (fieldId: string, colVal: string) => {
    const parsed = colVal === "" ? null : Number(colVal);
    setByField((prev) => ({
      ...prev,
      [fieldId]: Number.isFinite(parsed) ? parsed : null,
    }));
  };

  const toggleKeyField = (fieldId: LogicalFieldId) => {
    setKeyFields((prev) => {
      if (prev.includes(fieldId)) {
        return prev.length > 1 ? prev.filter((f) => f !== fieldId) : prev;
      }
      return [...prev, fieldId];
    });
  };

  const moveKeyField = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= keyFields.length) return;
    setKeyFields((prev) => {
      const copy = [...prev];
      const tmp = copy[idx]!;
      copy[idx] = copy[nextIdx]!;
      copy[nextIdx] = tmp;
      return copy;
    });
  };

  const handleSave = () => {
    const sanitizedByField: Record<string, number | null> = { ...byField };
    // Ensure every chosen keyField / priceField / unitField exists in byField if mapped
    const validKeys = keyFields.filter(
      (f) => typeof sanitizedByField[f] === "number" && (sanitizedByField[f] as number) >= 0,
    );
    const effectiveKeyFields: LogicalFieldId[] =
      validKeys.length > 0 ? validKeys : keyFields.length > 0 ? keyFields : ["item_code"];

    const nextMapping: WorkbookColumnMapping = {
      paneId: pane.id,
      sheetName: sheet.name,
      headerRow0: Math.max(0, headerRow0),
      byField: sanitizedByField,
      keyFields: effectiveKeyFields,
      ...(unitField ? { unitField } : {}),
      ...(priceField ? { priceField } : {}),
      ...(currency.trim() ? { currency: currency.trim().toUpperCase() } : {}),
      confirmedDuplicateHeaders:
        duplicateHeaders.length > 0 ? confirmedDuplicateHeaders : true,
    };

    onSave(pane.id, nextMapping);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl max-h-[90vh] overflow-y-auto"
        data-testid="column-mapping-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Columns3 className="h-4 w-4 text-primary" />
            تعيين الأعمدة المنطقي — <span className="font-mono text-sm" dir="ltr">{pane.workbook.fileName}</span>
          </DialogTitle>
          <DialogDescription className="text-xs">
            حدّد صف العناوين واربط الحقول المنطقية بالأعمدة الفعلية داخل هذا المصنف.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          {/* Header Row & Currency & Special Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 rounded-md border bg-muted/20 p-2.5">
            <label className="space-y-1">
              <span className="font-semibold block">صف العناوين (0-based)</span>
              <Input
                type="number"
                min={0}
                value={headerRow0}
                onChange={(e) => setHeaderRow0(Math.max(0, Number(e.target.value) || 0))}
                className="h-7 font-mono text-xs"
                data-testid="mapping-header-row"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold block">حقل السعر للمقارنة</span>
              <select
                value={priceField ?? "unit_price"}
                onChange={(e) => setPriceField(e.target.value as LogicalFieldId)}
                className="h-7 w-full rounded border bg-background px-1.5 text-xs"
                data-testid="mapping-price-field"
              >
                {allFieldOptions.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.id}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-semibold block">حقل الوحدة</span>
              <select
                value={unitField ?? "unit"}
                onChange={(e) => setUnitField(e.target.value as LogicalFieldId)}
                className="h-7 w-full rounded border bg-background px-1.5 text-xs"
                data-testid="mapping-unit-field"
              >
                {allFieldOptions.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.id}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-semibold block">العملة</span>
              <select
                value={CURRENCY_OPTIONS.includes(currency) ? currency : "SAR"}
                onChange={(e) => setCurrency(e.target.value)}
                className="h-7 w-full rounded border bg-background px-1.5 text-xs font-mono"
                data-testid="mapping-currency"
              >
                {CURRENCY_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Duplicate Header Warning */}
          {duplicateHeaders.length > 0 ? (
            <div
              data-testid="mapping-duplicate-warning"
              className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-1.5"
            >
              <div className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-200">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                <span>
                  تم رصد عناوين أعمدة مكررة في الورقة ({duplicateHeaders.map((d) => `${d.label} [${d.cols.map(colIndexToLetter).join(",")}]`).join(" · ")})
                </span>
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmedDuplicateHeaders}
                  onChange={(e) => setConfirmedDuplicateHeaders(e.target.checked)}
                  data-testid="mapping-confirm-duplicates"
                />
                <span>أؤكد مراجعة الأعمدة المكررة واعتماد التعيين الحالي دون دمج صامت.</span>
              </label>
            </div>
          ) : null}

          {/* Logical Field Mapping Table */}
          <div className="rounded-md border overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-muted text-foreground border-b">
                <tr>
                  <th className="p-2 text-start">الحقل المنطقي</th>
                  <th className="p-2 text-start">العمود في المصنف</th>
                  <th className="p-2 text-center">مفتاح مركب</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {allFieldOptions.map((field) => {
                  const mappedCol = byField[field.id] ?? null;
                  const keyPos = keyFields.indexOf(field.id);
                  const isKey = keyPos >= 0;
                  return (
                    <tr key={field.id} className="odd:bg-card even:bg-muted/10">
                      <td className="p-2 font-medium">{field.label}</td>
                      <td className="p-2">
                        <select
                          aria-label={field.label}
                          data-testid={`mapping-field-${field.id}`}
                          value={mappedCol === null || mappedCol === undefined ? "" : String(mappedCol)}
                          onChange={(e) => setFieldColumn(field.id, e.target.value)}
                          className="h-7 w-full rounded border bg-background px-1.5 text-xs"
                        >
                          <option value="">— غير معيّن (Unmapped) —</option>
                          {previewHeaders.map((hdr, cIdx) => (
                            <option key={cIdx} value={String(cIdx)}>
                              {colIndexToLetter(cIdx)}: {hdr}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="p-2 text-center">
                        <button
                          type="button"
                          data-testid={`mapping-key-toggle-${field.id}`}
                          onClick={() => toggleKeyField(field.id)}
                          className={
                            isKey
                              ? "px-2 py-0.5 rounded bg-primary text-primary-foreground font-bold text-[10px]"
                              : "px-2 py-0.5 rounded border bg-background text-muted-foreground text-[10px]"
                          }
                        >
                          {isKey ? `مفتاح #${keyPos + 1}` : "تعيين كمفتاح"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Ordered Composite Keys Summary */}
          <div className="rounded-md border bg-muted/20 p-2 space-y-1">
            <div className="font-semibold text-[11px]">ترتيب حقول المفتاح المركب (Composite Key Order):</div>
            <div className="flex flex-wrap gap-1.5">
              {keyFields.map((kf, idx) => (
                <Badge key={kf} variant="secondary" className="gap-1 font-mono text-[10px]">
                  <span>{idx + 1}. {kf}</span>
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveKeyField(idx, -1)}
                    className="disabled:opacity-30"
                    title="تقديم"
                  >
                    <ArrowUp className="h-2.5 w-2.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === keyFields.length - 1}
                    onClick={() => moveKeyField(idx, 1)}
                    className="disabled:opacity-30"
                    title="تأخير"
                  >
                    <ArrowDown className="h-2.5 w-2.5" />
                  </button>
                </Badge>
              ))}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            إلغاء
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="mapping-save-btn"
            onClick={handleSave}
          >
            حفظ تعيين الأعمدة
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});
