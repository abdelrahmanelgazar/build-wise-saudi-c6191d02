import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  FileSpreadsheet,
  Link2,
  Link2Off,
  ListOrdered,
  Maximize2,
  Minimize2,
  Plus,
  Search,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { cn } from "@/lib/utils";
import { parseCellAddress } from "@/modules/boq-compare/engine/alignmentIndex";
import {
  buildMultiWorkbookAlignment,
  type MultiWorkbookAlignment,
  type MultiWorkbookDiffFlag,
  type MultiWorkbookDiffItem,
  type MultiWorkbookPaneConfig,
} from "@/modules/boq-compare/engine/multiWorkbookAlignment";
import {
  buildMultiDiffCsv,
  buildMultiDiffHtml,
  buildMultiDiffJson,
  buildMultiDiffXlsxBuffer,
  triggerBlobDownload,
  type MultiReportScope,
} from "@/modules/boq-compare/export/multiReportExport";
import type { LogicalFieldId, WorkbookColumnMapping } from "@/modules/boq-compare/types/config";
import { evaluateMultiPaneBudget, type CompareWorkerResponse } from "@/modules/boq-compare/workers/compare.worker";
import { CellComparisonCard } from "./cell-comparison-card";
import { ColumnMappingDialog } from "./column-mapping-dialog";
import { MultiDiffList } from "./multi-diff-list";
import {
  MultiWorkbookGridPane,
  type GridRowEntry,
  type RangeCoords,
} from "./multi-workbook-grid-pane";

declare global {
  interface Window {
    __comparePerf?: {
      parseMs: number;
      alignMs: number;
      firstRenderMs: number;
      exportMs: number;
    };
  }
}

export type MultiDiffFilterKind =
  | "all"
  | "diffs"
  | "value"
  | "formula"
  | "format"
  | "comment"
  | "added"
  | "missing"
  | "ambiguous"
  | "identical";

export type MultiReviewFilterKind = "all" | "reviewed" | "pending";

export interface MultiWorkbookWorkspaceProps {
  panes: MultiWorkbookPaneConfig[];
  referencePaneIdx: number;
  onSetReferencePane: (idx: number) => void;
  onMovePane: (idx: number, direction: "left" | "right") => void;
  onRemovePane: (id: string) => void;
  onChangePaneSheet: (id: string, sheetName: string) => void;
  onChangePaneKeyCols: (id: string, keyCols: number[]) => void;
  onChangePaneValueCol: (id: string, valueCol: number) => void;
  onChangePaneMapping?: (id: string, mapping: WorkbookColumnMapping) => void;
  onEmailReport?: (payload: {
    format: "csv" | "xlsx" | "html" | "json";
    content: string | ArrayBuffer;
    fileName: string;
    mimeType: string;
  }) => void;
  parseMs?: number;
  onAddFile: () => void;
  onLoadThreeFileDemo: () => void;
}

const DEFAULT_COL_WIDTH = 112;
const VIEWPORT_HEIGHT = 420;
const EMPTY_COL_WIDTHS: Record<number, number> = {};

const EMPTY_ALIGNMENT: MultiWorkbookAlignment = {
  slots: [],
  diffItems: [],
  paneRowToSlot: [],
  maxColsPerPane: [],
  logicalFields: [],
  resolvedMappings: [],
  confirmedDuplicateHeaders: true,
  duplicateHeaderWarnings: [],
  warnings: [],
  counters: {
    totalSlots: 0,
    identical: 0,
    modified: 0,
    added: 0,
    missing: 0,
    ambiguous: 0,
    totalDiffItems: 0,
    formulaDiffs: 0,
    formatDiffs: 0,
    commentDiffs: 0,
  },
  elapsedMs: 0,
};

function deriveColsFromMapping(
  pane: MultiWorkbookPaneConfig,
  mapping: WorkbookColumnMapping,
): { keyCols: number[]; valueCol: number; unitCol: number | null } {
  const mappedKeys = mapping.keyFields
    .map((f) => mapping.byField[f])
    .filter((c): c is number => typeof c === "number" && c >= 0);
  const keyCols = mappedKeys.length > 0 ? mappedKeys : pane.keyCols.length > 0 ? pane.keyCols : [0];
  const priceField = mapping.priceField ?? "unit_price";
  const mappedVal = mapping.byField[priceField];
  const valueCol = typeof mappedVal === "number" && mappedVal >= 0 ? mappedVal : pane.valueCol;
  const unitField = mapping.unitField ?? "unit";
  const mappedUnit = mapping.byField[unitField];
  const unitCol =
    mappedUnit !== undefined
      ? mappedUnit
      : pane.unitCol !== undefined
        ? pane.unitCol
        : null;
  return { keyCols, valueCol, unitCol };
}

