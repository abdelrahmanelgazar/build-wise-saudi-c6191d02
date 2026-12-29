import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  Link2,
  Link2Off,
  Maximize2,
  Minimize2,
  Pin,
  Redo2,
  Search,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { cn } from "@/lib/utils";
import type { CanonicalCell, CanonicalSheet, CanonicalWorkbook } from "@/modules/boq-compare/types/canonical";
import type { CompareResult } from "@/modules/boq-compare/types/diff";
import type { ColumnMappingEntry } from "@/modules/boq-compare/types/config";
import type { MergeDiagnostic } from "@/modules/boq-compare/types/merge";
import {
  buildAlignmentIndex,
  colIndexToLetter,
  filterUnifiedDiffs,
  parseCellAddress,
  V3_DIFF_LABEL_AR,
  type AlignedRowSlot,
  type CellDiffBadge,
  type UnifiedDiffItem,
  type V3DiffFilter,
  type V3DiffVisualKind,
} from "@/modules/boq-compare/engine/alignmentIndex";
import {
  applyBatchMergeDecisions,
  applyMergeDecision,
  buildMergedXlsxBuffer,
  createEmptyChangeSet,
  downloadMergedWorkbook,
  getResolvedDiffIds,
  redoChangeSet,
  undoChangeSet,
  type ChangeSetState,
} from "@/modules/boq-compare/engine/changeSet";

const VISUAL_CELL_CLASS: Record<V3DiffVisualKind, string> = {
  unchanged: "",
  added: "bg-emerald-500/15 text-emerald-950 dark:text-emerald-100 border-emerald-500/40",
  deleted: "bg-rose-500/15 text-rose-950 dark:text-rose-100 border-rose-500/40 line-through decoration-rose-500/60",
  modified: "bg-amber-400/20 text-amber-950 dark:text-amber-100 border-amber-500/40",
  formula: "bg-blue-500/15 text-blue-950 dark:text-blue-100 border-blue-500/40",
  format: "bg-purple-500/15 text-purple-950 dark:text-purple-100 border-purple-500/40",
  conflict: "bg-orange-500/20 text-orange-950 dark:text-orange-100 border-orange-500/50",
};

const HATCHED_STYLE: React.CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(-45deg, transparent, transparent 5px, rgba(148,163,184,0.16) 5px, rgba(148,163,184,0.16) 10px)",
};

const FILTER_OPTIONS: Array<{ id: V3DiffFilter; label: string }> = [
  { id: "all", label: "جميع الفروق" },
  { id: "changed_cells", label: "خلايا معدلة" },
  { id: "added_rows", label: "صفوف مضافة" },
  { id: "deleted_rows", label: "صفوف محذوفة" },
  { id: "changed_formulas", label: "معادلات معدلة" },
  { id: "formatting", label: "تنسيقات" },
  { id: "conflicts", label: "تعارضات" },
  { id: "unresolved", label: "قيد المراجعة" },
  { id: "resolved", label: "تمت مراجعتها" },
  { id: "identical", label: "متطابقة" },
];

export interface ExcelCompareWorkspaceProps {
  leftWorkbook: CanonicalWorkbook | null;
  rightWorkbook: CanonicalWorkbook | null;
  leftSheetName: string;
  rightSheetName: string;
  compareResult: CompareResult | null;
  /** Optional raw XLSX ArrayBuffer of left workbook for lossless full-workbook ExcelJS merge. */
  leftRawBuffer?: ArrayBuffer | null;
  /** Exact fileName of the workbook from which `leftRawBuffer` was read (guards against stale buffers). */
  leftRawSourceName?: string | null;
  /** SHA-256 content fingerprint of `leftRawBuffer` (detects two different files with same name). */
  leftRawSha256?: string | null;
  /** Explicit column mapping between left and right sheets for column-order-invariant row inserts. */
  columnMappings?: ColumnMappingEntry[] | undefined;
  /** Enforces MergeSafetyGate before financial workbook export (default true). */
  strictFinancialGate?: boolean;
  sourceHasVbaProject?: boolean;
  sourceHasDigitalSignature?: boolean;
  unreviewedSpecChangedIds?: string[];
  onExportDiffReportFallback?: () => void;
  onSelectLeftSheet?: (sheetName: string) => void;
  onSelectRightSheet?: (sheetName: string) => void;
}

