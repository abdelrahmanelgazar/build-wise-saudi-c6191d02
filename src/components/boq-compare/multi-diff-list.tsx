import { useGridScroll } from "./use-grid-scroll";
import React, { useRef, useState } from "react";
import { Check, Mail } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  MultiWorkbookDiffFlag,
  MultiWorkbookDiffItem,
  MultiWorkbookPaneConfig,
  MultiWorkbookSlotStatus,
} from "@/modules/boq-compare/engine/multiWorkbookAlignment";
import type { MultiReportScope } from "@/modules/boq-compare/export/multiReportExport";

const STATUS_BADGE: Record<MultiWorkbookSlotStatus, { label: string; cls: string }> = {
  identical: { label: "متطابق", cls: "bg-muted text-muted-foreground" },
  modified: { label: "مختلف", cls: "bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30" },
  added: { label: "مضاف", cls: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30" },
  missing: { label: "مفقود", cls: "bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/30" },
  ambiguous: { label: "مراجعة يدوية", cls: "bg-purple-500/15 text-purple-800 dark:text-purple-300 border-purple-500/30" },
};

const FLAG_LABELS: Record<MultiWorkbookDiffFlag, string> = {
  value: "قيمة",
  formula: "fx",
  format: "تنسيق",
  comment: "تعليق",
  added: "مضاف",
  missing: "مفقود",
  ambiguous: "ملتبس",
};

export const MULTI_DIFF_ROW_HEIGHT = 30;
export const MULTI_DIFF_VIEWPORT_HEIGHT = 210;
const DIFF_OVERSCAN = 8;

export interface MultiDiffListProps {
  panes: MultiWorkbookPaneConfig[];
  referencePaneIdx: number;
  allDiffCount: number;
  filteredDiffItems: MultiWorkbookDiffItem[];
  selectedSlot: number;
  selectedCol: number;
  selectedFieldId: string;
  selectedDiffId: string | null;
  selectedDiffIds: Set<string>;
  reviewedDiffIds: Set<string>;
  exportScope: MultiReportScope;
  onChangeExportScope: (scope: MultiReportScope) => void;
  onSelectDiffItem: (item: MultiWorkbookDiffItem) => void;
  onToggleSelectDiff: (diffId: string) => void;
  onToggleSelectAllFiltered: () => void;
  onToggleReviewedDiff: (diffId: string) => void;
  onExportCsv: () => void;
  onExportXlsx: () => void;
  onExportHtml: () => void;
  onExportJson: () => void;
  onOpenEmailReport?: (() => void) | undefined;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
}

export const MultiDiffList = React.memo(function MultiDiffList({
  panes,
  referencePaneIdx,
  allDiffCount,
  filteredDiffItems,
  selectedSlot,
  selectedFieldId,
  selectedDiffId,
  selectedDiffIds,
  reviewedDiffIds,
  exportScope,
  onChangeExportScope,
  onSelectDiffItem,
  onToggleSelectDiff,
  onToggleSelectAllFiltered,
  onToggleReviewedDiff,
  onExportCsv,
  onExportXlsx,
  onExportHtml,
  onExportJson,
  onOpenEmailReport,
  scrollContainerRef,
}: MultiDiffListProps) {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const diffScrollRef = scrollContainerRef ?? internalRef;
  useGridScroll(diffScrollRef, () => setDiffScrollTop(diffScrollRef.current?.scrollTop ?? 0));
  const [diffScrollTop, setDiffScrollTop] = useState(0);

  const startIdx = Math.max(0, Math.floor(diffScrollTop / MULTI_DIFF_ROW_HEIGHT) - DIFF_OVERSCAN);
  const endIdx = Math.min(
    filteredDiffItems.length,
    Math.ceil((diffScrollTop + MULTI_DIFF_VIEWPORT_HEIGHT) / MULTI_DIFF_ROW_HEIGHT) + DIFF_OVERSCAN,
  );
  const visibleDiffItems = filteredDiffItems.slice(startIdx, endIdx);
  const totalHeight = filteredDiffItems.length * MULTI_DIFF_ROW_HEIGHT;
  const topPad = startIdx * MULTI_DIFF_ROW_HEIGHT;
  const bottomPad = Math.max(0, totalHeight - endIdx * MULTI_DIFF_ROW_HEIGHT);

  const allFilteredSelected =
    filteredDiffItems.length > 0 && filteredDiffItems.every((d) => selectedDiffIds.has(d.id));

  return (
    <div
      data-testid="multi-diff-list"
      data-total-diffs={filteredDiffItems.length}
      className="rounded-lg border bg-card overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-bold">
            قائمة الاختلافات الخلوية الموحدة ({filteredDiffItems.length} / {allDiffCount})
          </span>
          {selectedDiffIds.size > 0 ? (
            <Badge variant="secondary" className="text-[10px]">
              محدد: {selectedDiffIds.size}
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <select
            aria-label="نطاق التصدير"
            data-testid="export-scope-select"
            value={exportScope}
            onChange={(e) => onChangeExportScope(e.target.value as MultiReportScope)}
            className="h-6 rounded border bg-background px-1.5 text-[10px]"
          >
            <option value="all">تصدير: الكل ({allDiffCount})</option>
            <option value="filtered">تصدير: المعروض ({filteredDiffItems.length})</option>
            <option value="selected">تصدير: المحدد ({selectedDiffIds.size})</option>
          </select>
          <Button
            variant="outline"
            size="sm"
            className="h-6 text-[10px] px-2"
            data-testid="export-csv-btn"
            onClick={onExportCsv}
          >
            CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-6 text-[10px] px-2"
            data-testid="export-xlsx-btn"
            onClick={onExportXlsx}
          >
            XLSX
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-6 text-[10px] px-2"
            data-testid="export-html-btn"
            onClick={onExportHtml}
          >
            HTML
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-6 text-[10px] px-2"
            data-testid="export-json-btn"
            onClick={onExportJson}
          >
            JSON
          </Button>
          {onOpenEmailReport ? (
            <Button
              variant="outline"
              size="sm"
              className="h-6 text-[10px] px-2 gap-1"
              data-testid="open-email-dialog-btn"
              onClick={onOpenEmailReport}
            >
              <Mail className="h-3 w-3" />
              بريد
            </Button>
          ) : null}
        </div>
        <span className="text-[10px] text-muted-foreground">
          انقر أي فرق للانتقال إلى الخلية نفسها وكشف المصنفات المخفية · F8 / Shift+F8 للتنقل
        </span>
      </div>

      <div
        ref={diffScrollRef}
        data-testid="multi-diff-scroll"
        className="overflow-auto"
        style={{ maxHeight: MULTI_DIFF_VIEWPORT_HEIGHT }}
      >
        <table className="w-full text-[11px]">
          <thead className="sticky top-0 bg-muted/95 border-b z-10">
            <tr>
              <th className="p-1.5 w-7 text-center">
                <input
                  type="checkbox"
                  aria-label="تحديد الكل"
                  checked={allFilteredSelected}
                  onChange={onToggleSelectAllFiltered}
                />
              </th>
              <th className="p-1.5 text-start">المفتاح</th>
              <th className="p-1.5 text-start">العمود</th>
              {panes.map((p, idx) => (
                <th
                  key={p.id}
                  className="p-1.5 text-end font-mono truncate max-w-[130px]"
                  dir="ltr"
                >
                  {p.workbook.fileName}
                  {idx === referencePaneIdx && " ★"}
                </th>
              ))}
              <th className="p-1.5 text-center">الأعلام / النوع</th>
              <th className="p-1.5 text-center">المراجعة</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {topPad > 0 && (
              <tr style={{ height: topPad }}>
                <td colSpan={panes.length + 5} />
              </tr>
            )}
            {visibleDiffItems.map((d) => {
              const st = STATUS_BADGE[d.status];
              const isSelected = selectedDiffIds.has(d.id);
              const isReviewed = reviewedDiffIds.has(d.id);
              const isActive =
                d.id === selectedDiffId ||
                (d.slotIndex === selectedSlot && d.fieldId === selectedFieldId);

              return (
                <tr
                  key={d.id}
                  data-testid={`diff-item-${d.id}`}
                  style={{ height: MULTI_DIFF_ROW_HEIGHT }}
                  className={cn(
                    "cursor-pointer hover:bg-muted/40",
                    isActive && "bg-primary/10",
                  )}
                  onClick={() => onSelectDiffItem(d)}
                >
                  <td
                    className="px-1.5 py-0.5 text-center"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSelectDiff(d.id);
                    }}
                  >
                    <input
                      type="checkbox"
                      aria-label={`تحديد ${d.keyValue} ${d.colLabel}`}
                      checked={isSelected}
                      onChange={() => {}}
                    />
                  </td>
                  <td className="px-1.5 py-0.5 font-mono truncate max-w-[140px]">
                    {d.keyValue}
                  </td>
                  <td className="px-1.5 py-0.5 text-muted-foreground truncate max-w-[110px]">
                    {d.colLabel}
                  </td>
                  {d.displayValues.map((val, pIdx) => (
                    <td
                      key={pIdx}
                      className={cn(
                        "px-1.5 py-0.5 text-end font-mono truncate max-w-[150px]",
                        d.formulaChanged && "text-blue-700 dark:text-blue-300",
                        !d.formulaChanged &&
                          d.lowestPaneIdx === pIdx &&
                          "text-emerald-700 dark:text-emerald-300 font-bold",
                        !d.formulaChanged &&
                          d.highestPaneIdx === pIdx &&
                          "text-rose-700 dark:text-rose-300 font-bold",
                      )}
                      title={d.formulas[pIdx] ? `${d.formulas[pIdx]} = ${val}` : val}
                    >
                      {d.formulaChanged && d.formulas[pIdx] ? (
                        <span className="text-[10px]">{d.formulas[pIdx]}</span>
                      ) : (
                        val
                      )}
                      {d.cellAddresses[pIdx] && (
                        <span className="text-[9px] text-muted-foreground ms-1">
                          ({d.cellAddresses[pIdx]})
                        </span>
                      )}
                    </td>
                  ))}
                  <td className="px-1.5 py-0.5 text-center whitespace-nowrap">
                    <div className="inline-flex items-center gap-0.5">
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[9px] px-1.5 py-0",
                          d.kind === "formula"
                            ? "bg-blue-500/15 text-blue-800 dark:text-blue-300 border-blue-500/30"
                            : st.cls,
                        )}
                      >
                        {d.kind === "formula" ? "معادلة" : st.label}
                      </Badge>
                      {(d.flags ?? [])
                        .filter((f) => f !== d.kind)
                        .map((flag) => (
                          <Badge
                            key={flag}
                            variant="outline"
                            className="text-[8px] px-1 py-0"
                          >
                            {FLAG_LABELS[flag]}
                          </Badge>
                        ))}
                    </div>
                  </td>
                  <td
                    className="px-1.5 py-0.5 text-center"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleReviewedDiff(d.id);
                    }}
                  >
                    <button
                      type="button"
                      data-testid={`diff-review-btn-${d.id}`}
                      className={cn(
                        "inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] border",
                        isReviewed
                          ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-semibold"
                          : "bg-background border-border text-muted-foreground hover:bg-muted",
                      )}
                    >
                      {isReviewed ? <Check className="h-2.5 w-2.5" /> : null}
                      {isReviewed ? "تمت" : "مراجعة"}
                    </button>
                  </td>
                </tr>
              );
            })}
            {bottomPad > 0 && (
              <tr style={{ height: bottomPad }}>
                <td colSpan={panes.length + 5} />
              </tr>
            )}
            {filteredDiffItems.length === 0 && (
              <tr>
                <td colSpan={panes.length + 5} className="p-4 text-center text-muted-foreground">
                  لا توجد اختلافات مطابقة للفلتر الحالي.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
});