export function MultiWorkbookWorkspace({
  panes,
  referencePaneIdx,
  onSetReferencePane,
  onMovePane,
  onRemovePane,
  onChangePaneSheet,
  onChangePaneKeyCols,
  onChangePaneValueCol,
  onChangePaneMapping,
  onEmailReport,
  parseMs = 0,
  onAddFile,
  onLoadThreeFileDemo,
}: MultiWorkbookWorkspaceProps) {
  const [syncVerticalScroll, setSyncVerticalScroll] = useState(true);
  const [syncHorizontalScroll, setSyncHorizontalScroll] = useState(true);
  const [syncSelection, setSyncSelection] = useState(true);
  const [originalRowOrder, setOriginalRowOrder] = useState(false);
  const [freezeRows, setFreezeRows] = useState(0);
  const [freezeCols, setFreezeCols] = useState(0);
  const [zoomPct, setZoomPct] = useState(100);
  const [rowHeightBase, setRowHeightBase] = useState(28);
  const [fullscreen, setFullscreen] = useState(false);

  const [diffFilter, setDiffFilter] = useState<MultiDiffFilterKind>("all");
  const [reviewFilter, setReviewFilter] = useState<MultiReviewFilterKind>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [jumpAddress, setJumpAddress] = useState("");

  const [selectedSlot, setSelectedSlot] = useState(0);
  const [selectedCol, setSelectedCol] = useState(0);
  const [selectedFieldId, setSelectedFieldId] = useState<string>("item_code");
  const [selectedDiffId, setSelectedDiffId] = useState<string | null>(null);
  const [rangeAnchor, setRangeAnchor] = useState<RangeCoords | null>(null);
  const [rangeEnd, setRangeEnd] = useState<RangeCoords | null>(null);
  const [activePaneIdx, setActivePaneIdx] = useState(0);

  const [visibleExtraIds, setVisibleExtraIds] = useState<string[]>([]);
  const [colWidthsByPane, setColWidthsByPane] = useState<Record<string, Record<number, number>>>({});
  const [localMappings, setLocalMappings] = useState<Record<string, WorkbookColumnMapping>>({});
  const [mappingModalPaneId, setMappingModalPaneId] = useState<string | null>(null);

  const [selectedDiffIds, setSelectedDiffIds] = useState<Set<string>>(() => new Set());
  const [reviewedDiffIds, setReviewedDiffIds] = useState<Set<string>>(() => new Set());
  const [exportScope, setExportScope] = useState<MultiReportScope>("all");

  const [workerAlignment, setWorkerAlignment] = useState<MultiWorkbookAlignment | null>(null);
  const [workerWarnings, setWorkerWarnings] = useState<string[]>([]);
  const [workerProgressPct, setWorkerProgressPct] = useState<number | null>(null);
  const [exportMs, setExportMs] = useState(0);
  const [firstRenderMs, setFirstRenderMs] = useState(0);
  const firstRenderMsRef = useRef(0);

  const scrollRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const diffScrollRef = useRef<HTMLDivElement | null>(null);
  const isSyncingRef = useRef(false);
  const programmaticScrollRef = useRef<Record<string, { top: number; left: number }>>({});
  const scrollRafRef = useRef<number | null>(null);
  const pendingSyncRef = useRef<{
    srcPaneId: string;
    srcPaneIdx: number;
    top: number;
    left: number;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const sessionIdRef = useRef(`session-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  const generationRef = useRef(0);
  const renderStartRef = useRef(performance.now());

  // Prune stale per-pane state & release references when panes are removed or closed
  useEffect(() => {
    if (panes.length === 0) {
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      pendingSyncRef.current = null;
      programmaticScrollRef.current = {};
      workerRef.current?.terminate();
      workerRef.current = null;
      scrollRefs.current = {};
      setWorkerAlignment(null);
      setWorkerWarnings([]);
      setLocalMappings({});
      setColWidthsByPane({});
      setSelectedDiffIds(new Set());
      setReviewedDiffIds(new Set());
      return;
    }
    const activeIds = new Set(panes.map((p) => p.id));
    for (const key of Object.keys(scrollRefs.current)) {
      if (!activeIds.has(key)) delete scrollRefs.current[key];
    }
    setLocalMappings((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => activeIds.has(k))) return prev;
      const next: Record<string, WorkbookColumnMapping> = {};
      for (const k of keys) if (activeIds.has(k)) next[k] = prev[k]!;
      return next;
    });
    setColWidthsByPane((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => activeIds.has(k))) return prev;
      const next: Record<string, Record<number, number>> = {};
      for (const k of keys) if (activeIds.has(k)) next[k] = prev[k]!;
      return next;
    });
  }, [panes]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      pendingSyncRef.current = null;
      programmaticScrollRef.current = {};
      workerRef.current?.terminate();
      workerRef.current = null;
      scrollRefs.current = {};
    };
  }, []);

  // Merge pane configs with local/external WorkbookColumnMapping (single source of truth!)
  const effectivePanes = useMemo<MultiWorkbookPaneConfig[]>(() => {
    return panes.map((pane) => {
      const mapping = pane.columnMapping ?? localMappings[pane.id];
      if (!mapping || mapping.sheetName !== pane.sheetName) return pane;
      const derived = deriveColsFromMapping(pane, mapping);
      return {
        ...pane,
        columnMapping: mapping,
        keyCols: derived.keyCols,
        valueCol: derived.valueCol,
        unitCol: derived.unitCol,
        ...(mapping.currency ? { currency: mapping.currency } : {}),
      };
    });
  }, [panes, localMappings]);

  // Evaluate session budgets before alignment (non-silent warning/rejection!)
  const budget = useMemo(() => evaluateMultiPaneBudget(effectivePanes), [effectivePanes]);

  const shouldUseWorker = useMemo(() => {
    if (typeof Worker === "undefined") return false;
    return budget.ok && (budget.maxRows >= 500 || budget.totalCells >= 6000);
  }, [budget]);

  // Synchronous alignment for test environments (Worker undefined) and responsive small sheets
  const syncAlignment = useMemo(() => {
    if (!budget.ok || effectivePanes.length === 0) return EMPTY_ALIGNMENT;
    if (shouldUseWorker) return null;
    return buildMultiWorkbookAlignment(effectivePanes, referencePaneIdx);
  }, [budget.ok, effectivePanes, referencePaneIdx, shouldUseWorker]);

  useEffect(() => {
    renderStartRef.current = performance.now();
    if (!budget.ok || effectivePanes.length === 0 || !shouldUseWorker) {
      setWorkerAlignment(null);
      setWorkerProgressPct(null);
      return;
    }

    generationRef.current += 1;
    const generation = generationRef.current;
    const sessionId = sessionIdRef.current;
    const jobId = `multi-${sessionId}-${generation}`;

    // Keep only the active sheet per pane when posting to worker; hydrate rowsByPane in O(1) on multi_done
    const activeSheets = effectivePanes.map(
      (p) => p.workbook.sheets.find((s) => s.name === p.sheetName) ?? p.workbook.sheets[0] ?? null,
    );
    const slimPanes: MultiWorkbookPaneConfig[] = effectivePanes.map((p, idx) => ({
      ...p,
      workbook: {
        ...p.workbook,
        sheets: activeSheets[idx] ? [activeSheets[idx]!] : [],
      },
    }));

    try {
      workerRef.current?.terminate();
      const w = new Worker(
        new URL("../../modules/boq-compare/workers/compare.worker.ts", import.meta.url),
        { type: "module" },
      );
      workerRef.current = w;
      const releaseWorker = () => {
        w.onmessage = null;
        w.onerror = null;
        w.terminate();
        if (workerRef.current === w) workerRef.current = null;
      };
      setWorkerProgressPct(5);

      w.onmessage = (ev: MessageEvent<CompareWorkerResponse>) => {
        const msg = ev.data;
        if (msg.sessionId !== sessionId || msg.generation !== generationRef.current) {
          return; // Drop stale superseded worker results!
        }
        if (msg.type === "progress") {
          setWorkerProgressPct(msg.pct);
        } else if (msg.type === "multi_done") {
          releaseWorker();
          for (const slot of msg.alignment.slots) {
            if (slot.rowIndicesByPane && slot.rowsByPane.length === 0) {
              slot.rowsByPane = slot.rowIndicesByPane.map((rIdx, pIdx) =>
                rIdx !== null ? activeSheets[pIdx]?.rows[rIdx] ?? null : null,
              );
            }
          }
          setWorkerAlignment(msg.alignment);
          setWorkerWarnings(msg.warnings);
          setWorkerProgressPct(null);
        } else if (msg.type === "error") {
          releaseWorker();
          setWorkerProgressPct(null);
          toast.error(msg.error);
        }
      };

      w.onerror = () => {
        releaseWorker();
        if (generation !== generationRef.current) return;
        setWorkerProgressPct(null);
        const fallback = buildMultiWorkbookAlignment(effectivePanes, referencePaneIdx);
        setWorkerAlignment(fallback);
      };

      w.postMessage({
        type: "align_multi",
        jobId,
        sessionId,
        generation,
        panes: slimPanes,
        referencePaneIdx,
      });
    } catch {
      const fallback = buildMultiWorkbookAlignment(effectivePanes, referencePaneIdx);
      setWorkerAlignment(fallback);
      setWorkerProgressPct(null);
    }

    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, [budget.ok, effectivePanes, referencePaneIdx, shouldUseWorker]);

  const alignment: MultiWorkbookAlignment = syncAlignment ?? workerAlignment ?? EMPTY_ALIGNMENT;

  // Reset renderStartRef whenever pane inputs change
  useEffect(() => {
    renderStartRef.current = performance.now();
  }, [effectivePanes, referencePaneIdx, budget.ok]);

  // Measure firstRenderMs ONLY when alignment/panes settle (never on exportMs/firstRenderMs updates!)
  useEffect(() => {
    if (effectivePanes.length === 0 || !budget.ok || alignment === EMPTY_ALIGNMENT) return;
    if (typeof performance !== "undefined" && typeof performance.mark === "function") {
      try {
        performance.mark("compare:align-done");
      } catch {
        // ignore in restricted environments
      }
    }
    const raf =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(() => {
            const renderDelta = Math.round((performance.now() - renderStartRef.current) * 100) / 100;
            firstRenderMsRef.current = renderDelta;
            setFirstRenderMs(renderDelta);
            if (typeof performance !== "undefined" && typeof performance.mark === "function") {
              try {
                performance.mark("compare:first-render");
              } catch {
                // ignore
              }
            }
            if (typeof window !== "undefined") {
              window.__comparePerf = {
                parseMs,
                alignMs: alignment.elapsedMs,
                firstRenderMs: renderDelta,
                exportMs: window.__comparePerf?.exportMs ?? 0,
              };
            }
          })
        : null;
    return () => {
      if (raf !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(raf);
      }
    };
  }, [effectivePanes, budget.ok, alignment, parseMs]);

  // Sync window.__comparePerf when exportMs or telemetry fields update (without touching firstRenderMs)
  useEffect(() => {
    if (effectivePanes.length === 0 || !budget.ok) return;
    if (typeof window !== "undefined") {
      window.__comparePerf = {
        parseMs,
        alignMs: alignment.elapsedMs,
        firstRenderMs: firstRenderMsRef.current || firstRenderMs,
        exportMs,
      };
    }
  }, [effectivePanes.length, budget.ok, parseMs, alignment.elapsedMs, firstRenderMs, exportMs]);

  // Visible 4 panes (reference pane is always pinned visible!)
  const visiblePaneEntries = useMemo(() => {
    const all = effectivePanes.map((pane, idx) => ({ pane, idx }));
    if (all.length <= 4) return all;
    const refEntry = all[Math.max(0, Math.min(all.length - 1, referencePaneIdx))]!;
    const others = all.filter((e) => e.idx !== refEntry.idx);
    const chosenExtras = others.filter((e) => visibleExtraIds.includes(e.pane.id)).slice(0, 3);
    if (chosenExtras.length < 3) {
      for (const o of others) {
        if (chosenExtras.length >= 3) break;
        if (!chosenExtras.some((x) => x.pane.id === o.pane.id)) chosenExtras.push(o);
      }
    }
    return [refEntry, ...chosenExtras];
  }, [effectivePanes, referencePaneIdx, visibleExtraIds]);

  const toggleVisibleExtraPane = (paneId: string) => {
    setVisibleExtraIds((prev) => {
      if (prev.includes(paneId)) return prev.filter((id) => id !== paneId);
      return [...prev.slice(-2), paneId];
    });
  };

  // Auto-reveal any hidden 5th+ pane when stepping to or clicking a diff where it differs!
  const revealDifferingHiddenPanes = useCallback(
    (item: MultiWorkbookDiffItem) => {
      if (effectivePanes.length <= 4) return;
      const refIdx = Math.max(0, Math.min(effectivePanes.length - 1, referencePaneIdx));
      const visibleSet = new Set(visiblePaneEntries.map((v) => v.pane.id));
      const hiddenDifferingIds: string[] = [];

      for (let p = 0; p < effectivePanes.length; p += 1) {
        if (p === refIdx) continue;
        const pId = effectivePanes[p]!.id;
        if (visibleSet.has(pId)) continue;
        const differs =
          item.displayValues[p] !== item.displayValues[refIdx] ||
          item.formulas[p] !== item.formulas[refIdx] ||
          item.formats[p] !== item.formats[refIdx] ||
          item.comments[p] !== item.comments[refIdx] ||
          item.status === "added" ||
          item.status === "missing";
        if (differs) {
          hiddenDifferingIds.push(pId);
        }
      }

      if (hiddenDifferingIds.length > 0) {
        setVisibleExtraIds((prev) => {
          const next = [...prev];
          for (const id of hiddenDifferingIds) {
            if (!next.includes(id)) {
              if (next.length >= 3) next.shift();
              next.push(id);
            }
          }
          return next;
        });
      }
    },
    [effectivePanes, referencePaneIdx, visiblePaneEntries],
  );

  const ROW_HEIGHT = Math.round(rowHeightBase * (zoomPct / 100));

  // Filter slots for the side-by-side grid
  const slotHasFlag = useMemo(() => {
    const map = new Map<number, Set<MultiWorkbookDiffFlag>>();
    for (const d of alignment.diffItems) {
      let set = map.get(d.slotIndex);
      if (!set) {
        set = new Set();
        map.set(d.slotIndex, set);
      }
      for (const f of d.flags ?? [d.kind]) set.add(f);
    }
    return map;
  }, [alignment.diffItems]);

  const slotReviewMatch = useMemo(() => {
    const bySlot = new Map<number, { anyReviewed: boolean; allReviewed: boolean }>();
    const itemsBySlot = new Map<number, MultiWorkbookDiffItem[]>();
    for (const d of alignment.diffItems) {
      const arr = itemsBySlot.get(d.slotIndex) ?? [];
      arr.push(d);
      itemsBySlot.set(d.slotIndex, arr);
    }
    for (const [sIdx, items] of itemsBySlot.entries()) {
      const anyReviewed = items.some((d) => reviewedDiffIds.has(d.id));
      const allReviewed = items.length > 0 && items.every((d) => reviewedDiffIds.has(d.id));
      bySlot.set(sIdx, { anyReviewed, allReviewed });
    }
    return bySlot;
  }, [alignment.diffItems, reviewedDiffIds]);

  const displayedSlots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return alignment.slots.filter((s) => {
      if (diffFilter === "diffs" && s.status === "identical") return false;
      if (diffFilter === "identical" && s.status !== "identical") return false;
      if (diffFilter === "ambiguous" && !s.needsManualReview) return false;
      if (
        diffFilter === "value" ||
        diffFilter === "formula" ||
        diffFilter === "format" ||
        diffFilter === "comment" ||
        diffFilter === "added" ||
        diffFilter === "missing"
      ) {
        const flags = slotHasFlag.get(s.slotIndex);
        if (!flags || !flags.has(diffFilter)) return false;
      }
      if (reviewFilter !== "all") {
        const rev = slotReviewMatch.get(s.slotIndex);
        if (reviewFilter === "reviewed" && !rev?.anyReviewed) return false;
        if (reviewFilter === "pending" && (!rev || rev.allReviewed)) return false;
      }
      if (q && !s.keyValue.toLowerCase().includes(q) && !s.itemLabel.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [alignment.slots, diffFilter, reviewFilter, searchQuery, slotHasFlag, slotReviewMatch]);

  // Filtered bottom unified diff list — ZERO 500-row truncation!
  const filteredDiffItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return alignment.diffItems.filter((d) => {
      if (diffFilter === "identical") return false;
      if (
        diffFilter === "value" ||
        diffFilter === "formula" ||
        diffFilter === "format" ||
        diffFilter === "comment" ||
        diffFilter === "added" ||
        diffFilter === "missing" ||
        diffFilter === "ambiguous"
      ) {
        const flags = d.flags ?? [d.kind];
        if (!flags.includes(diffFilter)) return false;
      }
      if (reviewFilter === "reviewed" && !reviewedDiffIds.has(d.id)) return false;
      if (reviewFilter === "pending" && reviewedDiffIds.has(d.id)) return false;
      if (q && !d.keyValue.toLowerCase().includes(q) && !d.itemLabel.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [alignment.diffItems, diffFilter, reviewFilter, reviewedDiffIds, searchQuery]);

  // Filter pill counters (using simultaneous flags so multi-flag cells count accurately)
  const flagCounts = useMemo(() => {
    const counts = {
      value: 0,
      formula: 0,
      format: 0,
      comment: 0,
      added: 0,
      missing: 0,
      ambiguous: 0,
    };
    for (const d of alignment.diffItems) {
      for (const f of d.flags ?? [d.kind]) {
        if (f in counts) counts[f as keyof typeof counts] += 1;
      }
    }
    return counts;
  }, [alignment.diffItems]);

  const slotIndexToDisplayPos = useMemo(() => {
    const map = new Map<number, number>();
    displayedSlots.forEach((s, i) => map.set(s.slotIndex, i));
    return map;
  }, [displayedSlots]);

  const activeOriginalSlotToPos = useMemo(() => {
    if (!originalRowOrder) return null;
    const activePane = effectivePanes[activePaneIdx] ?? effectivePanes[0];
    if (!activePane) return null;
    const sheet =
      activePane.workbook.sheets.find((s) => s.name === activePane.sheetName) ??
      activePane.workbook.sheets[0];
    if (!sheet) return null;
    const rawRows = [...sheet.rows].sort((a, b) => a.sourceRowIndex - b.sourceRowIndex);
    const rowToSlot = alignment.paneRowToSlot[activePaneIdx];
    const map = new Map<number, number>();
    rawRows.forEach((row, displayPos) => {
      const sIdx = rowToSlot?.get(row.sourceRowIndex) ?? displayPos;
      if (!map.has(sIdx)) map.set(sIdx, displayPos);
    });
    return map;
  }, [originalRowOrder, effectivePanes, activePaneIdx, alignment.paneRowToSlot]);

  const scrollAllToSlot = useCallback(
    (slotIdx: number) => {
      const displayPos =
        (originalRowOrder
          ? activeOriginalSlotToPos?.get(slotIdx)
          : slotIndexToDisplayPos.get(slotIdx)) ??
        slotIndexToDisplayPos.get(slotIdx) ??
        slotIdx;
      const scrollablePos = Math.max(0, displayPos - freezeRows);
      const top = Math.max(0, scrollablePos * ROW_HEIGHT - ROW_HEIGHT * 2);
      isSyncingRef.current = true;
      // Batch DOM reads before DOM writes
      const writes: Array<{ paneId: string; el: HTMLDivElement; top: number; left: number }> = [];
      for (const { pane } of visiblePaneEntries) {
        const el = scrollRefs.current[pane.id];
        if (!el) continue;
        const curTop = el.scrollTop;
        const targetTop =
          el.scrollHeight > el.clientHeight
            ? Math.min(top, Math.max(0, el.scrollHeight - el.clientHeight))
            : el.clientHeight > 0
              ? 0
              : top;
        if (Math.abs(curTop - targetTop) > 0.5) {
          writes.push({ paneId: pane.id, el, top: targetTop, left: el.scrollLeft });
        }
      }
      for (const w of writes) {
        programmaticScrollRef.current[w.paneId] = { top: w.top, left: w.left };
        w.el.scrollTop = w.top;
      }
      isSyncingRef.current = false;
    },
    [
      visiblePaneEntries,
      ROW_HEIGHT,
      slotIndexToDisplayPos,
      originalRowOrder,
      activeOriginalSlotToPos,
      freezeRows,
    ],
  );

  const selectDiffItemAndReveal = useCallback(
    (target: MultiWorkbookDiffItem) => {
      revealDifferingHiddenPanes(target);
      setSelectedDiffId(target.id);
      setSelectedSlot(target.slotIndex);
      setSelectedFieldId(target.fieldId);
      const activeCol = target.colIndices[activePaneIdx] ?? target.colIndex;
      if (activeCol !== null && activeCol !== undefined) {
        setSelectedCol(activeCol);
      }
      scrollAllToSlot(target.slotIndex);
    },
    [activePaneIdx, revealDifferingHiddenPanes, scrollAllToSlot],
  );

  const handleStepDiff = useCallback(
    (direction: "next" | "prev") => {
      if (filteredDiffItems.length === 0) return;
      const curIdx = filteredDiffItems.findIndex((d) => d.id === selectedDiffId);
      const nextIdx =
        curIdx === -1
          ? 0
          : direction === "next"
            ? (curIdx + 1) % filteredDiffItems.length
            : (curIdx - 1 + filteredDiffItems.length) % filteredDiffItems.length;
      const target = filteredDiffItems[nextIdx]!;
      selectDiffItemAndReveal(target);
      if (diffScrollRef.current) {
        diffScrollRef.current.scrollTop = Math.max(0, nextIdx * 30 - 30);
      }
    },
    [filteredDiffItems, selectDiffItemAndReveal, selectedDiffId],
  );

  const measureExport = async <T,>(fn: () => Promise<T> | T): Promise<T> => {
    const t0 = performance.now();
    const out = await fn();
    const dt = Math.round((performance.now() - t0) * 100) / 100;
    setExportMs(dt);
    if (typeof window !== "undefined") {
      window.__comparePerf = {
        parseMs,
        alignMs: alignment.elapsedMs,
        firstRenderMs: firstRenderMsRef.current || firstRenderMs,
        exportMs: dt,
      };
    }
    return out;
  };

  const getExportOptions = () => ({
    scope: exportScope,
    filteredItems: filteredDiffItems,
    selectedIds: selectedDiffIds,
    referencePaneIdx,
  });

  const downloadDifferencesCsv = async () => {
    await measureExport(() => {
      const csv = buildMultiDiffCsv(effectivePanes, alignment, getExportOptions());
      triggerBlobDownload(csv, "text/csv;charset=utf-8", "taqdiri-multi-differences.csv");
    });
    toast.success(`تم تصدير التقرير بصيغة CSV (${exportScope}).`);
  };

  const downloadDifferencesJson = async () => {
    await measureExport(() => {
      const json = buildMultiDiffJson(effectivePanes, alignment, getExportOptions());
      triggerBlobDownload(json, "application/json;charset=utf-8", "taqdiri-multi-differences.json");
    });
    toast.success(`تم تصدير التقرير بصيغة JSON (${exportScope}).`);
  };

  const downloadDifferencesHtml = async () => {
    await measureExport(() => {
      const html = buildMultiDiffHtml(effectivePanes, alignment, getExportOptions());
      triggerBlobDownload(html, "text/html;charset=utf-8", "taqdiri-multi-differences.html");
    });
    toast.success(`تم تصدير التقرير بصيغة HTML (${exportScope}).`);
  };

  const downloadDifferencesXlsx = async () => {
    await measureExport(async () => {
      const buf = await buildMultiDiffXlsxBuffer(effectivePanes, alignment, getExportOptions());
      triggerBlobDownload(
        buf,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "taqdiri-multi-differences.xlsx",
      );
    });
    toast.success(`تم تصدير التقرير بصيغة Excel (${exportScope}).`);
  };

  const handleOpenEmailModal = async () => {
    if (!onEmailReport) return;
    const buf = await buildMultiDiffXlsxBuffer(effectivePanes, alignment, getExportOptions());
    onEmailReport({
      format: "xlsx",
      content: buf,
      fileName: "taqdiri-multi-differences.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  };

  const registerScrollRef = useCallback((paneId: string, el: HTMLDivElement | null) => {
    if (el) scrollRefs.current[paneId] = el;
    else {
      delete scrollRefs.current[paneId];
      delete programmaticScrollRef.current[paneId];
    }
  }, []);

  // Imperative rAF-coalesced vertical & horizontal scroll sync (zero React state updates during scroll!)
  const handlePaneScroll = useCallback(
    (srcPaneId: string, srcPaneIdx: number, top: number, left: number) => {
      if ((!syncVerticalScroll && !syncHorizontalScroll) || isSyncingRef.current) {
        return;
      }
      const prog = programmaticScrollRef.current[srcPaneId];
      if (prog && Math.abs(prog.top - top) < 1 && Math.abs(prog.left - left) < 1) {
        delete programmaticScrollRef.current[srcPaneId];
        return;
      }
      delete programmaticScrollRef.current[srcPaneId];

      pendingSyncRef.current = { srcPaneId, srcPaneIdx, top, left };
      if (scrollRafRef.current !== null || typeof requestAnimationFrame !== "function") {
        return;
      }

      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const pending = pendingSyncRef.current;
        if (!pending) return;

        isSyncingRef.current = true;

        let srcFieldId: string | null = null;
        if (syncHorizontalScroll && pending.left > 0) {
          const srcWidths = colWidthsByPane[pending.srcPaneId] ?? EMPTY_COL_WIDTHS;
          let srcCol = 0;
          let acc = 0;
          const maxC = alignment.maxColsPerPane[pending.srcPaneIdx] ?? 20;
          for (let c = 0; c < maxC; c += 1) {
            const w = srcWidths[c] ?? DEFAULT_COL_WIDTH;
            if (acc + w * 0.5 >= pending.left) {
              srcCol = c;
              break;
            }
            acc += w;
            srcCol = c;
          }
          const srcMapping = alignment.resolvedMappings[pending.srcPaneIdx];
          if (srcMapping) {
            for (const [fId, cIdx] of Object.entries(srcMapping.byField)) {
              if (cIdx === srcCol) {
                srcFieldId = fId;
                break;
              }
            }
          }
        }

        // Phase 1: Batch ALL DOM reads before any DOM writes (prevents forced layout thrashing!)
        const plannedWrites: Array<{
          paneId: string;
          dst: HTMLDivElement;
          nextTop: number;
          nextLeft: number;
          writeTop: boolean;
          writeLeft: boolean;
        }> = [];

        for (const { pane, idx: dstPaneIdx } of visiblePaneEntries) {
          if (pane.id === pending.srcPaneId) continue;
          const dst = scrollRefs.current[pane.id];
          if (!dst) continue;

          const curTop = dst.scrollTop;
          const curLeft = dst.scrollLeft;
          let nextTop = curTop;
          let nextLeft = curLeft;
          let writeTop = false;
          let writeLeft = false;

          if (syncVerticalScroll) {
            const targetTop =
              dst.scrollHeight > dst.clientHeight
                ? Math.min(pending.top, Math.max(0, dst.scrollHeight - dst.clientHeight))
                : dst.clientHeight > 0
                  ? 0
                  : pending.top;
            if (Math.abs(curTop - targetTop) > 0.5) {
              nextTop = targetTop;
              writeTop = true;
            }
          }
          if (syncHorizontalScroll && (pending.left > 0 || curLeft > 0 || srcFieldId)) {
            const dstMapping = alignment.resolvedMappings[dstPaneIdx];
            const dstCol =
              srcFieldId && dstMapping ? dstMapping.byField[srcFieldId] : undefined;
            const hasMaxLeft = dst.scrollWidth > dst.clientWidth;
            const maxLeft = hasMaxLeft ? Math.max(0, dst.scrollWidth - dst.clientWidth) : Infinity;
            if (typeof dstCol === "number" && dstCol >= 0) {
              const dstWidths = colWidthsByPane[pane.id] ?? EMPTY_COL_WIDTHS;
              let targetLeft = 0;
              for (let c = 0; c < dstCol; c += 1) {
                targetLeft += dstWidths[c] ?? DEFAULT_COL_WIDTH;
              }
              const clampedLeft = Math.min(targetLeft, maxLeft);
              if (Math.abs(curLeft - clampedLeft) > 0.5) {
                nextLeft = clampedLeft;
                writeLeft = true;
              }
            } else {
              const clampedLeft = Math.min(pending.left, maxLeft);
              if (Math.abs(curLeft - clampedLeft) > 0.5) {
                nextLeft = clampedLeft;
                writeLeft = true;
              }
            }
          }

          if (writeTop || writeLeft) {
            plannedWrites.push({
              paneId: pane.id,
              dst,
              nextTop,
              nextLeft,
              writeTop,
              writeLeft,
            });
          }
        }

        // Phase 2: Batch ALL DOM writes together
        for (const w of plannedWrites) {
          programmaticScrollRef.current[w.paneId] = { top: w.nextTop, left: w.nextLeft };
          if (w.writeTop) w.dst.scrollTop = w.nextTop;
          if (w.writeLeft) w.dst.scrollLeft = w.nextLeft;
        }

        isSyncingRef.current = false;
      });
    },
    [
      visiblePaneEntries,
      syncVerticalScroll,
      syncHorizontalScroll,
      colWidthsByPane,
      alignment.maxColsPerPane,
      alignment.resolvedMappings,
    ],
  );

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseCellAddress(jumpAddress);
    if (!parsed) {
      toast.error("أدخل عنوان خلية صحيح مثل C15 أو E4.");
      return;
    }
    const mapped = alignment.paneRowToSlot[activePaneIdx]?.get(parsed.rowIndex);
    if (mapped !== undefined) {
      setSelectedSlot(mapped);
      setSelectedCol(parsed.colIndex);
      const rm = alignment.resolvedMappings[activePaneIdx];
      if (rm) {
        const foundField = Object.entries(rm.byField).find(([, c]) => c === parsed.colIndex)?.[0];
        if (foundField) setSelectedFieldId(foundField);
      }
      scrollAllToSlot(mapped);
      toast.success(`تم الانتقال إلى ${jumpAddress.toUpperCase()}`);
    } else {
      toast.info(`لم يُعثر على الصف ${parsed.rowIndex + 1} داخل اللوحة النشطة.`);
    }
  };

  // Single-source-of-truth mapping updates
  const applyUpdatedMapping = useCallback(
    (paneId: string, mapping: WorkbookColumnMapping) => {
      setLocalMappings((prev) => ({ ...prev, [paneId]: mapping }));
      const pane = panes.find((p) => p.id === paneId);
      if (pane) {
        const derived = deriveColsFromMapping(pane, mapping);
        onChangePaneKeyCols(paneId, derived.keyCols);
        onChangePaneValueCol(paneId, derived.valueCol);
      }
      onChangePaneMapping?.(paneId, mapping);
    },
    [panes, onChangePaneKeyCols, onChangePaneValueCol, onChangePaneMapping],
  );

  const toggleCompositeKey = useCallback(
    (paneId: string, paneIdx: number, colIdx: number) => {
      const pane = effectivePanes[paneIdx];
      if (!pane) return;
      const exists = pane.keyCols.includes(colIdx);
      const nextKeys = exists
        ? pane.keyCols.length > 1
          ? pane.keyCols.filter((c) => c !== colIdx)
          : pane.keyCols
        : [...pane.keyCols, colIdx];

      onChangePaneKeyCols(paneId, nextKeys);

      const baseMapping =
        pane.columnMapping ?? localMappings[paneId] ?? alignment.resolvedMappings[paneIdx];
      if (baseMapping) {
        const colToField = new Map<number, string>();
        for (const [fId, cIdx] of Object.entries(baseMapping.byField)) {
          if (typeof cIdx === "number" && cIdx >= 0 && !colToField.has(cIdx)) {
            colToField.set(cIdx, fId);
          }
        }
        const nextByField = { ...baseMapping.byField };
        const keyFields: LogicalFieldId[] = nextKeys.map((c) => {
          const existingField = colToField.get(c);
          if (existingField) return existingField as LogicalFieldId;
          const customId = `custom:col_${c}` as LogicalFieldId;
          nextByField[customId] = c;
          return customId;
        });
        const updated: WorkbookColumnMapping = {
          ...baseMapping,
          byField: nextByField,
          keyFields,
        };
        setLocalMappings((prev) => ({ ...prev, [paneId]: updated }));
        onChangePaneMapping?.(paneId, updated);
      }
    },
    [effectivePanes, localMappings, alignment.resolvedMappings, onChangePaneKeyCols, onChangePaneMapping],
  );

  const handleQuickValueColChange = useCallback(
    (paneId: string, paneIdx: number, colIdx: number) => {
      const pane = effectivePanes[paneIdx];
      if (!pane) return;
      onChangePaneValueCol(paneId, colIdx);
      const baseMapping =
        pane.columnMapping ?? localMappings[paneId] ?? alignment.resolvedMappings[paneIdx];
      if (baseMapping) {
        const existingField = Object.entries(baseMapping.byField).find(([, c]) => c === colIdx)?.[0];
        const priceField = (existingField ?? baseMapping.priceField ?? "unit_price") as LogicalFieldId;
        const updated: WorkbookColumnMapping = {
          ...baseMapping,
          byField: { ...baseMapping.byField, [priceField]: colIdx },
          priceField,
        };
        setLocalMappings((prev) => ({ ...prev, [paneId]: updated }));
        onChangePaneMapping?.(paneId, updated);
      }
    },
    [effectivePanes, localMappings, alignment.resolvedMappings, onChangePaneValueCol, onChangePaneMapping],
  );

  const handleResizeColumn = useCallback((paneId: string, colIdx: number, width: number) => {
    setColWidthsByPane((prev) => ({
      ...prev,
      [paneId]: { ...(prev[paneId] ?? {}), [colIdx]: width },
    }));
  }, []);

  const handleSelectCell = useCallback(
    (
      paneIdx: number,
      params: {
        slotIndex: number;
        rowPos: number;
        colIdx: number;
        fieldId: string;
        shiftKey: boolean;
      },
    ) => {
      const { slotIndex, rowPos, colIdx, fieldId, shiftKey } = params;
      if (shiftKey) {
        setRangeAnchor((prev) => {
          if (prev) return prev;
          const curPos = slotIndexToDisplayPos.get(selectedSlot) ?? 0;
          return { rowPos: curPos, colPos: selectedCol };
        });
        setRangeEnd({ rowPos, colPos: colIdx });
      } else {
        setRangeAnchor(null);
        setRangeEnd(null);
      }
      setActivePaneIdx(paneIdx);
      setSelectedSlot(slotIndex);
      setSelectedCol(colIdx);
      setSelectedFieldId(fieldId);
      setSelectedDiffId(null);
    },
    [slotIndexToDisplayPos, selectedSlot, selectedCol],
  );

  const handleStartDragRange = useCallback(
    (paneIdx: number, coords: RangeCoords, slotIndex: number, colIdx: number, fieldId: string) => {
      setActivePaneIdx(paneIdx);
      setSelectedSlot(slotIndex);
      setSelectedCol(colIdx);
      setSelectedFieldId(fieldId);
      setSelectedDiffId(null);
      setRangeAnchor(coords);
      setRangeEnd(coords);
    },
    [],
  );

  const handleHoverDragRange = useCallback(
    (coords: RangeCoords, slotIndex: number, colIdx: number, fieldId: string) => {
      setSelectedSlot(slotIndex);
      setSelectedCol(colIdx);
      setSelectedFieldId(fieldId);
      setRangeEnd(coords);
    },
    [],
  );

  const handleEndDragRange = useCallback(() => {}, []);

  const handleToggleSelectDiff = useCallback((diffId: string) => {
    setSelectedDiffIds((prev) => {
      const next = new Set(prev);
      if (next.has(diffId)) next.delete(diffId);
      else next.add(diffId);
      return next;
    });
  }, []);

  const handleToggleSelectAllFiltered = useCallback(() => {
    setSelectedDiffIds((prev) => {
      const allSelected =
        filteredDiffItems.length > 0 && filteredDiffItems.every((d) => prev.has(d.id));
      if (allSelected) return new Set();
      return new Set(filteredDiffItems.map((d) => d.id));
    });
  }, [filteredDiffItems]);

  const handleToggleReviewedDiff = useCallback((diffId: string) => {
    setReviewedDiffIds((prev) => {
      const next = new Set(prev);
      if (next.has(diffId)) next.delete(diffId);
      else next.add(diffId);
      return next;
    });
  }, []);

  const handleMappingDialogOpenChange = useCallback((open: boolean) => {
    if (!open) setMappingModalPaneId(null);
  }, []);

  const handleKeyDownPane = useCallback(
    (
      e: React.KeyboardEvent,
      paneIdx: number,
      entries: GridRowEntry[],
      visibleColIndices: number[],
      colToField: Map<number, string>,
    ) => {
    // Focus guard: never hijack keys when typing in input, select, textarea, or contentEditable!
    const targetEl = e.target as HTMLElement | null;
    const tag = targetEl?.tagName?.toUpperCase();
    if (
      tag === "INPUT" ||
      tag === "SELECT" ||
      tag === "TEXTAREA" ||
      targetEl?.isContentEditable
    ) {
      return;
    }

    if (e.key === "F8") {
      e.preventDefault();
      handleStepDiff(e.shiftKey ? "prev" : "next");
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      searchInputRef.current?.focus();
      return;
    }

    const curRowPos = Math.max(
      0,
      entries.findIndex((en) => en.slotIndex === selectedSlot),
    );
    const curColPos = Math.max(0, visibleColIndices.indexOf(selectedCol));

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      e.preventDefault();
      const anchor = rangeAnchor ?? { rowPos: curRowPos, colPos: selectedCol };
      const end = rangeEnd ?? { rowPos: curRowPos, colPos: selectedCol };
      const minR = Math.min(anchor.rowPos, end.rowPos);
      const maxR = Math.max(anchor.rowPos, end.rowPos);

      const startVisCol = Math.max(0, visibleColIndices.indexOf(anchor.colPos));
      const endVisCol = Math.max(0, visibleColIndices.indexOf(end.colPos));
      const minVC = Math.min(startVisCol, endVisCol);
      const maxVC = Math.max(startVisCol, endVisCol);

      const lines: string[] = [];
      for (let rPos = minR; rPos <= maxR; rPos += 1) {
        const entry = entries[rPos];
        const row = entry?.row;
        const vals: string[] = [];
        for (let vc = minVC; vc <= maxVC; vc += 1) {
          const ci = visibleColIndices[vc]!;
          const cell = row?.cells[ci];
          vals.push(
            cell?.formula
              ? `=${cell.formula.replace(/^=/, "")}`
              : cell?.displayText ?? "",
          );
        }
        lines.push(vals.join("\t"));
      }
      const cellCount = (maxR - minR + 1) * (maxVC - minVC + 1);
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(lines.join("\n"));
      }
      toast.success(`تم نسخ ${cellCount} خلية بصيغة TSV جاهزة للصق في Excel.`);
      return;
    }

    const moveTo = (nextRowPos: number, nextColIdx: number) => {
      const clampedR = Math.max(0, Math.min(entries.length - 1, nextRowPos));
      const entry = entries[clampedR];
      if (!entry) return;
      const nextField = colToField.get(nextColIdx) ?? `col:${nextColIdx}`;
      setActivePaneIdx(paneIdx);
      setSelectedSlot(entry.slotIndex);
      setSelectedCol(nextColIdx);
      setSelectedFieldId(nextField);
      setSelectedDiffId(null);
      setRangeAnchor(null);
      setRangeEnd(null);
      scrollAllToSlot(entry.slotIndex);
    };

    if ((e.ctrlKey || e.metaKey) && e.key === "Home") {
      e.preventDefault();
      moveTo(0, visibleColIndices[0] ?? 0);
    } else if ((e.ctrlKey || e.metaKey) && e.key === "End") {
      e.preventDefault();
      moveTo(entries.length - 1, visibleColIndices[visibleColIndices.length - 1] ?? 0);
    } else if (e.key === "Home") {
      e.preventDefault();
      moveTo(curRowPos, visibleColIndices[0] ?? 0);
    } else if (e.key === "End") {
      e.preventDefault();
      moveTo(curRowPos, visibleColIndices[visibleColIndices.length - 1] ?? 0);
    } else if (e.key === "ArrowDown" || e.key === "Enter") {
      e.preventDefault();
      moveTo(curRowPos + 1, selectedCol);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveTo(curRowPos - 1, selectedCol);
    } else if (e.key === "PageDown") {
      e.preventDefault();
      moveTo(curRowPos + 12, selectedCol);
    } else if (e.key === "PageUp") {
      e.preventDefault();
      moveTo(curRowPos - 12, selectedCol);
    } else if (e.key === "ArrowRight" || e.key === "Tab") {
      e.preventDefault();
      const nextCol = visibleColIndices[Math.min(visibleColIndices.length - 1, curColPos + 1)] ?? selectedCol;
      moveTo(curRowPos, nextCol);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prevCol = visibleColIndices[Math.max(0, curColPos - 1)] ?? selectedCol;
      moveTo(curRowPos, prevCol);
    }
  },
    [
      handleStepDiff,
      selectedSlot,
      selectedCol,
      rangeAnchor,
      rangeEnd,
      scrollAllToSlot,
    ],
  );

  if (panes.length === 0) {
    return (
      <div
        data-testid="multi-workbook-empty"
        className="rounded-lg border border-dashed p-8 text-center space-y-3 bg-card"
      >
        <FileSpreadsheet className="h-9 w-9 mx-auto text-primary/70" />
        <div className="text-sm font-bold">مساحة مقارنة المصنفات المتعددة (2–5+ مصنفات)</div>
        <p className="text-xs text-muted-foreground max-w-md mx-auto">
          أضف ملفين أو أكثر (يعرض حتى 4 مصنفات متجاورة مع التبديل التلقائي والكشف التفاعلي لبقية المصنفات)
          بمزامنة التمرير والتحديد وتعيين الأعمدة المنطقي ومقارنة القيم والمعادلات.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button size="sm" onClick={onAddFile}>
            <Plus className="h-3.5 w-3.5 ms-1" />
            إضافة مصنف Excel
          </Button>
          <Button size="sm" variant="outline" onClick={onLoadThreeFileDemo}>
            جرّب مثال 3 مصنفات
          </Button>
        </div>
      </div>
    );
  }

  const modalPaneIdx = mappingModalPaneId
    ? effectivePanes.findIndex((p) => p.id === mappingModalPaneId)
    : -1;
  const modalPane = modalPaneIdx >= 0 ? effectivePanes[modalPaneIdx]! : null;
  const modalSheet = modalPane
    ? modalPane.workbook.sheets.find((s) => s.name === modalPane.sheetName) ?? modalPane.workbook.sheets[0] ?? null
    : null;
  const modalMapping =
    modalPane && modalPaneIdx >= 0
      ? modalPane.columnMapping ?? alignment.resolvedMappings[modalPaneIdx] ?? null
      : null;

  const activeDiffItem =
    alignment.diffItems.find((d) => d.id === selectedDiffId) ??
    alignment.diffItems.find(
      (d) => d.slotIndex === selectedSlot && d.fieldId === selectedFieldId,
    ) ??
    null;

  const combinedWarnings = Array.from(
    new Set([...budget.warnings, ...workerWarnings, ...alignment.warnings]),
  );

  return (
    <div
      data-testid="multi-workbook-workspace"
      data-perf-parse-ms={parseMs}
      data-perf-align-ms={alignment.elapsedMs}
      data-perf-first-render-ms={firstRenderMs}
      data-perf-export-ms={exportMs}
      className={cn(
        "flex flex-col gap-2",
        fullscreen && "fixed inset-0 z-50 bg-background p-3 overflow-hidden",
      )}
    >
      {/* Budget Rejection Banner (HARD_ROW_TARGET_LIMIT / MAX_SESSION_CELL_BUDGET) */}
      {!budget.ok && budget.error ? (
        <div
          role="alert"
          data-testid="budget-error-banner"
          className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-xs text-destructive flex items-center gap-2 font-medium"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{budget.error}</span>
        </div>
      ) : null}

      {/* Non-silent Warnings (SOFT_ROW_WARNING_LIMIT / Duplicate Headers) */}
      {combinedWarnings.length > 0 ? (
        <div
          role="status"
          data-testid="budget-warning-banner"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-900 dark:text-amber-200 space-y-0.5"
        >
          {combinedWarnings.map((w, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      ) : null}

      {/* Unified Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="default" className="h-7 text-[11px]" onClick={onAddFile}>
            <Plus className="h-3.5 w-3.5 ms-1" />
            إضافة ملف ({panes.length} محمّل)
          </Button>
          <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={onLoadThreeFileDemo}>
            مثال 3 ملفات
          </Button>

          {/* Independent Vertical & Horizontal Scroll Sync Toggles */}
          <Button
            size="sm"
            variant={syncVerticalScroll ? "secondary" : "ghost"}
            className="h-7 text-[11px]"
            data-testid="toggle-sync-vertical"
            onClick={() => setSyncVerticalScroll((v) => !v)}
          >
            {syncVerticalScroll ? <Link2 className="h-3.5 w-3.5 ms-1" /> : <Link2Off className="h-3.5 w-3.5 ms-1" />}
            تمرير رأسي
          </Button>
          <Button
            size="sm"
            variant={syncHorizontalScroll ? "secondary" : "ghost"}
            className="h-7 text-[11px]"
            data-testid="toggle-sync-horizontal"
            onClick={() => setSyncHorizontalScroll((v) => !v)}
          >
            <ArrowLeftRight className="h-3.5 w-3.5 ms-1" />
            تمرير أفقي
          </Button>
          <Button
            size="sm"
            variant={syncSelection ? "secondary" : "ghost"}
            className="h-7 text-[11px]"
            data-testid="toggle-sync-selection"
            onClick={() => setSyncSelection((v) => !v)}
          >
            مزامنة التحديد
          </Button>
          <Button
            size="sm"
            variant={originalRowOrder ? "secondary" : "ghost"}
            className="h-7 text-[11px]"
            data-testid="toggle-original-row-order"
            onClick={() => setOriginalRowOrder((v) => !v)}
            title="التبديل بين المحاذاة وترتيب الصفوف الأصلي لكل مصنف"
          >
            <ListOrdered className="h-3.5 w-3.5 ms-1" />
            {originalRowOrder ? "ترتيب أصلي" : "صفوف محاذاة"}
          </Button>

          {/* Prev / Next Diff */}
          <div className="inline-flex items-center rounded border bg-background">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-1.5"
              title="الاختلاف السابق (Shift+F8)"
              data-testid="prev-diff-btn"
              onClick={() => handleStepDiff("prev")}
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-1.5"
              title="الاختلاف التالي (F8)"
              data-testid="next-diff-btn"
              onClick={() => handleStepDiff("next")}
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </Button>
          </div>

          {/* Freeze Rows / Freeze Cols */}
          <label className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
            <span>تجميد صفوف:</span>
            <select
              aria-label="تجميد صفوف"
              data-testid="freeze-rows-select"
              value={freezeRows}
              onChange={(e) => setFreezeRows(Number(e.target.value))}
              className="h-7 rounded border bg-background px-1 text-[11px] text-foreground"
            >
              <option value={0}>0</option>
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
            </select>
          </label>
          <label className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
            <span>تجميد أعمدة:</span>
            <select
              aria-label="تجميد أعمدة"
              data-testid="freeze-cols-select"
              value={freezeCols}
              onChange={(e) => setFreezeCols(Number(e.target.value))}
              className="h-7 rounded border bg-background px-1 text-[11px] text-foreground"
            >
              <option value={0}>0</option>
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
            </select>
          </label>

          <select
            aria-label="ارتفاع الصف"
            className="h-7 rounded border bg-background px-1.5 text-[11px]"
            value={rowHeightBase}
            onChange={(e) => setRowHeightBase(Number(e.target.value))}
          >
            <option value={24}>مضغوط (24px)</option>
            <option value={28}>عادي (28px)</option>
            <option value={36}>واسع (36px)</option>
          </select>

          <div className="inline-flex items-center rounded border bg-background">
            <button
              type="button"
              className="px-1.5 py-1 hover:bg-muted"
              onClick={() => setZoomPct((z) => Math.max(80, z - 10))}
              title="تصغير"
            >
              <ZoomOut className="h-3 w-3" />
            </button>
            <span className="px-1.5 font-mono text-[10px]">{zoomPct}%</span>
            <button
              type="button"
              className="px-1.5 py-1 hover:bg-muted"
              onClick={() => setZoomPct((z) => Math.min(130, z + 10))}
              title="تكبير"
            >
              <ZoomIn className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <Search className="h-3 w-3 absolute start-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث في البنود (Ctrl+F)"
              data-testid="workspace-search-input"
              className="h-7 w-40 ps-7 text-[11px]"
            />
          </div>
          <form onSubmit={handleJumpSubmit} className="inline-flex items-center gap-1">
            <Input
              value={jumpAddress}
              onChange={(e) => setJumpAddress(e.target.value)}
              placeholder="C15"
              data-testid="workspace-jump-input"
              className="h-7 w-24 font-mono text-[11px]"
              dir="ltr"
            />
            <Button size="sm" type="submit" variant="outline" className="h-7 text-[11px] px-2">
              انتقال
            </Button>
          </form>
          {workerProgressPct !== null ? (
            <Badge variant="secondary" className="font-mono text-[10px]">
              Worker {workerProgressPct}%
            </Badge>
          ) : null}
          <Badge variant="outline" className="font-mono text-[10px]">
            {alignment.elapsedMs}ms
          </Badge>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2"
            onClick={() => setFullscreen((v) => !v)}
            title={fullscreen ? "إنهاء ملء الشاشة" : "ملء الشاشة"}
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>

      {/* Switcher bar when 5+ workbooks are loaded */}
      {effectivePanes.length > 4 && (
        <div
          data-testid="five-plus-switcher"
          className="flex flex-wrap items-center gap-1.5 rounded border bg-muted/30 px-2.5 py-1 text-[10px]"
        >
          <span className="font-semibold text-muted-foreground">
            المصنفات المحمّلة ({effectivePanes.length}) — يعرض 4 في نفس الوقت:
          </span>
          {effectivePanes.map((p, idx) => {
            const isRef = idx === referencePaneIdx;
            const isShown = visiblePaneEntries.some((v) => v.pane.id === p.id);
            return (
              <button
                key={p.id}
                type="button"
                data-testid={`switcher-pane-${idx}`}
                disabled={isRef}
                onClick={() => toggleVisibleExtraPane(p.id)}
                className={cn(
                  "px-2 py-0.5 rounded border font-mono transition-colors",
                  isRef && "bg-primary text-primary-foreground border-primary font-bold",
                  !isRef && isShown && "bg-background border-primary/60 text-foreground font-semibold",
                  !isRef && !isShown && "bg-transparent border-border text-muted-foreground hover:bg-muted",
                )}
                dir="ltr"
              >
                {p.workbook.fileName}
                {isRef ? " ★" : isShown ? "" : " (مخفي)"}
              </button>
            );
          })}
        </div>
      )}

      {/* Filter Pills + Review Status Filter + shown / total counters */}
      <div
        data-testid="workspace-filters"
        className="flex flex-wrap items-center gap-1.5 text-[11px]"
      >
        {(
          [
            ["all", `الكل (${alignment.counters.totalSlots})`],
            ["diffs", `المختلفة (${alignment.counters.modified + alignment.counters.added + alignment.counters.missing})`],
            ["value", `القيم (${flagCounts.value})`],
            ["formula", `المعادلات (${flagCounts.formula})`],
            ["format", `التنسيقات (${flagCounts.format})`],
            ["comment", `التعليقات (${flagCounts.comment})`],
            ["added", `المضاف (${flagCounts.added})`],
            ["missing", `المفقود (${flagCounts.missing})`],
            ["ambiguous", `مراجعة يدوية (${flagCounts.ambiguous})`],
            ["identical", `المتطابقة (${alignment.counters.identical})`],
          ] as Array<[MultiDiffFilterKind, string]>
        ).map(([key, label]) => (
          <Button
            key={key}
            size="sm"
            variant={diffFilter === key ? "default" : "outline"}
            className="h-6 text-[10px] px-2"
            data-testid={`filter-pill-${key}`}
            onClick={() => setDiffFilter(key)}
          >
            {label}
          </Button>
        ))}

        <select
          aria-label="حالة المراجعة"
          data-testid="review-status-filter"
          value={reviewFilter}
          onChange={(e) => setReviewFilter(e.target.value as MultiReviewFilterKind)}
          className="h-6 rounded border bg-background px-1.5 text-[10px]"
        >
          <option value="all">المراجعة: الكل</option>
          <option value="pending">قيد المراجعة</option>
          <option value="reviewed">تمت المراجعة</option>
        </select>

        <span
          data-testid="shown-total-counter"
          className="text-[10px] text-muted-foreground ms-auto font-mono"
        >
          المعروض: {filteredDiffItems.length} / {alignment.counters.totalDiffItems} فرق · صفوف:{" "}
          {displayedSlots.length} / {alignment.counters.totalSlots}
        </span>
      </div>

      {/* Side-by-Side 2 / 3 / 4 Synchronized Excel Panes */}
      <div className={cn("rounded-lg border overflow-hidden", fullscreen ? "flex-1 min-h-0" : "h-[480px]")}>
        <ResizablePanelGroup orientation="horizontal" className="h-full">
          {visiblePaneEntries.map(({ pane, idx: paneIdx }, visiblePos) => {
            const sheet =
              pane.workbook.sheets.find((s) => s.name === pane.sheetName) ??
              pane.workbook.sheets[0];
            const resolvedMapping = alignment.resolvedMappings[paneIdx] ?? pane.columnMapping;

            return (
              <React.Fragment key={pane.id}>
                {visiblePos > 0 && <ResizableHandle withHandle />}
                <ResizablePanel defaultSize={Math.round(100 / visiblePaneEntries.length)} minSize={18}>
                  <MultiWorkbookGridPane
                    pane={pane}
                    paneIdx={paneIdx}
                    totalPanes={effectivePanes.length}
                    isReference={paneIdx === referencePaneIdx}
                    isActivePane={activePaneIdx === paneIdx}
                    sheet={sheet}
                    resolvedMapping={resolvedMapping}
                    alignment={alignment}
                    displayedSlots={displayedSlots}
                    originalRowOrder={originalRowOrder}
                    syncSelection={syncSelection}
                    selectedSlot={selectedSlot}
                    selectedCol={selectedCol}
                    selectedFieldId={selectedFieldId}
                    rangeAnchor={rangeAnchor}
                    rangeEnd={rangeEnd}
                    freezeRows={freezeRows}
                    freezeCols={freezeCols}
                    rowHeight={ROW_HEIGHT}
                    viewportHeight={VIEWPORT_HEIGHT}
                    colWidths={colWidthsByPane[pane.id] ?? EMPTY_COL_WIDTHS}
                    registerScrollRef={registerScrollRef}
                    onScrollPane={handlePaneScroll}
                    onFocusPane={setActivePaneIdx}
                    onSetReferencePane={onSetReferencePane}
                    onMovePane={onMovePane}
                    onRemovePane={onRemovePane}
                    onOpenMappingModal={setMappingModalPaneId}
                    onChangeSheet={onChangePaneSheet}
                    onToggleKeyCol={toggleCompositeKey}
                    onChangeValueCol={handleQuickValueColChange}
                    onResizeColumn={handleResizeColumn}
                    onSelectCell={handleSelectCell}
                    onStartDragRange={handleStartDragRange}
                    onHoverDragRange={handleHoverDragRange}
                    onEndDragRange={handleEndDragRange}
                    onKeyDownPane={handleKeyDownPane}
                  />
                </ResizablePanel>
              </React.Fragment>
            );
          })}
        </ResizablePanelGroup>
      </div>

      {/* Detailed Cell Comparison Card */}
      <CellComparisonCard
        panes={effectivePanes}
        alignment={alignment}
        referencePaneIdx={referencePaneIdx}
        selectedSlot={selectedSlot}
        selectedFieldId={selectedFieldId}
        selectedDiffItem={activeDiffItem}
      />

      {/* Virtualized Bottom Unified Cell-Level Difference List (ZERO truncation!) */}
      <MultiDiffList
        panes={effectivePanes}
        referencePaneIdx={referencePaneIdx}
        allDiffCount={alignment.counters.totalDiffItems}
        filteredDiffItems={filteredDiffItems}
        selectedSlot={selectedSlot}
        selectedCol={selectedCol}
        selectedFieldId={selectedFieldId}
        selectedDiffId={selectedDiffId}
        selectedDiffIds={selectedDiffIds}
        reviewedDiffIds={reviewedDiffIds}
        exportScope={exportScope}
        onChangeExportScope={setExportScope}
        onSelectDiffItem={selectDiffItemAndReveal}
        onToggleSelectDiff={handleToggleSelectDiff}
        onToggleSelectAllFiltered={handleToggleSelectAllFiltered}
        onToggleReviewedDiff={handleToggleReviewedDiff}
        onExportCsv={downloadDifferencesCsv}
        onExportXlsx={downloadDifferencesXlsx}
        onExportHtml={downloadDifferencesHtml}
        onExportJson={downloadDifferencesJson}
        onOpenEmailReport={onEmailReport ? handleOpenEmailModal : undefined}
        scrollContainerRef={diffScrollRef}
      />

      {/* Independent Column Mapping Modal per Workbook */}
      <ColumnMappingDialog
        open={mappingModalPaneId !== null}
        onOpenChange={handleMappingDialogOpenChange}
        pane={modalPane}
        sheet={modalSheet}
        initialMapping={modalMapping}
        onSave={applyUpdatedMapping}
      />
    </div>
  );
}