export function ExcelCompareWorkspace({
  leftWorkbook,
  rightWorkbook,
  leftSheetName,
  rightSheetName,
  compareResult,
  leftRawBuffer = null,
  leftRawSourceName = null,
  leftRawSha256 = null,
  columnMappings,
  strictFinancialGate = true,
  sourceHasVbaProject = false,
  sourceHasDigitalSignature = false,
  unreviewedSpecChangedIds,
  onExportDiffReportFallback,
  onSelectLeftSheet,
  onSelectRightSheet,
}: ExcelCompareWorkspaceProps) {
  const leftSheet: CanonicalSheet | null = useMemo(() => {
    if (!leftWorkbook) return null;
    return leftWorkbook.sheets.find((s) => s.name === leftSheetName) ?? leftWorkbook.sheets[0] ?? null;
  }, [leftWorkbook, leftSheetName]);

  const rightSheet: CanonicalSheet | null = useMemo(() => {
    if (!rightWorkbook) return null;
    return rightWorkbook.sheets.find((s) => s.name === rightSheetName) ?? rightWorkbook.sheets[0] ?? null;
  }, [rightWorkbook, rightSheetName]);

  const alignment = useMemo(
    () => buildAlignmentIndex(leftSheet, rightSheet, compareResult),
    [leftSheet, rightSheet, compareResult],
  );

  // Sync & View controls
  const [syncScroll, setSyncScroll] = useState(true);
  const [syncSelection, setSyncSelection] = useState(true);
  const [freezeHeader, setFreezeHeader] = useState(true);
  const [zoomPct, setZoomPct] = useState(100);
  const [fullscreen, setFullscreen] = useState(false);

  // Selection state (aligned slotIndex + colIndex)
  const [selectedSlot, setSelectedSlot] = useState<number>(0);
  const [selectedCol, setSelectedCol] = useState<number>(0);
  const [selectedSide, setSelectedSide] = useState<"left" | "right">("left");

  // Search / Jump controls
  const [jumpAddress, setJumpAddress] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [diffFilter, setDiffFilter] = useState<V3DiffFilter>("all");
  const [diffSearch, setDiffSearch] = useState("");
  const [colWidths, setColWidths] = useState<Record<number, number>>({});

  // Merge ChangeSet (Undo / Redo)
  const [changeSet, setChangeSet] = useState<ChangeSetState>(() => createEmptyChangeSet());
  const [exportingMerge, setExportingMerge] = useState(false);
  const [mergeGateDiagnostics, setMergeGateDiagnostics] = useState<MergeDiagnostic[]>([]);

  // Scroll containers & sync guard ref
  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const isSyncingRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Windowed row height for smooth performance on large sheets (independent scroll per pane!)
  const [rowHeightBase, setRowHeightBase] = useState(28);
  const ROW_HEIGHT = Math.round(rowHeightBase * (zoomPct / 100));
  const [leftScrollTop, setLeftScrollTop] = useState(0);
  const [rightScrollTop, setRightScrollTop] = useState(0);
  const viewportHeight = 460;
  const overscan = 12;

  const getVisibleWindow = (paneScrollTop: number) => {
    const start = Math.max(0, Math.floor(paneScrollTop / ROW_HEIGHT) - overscan);
    const end = Math.min(
      alignment.slots.length,
      Math.ceil((paneScrollTop + viewportHeight) / ROW_HEIGHT) + overscan,
    );
    return { start, end, slots: alignment.slots.slice(start, end) };
  };

  const resolvedIds = useMemo(() => getResolvedDiffIds(changeSet), [changeSet]);
  const filteredDiffs = useMemo(
    () => filterUnifiedDiffs(alignment.diffItems, diffFilter, resolvedIds, diffSearch),
    [alignment.diffItems, diffFilter, resolvedIds, diffSearch],
  );

  // Active row / cell for formula bar & inspector
  const activeSlot: AlignedRowSlot | null = alignment.slots[selectedSlot] ?? null;
  const leftActiveCell: CanonicalCell | null = activeSlot?.leftRow?.cells[selectedCol] ?? null;
  const rightActiveCell: CanonicalCell | null = activeSlot?.rightRow?.cells[selectedCol] ?? null;

  const activeBadge: CellDiffBadge | null = useMemo(() => {
    if (!activeSlot) return null;
    if (activeSlot.leftRow) {
      const b = alignment.cellBadges.get(`left:${activeSlot.leftRow.sourceRowIndex}:${selectedCol}`);
      if (b) return b;
    }
    if (activeSlot.rightRow) {
      const b = alignment.cellBadges.get(`right:${activeSlot.rightRow.sourceRowIndex}:${selectedCol}`);
      if (b) return b;
    }
    return null;
  }, [activeSlot, alignment.cellBadges, selectedCol]);

  // Ctrl+F shortcut to open search bar inside workspace
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 0);
      }
      if (e.key === "Escape" && fullscreen) {
        setFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  const scrollToSlot = useCallback(
    (slotIdx: number) => {
      const targetTop = Math.max(0, slotIdx * ROW_HEIGHT - ROW_HEIGHT * 2);
      setLeftScrollTop(targetTop);
      setRightScrollTop(targetTop);
      if (leftScrollRef.current) leftScrollRef.current.scrollTop = targetTop;
      if (rightScrollRef.current) rightScrollRef.current.scrollTop = targetTop;
    },
    [ROW_HEIGHT],
  );

  const handlePaneScroll = useCallback(
    (source: "left" | "right") => {
      const srcEl = source === "left" ? leftScrollRef.current : rightScrollRef.current;
      const dstEl = source === "left" ? rightScrollRef.current : leftScrollRef.current;
      if (!srcEl) return;
      if (source === "left") setLeftScrollTop(srcEl.scrollTop);
      else setRightScrollTop(srcEl.scrollTop);
      if (!syncScroll || !dstEl || isSyncingRef.current) return;
      isSyncingRef.current = true;
      dstEl.scrollTop = srcEl.scrollTop;
      dstEl.scrollLeft = srcEl.scrollLeft;
      if (source === "left") setRightScrollTop(srcEl.scrollTop);
      else setLeftScrollTop(srcEl.scrollTop);
      requestAnimationFrame(() => {
        isSyncingRef.current = false;
      });
    },
    [syncScroll],
  );

  const handleSelectCell = (side: "left" | "right", slotIdx: number, colIdx: number) => {
    setSelectedSide(side);
    setSelectedSlot(slotIdx);
    if (syncSelection || side === selectedSide) {
      setSelectedCol(colIdx);
    }
  };

  const handleGridKeyDown = (e: React.KeyboardEvent, side: "left" | "right") => {
    if (alignment.slots.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "Enter") {
      e.preventDefault();
      const next = Math.min(alignment.slots.length - 1, selectedSlot + 1);
      handleSelectCell(side, next, selectedCol);
      scrollToSlot(next);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.max(0, selectedSlot - 1);
      handleSelectCell(side, next, selectedCol);
      scrollToSlot(next);
    } else if (e.key === "ArrowRight" || e.key === "Tab") {
      e.preventDefault();
      const nextCol = Math.min(alignment.maxCols - 1, selectedCol + 1);
      handleSelectCell(side, selectedSlot, nextCol);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const nextCol = Math.max(0, selectedCol - 1);
      handleSelectCell(side, selectedSlot, nextCol);
    } else if (e.key === "PageDown") {
      e.preventDefault();
      const next = Math.min(alignment.slots.length - 1, selectedSlot + 15);
      handleSelectCell(side, next, selectedCol);
      scrollToSlot(next);
    } else if (e.key === "PageUp") {
      e.preventDefault();
      const next = Math.max(0, selectedSlot - 15);
      handleSelectCell(side, next, selectedCol);
      scrollToSlot(next);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      const cell = side === "left" ? leftActiveCell : rightActiveCell;
      if (cell) {
        void navigator.clipboard.writeText(cell.formula ? `=${cell.formula.replace(/^=/, "")}` : cell.displayText);
        toast.success(`تم نسخ الخلية ${cell.address}`);
      }
    }
  };

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseCellAddress(jumpAddress);
    if (!parsed) {
      toast.error("أدخل عنوان خلية صحيح مثل D2042 أو E520.");
      return;
    }
    const mappedSlot =
      selectedSide === "left"
        ? alignment.leftRowToSlot.get(parsed.rowIndex) ?? parsed.rowIndex
        : alignment.rightRowToSlot.get(parsed.rowIndex) ?? parsed.rowIndex;
    const clampedSlot = Math.max(0, Math.min(alignment.slots.length - 1, mappedSlot));
    const clampedCol = Math.max(0, Math.min(alignment.maxCols - 1, parsed.colIndex));
    setSelectedSlot(clampedSlot);
    setSelectedCol(clampedCol);
    scrollToSlot(clampedSlot);
    toast.success(`تم الانتقال إلى ${jumpAddress.toUpperCase()}`);
  };

  const handleJumpToDiff = (item: UnifiedDiffItem) => {
    setSelectedSlot(item.slotIndex);
    if (item.colIndex !== null) setSelectedCol(item.colIndex);
    scrollToSlot(item.slotIndex);
  };

  const handleCopyActiveRow = (side: "left" | "right") => {
    const row = side === "left" ? activeSlot?.leftRow : activeSlot?.rightRow;
    if (!row) return;
    const vals: string[] = [];
    for (let c = 0; c < alignment.maxCols; c += 1) {
      vals.push(row.cells[c]?.displayText ?? "");
    }
    void navigator.clipboard.writeText(vals.join("\t"));
    toast.success("تم نسخ الصف بصيغة جاهزة للصق في Excel.");
  };

  const handleAcceptRightForDiff = (item: UnifiedDiffItem) => {
    const slot = alignment.slots[item.slotIndex];
    if (!slot) return;
    if (item.visualKind === "deleted") {
      setChangeSet((prev) =>
        applyMergeDecision(prev, {
          diffId: item.id,
          action: "delete_row",
          sheetName: item.sheetName,
          leftRowIndex: slot.leftRow?.sourceRowIndex ?? null,
          rightRowIndex: null,
          colIndex: null,
          value: null,
          formula: null,
        }),
      );
      toast.success(`تم اعتماد حذف الصف (${item.cellAddress}) داخل مسودة الدمج.`);
      return;
    }
    const readCol = item.rightColIndex ?? item.colIndex;
    const writeCol = item.leftColIndex ?? item.colIndex;
    const rightCell = readCol !== null ? slot.rightRow?.cells[readCol] : null;
    setChangeSet((prev) =>
      applyMergeDecision(prev, {
        diffId: item.id,
        action: "accept_right",
        sheetName: item.sheetName,
        leftRowIndex: slot.leftRow?.sourceRowIndex ?? null,
        rightRowIndex: slot.rightRow?.sourceRowIndex ?? null,
        colIndex: writeCol,
        value: rightCell?.rawValue ?? item.newValue,
        formula: rightCell?.formula ?? item.newFormula,
      }),
    );
    toast.success(`تم اعتماد التعديل (${item.cellAddress}) داخل مسودة الدمج.`);
  };

  const handleAcceptAllFiltered = () => {
    const entries = filteredDiffs.map((item) => {
      const slot = alignment.slots[item.slotIndex];
      if (item.visualKind === "deleted") {
        return {
          diffId: item.id,
          action: "delete_row" as const,
          sheetName: item.sheetName,
          leftRowIndex: slot?.leftRow?.sourceRowIndex ?? null,
          rightRowIndex: null,
          colIndex: null,
          value: null,
          formula: null,
        };
      }
      const readCol = item.rightColIndex ?? item.colIndex;
      const writeCol = item.leftColIndex ?? item.colIndex;
      const rightCell = readCol !== null ? slot?.rightRow?.cells[readCol] : null;
      return {
        diffId: item.id,
        action: "accept_right" as const,
        sheetName: item.sheetName,
        leftRowIndex: slot?.leftRow?.sourceRowIndex ?? null,
        rightRowIndex: slot?.rightRow?.sourceRowIndex ?? null,
        colIndex: writeCol,
        value: rightCell?.rawValue ?? item.newValue,
        formula: rightCell?.formula ?? item.newFormula,
      };
    });
    setChangeSet((prev) => applyBatchMergeDecisions(prev, entries));
    toast.success(`تم قبول ${entries.length} فرقاً داخل مسودة الدمج.`);
  };

  const handleExportMerged = async () => {
    if (!leftSheet || !rightSheet) return;
    setExportingMerge(true);
    setMergeGateDiagnostics([]);
    try {
      const unresolvedConflictIds = alignment.diffItems
        .filter((d) => d.visualKind === "conflict")
        .map((d) => d.id);
      const rightToLeftRowMap = new Map<number, number>();
      for (const slot of alignment.slots) {
        if (slot.leftRow && slot.rightRow) {
          rightToLeftRowMap.set(slot.rightRow.sourceRowIndex + 1, slot.leftRow.sourceRowIndex + 1);
        }
      }
      const buf = await buildMergedXlsxBuffer(leftSheet, rightSheet, changeSet, {
        originalWorkbookBuffer: leftRawBuffer,
        expectedWorkbookFileName: leftWorkbook?.fileName ?? null,
        sourceWorkbookFileName: leftRawSourceName,
        expectedWorkbookSha256: leftWorkbook?.sha256 ?? null,
        sourceWorkbookSha256: leftRawSha256,
        columnMappings,
        rightToLeftRowMap,
        unresolvedConflictIds,
        strictFinancialGate,
        sourceHasVbaProject,
        sourceHasDigitalSignature,
        unreviewedSpecChangedIds,
      });
      downloadMergedWorkbook(buf, `Taqdiri-Merged-${leftSheet.name}.xlsx`);
      toast.success(
        leftRawBuffer
          ? "تم تصدير مصنف Excel مدمج كامل مع الحفاظ على جميع الأوراق والتنسيقات والأصل."
          : "تم تصدير مصنف Excel مدمج مستقل مع الحفاظ على الملفات الأصلية.",
      );
    } catch (err) {
      const diags =
        err && typeof err === "object" && "diagnostics" in err && Array.isArray((err as { diagnostics?: unknown }).diagnostics)
          ? ((err as { diagnostics: MergeDiagnostic[] }).diagnostics)
          : [
              {
                code: "UNRESOLVED_FORMULA" as const,
                severity: "error" as const,
                workbookName: leftWorkbook?.fileName,
                sheetName: leftSheet.name,
                reason: err instanceof Error ? err.message : "تعذر تصدير المصنف المدمج.",
                suggestedAction: "راجع التشخيصات أدناه أو صدّر تقرير الفروقات كبديل آمن.",
              },
            ];
      setMergeGateDiagnostics(diags);
      toast.error(err instanceof Error ? err.message : "تعذر تصدير المصنف المدمج.");
    } finally {
      setExportingMerge(false);
    }
  };

  const startColumnResize = (colIdx: number, startX: number) => {
    const initialW = colWidths[colIdx] ?? 130;
    const onMove = (ev: MouseEvent) => {
      const nextW = Math.max(60, Math.min(480, initialW + (ev.clientX - startX)));
      setColWidths((prev) => ({ ...prev, [colIdx]: nextW }));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const colIndices = useMemo(
    () => Array.from({ length: Math.min(alignment.maxCols, 40) }, (_, i) => i),
    [alignment.maxCols],
  );

  const renderGridPane = (side: "left" | "right") => {
    const wb = side === "left" ? leftWorkbook : rightWorkbook;
    const sheet = side === "left" ? leftSheet : rightSheet;
    const activeCell = side === "left" ? leftActiveCell : rightActiveCell;
    const scrollRef = side === "left" ? leftScrollRef : rightScrollRef;
    const onSelectSheet = side === "left" ? onSelectLeftSheet : onSelectRightSheet;

    const win = getVisibleWindow(side === "left" ? leftScrollTop : rightScrollTop);
    const totalHeight = alignment.slots.length * ROW_HEIGHT;
    const topPad = win.start * ROW_HEIGHT;
    const bottomPad = Math.max(0, totalHeight - win.end * ROW_HEIGHT);

    return (
      <div className="flex h-full flex-col bg-card border rounded-md overflow-hidden">
        {/* Workbook Title + Formula Bar */}
        <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-2.5 py-1.5 text-xs">
          <div className="flex items-center gap-1.5 min-w-0">
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
            <span className="font-semibold truncate">{wb?.fileName ?? (side === "left" ? "الملف الأول" : "الملف الثاني")}</span>
            <Badge variant="outline" className="text-[10px] shrink-0">
              {side === "left" ? "المرجع" : "المقارن"}
            </Badge>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[10px] gap-1"
            onClick={() => handleCopyActiveRow(side)}
          >
            <Copy className="h-3 w-3" />
            نسخ الصف
          </Button>
        </div>

        {/* Formula Bar */}
        <div className="flex items-center gap-1.5 border-b bg-background px-2 py-1 text-[11px]" dir="ltr">
          <span className="min-w-[54px] rounded border bg-muted/40 px-1.5 py-0.5 text-center font-mono font-semibold text-foreground">
            {activeCell?.address ?? `${colIndexToLetter(selectedCol)}${selectedSlot + 1}`}
          </span>
          <span className="font-serif italic text-muted-foreground font-bold px-0.5">fx</span>
          <div className="flex-1 truncate font-mono text-foreground">
            {activeCell?.formula
              ? `=${activeCell.formula.replace(/^=/, "")}`
              : activeCell?.displayText ?? ""}
          </div>
        </div>

        {/* Virtualized Interactive Grid */}
        <div
          ref={scrollRef}
          tabIndex={0}
          onScroll={() => handlePaneScroll(side)}
          onKeyDown={(e) => handleGridKeyDown(e, side)}
          dir="ltr"
          className="flex-1 overflow-auto outline-none focus:ring-1 focus:ring-primary/40"
          style={{ fontSize: `${Math.max(10, Math.round(11 * (zoomPct / 100)))}px` }}
        >
          <table className="border-collapse table-fixed w-max min-w-full">
            <thead className={cn(freezeHeader && "sticky top-0 z-10")}>
              <tr className="bg-muted text-muted-foreground">
                <th className="sticky left-0 z-20 w-11 border border-border bg-muted px-1 py-1 text-center font-mono text-[10px]">
                  #
                </th>
                {colIndices.map((cIdx) => (
                  <th
                    key={cIdx}
                    style={{ width: colWidths[cIdx] ?? 130 }}
                    className="relative border border-border px-2 py-1 text-center font-mono text-[10px] font-semibold select-none"
                  >
                    {colIndexToLetter(cIdx)}
                    <span
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        startColumnResize(cIdx, e.clientX);
                      }}
                      className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-primary/60"
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {topPad > 0 ? (
                <tr>
                  <td colSpan={colIndices.length + 1} style={{ height: topPad, padding: 0, border: 0 }} />
                </tr>
              ) : null}
              {win.slots.map((slot) => {
                const row = side === "left" ? slot.leftRow : slot.rightRow;
                const isPlaceholder = side === "left" ? slot.leftPlaceholder : slot.rightPlaceholder;
                const isRowSelected = slot.slotIndex === selectedSlot;

                return (
                  <tr
                    key={`${side}-${slot.slotIndex}`}
                    style={{ height: ROW_HEIGHT, ...(isPlaceholder ? HATCHED_STYLE : {}) }}
                    className={cn(
                      isRowSelected && "ring-1 ring-inset ring-primary/40",
                      row?.isHidden && "opacity-55 italic",
                    )}
                  >
                    <td
                      className={cn(
                        "sticky left-0 z-10 border border-border bg-muted/80 px-1 text-center font-mono text-[10px] select-none",
                        isRowSelected && "bg-primary/15 text-primary font-bold",
                      )}
                    >
                      {isPlaceholder ? "—" : row ? row.sourceRowIndex + 1 : ""}
                    </td>
                    {colIndices.map((cIdx) => {
                      const cell = row?.cells[cIdx];
                      const badge = row
                        ? alignment.cellBadges.get(`${side}:${row.sourceRowIndex}:${cIdx}`)
                        : undefined;
                      const isCellSelected = isRowSelected && cIdx === selectedCol;
                      const cellKind: V3DiffVisualKind = isPlaceholder
                        ? "unchanged"
                        : slot.visualKind === "added" && side === "right"
                          ? "added"
                          : slot.visualKind === "deleted" && side === "left"
                            ? "deleted"
                            : badge?.visualKind ?? "unchanged";
                      const matchesSearch =
                        searchTerm.trim().length > 0 &&
                        Boolean(cell?.displayText.toLowerCase().includes(searchTerm.trim().toLowerCase()));

                      return (
                        <td
                          key={cIdx}
                          onClick={() => handleSelectCell(side, slot.slotIndex, cIdx)}
                          title={
                            badge
                              ? `${badge.label}${badge.numericDelta !== null ? ` (Δ ${badge.numericDelta})` : ""}`
                              : cell?.formula
                                ? `=${cell.formula.replace(/^=/, "")}`
                                : undefined
                          }
                          className={cn(
                            "border border-border px-1.5 truncate cursor-cell select-none align-middle",
                            VISUAL_CELL_CLASS[cellKind],
                            matchesSearch && "bg-yellow-300/60 dark:bg-yellow-600/40 font-semibold",
                            isCellSelected && "outline-2 outline-primary -outline-offset-2 z-10 relative",
                          )}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate font-mono">
                              {isPlaceholder ? "" : cell?.displayText ?? ""}
                            </span>
                            {badge?.symbol ? (
                              <span className="shrink-0 text-[9px] font-bold opacity-80">{badge.symbol}</span>
                            ) : null}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {bottomPad > 0 ? (
                <tr>
                  <td colSpan={colIndices.length + 1} style={{ height: bottomPad, padding: 0, border: 0 }} />
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        {/* Sheet Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto border-t bg-muted/30 px-2 py-1">
          {(wb?.sheets ?? []).map((s) => {
            const isActive = s.name === sheet?.name;
            return (
              <button
                key={s.name}
                type="button"
                onClick={() => onSelectSheet?.(s.name)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors",
                  isActive
                    ? "bg-background text-primary border border-primary/40 shadow-xs"
                    : "text-muted-foreground hover:bg-muted",
                )}
              >
                <span>{s.name}</span>
                {isActive && alignment.diffItems.length > 0 ? (
                  <Badge variant="secondary" className="h-4 px-1 text-[9px]">
                    {alignment.diffItems.length}
                  </Badge>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="excel-workspace"
      className={cn(
        "flex flex-col gap-2 rounded-lg border bg-background p-2",
        fullscreen ? "fixed inset-0 z-50 h-screen w-screen rounded-none" : "h-[780px] min-h-[640px]",
      )}
    >
      {/* Top V3 Command Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant={syncScroll ? "default" : "outline"}
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => setSyncScroll((v) => !v)}
          >
            {syncScroll ? <Link2 className="h-3.5 w-3.5" /> : <Link2Off className="h-3.5 w-3.5" />}
            مزامنة التمرير
          </Button>
          <Button
            type="button"
            variant={syncSelection ? "default" : "outline"}
            size="sm"
            className="h-7 text-[11px]"
            onClick={() => setSyncSelection((v) => !v)}
          >
            مزامنة التحديد
          </Button>
          <Button
            type="button"
            variant={freezeHeader ? "secondary" : "outline"}
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => setFreezeHeader((v) => !v)}
          >
            <Pin className="h-3 w-3" />
            تثبيت الصف
          </Button>

          {/* Zoom */}
          <div dir="ltr" className="inline-flex items-center rounded border bg-background">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-1.5"
              onClick={() => setZoomPct((z) => Math.max(75, z - 25))}
            >
              <ZoomOut className="h-3 w-3" />
            </Button>
            <span className="px-2 font-mono text-[10px]">{zoomPct}%</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-1.5"
              onClick={() => setZoomPct((z) => Math.min(150, z + 25))}
            >
              <ZoomIn className="h-3 w-3" />
            </Button>
          </div>

          {/* Row Height */}
          <select
            aria-label="ارتفاع الصف"
            value={rowHeightBase}
            onChange={(e) => setRowHeightBase(Number(e.target.value) || 28)}
            className="h-7 rounded border bg-background px-1.5 text-[10px]"
          >
            <option value={24}>مضغوط (24px)</option>
            <option value={28}>عادي (28px)</option>
            <option value={36}>واسع (36px)</option>
          </select>

          {/* Jump to cell address */}
          <form onSubmit={handleJumpSubmit} className="inline-flex items-center gap-1">
            <Input
              value={jumpAddress}
              onChange={(e) => setJumpAddress(e.target.value)}
              placeholder="مثال: D2042"
              dir="ltr"
              className="h-7 w-36 text-[11px] font-mono bg-background text-center"
            />
            <Button type="submit" variant="outline" size="sm" className="h-7 px-2 text-[11px]">
              انتقال
            </Button>
          </form>

          {/* Search Toggle (Ctrl+F) */}
          <Button
            type="button"
            variant={searchOpen ? "secondary" : "outline"}
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => {
              setSearchOpen((v) => !v);
              setTimeout(() => searchInputRef.current?.focus(), 0);
            }}
          >
            <Search className="h-3 w-3" />
            بحث
          </Button>
        </div>

        {/* Pro Merge Undo/Redo & Export */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2"
            disabled={changeSet.past.length === 0}
            onClick={() => setChangeSet((s) => undoChangeSet(s))}
            title="تراجع"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2"
            disabled={changeSet.future.length === 0}
            onClick={() => setChangeSet((s) => redoChangeSet(s))}
            title="إعادة"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            data-testid="accept-all-filtered-btn"
            disabled={filteredDiffs.length === 0}
            onClick={handleAcceptAllFiltered}
          >
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            قبول المعروض
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            data-testid="export-merged-xlsx-btn"
            disabled={!leftSheet || !rightSheet || exportingMerge}
            onClick={() => void handleExportMerged()}
          >
            <Download className="h-3.5 w-3.5" />
            {exportingMerge ? "جاري التصدير…" : "تصدير مصنف مدمج XLSX"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2"
            onClick={() => setFullscreen((v) => !v)}
            title={fullscreen ? "إنهاء ملء الشاشة" : "ملء الشاشة"}
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>

      {mergeGateDiagnostics.length > 0 ? (
        <div
          role="alert"
          data-testid="merge-safety-gate-banner"
          className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-xs space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-bold text-destructive">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>تم حجب تصدير المصنف المالي المدمج لحماية سلامة الحسابات ({mergeGateDiagnostics.length})</span>
            </div>
            <div className="flex items-center gap-1.5">
              {onExportDiffReportFallback ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 text-[10px]"
                  data-testid="merge-gate-fallback-report-btn"
                  onClick={onExportDiffReportFallback}
                >
                  تصدير تقرير الفروقات البديل
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-1.5"
                onClick={() => setMergeGateDiagnostics([])}
                aria-label="إغلاق تنبيه بوابة الدمج"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
          <ul className="space-y-1 text-[11px] list-disc ps-4">
            {mergeGateDiagnostics.map((d, idx) => (
              <li key={`${d.code}-${idx}`} className="space-y-0.5">
                <div className="font-semibold text-destructive">
                  [{d.code}] {d.workbookName ? `${d.workbookName} · ` : ""}
                  {d.sheetName ? `${d.sheetName}` : ""}
                  {d.cellAddress ? ` (${d.cellAddress})` : ""}
                  {d.formula ? ` — ${d.formula}` : ""}
                </div>
                <div className="text-foreground">{d.reason}</div>
                <div className="text-muted-foreground">الإجراء المقترح: {d.suggestedAction}</div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {searchOpen ? (
        <div className="flex items-center gap-2 rounded border bg-muted/20 px-2.5 py-1">
          <Search className="h-3.5 w-3.5 text-muted-foreground" />
          <Input
            ref={searchInputRef}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="ابحث داخل خلايا المصنفين (Ctrl+F)..."
            className="h-7 text-xs bg-background"
          />
          <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5" onClick={() => { setSearchTerm(""); setSearchOpen(false); }}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      ) : null}

      {/* Main Resizable Split Workspace */}
      <ResizablePanelGroup orientation="vertical" className="flex-1 min-h-0">
        {/* Top Side-by-Side Workbooks */}
        <ResizablePanel defaultSize={64} minSize={30}>
          <ResizablePanelGroup orientation="horizontal" className="h-full gap-1">
            <ResizablePanel defaultSize={50} minSize={25}>
              {renderGridPane("left")}
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel defaultSize={50} minSize={25}>
              {renderGridPane("right")}
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>

        <ResizableHandle withHandle />

        {/* Bottom Cell Diff Inspector + Unified Difference Navigator */}
        <ResizablePanel defaultSize={36} minSize={20}>
          <div className="flex h-full flex-col gap-1.5 pt-1.5">
            {/* Active Cell Diff Inspector Card */}
            {activeBadge ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-1.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-3">
                  <Badge variant="outline" className="font-mono">
                    {activeBadge.leftAddress ?? "—"} ↔ {activeBadge.rightAddress ?? "—"}
                  </Badge>
                  <span>
                    المرجع: <strong className="font-mono">{activeBadge.leftCell?.displayText ?? "—"}</strong>
                  </span>
                  <span>
                    المقارن: <strong className="font-mono">{activeBadge.rightCell?.displayText ?? "—"}</strong>
                  </span>
                  {activeBadge.numericDelta !== null ? (
                    <span className="font-mono font-semibold text-primary">
                      Δ {activeBadge.numericDelta > 0 ? `+${activeBadge.numericDelta}` : activeBadge.numericDelta}
                      {activeBadge.percentDelta !== null ? ` (${activeBadge.percentDelta.toFixed(1)}%)` : ""}
                    </span>
                  ) : null}
                  {activeBadge.financialImpact !== null ? (
                    <span className="font-mono text-amber-700 dark:text-amber-300">
                      الأثر المالي: {activeBadge.financialImpact.toLocaleString("en-US")} ر.س
                    </span>
                  ) : null}
                </div>
                {activeBadge.leftCell?.formula || activeBadge.rightCell?.formula ? (
                  <div className="font-mono text-[10px] text-muted-foreground" dir="ltr">
                    {activeBadge.leftCell?.formula ? `=${activeBadge.leftCell.formula.replace(/^=/, "")}` : "—"}
                    {" → "}
                    {activeBadge.rightCell?.formula ? `=${activeBadge.rightCell.formula.replace(/^=/, "")}` : "—"}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Unified Filter Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <div className="flex flex-wrap items-center gap-1">
                {FILTER_OPTIONS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setDiffFilter(f.id)}
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-[10px] font-medium border transition-colors",
                      diffFilter === f.id
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-muted/40 text-muted-foreground border-border hover:bg-muted",
                    )}
                  >
                    {f.label}
                  </button>
                ))}
                <Badge variant="outline" className="text-[10px] font-mono">
                  {filteredDiffs.length} / {alignment.diffItems.length}
                </Badge>
              </div>
              <Input
                value={diffSearch}
                onChange={(e) => setDiffSearch(e.target.value)}
                placeholder="تصفية قائمة الفروق..."
                className="h-6 w-48 text-[11px]"
              />
            </div>

            {/* Unified Difference List (All Results, No 100-Row Truncation) */}
            <div className="flex-1 overflow-auto rounded-md border">
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 bg-muted/90 backdrop-blur border-b text-muted-foreground">
                  <tr>
                    <th className="p-1.5 text-right font-semibold">الحالة</th>
                    <th className="p-1.5 text-right font-semibold">الورقة</th>
                    <th className="p-1.5 text-right font-semibold">الخلية</th>
                    <th className="p-1.5 text-right font-semibold">البند / العمود</th>
                    <th className="p-1.5 text-right font-semibold">القديم</th>
                    <th className="p-1.5 text-right font-semibold">الجديد</th>
                    <th className="p-1.5 text-right font-semibold">الفرق</th>
                    <th className="p-1.5 text-right font-semibold">قرار الدمج</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredDiffs.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-6 text-center text-muted-foreground">
                        {alignment.diffItems.length === 0
                          ? "الملفان متطابقان تماماً (0 فروق) — جميع الصفوف متاحة للتصفح بالأعلى."
                          : "لا توجد فروق مطابقة للفلتر المحدد."}
                      </td>
                    </tr>
                  ) : (
                    filteredDiffs.map((item) => {
                      const isResolved = resolvedIds.has(item.id);
                      return (
                        <tr
                          key={item.id}
                          onClick={() => handleJumpToDiff(item)}
                          className={cn(
                            "cursor-pointer hover:bg-muted/50 transition-colors",
                            item.slotIndex === selectedSlot && "bg-primary/10",
                          )}
                        >
                          <td className="p-1.5 whitespace-nowrap">
                            <span className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]", VISUAL_CELL_CLASS[item.visualKind])}>
                              <span className="font-bold">{item.symbol}</span>
                              {V3_DIFF_LABEL_AR[item.visualKind]}
                              {isResolved ? <Check className="h-3 w-3 text-emerald-600" /> : null}
                            </span>
                          </td>
                          <td className="p-1.5 font-mono text-muted-foreground">{item.sheetName}</td>
                          <td className="p-1.5 font-mono font-semibold" dir="ltr">{item.cellAddress}</td>
                          <td className="p-1.5 max-w-[180px] truncate">{item.itemLabel} · {item.colLabel}</td>
                          <td className="p-1.5 px-2.5 font-mono max-w-[140px] truncate">{item.oldValue || "—"}</td>
                          <td className="p-1.5 px-2.5 font-mono max-w-[140px] truncate">{item.newValue || "—"}</td>
                          <td className="p-1.5 font-mono font-semibold text-primary">
                            {item.numericDelta !== null
                              ? `${item.numericDelta > 0 ? `+${item.numericDelta}` : item.numericDelta}`
                              : item.financialImpact !== null
                                ? `${item.financialImpact.toLocaleString("en-US")} ر.س`
                                : "—"}
                          </td>
                          <td className="p-1.5 whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                variant={isResolved ? "secondary" : "outline"}
                                size="sm"
                                className="h-6 px-1.5 text-[10px] gap-1"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAcceptRightForDiff(item);
                                }}
                              >
                                <ArrowLeft className="h-3 w-3" />
                                {isResolved ? "معتمد" : "نقل"}
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
