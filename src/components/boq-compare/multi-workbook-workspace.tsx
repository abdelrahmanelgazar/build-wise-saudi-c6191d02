import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  FileSpreadsheet,
  Link2,
  Link2Off,
  Maximize2,
  Minimize2,
  Pin,
  Plus,
  Search,
  Trash2,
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
import { colIndexToLetter, parseCellAddress } from "@/modules/boq-compare/engine/alignmentIndex";
import {
  buildMultiWorkbookAlignment,
  type MultiWorkbookPaneConfig,
  type MultiWorkbookSlotStatus,
} from "@/modules/boq-compare/engine/multiWorkbookAlignment";

export interface MultiWorkbookWorkspaceProps {
  panes: MultiWorkbookPaneConfig[];
  referencePaneIdx: number;
  onSetReferencePane: (idx: number) => void;
  onMovePane: (idx: number, direction: "left" | "right") => void;
  onRemovePane: (id: string) => void;
  onChangePaneSheet: (id: string, sheetName: string) => void;
  onChangePaneKeyCols: (id: string, keyCols: number[]) => void;
  onChangePaneValueCol: (id: string, valueCol: number) => void;
  onAddFile: () => void;
  onLoadThreeFileDemo: () => void;
}

const STATUS_BADGE: Record<MultiWorkbookSlotStatus, { label: string; cls: string }> = {
  identical: { label: "متطابق", cls: "bg-muted text-muted-foreground" },
  modified: { label: "مختلف", cls: "bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30" },
  added: { label: "مضاف", cls: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30" },
  missing: { label: "مفقود", cls: "bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/30" },
  ambiguous: { label: "مراجعة يدوية", cls: "bg-purple-500/15 text-purple-800 dark:text-purple-300 border-purple-500/30" },
};

export function MultiWorkbookWorkspace({
  panes,
  referencePaneIdx,
  onSetReferencePane,
  onMovePane,
  onRemovePane,
  onChangePaneSheet,
  onChangePaneKeyCols,
  onChangePaneValueCol,
  onAddFile,
  onLoadThreeFileDemo,
}: MultiWorkbookWorkspaceProps) {
  const [syncScroll, setSyncScroll] = useState(true);
  const [syncSelection, setSyncSelection] = useState(true);
  const [zoomPct, setZoomPct] = useState(100);
  const [rowHeightBase, setRowHeightBase] = useState(28);
  const [fullscreen, setFullscreen] = useState(false);
  const [diffFilter, setDiffFilter] = useState<"all" | "diffs" | "identical" | "ambiguous">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [jumpAddress, setJumpAddress] = useState("");
  const [selectedSlot, setSelectedSlot] = useState(0);
  const [selectedCol, setSelectedCol] = useState(0);
  const [activePaneIdx, setActivePaneIdx] = useState(0);
  const [paneScrollTops, setPaneScrollTops] = useState<Record<string, number>>({});

  const scrollRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const isSyncingRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const alignment = useMemo(
    () => buildMultiWorkbookAlignment(panes, referencePaneIdx),
    [panes, referencePaneIdx],
  );

  const ROW_HEIGHT = Math.round(rowHeightBase * (zoomPct / 100));
  const viewportHeight = 420;
  const overscan = 10;

  const displayedSlots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return alignment.slots.filter((s) => {
      if (diffFilter === "diffs" && s.status === "identical") return false;
      if (diffFilter === "identical" && s.status !== "identical") return false;
      if (diffFilter === "ambiguous" && !s.needsManualReview) return false;
      if (q && !s.keyValue.toLowerCase().includes(q) && !s.itemLabel.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [alignment.slots, diffFilter, searchQuery]);

  const slotIndexToDisplayPos = useMemo(() => {
    const map = new Map<number, number>();
    displayedSlots.forEach((s, i) => map.set(s.slotIndex, i));
    return map;
  }, [displayedSlots]);

  const scrollAllToSlot = useCallback(
    (slotIdx: number) => {
      const displayPos = slotIndexToDisplayPos.get(slotIdx) ?? slotIdx;
      const top = Math.max(0, displayPos * ROW_HEIGHT - ROW_HEIGHT * 2);
      const next: Record<string, number> = {};
      for (const p of panes) {
        next[p.id] = top;
        const el = scrollRefs.current[p.id];
        if (el) el.scrollTop = top;
      }
      setPaneScrollTops(next);
    },
    [panes, ROW_HEIGHT, slotIndexToDisplayPos],
  );

  const handlePaneScroll = useCallback(
    (paneId: string) => {
      const src = scrollRefs.current[paneId];
      if (!src) return;
      const top = src.scrollTop;
      const left = src.scrollLeft;

      if (!syncScroll || isSyncingRef.current) {
        setPaneScrollTops((prev) => ({ ...prev, [paneId]: top }));
        return;
      }

      isSyncingRef.current = true;
      const next: Record<string, number> = {};
      for (const p of panes) {
        next[p.id] = top;
        if (p.id !== paneId) {
          const dst = scrollRefs.current[p.id];
          if (dst) {
            dst.scrollTop = top;
            dst.scrollLeft = left;
          }
        }
      }
      setPaneScrollTops(next);
      requestAnimationFrame(() => {
        isSyncingRef.current = false;
      });
    },
    [panes, syncScroll],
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
      scrollAllToSlot(mapped);
      toast.success(`تم الانتقال إلى ${jumpAddress.toUpperCase()}`);
    } else {
      toast.info(`لم يُعثر على الصف ${parsed.rowIndex + 1} داخل اللوحة النشطة.`);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent, paneIdx: number) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      searchInputRef.current?.focus();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      const slot = alignment.slots[selectedSlot];
      const cell = slot?.rowsByPane[paneIdx]?.cells[selectedCol];
      if (cell) {
        void navigator.clipboard.writeText(cell.formula ? `=${cell.formula.replace(/^=/, "")}` : cell.displayText);
        toast.success(`تم نسخ ${cell.address}`);
      }
      return;
    }
    const curPos = slotIndexToDisplayPos.get(selectedSlot) ?? 0;
    if (e.key === "ArrowDown" || e.key === "Enter") {
      e.preventDefault();
      const next = displayedSlots[Math.min(displayedSlots.length - 1, curPos + 1)];
      if (next) {
        setSelectedSlot(next.slotIndex);
        scrollAllToSlot(next.slotIndex);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = displayedSlots[Math.max(0, curPos - 1)];
      if (prev) {
        setSelectedSlot(prev.slotIndex);
        scrollAllToSlot(prev.slotIndex);
      }
    } else if (e.key === "PageDown") {
      e.preventDefault();
      const next = displayedSlots[Math.min(displayedSlots.length - 1, curPos + 12)];
      if (next) {
        setSelectedSlot(next.slotIndex);
        scrollAllToSlot(next.slotIndex);
      }
    } else if (e.key === "PageUp") {
      e.preventDefault();
      const prev = displayedSlots[Math.max(0, curPos - 12)];
      if (prev) {
        setSelectedSlot(prev.slotIndex);
        scrollAllToSlot(prev.slotIndex);
      }
    } else if (e.key === "ArrowRight" || e.key === "Tab") {
      e.preventDefault();
      setSelectedCol((c) => c + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      setSelectedCol((c) => Math.max(0, c - 1));
    }
  };

  if (panes.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-8 text-center space-y-3 bg-card">
        <FileSpreadsheet className="h-9 w-9 mx-auto text-primary/70" />
        <div className="text-sm font-bold">مساحة مقارنة المصنفات المتعددة (2–4 مصنفات متجاورة)</div>
        <p className="text-xs text-muted-foreground max-w-md mx-auto">
          أضف ملفين أو ثلاثة أو أربعة مصنفات Excel لعرضها جنبًا إلى جنب مع مزامنة التمرير والتحديد
          وقائمة الاختلافات الموحدة.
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

  return (
    <div
      className={cn(
        "flex flex-col gap-2",
        fullscreen && "fixed inset-0 z-50 bg-background p-3 overflow-hidden",
      )}
    >
      {/* Unified V3.2 Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="default" className="h-7 text-[11px]" onClick={onAddFile}>
            <Plus className="h-3.5 w-3.5 ms-1" />
            إضافة ملف ({panes.length}/4)
          </Button>
          <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={onLoadThreeFileDemo}>
            مثال 3 ملفات
          </Button>
          <Button
            size="sm"
            variant={syncScroll ? "secondary" : "ghost"}
            className="h-7 text-[11px]"
            onClick={() => setSyncScroll((v) => !v)}
          >
            {syncScroll ? <Link2 className="h-3.5 w-3.5 ms-1" /> : <Link2Off className="h-3.5 w-3.5 ms-1" />}
            مزامنة التمرير
          </Button>
          <Button
            size="sm"
            variant={syncSelection ? "secondary" : "ghost"}
            className="h-7 text-[11px]"
            onClick={() => setSyncSelection((v) => !v)}
          >
            مزامنة التحديد
          </Button>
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
              className="h-7 w-40 ps-7 text-[11px]"
            />
          </div>
          <form onSubmit={handleJumpSubmit} className="inline-flex items-center gap-1">
            <Input
              value={jumpAddress}
              onChange={(e) => setJumpAddress(e.target.value)}
              placeholder="C15"
              className="h-7 w-24 font-mono text-[11px]"
              dir="ltr"
            />
            <Button size="sm" type="submit" variant="outline" className="h-7 text-[11px] px-2">
              انتقال
            </Button>
          </form>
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

      {/* Counters / Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <Button
          size="sm"
          variant={diffFilter === "all" ? "default" : "outline"}
          className="h-6 text-[10px] px-2"
          onClick={() => setDiffFilter("all")}
        >
          الكل ({alignment.counters.totalSlots})
        </Button>
        <Button
          size="sm"
          variant={diffFilter === "diffs" ? "default" : "outline"}
          className="h-6 text-[10px] px-2"
          onClick={() => setDiffFilter("diffs")}
        >
          المختلفة ({alignment.counters.modified + alignment.counters.added + alignment.counters.missing})
        </Button>
        <Button
          size="sm"
          variant={diffFilter === "identical" ? "default" : "outline"}
          className="h-6 text-[10px] px-2"
          onClick={() => setDiffFilter("identical")}
        >
          المتطابقة ({alignment.counters.identical})
        </Button>
        <Button
          size="sm"
          variant={diffFilter === "ambiguous" ? "default" : "outline"}
          className="h-6 text-[10px] px-2"
          onClick={() => setDiffFilter("ambiguous")}
        >
          مراجعة يدوية ({alignment.counters.ambiguous})
        </Button>
      </div>

      {/* Side-by-Side 2 / 3 / 4 Excel Panes */}
      <div className={cn("rounded-lg border overflow-hidden", fullscreen ? "flex-1 min-h-0" : "h-[520px]")}>
        <ResizablePanelGroup orientation="horizontal" className="h-full">
          {panes.map((pane, paneIdx) => {
            const sheet = pane.workbook.sheets.find((s) => s.name === pane.sheetName) ?? pane.workbook.sheets[0];
            const isRef = paneIdx === referencePaneIdx;
            const paneTop = paneScrollTops[pane.id] ?? 0;
            const startIdx = Math.max(0, Math.floor(paneTop / ROW_HEIGHT) - overscan);
            const endIdx = Math.min(displayedSlots.length, Math.ceil((paneTop + viewportHeight) / ROW_HEIGHT) + overscan);
            const visibleSlots = displayedSlots.slice(startIdx, endIdx);
            const totalHeight = displayedSlots.length * ROW_HEIGHT;
            const topPad = startIdx * ROW_HEIGHT;
            const bottomPad = Math.max(0, totalHeight - endIdx * ROW_HEIGHT);
            const maxCols = Math.min(sheet?.colCount ?? 1, 16);
            const activeSlot = alignment.slots[selectedSlot];
            const activeRow = activeSlot?.rowsByPane[paneIdx] ?? null;
            const activeCell = activeRow?.cells[selectedCol] ?? null;

            return (
              <React.Fragment key={pane.id}>
                {paneIdx > 0 && <ResizableHandle withHandle />}
                <ResizablePanel defaultSize={Math.round(100 / panes.length)} minSize={18}>
                  <div
                    className={cn(
                      "flex h-full flex-col bg-card",
                      activePaneIdx === paneIdx && "ring-1 ring-inset ring-primary/40",
                    )}
                    tabIndex={0}
                    onFocus={() => setActivePaneIdx(paneIdx)}
                    onKeyDown={(e) => handleKeyDown(e, paneIdx)}
                  >
                    {/* Pane Header */}
                    <div className="flex items-center justify-between gap-1 border-b bg-muted/40 px-2 py-1 text-[11px]">
                      <div className="flex items-center gap-1 min-w-0">
                        <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                        <span className="font-mono font-semibold truncate" dir="ltr">{pane.workbook.fileName}</span>
                        {isRef && (
                          <Badge variant="default" className="text-[9px] px-1 py-0 h-4 shrink-0">
                            مرجع
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        {!isRef && (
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
                          disabled={paneIdx === panes.length - 1}
                          onClick={() => onMovePane(paneIdx, "right")}
                        >
                          <ArrowLeft className="h-3 w-3" />
                        </button>
                        {panes.length > 2 && (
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

                    {/* Per-Pane Key & Value Column Selector */}
                    <div className="flex flex-wrap items-center gap-1 border-b bg-muted/20 px-2 py-1 text-[10px]">
                      <select
                        aria-label="عمود المفتاح"
                        className="h-5 rounded border bg-background px-1 max-w-[110px]"
                        value={pane.keyCols[0] ?? 0}
                        onChange={(e) => onChangePaneKeyCols(pane.id, [Number(e.target.value)])}
                      >
                        {(sheet?.headers ?? []).map((h, ci) => (
                          <option key={ci} value={ci}>KEY: {h}</option>
                        ))}
                      </select>
                      <select
                        aria-label="عمود القيمة"
                        className="h-5 rounded border bg-background px-1 max-w-[110px]"
                        value={pane.valueCol}
                        onChange={(e) => onChangePaneValueCol(pane.id, Number(e.target.value))}
                      >
                        {(sheet?.headers ?? []).map((h, ci) => (
                          <option key={ci} value={ci}>VAL: {h}</option>
                        ))}
                      </select>
                    </div>

                    {/* Independent Formula Bar */}
                    <div className="flex items-center gap-1.5 border-b bg-background px-2 py-0.5 text-[10px] font-mono">
                      <span className="px-1 rounded bg-muted font-bold min-w-[42px] text-center">
                        {activeCell?.address ?? `${colIndexToLetter(selectedCol)}${(activeRow?.sourceRowIndex ?? 0) + 1}`}
                      </span>
                      <span className="text-muted-foreground font-serif italic">fx</span>
                      <span className="truncate flex-1" dir="ltr">
                        {activeCell?.formula ?? activeCell?.displayText ?? ""}
                      </span>
                      {activeCell && (
                        <button
                          type="button"
                          className="p-0.5 hover:bg-muted rounded"
                          title="نسخ الخلية"
                          onClick={() => {
                            void navigator.clipboard.writeText(activeCell.formula ?? activeCell.displayText);
                            toast.success(`تم نسخ ${activeCell.address}`);
                          }}
                        >
                          <Copy className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>

                    {/* Scrollable Excel Grid */}
                    <div
                      ref={(el) => {
                        scrollRefs.current[pane.id] = el;
                      }}
                      onScroll={() => handlePaneScroll(pane.id)}
                      className="flex-1 overflow-auto bg-background relative"
                      dir="ltr"
                    >
                      <table className="border-collapse text-[11px] font-mono w-max min-w-full table-fixed">
                        <thead className="sticky top-0 z-10 bg-muted">
                          <tr>
                            <th className="w-10 border border-border/70 px-1 py-1 text-center text-[10px] text-muted-foreground sticky left-0 bg-muted z-20">
                              #
                            </th>
                            {Array.from({ length: maxCols }, (_, ci) => (
                              <th
                                key={ci}
                                className="w-28 border border-border/70 px-1.5 py-1 text-center text-[10px] font-semibold truncate"
                                title={sheet?.headers[ci] ?? colIndexToLetter(ci)}
                              >
                                <span className="text-muted-foreground me-1">{colIndexToLetter(ci)}</span>
                                <span className="font-sans">{sheet?.headers[ci] ?? ""}</span>
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {topPad > 0 && (
                            <tr style={{ height: topPad }}>
                              <td colSpan={maxCols + 1} />
                            </tr>
                          )}
                          {visibleSlots.map((slot) => {
                            const row = slot.rowsByPane[paneIdx];
                            const isSelected = syncSelection
                              ? slot.slotIndex === selectedSlot
                              : slot.slotIndex === selectedSlot && activePaneIdx === paneIdx;
                            const isLowest = slot.lowestPaneIdx === paneIdx;
                            const isHighest = slot.highestPaneIdx === paneIdx;
                            return (
                              <tr
                                key={slot.slotIndex}
                                style={{ height: ROW_HEIGHT }}
                                className={cn(
                                  "cursor-pointer transition-colors",
                                  isSelected && "bg-primary/10",
                                  !row && "bg-muted/30",
                                  slot.needsManualReview && "bg-purple-500/5",
                                )}
                                onClick={() => {
                                  setActivePaneIdx(paneIdx);
                                  setSelectedSlot(slot.slotIndex);
                                }}
                              >
                                <td className="border border-border/50 px-1 text-center text-[10px] text-muted-foreground sticky left-0 bg-muted/80 font-mono">
                                  {row ? row.sourceRowIndex + 1 : "—"}
                                </td>
                                {Array.from({ length: maxCols }, (_, ci) => {
                                  const cell = row?.cells[ci];
                                  const isValCol = ci === pane.valueCol;
                                  const isDiffCell = slot.changedCols.has(ci) || (isValCol && slot.status === "modified");
                                  return (
                                    <td
                                      key={ci}
                                      className={cn(
                                        "border border-border/50 px-1.5 truncate",
                                        isSelected && ci === selectedCol && "ring-2 ring-inset ring-primary",
                                        isValCol && isLowest && "bg-emerald-500/20 text-emerald-900 dark:text-emerald-200 font-semibold",
                                        isValCol && isHighest && "bg-rose-500/20 text-rose-900 dark:text-rose-200 font-semibold",
                                        !isLowest && !isHighest && isDiffCell && "bg-amber-500/15",
                                      )}
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        setActivePaneIdx(paneIdx);
                                        setSelectedSlot(slot.slotIndex);
                                        setSelectedCol(ci);
                                      }}
                                      title={cell?.formula ? `${cell.address}: ${cell.formula}` : cell?.displayText ?? ""}
                                    >
                                      {row ? cell?.displayText ?? "" : ""}
                                    </td>
                                  );
                                })}
                              </tr>
                            );
                          })}
                          {bottomPad > 0 && (
                            <tr style={{ height: bottomPad }}>
                              <td colSpan={maxCols + 1} />
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    {/* Independent Sheet Tabs */}
                    <div className="flex items-center gap-1 border-t bg-muted/30 px-2 py-1 overflow-x-auto">
                      {pane.workbook.sheets.map((s) => (
                        <button
                          key={s.name}
                          type="button"
                          onClick={() => onChangePaneSheet(pane.id, s.name)}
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
                </ResizablePanel>
              </React.Fragment>
            );
          })}
        </ResizablePanelGroup>
      </div>

      {/* Unified Bottom Difference List */}
      <div className="rounded-lg border bg-card overflow-hidden">
        <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-1.5 text-xs">
          <span className="font-bold">قائمة الاختلافات الموحدة ({alignment.diffItems.length})</span>
          <span className="text-[10px] text-muted-foreground">انقر أي صف للانتقال إليه في جميع المصنفات المتجاورة</span>
        </div>
        <div className="max-h-44 overflow-auto">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0 bg-muted/90 border-b">
              <tr>
                <th className="p-1.5 text-start">المفتاح</th>
                <th className="p-1.5 text-start">الوصف</th>
                {panes.map((p, idx) => (
                  <th key={p.id} className="p-1.5 text-end font-mono truncate max-w-[120px]">
                    {p.workbook.fileName}
                    {idx === referencePaneIdx && " ★"}
                  </th>
                ))}
                <th className="p-1.5 text-center">الحالة</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {alignment.diffItems.slice(0, 500).map((d) => {
                const st = STATUS_BADGE[d.status];
                return (
                  <tr
                    key={`${d.slotIndex}-${d.keyValue}`}
                    className={cn(
                      "cursor-pointer hover:bg-muted/40",
                      d.slotIndex === selectedSlot && "bg-primary/10",
                    )}
                    onClick={() => {
                      setSelectedSlot(d.slotIndex);
                      scrollAllToSlot(d.slotIndex);
                    }}
                  >
                    <td className="p-1.5 font-mono">{d.keyValue}</td>
                    <td className="p-1.5 truncate max-w-[180px]">{d.itemLabel}</td>
                    {d.displayValues.map((val, pIdx) => (
                      <td
                        key={pIdx}
                        className={cn(
                          "p-1.5 text-end font-mono",
                          d.lowestPaneIdx === pIdx && "text-emerald-700 dark:text-emerald-300 font-bold",
                          d.highestPaneIdx === pIdx && "text-rose-700 dark:text-rose-300 font-bold",
                        )}
                      >
                        {val}
                        {d.cellAddresses[pIdx] && (
                          <span className="text-[9px] text-muted-foreground ms-1">({d.cellAddresses[pIdx]})</span>
                        )}
                      </td>
                    ))}
                    <td className="p-1.5 text-center">
                      <Badge variant="outline" className={cn("text-[9px] px-1.5 py-0", st.cls)}>
                        {st.label}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
              {alignment.diffItems.length === 0 && (
                <tr>
                  <td colSpan={panes.length + 3} className="p-4 text-center text-muted-foreground">
                    جميع البنود متطابقة تمامًا عبر المصنفات المحمّلة.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
