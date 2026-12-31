import React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileDiff,
  FunctionSquare,
  MessageSquare,
  MinusCircle,
  Palette,
  PlusCircle,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { colIndexToLetter } from "@/modules/boq-compare/engine/alignmentIndex";
import type {
  MultiWorkbookAlignment,
  MultiWorkbookDiffItem,
  MultiWorkbookPaneConfig,
  MultiWorkbookSlot,
  MultiWorkbookSlotStatus,
} from "@/modules/boq-compare/engine/multiWorkbookAlignment";

export interface CellComparisonCardProps {
  panes: MultiWorkbookPaneConfig[];
  alignment: MultiWorkbookAlignment;
  referencePaneIdx: number;
  selectedSlot: number;
  selectedFieldId: string;
  selectedDiffItem: MultiWorkbookDiffItem | null;
}

function getStatusMeta(status: MultiWorkbookSlotStatus) {
  switch (status) {
    case "identical":
      return {
        label: "متطابق",
        Icon: CheckCircle2,
        cls: "bg-muted text-muted-foreground border-border",
      };
    case "modified":
      return {
        label: "مختلف",
        Icon: FileDiff,
        cls: "bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30",
      };
    case "added":
      return {
        label: "مضاف",
        Icon: PlusCircle,
        cls: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30",
      };
    case "missing":
      return {
        label: "مفقود",
        Icon: MinusCircle,
        cls: "bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/30",
      };
    case "ambiguous":
      return {
        label: "ملتبس — مراجعة يدوية",
        Icon: AlertTriangle,
        cls: "bg-purple-500/15 text-purple-800 dark:text-purple-300 border-purple-500/30",
      };
  }
}

function tokenizeFormula(formula: string): string[] {
  const re = /('[^']*'!)?\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?|\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_.]*(?=\s*\()|"[^"]*"|[+\-*/^&=<>(),:;]|\s+|./g;
  return formula.match(re) ?? [formula];
}

function renderHighlightedFormula(formula: string, refFormula: string | null, isRefPane: boolean) {
  const tokens = tokenizeFormula(formula);
  if (isRefPane || !refFormula || refFormula === formula) {
    return <span>{formula}</span>;
  }
  const refTokens = new Set(tokenizeFormula(refFormula).map((t) => t.trim().toUpperCase()).filter(Boolean));
  return (
    <>
      {tokens.map((tok, idx) => {
        const norm = tok.trim().toUpperCase();
        const isDiff = norm.length > 0 && !refTokens.has(norm);
        return isDiff ? (
          <mark
            key={idx}
            className="rounded bg-amber-500/25 px-0.5 text-amber-900 dark:text-amber-200 font-semibold"
          >
            {tok}
          </mark>
        ) : (
          <span key={idx}>{tok}</span>
        );
      })}
    </>
  );
}

