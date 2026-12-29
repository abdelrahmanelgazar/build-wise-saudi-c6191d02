import { useGridScroll } from "./use-grid-scroll";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Columns3,
  Copy,
  FileSpreadsheet,
  Pin,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { colIndexToLetter } from "@/modules/boq-compare/engine/alignmentIndex";
import type {
  MultiWorkbookAlignment,
  MultiWorkbookPaneConfig,
  MultiWorkbookSlot,
} from "@/modules/boq-compare/engine/multiWorkbookAlignment";
import type { CanonicalRow, CanonicalSheet } from "@/modules/boq-compare/types/canonical";
import type { WorkbookColumnMapping } from "@/modules/boq-compare/types/config";

export interface GridRowEntry {
  displayPos: number;
  slotIndex: number;
  row: CanonicalRow | null;
  slot: MultiWorkbookSlot | null;
}

export interface RangeCoords {
  rowPos: number;
  colPos: number;
}

export interface MultiWorkbookGridPaneProps {
  pane: MultiWorkbookPaneConfig;
  paneIdx: number;
  totalPanes: number;
  isReference: boolean;
  isActivePane: boolean;
  sheet: CanonicalSheet | undefined;
  resolvedMapping: WorkbookColumnMapping | undefined;
  alignment: MultiWorkbookAlignment;
  displayedSlots: MultiWorkbookSlot[];
  originalRowOrder: boolean;
  syncSelection: boolean;
  selectedSlot: number;
  selectedCol: number;
  selectedFieldId: string;
  rangeAnchor: RangeCoords | null;
  rangeEnd: RangeCoords | null;
  freezeRows: number;
  freezeCols: number;
  rowHeight: number;
  viewportHeight: number;
  colWidths: Record<number, number>;
  registerScrollRef: (paneId: string, el: HTMLDivElement | null) => void;
  onScrollPane: (paneId: string, paneIdx: number, scrollTop: number, scrollLeft: number) => void;
  onFocusPane: (paneIdx: number) => void;
  onSetReferencePane: (paneIdx: number) => void;
  onMovePane: (paneIdx: number, direction: "left" | "right") => void;
  onRemovePane: (paneId: string) => void;
  onOpenMappingModal: (paneId: string) => void;
  onChangeSheet: (paneId: string, sheetName: string) => void;
  onToggleKeyCol: (paneId: string, paneIdx: number, colIdx: number) => void;
  onChangeValueCol: (paneId: string, paneIdx: number, colIdx: number) => void;
  onResizeColumn: (paneId: string, colIdx: number, width: number) => void;
  onSelectCell: (
    paneIdx: number,
    params: {
      slotIndex: number;
      rowPos: number;
      colIdx: number;
      fieldId: string;
      shiftKey: boolean;
    },
  ) => void;
  onStartDragRange: (
    paneIdx: number,
    coords: RangeCoords,
    slotIndex: number,
    colIdx: number,
    fieldId: string,
  ) => void;
  onHoverDragRange: (
    coords: RangeCoords,
    slotIndex: number,
    colIdx: number,
    fieldId: string,
  ) => void;
  onEndDragRange: () => void;
  onKeyDownPane: (
    e: React.KeyboardEvent,
    paneIdx: number,
    entries: GridRowEntry[],
    visibleColIndices: number[],
    colToField: Map<number, string>,
  ) => void;
}

const DEFAULT_COL_WIDTH = 112;
const ROW_NUM_COL_WIDTH = 42;
const ROW_NUM_TD_STYLE: React.CSSProperties = { width: ROW_NUM_COL_WIDTH };
const HEADER_HEIGHT = 28;
const BUCKET_ROWS = 16;
const OVERSCAN = 8;

const TINT_GRADIENT_FORMULA = "linear-gradient(rgb(59 130 246 / 0.2), rgb(59 130 246 / 0.2))";
const TINT_GRADIENT_LOWEST = "linear-gradient(rgb(16 185 129 / 0.2), rgb(16 185 129 / 0.2))";
const TINT_GRADIENT_HIGHEST = "linear-gradient(rgb(244 63 94 / 0.2), rgb(244 63 94 / 0.2))";
const TINT_GRADIENT_FIELD_DIFF = "linear-gradient(rgb(245 158 11 / 0.15), rgb(245 158 11 / 0.15))";
const TINT_GRADIENT_RANGE =
  "linear-gradient(color-mix(in oklab, var(--primary) 20%, transparent), color-mix(in oklab, var(--primary) 20%, transparent))";
const TINT_GRADIENT_ROW_SELECTED =
  "linear-gradient(color-mix(in oklab, var(--primary) 10%, transparent), color-mix(in oklab, var(--primary) 10%, transparent))";
const TINT_GRADIENT_ROW_MISSING =
  "linear-gradient(color-mix(in oklab, var(--muted) 30%, transparent), color-mix(in oklab, var(--muted) 30%, transparent))";
const TINT_GRADIENT_ROW_REVIEW = "linear-gradient(rgb(168 85 247 / 0.05), rgb(168 85 247 / 0.05))";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

const BASE_TD_CLASS =
  "border-b border-r border-border/50 px-1.5 block truncate select-none shrink-0";
const ROW_NUM_TD_CLASS =
  "border-b border-r border-border/50 px-1 text-center text-[10px] text-muted-foreground bg-muted font-mono shrink-0";
const ROW_NUM_STICKY_CLASS =
  "border-b border-r border-border/50 px-1 text-center text-[10px] text-muted-foreground sticky left-0 bg-muted font-mono z-10 shrink-0";

interface MemoizedGridRowProps {
  entry: GridRowEntry;
  paneIdx: number;
  valueCol: number;
  rowHeight: number;
  rowStyle: React.CSSProperties;
  isFrozenRow: boolean;
  frozenOrderIdx: number;
  isSelectedRow: boolean;
  isLowest: boolean;
  isHighest: boolean;
  highlightedCol: number;
  inRowRange: boolean;
  minC: number;
  maxC: number;
  freezeCols: number;
  visibleColIndices: number[];
  tdStyles: React.CSSProperties[];
  frozenRowTdStyles: React.CSSProperties[];
  colFieldIds: string[];
}

const MemoizedGridRow = React.memo(function MemoizedGridRow({
  entry,
  paneIdx,
  valueCol,
  rowHeight,
  rowStyle,
  isFrozenRow,
  frozenOrderIdx,
  isSelectedRow,
  isLowest,
  isHighest,
  highlightedCol,
  inRowRange,
  minC,
  maxC,
  freezeCols,
  visibleColIndices,
  tdStyles,
  frozenRowTdStyles,
  colFieldIds,
}: MemoizedGridRowProps) {
  const { displayPos, slotIndex, row, slot } = entry;
  const lineHeight = `${Math.max(12, rowHeight - 1)}px`;
  const trStyle = isFrozenRow
    ? { height: rowHeight, lineHeight, position: "sticky" as const, top: HEADER_HEIGHT + frozenOrderIdx * rowHeight, zIndex: 12 }
    : rowStyle;
  const activeTdStyles = isFrozenRow ? frozenRowTdStyles : tdStyles;

  let trClass = "flex items-stretch cursor-pointer";
  if (isFrozenRow) trClass += " bg-card shadow-[0_1px_0_0_rgba(148,163,184,0.4)]";
  if (isSelectedRow) trClass += " bg-primary/10";
  if (!row) trClass += " bg-muted/30";
  if (slot?.needsManualReview) trClass += " bg-purple-500/5";

  const rowTints: string[] = [];
  if (isSelectedRow) rowTints.push(TINT_GRADIENT_ROW_SELECTED);
  if (!row) rowTints.push(TINT_GRADIENT_ROW_MISSING);
  if (slot?.needsManualReview) rowTints.push(TINT_GRADIENT_ROW_REVIEW);
  const rowTintImage = rowTints.length > 0 ? rowTints.join(", ") : undefined;
  const resolvedTrStyle = isFrozenRow
    ? {
        ...trStyle,
        backgroundColor: "var(--card)",
        ...(rowTintImage ? { backgroundImage: rowTintImage } : {}),
      }
    : trStyle;

  return (
    <div
      role="row"
      data-slot-index={slotIndex}
      data-display-pos={displayPos}
      style={resolvedTrStyle}
      className={trClass}
    >
      <div
        role="rowheader"
        className={ROW_NUM_STICKY_CLASS}
        style={ROW_NUM_TD_STYLE}
      >
        {row ? row.sourceRowIndex + 1 : "—"}
      </div>
      {visibleColIndices.map((ci, index) => {
        if (ci < 0) return <div key={`gap-${index}`} aria-hidden className="shrink-0" style={{ width: -ci }} />;
        const cell = row?.cells[ci];
        const fieldId = colFieldIds[ci] ?? `col:${ci}`;
        const isValCol = ci === valueCol;
        const isFormulaDiff = slot?.formulaChangedCols.has(ci) ?? false;
        const isFieldDiff = slot?.changedFields.has(fieldId) ?? slot?.changedCols.has(ci) ?? false;
        const inColRange = inRowRange && ci >= minC && ci <= maxC;
        const isCellFocused = isSelectedRow && ci === highlightedCol;
        const isFrozenCol = ci < freezeCols;
        const hasComment = Boolean(cell?.comment);
        const hasCustomFormat = Boolean(cell?.style || cell?.numFmt);
        const text = row ? cell?.displayText ?? "" : "";

        let bgClass = "";
        let cellTintImage: string | undefined;
        if (isFormulaDiff) {
          bgClass = " bg-blue-500/20 text-blue-900 dark:text-blue-200 font-semibold";
          cellTintImage = TINT_GRADIENT_FORMULA;
        } else if (isValCol && isLowest) {
          bgClass = " bg-emerald-500/20 text-emerald-900 dark:text-emerald-200 font-semibold";
          cellTintImage = TINT_GRADIENT_LOWEST;
        } else if (isValCol && isHighest) {
          bgClass = " bg-rose-500/20 text-rose-900 dark:text-rose-200 font-semibold";
          cellTintImage = TINT_GRADIENT_HIGHEST;
        } else if (isFieldDiff) {
          bgClass = " bg-amber-500/15";
          cellTintImage = TINT_GRADIENT_FIELD_DIFF;
        } else if (inColRange) {
          bgClass = " bg-primary/20";
          cellTintImage = TINT_GRADIENT_RANGE;
        } else if (isFrozenRow) {
          bgClass = " bg-card";
        } else if (isFrozenCol) {
          bgClass = " bg-background";
        }
        const focusClass = isCellFocused ? " ring-2 ring-inset ring-primary" : "";
        const isStickyCell = isFrozenRow || isFrozenCol;
        const effectiveTint = cellTintImage ?? (isStickyCell ? rowTintImage : undefined);
        const cellStyle = isStickyCell
          ? {
              ...activeTdStyles[ci],
              backgroundColor: isFrozenRow ? "var(--card)" : "var(--background)",
              ...(effectiveTint ? { backgroundImage: effectiveTint } : {}),
            }
          : activeTdStyles[ci];

        return (
          <div
            role="gridcell"
            key={ci}
            data-testid={`grid-cell-${paneIdx}-${displayPos}-${ci}`}
            data-col-index={ci}
            data-field-id={fieldId}
            style={cellStyle}
            className={`${BASE_TD_CLASS}${bgClass}${focusClass}`}
            title={
              cell?.formula
                ? `${cell.address}: ${cell.formula} (=${cell.displayText})`
                : cell?.comment
                  ? `${cell.displayText ?? ""} — تعليق: ${cell.comment}`
                  : undefined
            }
          >
            {hasComment || hasCustomFormat ? (
              <div className="flex items-center justify-between gap-1 h-full">
                <span className="truncate">{text}</span>
                <span className="inline-flex items-center gap-0.5 shrink-0">
                  {hasComment ? (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-sky-500"
                      title={`تعليق: ${cell?.comment}`}
                    />
                  ) : null}
                  {hasCustomFormat ? (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-indigo-400"
                      title={`تنسيق: ${cell?.numFmt ?? "مخصص"}`}
                    />
                  ) : null}
                </span>
              </div>
            ) : (
              text
            )}
          </div>
        );
      })}
    </div>
  );
});