function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = Number(raw.replace(/,/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export const CellComparisonCard = React.memo(function CellComparisonCard({
  panes,
  alignment,
  referencePaneIdx,
  selectedSlot,
  selectedFieldId,
  selectedDiffItem,
}: CellComparisonCardProps) {
  const slot: MultiWorkbookSlot | undefined = alignment.slots[selectedSlot];
  if (!slot || panes.length === 0) {
    return null;
  }

  const logicalField =
    alignment.logicalFields.find((lf) => lf.fieldId === selectedFieldId) ??
    (selectedDiffItem
      ? alignment.logicalFields.find((lf) => lf.fieldId === selectedDiffItem.fieldId)
      : undefined) ??
    alignment.logicalFields[0];

  const activeFieldId = selectedDiffItem?.fieldId ?? logicalField?.fieldId ?? selectedFieldId;
  const colLabel = selectedDiffItem?.colLabel ?? logicalField?.label ?? selectedFieldId;
  const colIndices =
    selectedDiffItem?.colIndices ??
    logicalField?.colIndices ??
    panes.map((p) => p.valueCol);

  const statusMeta = getStatusMeta(selectedDiffItem?.status ?? slot.status);
  const StatusIcon = statusMeta.Icon;

  const refIdx = Math.max(0, Math.min(panes.length - 1, referencePaneIdx));
  const refPriceField = alignment.resolvedMappings[refIdx]?.priceField ?? "unit_price";
  const isPriceContext =
    activeFieldId === refPriceField ||
    Boolean(selectedDiffItem?.normalizedPrices.some((v) => v !== null));

  const refRow = slot.rowsByPane[refIdx] ?? null;
  const refColIdx = colIndices[refIdx] ?? null;
  const refCell = refRow && refColIdx !== null ? refRow.cells[refColIdx] : undefined;
  const refNumeric =
    (isPriceContext ? selectedDiffItem?.normalizedPrices[refIdx] : null) ??
    toFiniteNumber(refCell?.rawValue ?? selectedDiffItem?.rawValues[refIdx]);

  const rankingBlockedReason =
    selectedDiffItem?.rankingBlockedReason ?? slot.rankingBlockedReason;

  return (
    <div
      data-testid="cell-comparison-card"
      className="rounded-lg border bg-card p-2.5 text-xs space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-foreground">بطاقة مقارنة الخلية:</span>
          <Badge variant="outline" className="font-mono text-[10px]">
            {slot.keyValue}
          </Badge>
          <Badge variant="secondary" className="text-[10px]">
            {colLabel} ({selectedDiffItem?.fieldId ?? logicalField?.fieldId ?? selectedFieldId})
          </Badge>
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium",
              statusMeta.cls,
            )}
          >
            <StatusIcon className="h-3 w-3" />
            {statusMeta.label}
          </span>
          {selectedDiffItem?.formulaChanged ? (
            <Badge variant="outline" className="gap-1 text-[10px] border-blue-500/40 text-blue-700 dark:text-blue-300">
              <FunctionSquare className="h-3 w-3" />
              تغير معادلة
            </Badge>
          ) : null}
          {selectedDiffItem?.formatChanged ? (
            <Badge variant="outline" className="gap-1 text-[10px] border-indigo-500/40 text-indigo-700 dark:text-indigo-300">
              <Palette className="h-3 w-3" />
              تغير تنسيق
            </Badge>
          ) : null}
          {selectedDiffItem?.commentChanged ? (
            <Badge variant="outline" className="gap-1 text-[10px] border-sky-500/40 text-sky-700 dark:text-sky-300">
              <MessageSquare className="h-3 w-3" />
              تغير تعليق
            </Badge>
          ) : null}
        </div>

        {rankingBlockedReason ? (
          <div
            data-testid="ranking-blocked-banner"
            className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-800 dark:text-amber-300"
          >
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span>تم حجب ترتيب الأسعار: {rankingBlockedReason}</span>
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
        {panes.map((pane, pIdx) => {
          const row = slot.rowsByPane[pIdx] ?? null;
          const colIdx = colIndices[pIdx] ?? null;
          const cell = row && colIdx !== null ? row.cells[colIdx] : undefined;
          const addr =
            selectedDiffItem?.cellAddresses[pIdx] ??
            cell?.address ??
            (row && colIdx !== null ? `${colIndexToLetter(colIdx)}${row.sourceRowIndex + 1}` : null);
          const displayVal =
            selectedDiffItem?.displayValues[pIdx] ??
            (row ? (colIdx === null ? "عمود غير موجود" : cell?.displayText ?? "فارغ") : "غائب");
          const rawVal = selectedDiffItem?.rawValues[pIdx] ?? cell?.rawValue ?? null;
          const formula = selectedDiffItem?.formulas[pIdx] ?? cell?.formula ?? null;
          const formatStr = selectedDiffItem?.formats[pIdx] ?? cell?.numFmt ?? null;
          const commentStr = selectedDiffItem?.comments[pIdx] ?? cell?.comment ?? null;
          const unitStr = selectedDiffItem?.units[pIdx] ?? slot.units[pIdx] ?? null;
          const normPrice = isPriceContext
            ? (selectedDiffItem?.normalizedPrices[pIdx] ?? slot.normalizedPrices[pIdx] ?? null)
            : null;

          const paneNumeric = normPrice ?? toFiniteNumber(rawVal);
          const delta =
            pIdx !== refIdx && refNumeric !== null && paneNumeric !== null
              ? paneNumeric - refNumeric
              : null;
          const pctDelta =
            delta !== null && refNumeric !== null && Math.abs(refNumeric) > 1e-9
              ? (delta / refNumeric) * 100
              : null;

          const lowestIdx = isPriceContext
            ? (selectedDiffItem?.lowestPaneIdx ?? slot.lowestPaneIdx)
            : null;
          const highestIdx = isPriceContext
            ? (selectedDiffItem?.highestPaneIdx ?? slot.highestPaneIdx)
            : null;
          const isLowest = lowestIdx === pIdx;
          const isHighest = highestIdx === pIdx;

          return (
            <div
              key={pane.id}
              data-testid={`comparison-card-pane-${pIdx}`}
              className={cn(
                "rounded border p-2 space-y-1 bg-background",
                pIdx === refIdx && "border-primary/50 bg-primary/5",
                isLowest && "border-emerald-500/50 bg-emerald-500/5",
                isHighest && "border-rose-500/50 bg-rose-500/5",
              )}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-mono font-semibold truncate text-[11px]" dir="ltr">
                  {pane.workbook.fileName}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  {pIdx === refIdx ? (
                    <Badge variant="default" className="text-[9px] px-1 py-0 h-4">
                      مرجع
                    </Badge>
                  ) : null}
                  <Badge variant="outline" className="font-mono text-[9px] px-1 py-0 h-4" dir="ltr">
                    {addr ?? "—"}
                  </Badge>
                </div>
              </div>

              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-sm font-bold text-foreground truncate" dir="ltr">
                  {displayVal}
                </span>
                {rawVal !== null && String(rawVal) !== displayVal ? (
                  <span className="font-mono text-[10px] text-muted-foreground" dir="ltr">
                    raw: {String(rawVal)}
                  </span>
                ) : null}
              </div>

              {formula ? (
                <div className="font-mono text-[10px] text-blue-700 dark:text-blue-300 break-all" dir="ltr">
                  fx: {renderHighlightedFormula(formula, refCell?.formula ?? null, pIdx === refIdx)}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-1 text-[10px]">
                {unitStr ? (
                  <Badge variant="secondary" className="text-[9px] px-1 py-0 h-4 font-mono">
                    {unitStr}
                  </Badge>
                ) : null}
                {normPrice !== null ? (
                  <Badge variant="outline" className="text-[9px] px-1 py-0 h-4 font-mono">
                    معيّر{slot.units[refIdx] ? `/${slot.units[refIdx]}` : ""}:{" "}
                    {normPrice.toLocaleString("en-US")}
                  </Badge>
                ) : null}
                {formatStr ? (
                  <Badge variant="outline" className="text-[9px] px-1 py-0 h-4 font-mono">
                    fmt: {formatStr}
                  </Badge>
                ) : null}
                {commentStr ? (
                  <Badge variant="outline" className="text-[9px] px-1 py-0 h-4 max-w-[140px] truncate">
                    تعليق: {commentStr}
                  </Badge>
                ) : null}
              </div>

              <div className="flex items-center justify-between text-[10px] pt-0.5">
                {delta !== null ? (
                  <span
                    className={cn(
                      "font-mono font-semibold",
                      delta > 0 ? "text-rose-700 dark:text-rose-300" : delta < 0 ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground",
                    )}
                    dir="ltr"
                  >
                    Δ {delta > 0 ? `+${delta.toFixed(2)}` : delta.toFixed(2)}
                    {pctDelta !== null ? ` (${pctDelta > 0 ? "+" : ""}${pctDelta.toFixed(1)}%)` : ""}
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
                {isLowest ? (
                  <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-300 font-bold">
                    <TrendingDown className="h-3 w-3" />
                    أقل سعر
                  </span>
                ) : isHighest ? (
                  <span className="inline-flex items-center gap-0.5 text-rose-700 dark:text-rose-300 font-bold">
                    <TrendingUp className="h-3 w-3" />
                    أعلى سعر
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});