export const MultiWorkbookGridPane = React.memo(function MultiWorkbookGridPane({
  pane,
  paneIdx,
  totalPanes,
  isReference,
  isActivePane,
  sheet,
  resolvedMapping,
  alignment,
  displayedSlots,
  originalRowOrder,
  syncSelection,
  selectedSlot,
  selectedCol,
  selectedFieldId,
  rangeAnchor,
  rangeEnd,
  freezeRows,
  freezeCols,
  rowHeight,
  viewportHeight,
  colWidths,
  registerScrollRef,
  onScrollPane,
  onFocusPane,
  onSetReferencePane,
  onMovePane,
  onRemovePane,
  onOpenMappingModal,
  onChangeSheet,
  onToggleKeyCol,
  onChangeValueCol,
  onResizeColumn,
  onSelectCell,
  onStartDragRange,
  onHoverDragRange,
  onEndDragRange,
  onKeyDownPane,
}: MultiWorkbookGridPaneProps) {
  const localScrollElRef = useRef<HTMLDivElement | null>(null);
  const poolBodyRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const poolRowsRef = useRef<HTMLDivElement[]>([]);
  const isActivelyScrollingRef = useRef(false);
  const dirtyDuringScrollRef = useRef(false);
  const scrollIdleTimerRef = useRef<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const canvasMetricsRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 0,
    height: 0,
    dpr: 1,
  });
  const [canvasCssSize, setCanvasCssSize] = useState({ width: 0, height: 0 });
  const renderedRangeRef = useRef<{ start: number; end: number; colsKey: string; stickyKey: string }>({
    start: -1,
    end: -1,
    colsKey: "",
    stickyKey: "",
  });
  const isDraggingRef = useRef(false);
  const lastDragKeyRef = useRef<string | null>(null);

  const handleSetScrollRef = useCallback(
    (el: HTMLDivElement | null) => {
      localScrollElRef.current = el;
      registerScrollRef(pane.id, el);
    },
    [pane.id, registerScrollRef],
  );

  const [horizontalWindow, setHorizontalWindow] = useState({ left: 0, width: 800 });
  const horizontalWindowRef = useRef(horizontalWindow);
  horizontalWindowRef.current = horizontalWindow;

  const syncPoolRef = useRef<(scrollTop: number, forceAll: boolean) => void>(() => {});
  const drawCanvasRef = useRef<(scrollTop: number, scrollLeft: number) => void>(() => {});
  const poolRafRef = useRef<number | null>(null);
  const pendingScrollTopRef = useRef(0);
  const pendingScrollLeftRef = useRef(0);
  const useCanvasScrollRef = useRef(false);

  useEffect(() => {
    const el = localScrollElRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const syncSize = () => {
      const nextWidth = el.clientWidth;
      const nextHeight = el.clientHeight;
      const bodyH = Math.max(0, nextHeight - HEADER_HEIGHT);
      const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
      const canvas = canvasRef.current;
      if (canvas) {
        const targetW = Math.max(1, Math.floor(nextWidth * dpr));
        const targetH = Math.max(1, Math.floor(bodyH * dpr));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        canvasMetricsRef.current = { width: nextWidth, height: bodyH, dpr };
      }
      setCanvasCssSize((current) =>
        current.width === nextWidth && current.height === bodyH
          ? current
          : { width: nextWidth, height: bodyH },
      );
      setHorizontalWindow((current) =>
        current.width === nextWidth ? current : { ...current, width: nextWidth },
      );
    };
    syncSize();
    const observer = new ResizeObserver(syncSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [pane.id]);

  const handleLocalScroll = useCallback(() => {
    const el = localScrollElRef.current;
    if (!el) return;
    // Batch all DOM reads before any DOM writes or state updates
    const scrollTop = el.scrollTop;
    const scrollLeft = el.scrollLeft;
    const clientWidth = scrollLeft > 0 ? el.clientWidth : horizontalWindowRef.current.width;

    pendingScrollTopRef.current = scrollTop;
    pendingScrollLeftRef.current = scrollLeft;

    const canvas = canvasRef.current;
    const canUseCanvas =
      useCanvasScrollRef.current &&
      canvas !== null &&
      canvasMetricsRef.current.width > 0 &&
      canvasMetricsRef.current.height > 0 &&
      canvas.getContext("2d", { alpha: false }) !== null;

    if (canUseCanvas && canvas) {
      if (!isActivelyScrollingRef.current) {
        isActivelyScrollingRef.current = true;
        if (poolBodyRef.current) poolBodyRef.current.style.display = "none";
        canvas.style.display = "block";
      }
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current);
      }
      scrollIdleTimerRef.current = window.setTimeout(() => {
        scrollIdleTimerRef.current = null;
        isActivelyScrollingRef.current = false;
        const forceAll = dirtyDuringScrollRef.current;
        dirtyDuringScrollRef.current = false;
        syncPoolRef.current(pendingScrollTopRef.current, forceAll);
        if (poolBodyRef.current) poolBodyRef.current.style.display = "";
        if (canvasRef.current) canvasRef.current.style.display = "none";
      }, 140);

      if (poolRafRef.current === null && typeof requestAnimationFrame === "function") {
        poolRafRef.current = requestAnimationFrame(() => {
          poolRafRef.current = null;
          drawCanvasRef.current(pendingScrollTopRef.current, pendingScrollLeftRef.current);
        });
      }
    } else {
      if (isActivelyScrollingRef.current) {
        isActivelyScrollingRef.current = false;
        if (scrollIdleTimerRef.current !== null) {
          window.clearTimeout(scrollIdleTimerRef.current);
          scrollIdleTimerRef.current = null;
        }
        if (poolBodyRef.current) poolBodyRef.current.style.display = "";
        if (canvas) canvas.style.display = "none";
      }
      if (poolRafRef.current === null && typeof requestAnimationFrame === "function") {
        poolRafRef.current = requestAnimationFrame(() => {
          poolRafRef.current = null;
          const forceAll = dirtyDuringScrollRef.current;
          dirtyDuringScrollRef.current = false;
          syncPoolRef.current(pendingScrollTopRef.current, forceAll);
        });
      }
    }

    const left = Math.floor(scrollLeft / 240) * 240;
    if (
      left !== horizontalWindowRef.current.left ||
      clientWidth !== horizontalWindowRef.current.width
    ) {
      setHorizontalWindow({ left, width: clientWidth });
    }
    onScrollPane(pane.id, paneIdx, scrollTop, scrollLeft);
  }, [pane.id, paneIdx, onScrollPane]);

  useGridScroll(localScrollElRef, handleLocalScroll);

  useEffect(() => {
    const handleMouseUp = () => {
      if (isDraggingRef.current) {
        isDraggingRef.current = false;
        lastDragKeyRef.current = null;
        onEndDragRange();
      }
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, [onEndDragRange]);

  const maxCols = Math.max(sheet?.colCount ?? 1, sheet?.headers.length ?? 1);
  const allColumns = useMemo(() => Array.from({ length: maxCols }, (_, i) => i), [maxCols]);

  // Map physical col -> logical fieldId
  const colToField = useMemo(() => {
    const map = new Map<number, string>();
    if (resolvedMapping) {
      for (const [fId, cIdx] of Object.entries(resolvedMapping.byField)) {
        if (typeof cIdx === "number" && cIdx >= 0 && !map.has(cIdx)) {
          map.set(cIdx, fId);
        }
      }
    }
    for (const lf of alignment.logicalFields) {
      const cIdx = lf.colIndices[paneIdx];
      if (typeof cIdx === "number" && cIdx >= 0 && !map.has(cIdx)) {
        map.set(cIdx, lf.fieldId);
      }
    }
    return map;
  }, [resolvedMapping, alignment.logicalFields, paneIdx]);

  const colFieldIds = useMemo(
    () => allColumns.map((ci) => colToField.get(ci) ?? `col:${ci}`),
    [allColumns, colToField],
  );
  const highlightedCol = useMemo(() => {
    if (isActivePane) return selectedCol;
    if (!syncSelection) return -1;
    const mapped = resolvedMapping?.byField[selectedFieldId];
    if (typeof mapped === "number" && mapped >= 0) return mapped;
    const lf = alignment.logicalFields.find((f) => f.fieldId === selectedFieldId);
    const lfCol = lf?.colIndices[paneIdx];
    if (typeof lfCol === "number" && lfCol >= 0) return lfCol;
    return selectedCol;
  }, [isActivePane, selectedCol, syncSelection, resolvedMapping, selectedFieldId, alignment.logicalFields, paneIdx]);

  // Build rows either in aligned slot order or original workbook row order
  const rowEntries: GridRowEntry[] = useMemo(() => {
    if (!originalRowOrder) {
      return displayedSlots.map((slot, displayPos) => ({
        displayPos,
        slotIndex: slot.slotIndex,
        row: slot.rowsByPane[paneIdx] ?? null,
        slot,
      }));
    }
    const rawRows = [...(sheet?.rows ?? [])].sort((a, b) => a.sourceRowIndex - b.sourceRowIndex);
    const rowToSlot = alignment.paneRowToSlot[paneIdx];
    return rawRows.map((row, displayPos) => {
      const sIdx = rowToSlot?.get(row.sourceRowIndex) ?? displayPos;
      return {
        displayPos,
        slotIndex: sIdx,
        row,
        slot: alignment.slots[sIdx] ?? null,
      };
    });
  }, [originalRowOrder, displayedSlots, paneIdx, sheet?.rows, alignment.paneRowToSlot, alignment.slots]);

  const effectiveFreezeRows = Math.max(0, Math.min(freezeRows, rowEntries.length));
  const frozenEntries = useMemo(
    () => rowEntries.slice(0, effectiveFreezeRows),
    [rowEntries, effectiveFreezeRows],
  );
  const scrollableEntries = useMemo(
    () => rowEntries.slice(effectiveFreezeRows),
    [rowEntries, effectiveFreezeRows],
  );

  const visibleRowCount = Math.ceil(viewportHeight / Math.max(1, rowHeight));
  const totalScrollHeight = scrollableEntries.length * rowHeight;

  // Compute sticky left offsets for frozen columns + precomputed tdStyles (zero per-row style alloc!)
  const frozenColLeftOffsets = useMemo(() => {
    const offsets: number[] = [];
    let acc = ROW_NUM_COL_WIDTH;
    for (let c = 0; c < maxCols; c += 1) {
      offsets.push(acc);
      acc += colWidths[c] ?? DEFAULT_COL_WIDTH;
    }
    return offsets;
  }, [maxCols, colWidths]);

  useEffect(() => {
    const el = localScrollElRef.current;
    const offset = frozenColLeftOffsets[highlightedCol];
    if (!el || offset === undefined || highlightedCol < freezeCols) return;
    const frozenWidth = frozenColLeftOffsets[freezeCols] ?? ROW_NUM_COL_WIDTH;
    const right = offset + (colWidths[highlightedCol] ?? DEFAULT_COL_WIDTH);
    if (offset < el.scrollLeft + frozenWidth) el.scrollLeft = Math.max(0, offset - frozenWidth);
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
  }, [highlightedCol, selectedSlot, freezeCols, frozenColLeftOffsets, colWidths]);

  const { visibleColIndices, tableWidth } = useMemo(() => {
    const { left, width } = horizontalWindow;
    const visible: number[] = [];
    let total = ROW_NUM_COL_WIDTH;
    let gap = 0;
    for (const col of allColumns) {
      const size = colWidths[col] ?? DEFAULT_COL_WIDTH;
      const show = col < freezeCols || (total + size >= left - 240 && total <= left + width + 480);
      if (show) {
        if (gap) visible.push(-gap);
        gap = 0;
        visible.push(col);
      } else {
        gap += size;
      }
      total += size;
    }
    if (gap) visible.push(-gap);
    return { visibleColIndices: visible, tableWidth: total };
  }, [allColumns, colWidths, freezeCols, horizontalWindow]);

  const rowStyle = useMemo<React.CSSProperties>(() => ({ height: rowHeight, contain: "paint" }), [rowHeight]);

  const { tdStyles, frozenRowTdStyles } = useMemo(() => {
    const normal: React.CSSProperties[] = [];
    const frozen: React.CSSProperties[] = [];
    for (let c = 0; c < maxCols; c += 1) {
      const width = colWidths[c] ?? DEFAULT_COL_WIDTH;
      if (c < freezeCols) {
        normal.push({
          width,
          position: "sticky",
          left: frozenColLeftOffsets[c],
          zIndex: 9,
        });
        frozen.push({
          width,
          position: "sticky",
          left: frozenColLeftOffsets[c],
          zIndex: 14,
        });
      } else {
        const s: React.CSSProperties = { width };
        normal.push(s);
        frozen.push(s);
      }
    }
    return { tdStyles: normal, frozenRowTdStyles: frozen };
  }, [maxCols, colWidths, freezeCols, frozenColLeftOffsets]);

  const activeSlot = alignment.slots[selectedSlot];
  const activeRow = activeSlot?.rowsByPane[paneIdx] ?? null;
  const activeFormulaCol = highlightedCol >= 0 ? highlightedCol : selectedCol;
  const activeCell = activeRow?.cells[activeFormulaCol] ?? null;
  const hasDuplicateWarning = resolvedMapping?.confirmedDuplicateHeaders === false;

  const startResize = (colIdx: number, startX: number) => {
    resizeCleanupRef.current?.();
    const initialW = colWidths[colIdx] ?? DEFAULT_COL_WIDTH;
    const onMove = (ev: MouseEvent) => {
      const nextW = Math.max(60, Math.min(440, initialW + (ev.clientX - startX)));
      onResizeColumn(pane.id, colIdx, nextW);
    };
    const cleanupResize = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanupResize);
      if (resizeCleanupRef.current === cleanupResize) {
        resizeCleanupRef.current = null;
      }
    };
    resizeCleanupRef.current = cleanupResize;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanupResize);
  };

  const handleContainerMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    const el = localScrollElRef.current;
    if (!el || typeof el.getBoundingClientRect !== "function") return;
    const rect = el.getBoundingClientRect();
    const edge = 28;
    if (e.clientY > rect.bottom - edge) el.scrollTop += 18;
    else if (e.clientY < rect.top + edge) el.scrollTop -= 18;
    if (e.clientX > rect.right - edge) el.scrollLeft += 24;
    else if (e.clientX < rect.left + edge) el.scrollLeft -= 24;
  };

  const anchor = isActivePane ? rangeAnchor : null;
  const endPos = isActivePane ? rangeEnd : null;
  const minR = anchor && endPos ? Math.min(anchor.rowPos, endPos.rowPos) : -1;
  const maxR = anchor && endPos ? Math.max(anchor.rowPos, endPos.rowPos) : -1;
  const minC = anchor && endPos ? Math.min(anchor.colPos, endPos.colPos) : -1;
  const maxC = anchor && endPos ? Math.max(anchor.colPos, endPos.colPos) : -1;

  const extractCellTarget = (target: EventTarget | null, clientX?: number, clientY?: number) => {
    const el = target instanceof HTMLElement ? target : null;
    const tr = el?.closest("[data-slot-index]") as HTMLElement | null;
    if (tr) {
      const slotIndex = Number(tr.getAttribute("data-slot-index"));
      const displayPos = Number(tr.getAttribute("data-display-pos"));
      const td = el?.closest("[data-col-index]") as HTMLElement | null;
      if (!td) return { slotIndex, displayPos, colIdx: null, fieldId: null };
      const colIdx = Number(td.getAttribute("data-col-index"));
      const fieldId =
        td.getAttribute("data-field-id") ?? colFieldIds[colIdx] ?? `col:${colIdx}`;
      return { slotIndex, displayPos, colIdx, fieldId };
    }
    // Fallback coordinate hit-testing when canvas overlay is active during fast scroll
    const scrollEl = localScrollElRef.current;
    if (
      scrollEl &&
      typeof clientX === "number" &&
      typeof clientY === "number" &&
      typeof scrollEl.getBoundingClientRect === "function"
    ) {
      const rect = scrollEl.getBoundingClientRect();
      const relX = clientX - rect.left;
      const relY = clientY - rect.top;
      const bodyStart = HEADER_HEIGHT + effectiveFreezeRows * rowHeight;
      if (relY < bodyStart) return null;
      const rowPos = Math.floor((relY - bodyStart + scrollEl.scrollTop) / Math.max(1, rowHeight));
      const entry = scrollableEntries[rowPos];
      if (!entry) return null;
      const frozenW = frozenColLeftOffsets[freezeCols] ?? ROW_NUM_COL_WIDTH;
      let colIdx: number | null = null;
      if (relX >= ROW_NUM_COL_WIDTH) {
        if (relX < frozenW) {
          for (let c = 0; c < freezeCols; c += 1) {
            const left = frozenColLeftOffsets[c] ?? ROW_NUM_COL_WIDTH;
            const w = colWidths[c] ?? DEFAULT_COL_WIDTH;
            if (relX >= left && relX < left + w) {
              colIdx = c;
              break;
            }
          }
        } else {
          const absX = relX + scrollEl.scrollLeft;
          let acc = ROW_NUM_COL_WIDTH;
          for (let c = 0; c < maxCols; c += 1) {
            const w = colWidths[c] ?? DEFAULT_COL_WIDTH;
            if (absX >= acc && absX < acc + w) {
              colIdx = c;
              break;
            }
            acc += w;
          }
        }
      }
      const fieldId = colIdx !== null ? colFieldIds[colIdx] ?? `col:${colIdx}` : null;
      return {
        slotIndex: entry.slotIndex,
        displayPos: entry.displayPos,
        colIdx,
        fieldId,
      };
    }
    return null;
  };

  const handleGridClick = (ev: React.MouseEvent<HTMLDivElement>) => {
    const info = extractCellTarget(ev.target, ev.clientX, ev.clientY);
    if (!info) return;
    if (info.colIdx !== null && info.fieldId !== null) {
      onSelectCell(paneIdx, {
        slotIndex: info.slotIndex,
        rowPos: info.displayPos,
        colIdx: info.colIdx,
        fieldId: info.fieldId,
        shiftKey: ev.shiftKey,
      });
    } else {
      const cIdx = Math.max(0, highlightedCol);
      onSelectCell(paneIdx, {
        slotIndex: info.slotIndex,
        rowPos: info.displayPos,
        colIdx: cIdx,
        fieldId: colFieldIds[cIdx] ?? `col:${cIdx}`,
        shiftKey: false,
      });
    }
  };

  const handleGridMouseDown = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (ev.button !== 0 || ev.shiftKey) return;
    const info = extractCellTarget(ev.target, ev.clientX, ev.clientY);
    if (!info || info.colIdx === null || info.fieldId === null) return;
    isDraggingRef.current = true;
    lastDragKeyRef.current = `${info.displayPos}:${info.colIdx}`;
    onStartDragRange(
      paneIdx,
      { rowPos: info.displayPos, colPos: info.colIdx },
      info.slotIndex,
      info.colIdx,
      info.fieldId,
    );
  };

  const handleGridMouseOver = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    const info = extractCellTarget(ev.target, ev.clientX, ev.clientY);
    if (!info || info.colIdx === null || info.fieldId === null) return;
    const key = `${info.displayPos}:${info.colIdx}`;
    if (lastDragKeyRef.current === key) return;
    lastDragKeyRef.current = key;
    onHoverDragRange(
      { rowPos: info.displayPos, colPos: info.colIdx },
      info.slotIndex,
      info.colIdx,
      info.fieldId,
    );
  };

  const visibleColsKey = useMemo(() => visibleColIndices.join(","), [visibleColIndices]);
  const useStickyCols = freezeCols > 0 || horizontalWindow.left > 0;

  const poolConfigRef = useRef({
    scrollableEntries,
    visibleColIndices,
    visibleColsKey,
    colWidths,
    freezeCols,
    frozenColLeftOffsets,
    colFieldIds,
    paneIdx,
    valueCol: pane.valueCol,
    rowHeight,
    tableWidth,
    visibleRowCount,
    useStickyCols,
    syncSelection,
    selectedSlot,
    isActivePane,
    highlightedCol,
    hasRange: anchor !== null && endPos !== null,
    minR,
    maxR,
    minC,
    maxC,
  });
  poolConfigRef.current = {
    scrollableEntries,
    visibleColIndices,
    visibleColsKey,
    colWidths,
    freezeCols,
    frozenColLeftOffsets,
    colFieldIds,
    paneIdx,
    valueCol: pane.valueCol,
    rowHeight,
    tableWidth,
    visibleRowCount,
    useStickyCols,
    syncSelection,
    selectedSlot,
    isActivePane,
    highlightedCol,
    hasRange: anchor !== null && endPos !== null,
    minR,
    maxR,
    minC,
    maxC,
  };

  const buildRowElement = useCallback((cols: number[]): HTMLDivElement => {
    const rowEl = document.createElement("div");
    rowEl.setAttribute("role", "row");
    rowEl.style.position = "absolute";
    rowEl.style.top = "0px";
    rowEl.style.left = "0px";
    const numCell = document.createElement("div");
    numCell.setAttribute("role", "rowheader");
    numCell.className = ROW_NUM_TD_CLASS;
    numCell.style.width = `${ROW_NUM_COL_WIDTH}px`;
    rowEl.appendChild(numCell);
    for (let i = 0; i < cols.length; i += 1) {
      const ci = cols[i]!;
      const cellEl = document.createElement("div");
      if (ci < 0) {
        cellEl.setAttribute("aria-hidden", "true");
        cellEl.className = "shrink-0";
        cellEl.style.width = `${-ci}px`;
      } else {
        cellEl.setAttribute("role", "gridcell");
      }
      rowEl.appendChild(cellEl);
    }
    return rowEl;
  }, []);

  const populateRowElement = useCallback(
    (rowEl: HTMLDivElement, entry: GridRowEntry, rowIdx: number) => {
      const cfg = poolConfigRef.current;
      const { displayPos, slotIndex, row, slot } = entry;
      const isSelectedRow = cfg.syncSelection
        ? slotIndex === cfg.selectedSlot
        : slotIndex === cfg.selectedSlot && cfg.isActivePane;
      const isLowest = slot?.lowestPaneIdx === cfg.paneIdx;
      const isHighest = slot?.highestPaneIdx === cfg.paneIdx;
      const inRowRange = cfg.hasRange && displayPos >= cfg.minR && displayPos <= cfg.maxR;
      const rowHighlightedCol = isSelectedRow ? cfg.highlightedCol : -1;

      rowEl.setAttribute("data-slot-index", String(slotIndex));
      rowEl.setAttribute("data-display-pos", String(displayPos));
      const hPx = `${cfg.rowHeight}px`;
      if (rowEl.style.height !== hPx) rowEl.style.height = hPx;
      const wPxRow = `${cfg.tableWidth}px`;
      if (rowEl.style.width !== wPxRow) rowEl.style.width = wPxRow;
      const lhPx = `${Math.max(12, cfg.rowHeight - 1)}px`;
      if (rowEl.style.lineHeight !== lhPx) rowEl.style.lineHeight = lhPx;

      const rowTop = rowIdx * cfg.rowHeight;
      if (cfg.useStickyCols) {
        if (rowEl.style.contain !== "layout style") rowEl.style.contain = "layout style";
      } else {
        if (rowEl.style.contain !== "strict") rowEl.style.contain = "strict";
      }
      const topPx = `${rowTop}px`;
      if (rowEl.style.top !== topPx) rowEl.style.top = topPx;

      let trClass = "flex items-stretch cursor-pointer";
      if (isSelectedRow) trClass += " bg-primary/10";
      if (!row) trClass += " bg-muted/30";
      if (slot?.needsManualReview) trClass += " bg-purple-500/5";
      if (rowEl.className !== trClass) rowEl.className = trClass;

      const numCell = rowEl.children[0] as HTMLDivElement;
      const numCls = cfg.useStickyCols ? ROW_NUM_STICKY_CLASS : ROW_NUM_TD_CLASS;
      if (numCell.className !== numCls) numCell.className = numCls;
      const rowNumText = row ? String(row.sourceRowIndex + 1) : "—";
      if (numCell.textContent !== rowNumText) numCell.textContent = rowNumText;

      const cols = cfg.visibleColIndices;
      for (let i = 0; i < cols.length; i += 1) {
        const ci = cols[i]!;
        const td = rowEl.children[i + 1] as HTMLDivElement;
        if (ci < 0) {
          const gw = `${-ci}px`;
          if (td.style.width !== gw) td.style.width = gw;
          continue;
        }

        const cell = row?.cells[ci];
        const fieldId = cfg.colFieldIds[ci] ?? `col:${ci}`;
        const isValCol = ci === cfg.valueCol;
        const isFormulaDiff = slot?.formulaChangedCols.has(ci) ?? false;
        const isFieldDiff = slot?.changedFields.has(fieldId) ?? slot?.changedCols.has(ci) ?? false;
        const inColRange = inRowRange && ci >= cfg.minC && ci <= cfg.maxC;
        const isCellFocused = isSelectedRow && ci === rowHighlightedCol;
        const isFrozenCol = ci < cfg.freezeCols;
        const hasComment = Boolean(cell?.comment);
        const hasCustomFormat = Boolean(cell?.style || cell?.numFmt);
        const text = row ? cell?.displayText ?? "" : "";

        const testId = `grid-cell-${cfg.paneIdx}-${displayPos}-${ci}`;
        if (td.getAttribute("data-testid") !== testId) td.setAttribute("data-testid", testId);
        const ciStr = String(ci);
        if (td.getAttribute("data-col-index") !== ciStr) td.setAttribute("data-col-index", ciStr);
        if (td.getAttribute("data-field-id") !== fieldId) td.setAttribute("data-field-id", fieldId);

        const wPx = `${cfg.colWidths[ci] ?? DEFAULT_COL_WIDTH}px`;
        if (td.style.width !== wPx) td.style.width = wPx;
        if (isFrozenCol) {
          if (td.style.position !== "sticky") td.style.position = "sticky";
          const leftPx = `${cfg.frozenColLeftOffsets[ci] ?? 0}px`;
          if (td.style.left !== leftPx) td.style.left = leftPx;
          if (td.style.zIndex !== "9") td.style.zIndex = "9";
        } else if (td.style.position !== "") {
          td.style.position = "";
          td.style.left = "";
          td.style.zIndex = "";
        }

        let bgClass = "";
        let cellTintImage = "";
        if (isFormulaDiff) {
          bgClass = " bg-blue-500/20 text-blue-900 dark:text-blue-200 font-semibold";
          cellTintImage = TINT_GRADIENT_FORMULA;
        } else if (isValCol && isLowest) {
          bgClass = " bg-emerald-500/20 text-emerald-900 dark:text-emerald-200 font-semibold";
          cellTintImage = TINT_GRADIENT_LOWEST;
        } else if (isValCol && isHighest) {
          bgClass = " bg-rose-500/20 text-rose-900 dark:text-rose-200 font-semibold";
          cellTintImage = TINT_GRADIENT_HIGHEST;
        } else if (isFieldDiff) {
          bgClass = " bg-amber-500/15";
          cellTintImage = TINT_GRADIENT_FIELD_DIFF;
        } else if (inColRange) {
          bgClass = " bg-primary/20";
          cellTintImage = TINT_GRADIENT_RANGE;
        } else if (isFrozenCol) {
          bgClass = " bg-background";
        }
        if (isFrozenCol) {
          if (td.style.backgroundColor !== "var(--background)") {
            td.style.backgroundColor = "var(--background)";
          }
          let effectiveTint = cellTintImage;
          if (!effectiveTint) {
            const rowTints: string[] = [];
            if (isSelectedRow) rowTints.push(TINT_GRADIENT_ROW_SELECTED);
            if (!row) rowTints.push(TINT_GRADIENT_ROW_MISSING);
            if (slot?.needsManualReview) rowTints.push(TINT_GRADIENT_ROW_REVIEW);
            effectiveTint = rowTints.join(", ");
          }
          if (td.style.backgroundImage !== effectiveTint) {
            td.style.backgroundImage = effectiveTint;
          }
        } else {
          if (td.style.backgroundColor !== "") td.style.backgroundColor = "";
          if (td.style.backgroundImage !== "") td.style.backgroundImage = "";
        }
        const focusClass = isCellFocused ? " ring-2 ring-inset ring-primary" : "";
        const fullClass = `${BASE_TD_CLASS}${bgClass}${focusClass}`;
        if (td.className !== fullClass) td.className = fullClass;

        const titleText = cell?.formula
          ? `${cell.address}: ${cell.formula} (=${cell.displayText})`
          : cell?.comment
            ? `${cell.displayText ?? ""} — تعليق: ${cell.comment}`
            : "";
        if (titleText) {
          if (td.title !== titleText) td.title = titleText;
        } else if (td.hasAttribute("title")) {
          td.removeAttribute("title");
        }

        if (hasComment || hasCustomFormat) {
          td.textContent = "";
          const wrap = document.createElement("div");
          wrap.className = "flex items-center justify-between gap-1 h-full";
          const spanText = document.createElement("span");
          spanText.className = "truncate";
          spanText.textContent = text;
          wrap.appendChild(spanText);
          const dots = document.createElement("span");
          dots.className = "inline-flex items-center gap-0.5 shrink-0";
          if (hasComment) {
            const dot = document.createElement("span");
            dot.className = "h-1.5 w-1.5 rounded-full bg-sky-500";
            dot.title = `تعليق: ${cell?.comment}`;
            dots.appendChild(dot);
          }
          if (hasCustomFormat) {
            const dot = document.createElement("span");
            dot.className = "h-1.5 w-1.5 rounded-full bg-indigo-400";
            dot.title = `تنسيق: ${cell?.numFmt ?? "مخصص"}`;
            dots.appendChild(dot);
          }
          wrap.appendChild(dots);
          td.appendChild(wrap);
        } else {
          if (td.firstElementChild !== null) td.textContent = "";
          if (td.textContent !== text) td.textContent = text;
        }
      }
    },
    [],
  );

  useCanvasScrollRef.current = scrollableEntries.length > 200;

  const drawCanvas = useCallback((scrollTop: number, scrollLeft: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const cfg = poolConfigRef.current;
    const { width: viewW, height: viewH, dpr } = canvasMetricsRef.current;
    if (viewW <= 0 || viewH <= 0) return;

    const isDark =
      typeof document !== "undefined" && document.documentElement.classList.contains("dark");
    const bgColor = isDark ? "#09090b" : "#ffffff";
    const mutedBg = isDark ? "#27272a" : "#f4f4f5";
    const missingBg = isDark ? "#18181b" : "#fafafa";
    const borderColor = isDark ? "rgba(63,63,70,0.6)" : "rgba(228,228,231,0.9)";
    const textColor = isDark ? "#fafafa" : "#09090b";
    const mutedText = isDark ? "#a1a1aa" : "#71717a";

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, viewW, viewH);

    const rh = cfg.rowHeight;
    const frozenH = effectiveFreezeRows * rh;
    const bodyTop = frozenH;
    const entries = cfg.scrollableEntries;
    const len = entries.length;
    if (len === 0) return;

    const startRow = Math.max(0, Math.floor(scrollTop / rh));
    const endRow = Math.min(len - 1, Math.ceil((scrollTop + Math.max(0, viewH - bodyTop)) / rh));
    const freezeColsCount = cfg.freezeCols;
    const frozenColsW = cfg.frozenColLeftOffsets[freezeColsCount] ?? ROW_NUM_COL_WIDTH;

    ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    ctx.textBaseline = "middle";
    ctx.direction = "ltr";
    ctx.textAlign = "left";

    const drawColCell = (
      entry: GridRowEntry,
      ci: number,
      x: number,
      y: number,
      w: number,
    ) => {
      const { displayPos, slotIndex, row, slot } = entry;
      const cell = row?.cells[ci];
      const fieldId = cfg.colFieldIds[ci] ?? `col:${ci}`;
      const isSelectedRow = cfg.syncSelection
        ? slotIndex === cfg.selectedSlot
        : slotIndex === cfg.selectedSlot && cfg.isActivePane;
      const isLowest = slot?.lowestPaneIdx === cfg.paneIdx;
      const isHighest = slot?.highestPaneIdx === cfg.paneIdx;
      const inRowRange = cfg.hasRange && displayPos >= cfg.minR && displayPos <= cfg.maxR;
      const inColRange = inRowRange && ci >= cfg.minC && ci <= cfg.maxC;
      const isValCol = ci === cfg.valueCol;
      const isFormulaDiff = slot?.formulaChangedCols.has(ci) ?? false;
      const isFieldDiff = slot?.changedFields.has(fieldId) ?? slot?.changedCols.has(ci) ?? false;
      const rowHighlightedCol = isSelectedRow ? cfg.highlightedCol : -1;
      const isCellFocused = isSelectedRow && ci === rowHighlightedCol;

      let cellBg: string | null = !row ? missingBg : null;
      let cellFg = textColor;
      if (isFormulaDiff) {
        cellBg = isDark ? "rgba(59,130,246,0.25)" : "rgba(59,130,246,0.18)";
        cellFg = isDark ? "#bfdbfe" : "#1e3a8a";
      } else if (isValCol && isLowest) {
        cellBg = isDark ? "rgba(16,185,129,0.25)" : "rgba(16,185,129,0.18)";
        cellFg = isDark ? "#a7f3d0" : "#064e3b";
      } else if (isValCol && isHighest) {
        cellBg = isDark ? "rgba(244,63,94,0.25)" : "rgba(244,63,94,0.18)";
        cellFg = isDark ? "#fecdd3" : "#881337";
      } else if (isFieldDiff) {
        cellBg = "rgba(245,158,11,0.15)";
      } else if (inColRange) {
        cellBg = isDark ? "rgba(255,255,255,0.14)" : "rgba(15,23,42,0.12)";
      } else if (isSelectedRow) {
        cellBg = isDark ? "rgba(255,255,255,0.06)" : "rgba(15,23,42,0.06)";
      } else if (ci < freezeColsCount) {
        cellBg = bgColor;
      }

      if (cellBg) {
        ctx.fillStyle = cellBg;
        ctx.fillRect(x, y, w, rh);
      }

      if (isCellFocused) {
        ctx.strokeStyle = isDark ? "#f8fafc" : "#0f172a";
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, w - 2, rh - 2);
        ctx.lineWidth = 1;
      }

      const text = row ? cell?.displayText ?? "" : "";
      if (text) {
        ctx.fillStyle = cellFg;
        const maxChars = Math.max(1, Math.floor((w - 12) / 6.6));
        const clipped = text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
        ctx.fillText(clipped, x + 6, y + rh * 0.5);
      }
    };

    // Draw scrollable area (non-frozen cols first)
    ctx.save();
    ctx.beginPath();
    ctx.rect(frozenColsW, bodyTop, Math.max(0, viewW - frozenColsW), Math.max(0, viewH - bodyTop));
    ctx.clip();

    for (let r = startRow; r <= endRow; r += 1) {
      const entry = entries[r]!;
      const y = bodyTop + r * rh - scrollTop;
      let accX = ROW_NUM_COL_WIDTH - scrollLeft;
      for (let ci = 0; ci < maxCols; ci += 1) {
        const w = cfg.colWidths[ci] ?? DEFAULT_COL_WIDTH;
        if (ci >= freezeColsCount && accX + w >= frozenColsW && accX <= viewW) {
          drawColCell(entry, ci, accX, y, w);
        }
        accX += w;
        if (accX > viewW) break;
      }
    }
    // Batch all gridlines for scrollable area in a single stroke()
    ctx.strokeStyle = borderColor;
    ctx.beginPath();
    const maxLineY = Math.min(viewH, bodyTop + (endRow + 1) * rh - scrollTop);
    for (let r = startRow; r <= endRow; r += 1) {
      const ly = bodyTop + (r + 1) * rh - scrollTop - 0.5;
      ctx.moveTo(frozenColsW, ly);
      ctx.lineTo(viewW, ly);
    }
    let accLineX = ROW_NUM_COL_WIDTH - scrollLeft;
    for (let ci = 0; ci < maxCols; ci += 1) {
      const w = cfg.colWidths[ci] ?? DEFAULT_COL_WIDTH;
      accLineX += w;
      if (ci >= freezeColsCount && accLineX >= frozenColsW && accLineX <= viewW) {
        ctx.moveTo(accLineX - 0.5, bodyTop);
        ctx.lineTo(accLineX - 0.5, maxLineY);
      }
      if (accLineX > viewW) break;
    }
    ctx.stroke();
    ctx.restore();

    // Draw frozen columns + row-number column over scrollable rows
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, bodyTop, frozenColsW, Math.max(0, viewH - bodyTop));
    ctx.clip();
    ctx.fillStyle = mutedBg;
    ctx.fillRect(0, bodyTop, ROW_NUM_COL_WIDTH, Math.max(0, viewH - bodyTop));
    for (let r = startRow; r <= endRow; r += 1) {
      const entry = entries[r]!;
      const y = bodyTop + r * rh - scrollTop;

      ctx.fillStyle = mutedText;
      const rn = entry.row ? String(entry.row.sourceRowIndex + 1) : "—";
      ctx.fillText(rn, 8, y + rh * 0.5);

      for (let ci = 0; ci < freezeColsCount; ci += 1) {
        const w = cfg.colWidths[ci] ?? DEFAULT_COL_WIDTH;
        const x = cfg.frozenColLeftOffsets[ci] ?? ROW_NUM_COL_WIDTH;
        drawColCell(entry, ci, x, y, w);
      }
    }
    ctx.strokeStyle = borderColor;
    ctx.beginPath();
    ctx.moveTo(ROW_NUM_COL_WIDTH - 0.5, bodyTop);
    ctx.lineTo(ROW_NUM_COL_WIDTH - 0.5, maxLineY);
    for (let ci = 0; ci < freezeColsCount; ci += 1) {
      const x = (cfg.frozenColLeftOffsets[ci] ?? ROW_NUM_COL_WIDTH) + (cfg.colWidths[ci] ?? DEFAULT_COL_WIDTH) - 0.5;
      ctx.moveTo(x, bodyTop);
      ctx.lineTo(x, maxLineY);
    }
    for (let r = startRow; r <= endRow; r += 1) {
      const ly = bodyTop + (r + 1) * rh - scrollTop - 0.5;
      ctx.moveTo(0, ly);
      ctx.lineTo(frozenColsW, ly);
    }
    ctx.stroke();
    ctx.restore();
  }, [effectiveFreezeRows, maxCols]);

  drawCanvasRef.current = drawCanvas;

  const syncScrollWindow = useCallback(
    (scrollTop: number, forceAll: boolean) => {
      const body = poolBodyRef.current;
      if (!body) return;
      const cfg = poolConfigRef.current;
      const len = cfg.scrollableEntries.length;
      const bucket = Math.floor(scrollTop / Math.max(1, cfg.rowHeight * BUCKET_ROWS));
      const startIdx = len === 0 ? 0 : Math.max(0, bucket * BUCKET_ROWS - OVERSCAN);
      const endIdx =
        len === 0
          ? 0
          : Math.min(len, (bucket + 1) * BUCKET_ROWS + cfg.visibleRowCount + OVERSCAN);

      const stickyKey = cfg.useStickyCols ? "1" : "0";
      const prev = renderedRangeRef.current;
      const colsChanged = prev.colsKey !== cfg.visibleColsKey;
      const stickyChanged = prev.stickyKey !== stickyKey;
      if (!forceAll && !colsChanged && !stickyChanged && prev.start === startIdx && prev.end === endIdx) {
        return;
      }

      const targetCount = Math.max(0, endIdx - startIdx);
      const poolRows = poolRowsRef.current;

      if (colsChanged) {
        for (const r of poolRows) r.remove();
        poolRows.length = 0;
      }

      const canShiftDown =
        !forceAll &&
        !colsChanged &&
        !stickyChanged &&
        prev.start >= 0 &&
        startIdx > prev.start &&
        startIdx < prev.end &&
        poolRows.length > 0;
      const canShiftUp =
        !forceAll &&
        !colsChanged &&
        !stickyChanged &&
        prev.start >= 0 &&
        startIdx < prev.start &&
        endIdx > prev.start &&
        poolRows.length > 0;

      if (canShiftDown) {
        const dropCount = Math.min(poolRows.length, startIdx - prev.start);
        const recycled = poolRows.splice(0, dropCount);
        const keepCount = poolRows.length;
        for (let k = 0; k < recycled.length; k += 1) {
          const newIdx = startIdx + keepCount + k;
          if (newIdx < endIdx) {
            const rowEl = recycled[k]!;
            populateRowElement(rowEl, cfg.scrollableEntries[newIdx]!, newIdx);
            poolRows.push(rowEl);
          } else {
            recycled[k]!.remove();
          }
        }
        while (poolRows.length < targetCount) {
          const newIdx = startIdx + poolRows.length;
          const rowEl = buildRowElement(cfg.visibleColIndices);
          populateRowElement(rowEl, cfg.scrollableEntries[newIdx]!, newIdx);
          body.appendChild(rowEl);
          poolRows.push(rowEl);
        }
        while (poolRows.length > targetCount) {
          poolRows.pop()!.remove();
        }
      } else if (canShiftUp) {
        const dropCount = Math.min(poolRows.length, prev.end - endIdx);
        const recycled = dropCount > 0 ? poolRows.splice(poolRows.length - dropCount, dropCount) : [];
        const prependCount = prev.start - startIdx;
        const prepended: HTMLDivElement[] = [];
        for (let k = 0; k < prependCount; k += 1) {
          const newIdx = startIdx + k;
          let rowEl = recycled.pop();
          if (!rowEl) {
            rowEl = buildRowElement(cfg.visibleColIndices);
            body.appendChild(rowEl);
          }
          populateRowElement(rowEl, cfg.scrollableEntries[newIdx]!, newIdx);
          prepended.push(rowEl);
        }
        for (const leftover of recycled) leftover.remove();
        poolRows.unshift(...prepended);
        while (poolRows.length < targetCount) {
          const newIdx = startIdx + poolRows.length;
          const rowEl = buildRowElement(cfg.visibleColIndices);
          populateRowElement(rowEl, cfg.scrollableEntries[newIdx]!, newIdx);
          body.appendChild(rowEl);
          poolRows.push(rowEl);
        }
        while (poolRows.length > targetCount) {
          poolRows.pop()!.remove();
        }
      } else {
        if (body.childElementCount !== poolRows.length) {
          body.textContent = "";
          poolRows.length = 0;
        }
        while (poolRows.length < targetCount) {
          const rowEl = buildRowElement(cfg.visibleColIndices);
          body.appendChild(rowEl);
          poolRows.push(rowEl);
        }
        while (poolRows.length > targetCount) {
          poolRows.pop()!.remove();
        }
        for (let k = 0; k < targetCount; k += 1) {
          const newIdx = startIdx + k;
          populateRowElement(poolRows[k]!, cfg.scrollableEntries[newIdx]!, newIdx);
        }
      }

      renderedRangeRef.current = {
        start: startIdx,
        end: endIdx,
        colsKey: cfg.visibleColsKey,
        stickyKey,
      };
    },
    [buildRowElement, populateRowElement],
  );

  syncPoolRef.current = syncScrollWindow;

  useIsomorphicLayoutEffect(() => {
    const scrollTop = localScrollElRef.current?.scrollTop ?? 0;
    const scrollLeft = localScrollElRef.current?.scrollLeft ?? 0;
    if (!useCanvasScrollRef.current) {
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
      isActivelyScrollingRef.current = false;
      if (poolBodyRef.current) poolBodyRef.current.style.display = "";
      if (canvasRef.current) canvasRef.current.style.display = "none";
    }
    if (isActivelyScrollingRef.current) {
      dirtyDuringScrollRef.current = true;
      drawCanvas(scrollTop, scrollLeft);
    } else {
      dirtyDuringScrollRef.current = false;
      syncScrollWindow(scrollTop, true);
    }
  }, [
    syncScrollWindow,
    drawCanvas,
    scrollableEntries,
    visibleColIndices,
    visibleColsKey,
    colWidths,
    freezeCols,
    colFieldIds,
    paneIdx,
    pane.valueCol,
    rowHeight,
    tableWidth,
    visibleRowCount,
    useStickyCols,
    syncSelection,
    selectedSlot,
    isActivePane,
    highlightedCol,
    anchor,
    endPos,
    minR,
    maxR,
    minC,
    maxC,
  ]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      if (poolRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(poolRafRef.current);
        poolRafRef.current = null;
      }
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
      isActivelyScrollingRef.current = false;
      dirtyDuringScrollRef.current = false;
      for (const r of poolRowsRef.current) r.remove();
      poolRowsRef.current = [];
      renderedRangeRef.current = { start: -1, end: -1, colsKey: "", stickyKey: "" };
      localScrollElRef.current = null;
    };
  }, []);

  const renderGridRow = (entry: GridRowEntry, isFrozenRow: boolean, frozenOrderIdx: number) => {
    const { displayPos, slotIndex, slot } = entry;
    const isSelectedRow = syncSelection
      ? slotIndex === selectedSlot
      : slotIndex === selectedSlot && isActivePane;
    const isLowest = slot?.lowestPaneIdx === paneIdx;
    const isHighest = slot?.highestPaneIdx === paneIdx;
    const inRowRange =
      anchor !== null && endPos !== null && displayPos >= minR && displayPos <= maxR;

    return (
      <MemoizedGridRow
        key={`${isFrozenRow ? "fz-" : ""}${slotIndex}-${displayPos}`}
        entry={entry}
        paneIdx={paneIdx}
        valueCol={pane.valueCol}
        rowHeight={rowHeight}
        rowStyle={rowStyle}
        isFrozenRow={isFrozenRow}
        frozenOrderIdx={frozenOrderIdx}
        isSelectedRow={isSelectedRow}
        isLowest={isLowest}
        isHighest={isHighest}
        highlightedCol={isSelectedRow ? highlightedCol : -1}
        inRowRange={inRowRange}
        minC={inRowRange ? minC : -1}
        maxC={inRowRange ? maxC : -1}
        freezeCols={freezeCols}
        visibleColIndices={visibleColIndices}
        tdStyles={tdStyles}
        frozenRowTdStyles={frozenRowTdStyles}
        colFieldIds={colFieldIds}
      />
    );
  };

  return (
    <div
      data-testid={`grid-pane-${paneIdx}`}
      data-pane-id={pane.id}
      className={cn(
        "flex h-full flex-col bg-card",
        isActivePane && "ring-1 ring-inset ring-primary/40",
      )}
      tabIndex={0}
      onFocus={() => onFocusPane(paneIdx)}
      onKeyDown={(e) => onKeyDownPane(e, paneIdx, rowEntries, allColumns, colToField)}
    >
      {/* Pane Header */}
      <div className="flex items-center justify-between gap-1 border-b bg-muted/40 px-2 py-1 text-[11px]">
        <div className="flex items-center gap-1 min-w-0">
          <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
          <span className="font-mono font-semibold truncate" dir="ltr">
            {pane.workbook.fileName}
          </span>
          {isReference && (
            <Badge variant="default" className="text-[9px] px-1 py-0 h-4 shrink-0">
              مرجع
            </Badge>
          )}
          {resolvedMapping?.currency ? (
            <Badge variant="outline" className="text-[9px] px-1 py-0 h-4 font-mono shrink-0">
              {resolvedMapping.currency}
            </Badge>
          ) : null}
          {hasDuplicateWarning ? (
            <span
              title="عناوين أعمدة مكررة بحاجة لتأكيد"
              className="text-amber-600 shrink-0"
              data-testid={`pane-dup-warning-${paneIdx}`}
            >
              <AlertTriangle className="h-3 w-3" />
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            data-testid={`open-mapping-btn-${paneIdx}`}
            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border bg-background hover:bg-muted text-[9px] font-medium"
            title="تعيين الأعمدة المنطقي"
            onClick={() => onOpenMappingModal(pane.id)}
          >
            <Columns3 className="h-2.5 w-2.5" />
            أعمدة
          </button>
          {!isReference && (
            <button
              type="button"
              className="p-0.5 rounded hover:bg-muted"
              title="تثبيت كمرجع"
              onClick={() => onSetReferencePane(paneIdx)}
            >
              <Pin className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            className="p-0.5 rounded hover:bg-muted disabled:opacity-30"
            title="تحريك لليمين"
            disabled={paneIdx === 0}
            onClick={() => onMovePane(paneIdx, "left")}
          >
            <ArrowRight className="h-3 w-3" />
          </button>
          <button
            type="button"
            className="p-0.5 rounded hover:bg-muted disabled:opacity-30"
            title="تحريك لليسار"
            disabled={paneIdx === totalPanes - 1}
            onClick={() => onMovePane(paneIdx, "right")}
          >
            <ArrowLeft className="h-3 w-3" />
          </button>
          {totalPanes > 2 && (
            <button
              type="button"
              className="p-0.5 rounded hover:bg-destructive/15 text-destructive"
              title="إزالة المصنف"
              onClick={() => onRemovePane(pane.id)}
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Per-Pane Composite Key Chips & Value Column Selector */}
      <div className="flex flex-wrap items-center gap-1 border-b bg-muted/20 px-2 py-1 text-[10px]">
        <span className="text-muted-foreground font-semibold">KEY:</span>
        {(sheet?.headers ?? []).map((h, ci) => {
          const orderPos = pane.keyCols.indexOf(ci);
          const active = orderPos >= 0;
          return (
            <button
              key={ci}
              type="button"
              onClick={() => onToggleKeyCol(pane.id, paneIdx, ci)}
              className={cn(
                "px-1 py-0.5 rounded border text-[9px] transition-colors",
                active
                  ? "bg-primary text-primary-foreground border-primary font-bold"
                  : "bg-background hover:bg-muted text-muted-foreground border-border",
              )}
              title={active ? "إزالة من المفتاح المركب" : "إضافة للمفتاح المركب"}
            >
              {h || colIndexToLetter(ci)}
              {active && pane.keyCols.length > 1 ? `(${orderPos + 1})` : ""}
            </button>
          );
        })}
        <select
          aria-label="عمود القيمة"
          data-testid={`pane-value-select-${paneIdx}`}
          className="h-5 rounded border bg-background px-1 max-w-[105px] ms-auto text-[9px]"
          value={pane.valueCol}
          onChange={(e) => onChangeValueCol(pane.id, paneIdx, Number(e.target.value))}
        >
          {(sheet?.headers ?? []).map((h, ci) => (
            <option key={ci} value={ci}>
              VAL: {h}
            </option>
          ))}
        </select>
      </div>

      {/* Independent Formula Bar */}
      <div
        data-testid={`formula-bar-${paneIdx}`}
        className="flex items-center gap-1.5 border-b bg-background px-2 py-0.5 text-[10px] font-mono"
      >
        <span className="px-1 rounded bg-muted font-bold min-w-[42px] text-center" dir="ltr">
          {activeCell?.address ??
            `${colIndexToLetter(Math.max(0, activeFormulaCol))}${(activeRow?.sourceRowIndex ?? 0) + 1}`}
        </span>
        <span className="text-muted-foreground font-serif italic">fx</span>
        <span className="truncate flex-1" dir="ltr">
          {activeCell?.formula
            ? `${activeCell.formula}  [=${activeCell.displayText}]`
            : activeCell?.displayText ?? ""}
        </span>
        {activeCell?.numFmt ? (
          <Badge variant="outline" className="text-[8px] px-1 py-0 h-4">
            {activeCell.numFmt}
          </Badge>
        ) : null}
        {activeCell && (
          <button
            type="button"
            className="p-0.5 hover:bg-muted rounded"
            title="نسخ الخلية"
            onClick={() => {
              void navigator.clipboard.writeText(
                activeCell.formula ?? activeCell.displayText,
              );
              toast.success(`تم نسخ ${activeCell.address}`);
            }}
          >
            <Copy className="h-2.5 w-2.5" />
          </button>
        )}
      </div>

      {/* Scrollable Excel Grid */}
      <div className="relative flex-1 overflow-hidden bg-background">
        <canvas
          ref={canvasRef}
          dir="ltr"
          className="pointer-events-none absolute left-0 z-10"
          style={{
            top: HEADER_HEIGHT,
            width: canvasCssSize.width,
            height: canvasCssSize.height,
            display: "none",
          }}
        />
        <div
          ref={handleSetScrollRef}
          data-testid={`grid-scroll-${paneIdx}`}
          onMouseMove={handleContainerMouseMove}
          style={{ contain: "strict", overflowAnchor: "none" }}
          className="h-full w-full overflow-auto relative z-20"
          dir="ltr"
        >
          <div
            role="grid"
            className="text-[11px] font-mono min-w-full relative"
            style={{ width: tableWidth }}
            onClick={handleGridClick}
            onMouseDown={handleGridMouseDown}
            onMouseOver={handleGridMouseOver}
          >
            <div role="rowgroup" className="sticky top-0 z-20 bg-muted" style={{ width: tableWidth }}>
              <div role="row" className="flex items-stretch" style={{ height: HEADER_HEIGHT, width: tableWidth }}>
                <div
                  role="columnheader"
                  style={{ width: ROW_NUM_COL_WIDTH }}
                  className="border-b border-r border-border/70 px-1 py-1 text-center text-[10px] text-muted-foreground sticky left-0 bg-muted z-30 shrink-0"
                >
                  #
                </div>
                {visibleColIndices.map((ci, index) => {
                  if (ci < 0) return <div key={`gap-${index}`} aria-hidden className="shrink-0" style={{ width: -ci }} />;
                  const isFrozenCol = ci < freezeCols;
                  return (
                    <div
                      role="columnheader"
                      key={ci}
                      style={{
                        width: colWidths[ci] ?? DEFAULT_COL_WIDTH,
                        ...(isFrozenCol
                          ? {
                              position: "sticky" as const,
                              left: frozenColLeftOffsets[ci],
                              zIndex: 25,
                            }
                          : {}),
                      }}
                      className="relative border-b border-r border-border/70 px-1.5 py-1 text-center text-[10px] font-semibold truncate bg-muted select-none shrink-0"
                      title={sheet?.headers[ci] ?? colIndexToLetter(ci)}
                    >
                      <span className="text-muted-foreground me-1">{colIndexToLetter(ci)}</span>
                      <span className="font-sans">{sheet?.headers[ci] ?? ""}</span>
                      <span
                        data-testid={`col-resize-${paneIdx}-${ci}`}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          startResize(ci, e.clientX);
                        }}
                        className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-primary/60"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
            {frozenEntries.map((entry, fIdx) => renderGridRow(entry, true, fIdx))}
            <div style={{ position: "relative", height: totalScrollHeight, width: tableWidth }}>
              <div ref={poolBodyRef} role="rowgroup" />
            </div>
          </div>
        </div>
      </div>

      {/* Independent Sheet Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto border-t bg-muted/30 px-2 py-1">
        {(pane.workbook.sheets ?? []).map((s) => (
          <button
            key={s.name}
            type="button"
            data-testid={`sheet-tab-${paneIdx}-${s.name}`}
            onClick={() => onChangeSheet(pane.id, s.name)}
            className={cn(
              "px-2 py-0.5 rounded text-[10px] border whitespace-nowrap transition-colors",
              s.name === (sheet?.name ?? pane.sheetName)
                ? "bg-background border-primary text-primary font-bold"
                : "bg-transparent border-transparent hover:bg-muted text-muted-foreground",
            )}
          >
            {s.name}
          </button>
        ))}
      </div>
    </div>
  );
});
