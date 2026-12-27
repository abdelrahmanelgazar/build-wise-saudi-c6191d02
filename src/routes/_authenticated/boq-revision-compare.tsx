import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  ClipboardPaste,
  Columns2,
  Copy,
  Download,
  FileSpreadsheet,
  Filter,
  GitBranch,
  GitCompare,
  Layers,
  Maximize2,
  Minimize2,
  Play,
  Rows3,
  Scissors,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { fmtSAR } from "@/lib/format";
import { useActiveProjectId, useActiveTenderId } from "@/lib/active-project";
import { estimationClient } from "@/lib/estimation-client";
import {
  listSupabaseBoqRevisions,
  loadSupabaseRevisionWithItems,
  type BoqRevisionRecord,
} from "@/lib/boq-revisions";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { FileDropZone } from "@/components/ui/file-drop-zone";
import { ExcelCompareWorkspace } from "@/components/boq-compare/excel-workspace";
import { MultiWorkbookWorkspace } from "@/components/boq-compare/multi-workbook-workspace";
import type { MultiWorkbookPaneConfig } from "@/modules/boq-compare/engine/multiWorkbookAlignment";
import { computeBufferSha256 } from "@/modules/boq-compare/engine/changeSet";
import type { ColumnMappingEntry } from "@/modules/boq-compare/types/config";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DEFAULT_COMPARE_CONFIG,
  autoMapColumns,
  buildComparisonEmailLink,
  buildDiffTsv,
  compareOneToMany,
  compareThreeWayRows,
  compareWorkbookMetadata,
  computeAllToAllMatrix,
  deduplicateSheet,
  downloadCsvDiffReport,
  downloadHtmlDiffReport,
  downloadJsonDiffReport,
  exportStyledExcelReport,
  extractWorkbookMetadataFromBuffer,
  parsePastedTextToWorkbook,
  parseTextOrXmlToWorkbook,
  parseWorkbookArrayBuffer,
  removeEmptyRows,
  revisionToCanonicalWorkbook,
  runCompareEngine,
  sheetToTsv,
  sortSheetByColumn,
  suggestMergeDecision,
  trimSheetWhitespace,
  type CanonicalWorkbook,
  type CompareConfig,
  type CompareMode,
  type CompareResult,
  type DiffGroup,
  type FormulaCompareMode,
  type MergeIdentityDecision,
  type WorkbookMetadataSnapshot,
} from "@/modules/boq-compare";

export const Route = createFileRoute("/_authenticated/boq-revision-compare")({
  head: () => ({
    meta: [{ title: "مركز مقارنة الملفات والمقايسات — تقديري | Compare Center" }],
  }),
  component: UnifiedCompareCenterPage,
});

const MODE_OPTIONS: Array<{ key: CompareMode | "multi_file"; label: string }> = [
  { key: "file_vs_file", label: "ملفان محليان" },
  { key: "multi_file", label: "مقارنة متعددة (1:N)" },
  { key: "project_vs_file", label: "إصدار وملحق" },
  { key: "revision_vs_revision", label: "إصداران REV" },
  { key: "three_way", label: "مقارنة ثلاثية" },
];

const STATUS_META: Record<DiffGroup["status"], { label: string; badge: string; rowCls: string }> = {
  unchanged: { label: "مطابق", badge: "bg-muted text-foreground/80", rowCls: "odd:bg-card even:bg-muted/15" },
  added: { label: "مضاف", badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300", rowCls: "bg-emerald-500/5" },
  deleted: { label: "محذوف", badge: "bg-rose-500/15 text-rose-700 dark:text-rose-300", rowCls: "bg-rose-500/5" },
  modified: { label: "معدّل", badge: "bg-amber-500/15 text-amber-700 dark:text-amber-300", rowCls: "bg-amber-500/5" },
  formula_changed: { label: "معادلة معدّلة", badge: "bg-purple-500/15 text-purple-700 dark:text-purple-300", rowCls: "bg-purple-500/5" },
  moved: { label: "منقول", badge: "bg-sky-500/15 text-sky-700 dark:text-sky-300", rowCls: "bg-sky-500/5" },
  ambiguous: { label: "ملتبس", badge: "bg-amber-500/20 text-amber-800 dark:text-amber-300", rowCls: "bg-amber-500/10" },
  conflict: { label: "تعارض", badge: "bg-destructive/15 text-destructive dark:text-rose-300", rowCls: "bg-destructive/10" },
};

const EXAMPLE_LEFT_TSV = [
  "رقم البند\tبيان الأعمال\tالوحدة\tالكمية\tسعر الوحدة\tالإجمالي",
  "03.01.01\tتوريد وصب خرسانة مسلحة C35 بسماكة 20 سم\tm3\t500\t350\t175000",
  "03.02.01\tتوريد وتركيب حديد تسليح عالي المقاومة\tton\t100\t2800\t280000",
  "03.03.01\tتوريد وتركيب مظلة سيارات\tno\t1\t36000\t36000",
].join("\n");

const EXAMPLE_RIGHT_TSV = [
  "رقم البند\tبيان الأعمال\tالوحدة\tالكمية\tسعر الوحدة\tالإجمالي",
  "03.01.01\tتوريد وصب خرسانة مسلحة C40 بسماكة 25 سم\tm3\t650\t375\t243750",
  "03.02.01\tتوريد وتركيب حديد تسليح عالي المقاومة\tton\t120\t2700\t324000",
  "03.04.01\tلوحة تحكم كهربائية رئيسية\tno\t1\t10000\t10000",
].join("\n");

function UnifiedCompareCenterPage() {
  const activeProjectId = useActiveProjectId();
  const activeTenderId = useActiveTenderId() || null;
  const [mode, setMode] = useState<CompareMode | "multi_file">("file_vs_file");
  const [multiRefWb, setMultiRefWb] = useState<CanonicalWorkbook | null>(null);
  const [multiTargetWbs, setMultiTargetWbs] = useState<CanonicalWorkbook[]>([]);
  const [multiViewLayout, setMultiViewLayout] = useState<"excel_grid" | "matrix">("excel_grid");
  const [multiRefIdx, setMultiRefIdx] = useState(0);
  const [multiPanePrefs, setMultiPanePrefs] = useState<Record<string, { sheetName?: string; keyCols?: number[]; valueCol?: number }>>({});
  const multiAddFileRef = useRef<HTMLInputElement | null>(null);
  const [dbRevisions, setDbRevisions] = useState<BoqRevisionRecord[]>([]);
  const [selectedBaseRevId, setSelectedBaseRevId] = useState<string>("");
  const [selectedNewRevId, setSelectedNewRevId] = useState<string>("");
  const [approvingAddendum, setApprovingAddendum] = useState(false);
  const [threeWayBaseWb, setThreeWayBaseWb] = useState<CanonicalWorkbook | null>(null);
  const [threeWayCompanyWb, setThreeWayCompanyWb] = useState<CanonicalWorkbook | null>(null);
  const [threeWayOwnerWb, setThreeWayOwnerWb] = useState<CanonicalWorkbook | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const [leftWb, setLeftWb] = useState<CanonicalWorkbook | null>(null);
  const [rightWb, setRightWb] = useState<CanonicalWorkbook | null>(null);
  const [leftRawBuffer, setLeftRawBuffer] = useState<ArrayBuffer | null>(null);
  const [rightRawBuffer, setRightRawBuffer] = useState<ArrayBuffer | null>(null);
  const [leftRawSourceName, setLeftRawSourceName] = useState<string | null>(null);
  const [rightRawSourceName, setRightRawSourceName] = useState<string | null>(null);
  const [leftRawSha256, setLeftRawSha256] = useState<string | null>(null);
  const [rightRawSha256, setRightRawSha256] = useState<string | null>(null);
  const [activeColumnMappings, setActiveColumnMappings] = useState<ColumnMappingEntry[]>([]);
  const [leftMeta, setLeftMeta] = useState<WorkbookMetadataSnapshot | null>(null);
  const [rightMeta, setRightMeta] = useState<WorkbookMetadataSnapshot | null>(null);
  const [leftSheetName, setLeftSheetName] = useState("");
  const [rightSheetName, setRightSheetName] = useState("");
  const [formulaMode, setFormulaMode] = useState<FormulaCompareMode>("r1c1");
  const [keyColsLeft, setKeyColsLeft] = useState<number[]>([0]);
  const [keyColsRight, setKeyColsRight] = useState<number[]>([0]);
  const [result, setResult] = useState<CompareResult | null>(null);
  const [comparing, setComparing] = useState(false);
  const [viewLayout, setViewLayout] = useState<"excel_v3" | "side_by_side" | "unified">("excel_v3");
  const [statusFilter, setStatusFilter] = useState<DiffGroup["status"] | "all" | "diffs_only">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [pasteTarget, setPasteTarget] = useState<"left" | "right" | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [decisions, setDecisions] = useState<Record<string, MergeIdentityDecision>>({});
  const leftFileRef = useRef<HTMLInputElement | null>(null);
  const rightFileRef = useRef<HTMLInputElement | null>(null);

  // Consume explicit launch from BOQ Import Excel dialog ONLY (never auto-load demo data!)
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem("taqdiri:pending_boq_compare");
      if (!raw) return;
      const payload = JSON.parse(raw) as {
        fileName: string;
        baseItems: Array<Record<string, any>>;
        newItems: Array<Record<string, any>>;
      };
      if (!Array.isArray(payload.newItems) || payload.newItems.length === 0) return;

      const toTsv = (items: Array<Record<string, any>>) => {
        const hdr = "رقم البند\tبيان الأعمال\tالوحدة\tالكمية\tسعر الوحدة";
        const body = items.map((r) =>
          [
            r["itemCode"] ?? "",
            r["descriptionAr"] ?? "",
            r["unit"] ?? "",
            r["quantity"] ?? 0,
            r["unitPrice"] ?? "",
          ].join("\t"),
        );
        return [hdr, ...body].join("\n");
      };

      const lw = parsePastedTextToWorkbook({ text: toTsv(payload.baseItems), label: "المقايسة الحالية" });
      const rw = parsePastedTextToWorkbook({ text: toTsv(payload.newItems), label: payload.fileName });
      setMode("project_vs_file");
      setLeftWb(lw);
      setRightWb(rw);
      setLeftSheetName(lw.sheets[0]?.name ?? "");
      setRightSheetName(rw.sheets[0]?.name ?? "");
      window.sessionStorage.removeItem("taqdiri:pending_boq_compare");
      toast.success(`تم تحميل المقايسة الحالية مقابل «${payload.fileName}» للمقارنة.`);
    } catch {
      window.sessionStorage.removeItem("taqdiri:pending_boq_compare");
      toast.error("جلسة المقارنة المحفوظة تالفة أو غير مكتملة — اختر الملفات يدوياً للمتابعة.");
    }
  }, []);

  // Load real Supabase revisions when in revision_vs_revision mode
  useEffect(() => {
    if (mode !== "revision_vs_revision" || !activeProjectId) return;
    let cancelled = false;
    void listSupabaseBoqRevisions({ projectId: activeProjectId, tenderId: activeTenderId })
      .then((list) => {
        if (cancelled) return;
        setDbRevisions(list);
        if (list.length >= 2) {
          setSelectedBaseRevId((prev) => prev || list[0]!.id);
          setSelectedNewRevId((prev) => prev || list[list.length - 1]!.id);
        }
      })
      .catch((err: any) => {
        if (!cancelled) toast.error(err?.message || "تعذر قراءة إصدارات المشروع");
      });
    return () => {
      cancelled = true;
    };
  }, [mode, activeProjectId, activeTenderId]);

  const loadSelectedDbRevisions = async () => {
    if (!selectedBaseRevId || !selectedNewRevId || selectedBaseRevId === selectedNewRevId) {
      toast.error("اختر إصدارين مختلفين للمقارنة.");
      return;
    }
    try {
      const [b, n] = await Promise.all([
        loadSupabaseRevisionWithItems(selectedBaseRevId),
        loadSupabaseRevisionWithItems(selectedNewRevId),
      ]);
      if (!b || !n) {
        toast.error("تعذر تحميل بنود أحد الإصدارين.");
        return;
      }
      const lw = revisionToCanonicalWorkbook(b);
      const rw = revisionToCanonicalWorkbook(n);
      setLeftWb(lw);
      setRightWb(rw);
      setLeftSheetName(lw.sheets[0]?.name ?? "");
      setRightSheetName(rw.sheets[0]?.name ?? "");
      setResult(null);
      toast.success(`تم تحميل ${b.revLabel} مقابل ${n.revLabel} من Supabase.`);
    } catch (err: any) {
      toast.error(err?.message || "تعذر تحميل الإصدارين");
    }
  };

  const approveAddendumToNewRev = async () => {
    if (!result || !leftWb?.revisionId) {
      toast.error("اختر إصدار أساس حقيقي (`REV`) أولاً قبل اعتماد الملحق.");
      return;
    }
    setApprovingAddendum(true);
    try {
      const decPayload = result.groups
        .filter((g) => decisions[g.id] === "accept_new" || decisions[g.id] === "exclude_deleted")
        .map((g) => ({
          itemCode: g.keyValue,
          action: decisions[g.id],
        }));
      const res = await (estimationClient as any).rpc("approve_boq_addendum", {
        p_source_revision_id: leftWb.revisionId,
        p_owner_ref: rightWb?.fileName ?? "Addendum",
        p_reason: `اعتماد ملحق المالك (${rightWb?.fileName ?? "Excel"})`,
        p_decisions: decPayload,
        p_operation_id: `addendum-${Date.now()}`,
      });
      if (res?.error) throw res.error;
      toast.success(`تم إنشاء الإصدار الجديد REV.${String(res.data?.revNo ?? "").padStart(2, "0")} دون المساس بالأصل.`);
    } catch (err: any) {
      toast.error(err?.message || "تعذر اعتماد الملحق — تأكد من تطبيق ترحيل 000030.");
    } finally {
      setApprovingAddendum(false);
    }
  };

  const leftSheet = useMemo(
    () => leftWb?.sheets.find((s) => s.name === leftSheetName) ?? leftWb?.sheets[0] ?? null,
    [leftWb, leftSheetName],
  );
  const rightSheet = useMemo(
    () => rightWb?.sheets.find((s) => s.name === rightSheetName) ?? rightWb?.sheets[0] ?? null,
    [rightWb, rightSheetName],
  );

  const handleFileUpload = async (side: "left" | "right", file: File | undefined) => {
    if (!file) return;
    try {
      const lower = file.name.toLowerCase();
      let wb: CanonicalWorkbook;
      let meta: WorkbookMetadataSnapshot | null = null;
      let rawBuf: ArrayBuffer | null = null;
      let sha256: string | null = null;
      if (lower.endsWith(".xml") || lower.endsWith(".txt")) {
        wb = parseTextOrXmlToWorkbook({ text: await file.text(), fileName: file.name });
      } else {
        rawBuf = await file.arrayBuffer();
        sha256 = await computeBufferSha256(rawBuf.slice(0));
        wb = parseWorkbookArrayBuffer({ buffer: rawBuf, fileName: file.name, sha256 });
        meta = extractWorkbookMetadataFromBuffer({ buffer: rawBuf, fileName: file.name });
      }
      if (side === "left") {
        setLeftWb(wb);
        setLeftRawBuffer(rawBuf ? rawBuf.slice(0) : null);
        setLeftRawSourceName(rawBuf ? file.name : null);
        setLeftRawSha256(sha256);
        setLeftMeta(meta);
        setLeftSheetName(wb.sheets[0]?.name ?? "");
      } else {
        setRightWb(wb);
        setRightRawBuffer(rawBuf ? rawBuf.slice(0) : null);
        setRightRawSourceName(rawBuf ? file.name : null);
        setRightRawSha256(sha256);
        setRightMeta(meta);
        setRightSheetName(wb.sheets[0]?.name ?? "");
      }
      setResult(null);
      if (wb.rowLimitWarning) {
        toast.warning(`تنبيه: الملف يحتوي على أكثر من 5,000 صف — تتم المعالجة محلياً بالكامل داخل المتصفح.`);
      } else {
        toast.success(`تمت قراءة «${file.name}» محلياً دون رفعه للخادم.`);
      }
    } catch (err: any) {
      toast.error(err?.message || "تعذر قراءة الملف");
    }
  };

  const applyPaste = () => {
    if (!pasteTarget || !pasteText.trim()) return;
    const wb = parsePastedTextToWorkbook({
      text: pasteText,
      label: pasteTarget === "left" ? "نطاق ملصق — الأصل" : "نطاق ملصق — الجديد",
    });
    if (pasteTarget === "left") {
      setLeftWb(wb);
      setLeftRawBuffer(null);
      setLeftRawSourceName(null);
      setLeftRawSha256(null);
      setLeftMeta(null);
      setLeftSheetName(wb.sheets[0]?.name ?? "");
    } else {
      setRightWb(wb);
      setRightRawBuffer(null);
      setRightRawSourceName(null);
      setRightRawSha256(null);
      setRightMeta(null);
      setRightSheetName(wb.sheets[0]?.name ?? "");
    }
    setPasteTarget(null);
    setPasteText("");
    setResult(null);
    toast.success("تم تحميل النطاق الملصق محلياً.");
  };

  const applyHygiene = (side: "left" | "right", action: "trim" | "empty" | "dedup" | "sort" | "copy") => {
    const wb = side === "left" ? leftWb : rightWb;
    const sh = side === "left" ? leftSheet : rightSheet;
    if (!wb || !sh) return;
    const keyIdx = side === "left" ? keyColsLeft : keyColsRight;
    let nextSheet = sh;
    if (action === "trim") {
      const r = trimSheetWhitespace(sh);
      nextSheet = r.sheet;
      toast.success(`تم تنظيف ${r.trimmedCells} خلية.`);
    } else if (action === "empty") {
      const r = removeEmptyRows(sh);
      nextSheet = r.sheet;
      toast.success(`تمت إزالة ${r.removedEmptyRows} صف فارغ.`);
    } else if (action === "dedup") {
      const r = deduplicateSheet(sh, keyIdx);
      nextSheet = r.sheet;
      toast.success(`تمت إزالة ${r.removedRows} صف مكرر بناءً على المفتاح المحدد.`);
    } else if (action === "sort") {
      nextSheet = sortSheetByColumn(sh, keyIdx[0] ?? 0, "asc");
      toast.success("تم ترتيب الصفوف تصاعدياً مع حفظ الإحداثيات الأصلية.");
    } else if (action === "copy") {
      void navigator.clipboard.writeText(sheetToTsv(sh));
      toast.success("تم نسخ الورقة إلى الحافظة.");
      return;
    }
    const nextWb: CanonicalWorkbook = {
      ...wb,
      sheets: wb.sheets.map((s) => (s.name === sh.name ? nextSheet : s)),
    };
    if (side === "left") setLeftWb(nextWb);
    else setRightWb(nextWb);
    setResult(null);
  };

  const loadExplicitExample = () => {
    const lw = parsePastedTextToWorkbook({ text: EXAMPLE_LEFT_TSV, label: "مثال_REV00.xlsx" });
    const rw = parsePastedTextToWorkbook({ text: EXAMPLE_RIGHT_TSV, label: "مثال_REV01.xlsx" });
    setLeftWb(lw);
    setRightWb(rw);
    setLeftRawBuffer(null);
    setRightRawBuffer(null);
    setLeftRawSourceName(null);
    setRightRawSourceName(null);
    setLeftRawSha256(null);
    setRightRawSha256(null);
    setLeftMeta(null);
    setRightMeta(null);
    setLeftSheetName(lw.sheets[0]?.name ?? "");
    setRightSheetName(rw.sheets[0]?.name ?? "");
    setResult(null);
    toast.info("تم تحميل مثال تدريبي صريح (C35→C40 + الحديد +44,000 + إضافة وحذف).");
  };

  const runComparison = () => {
    if (!leftWb || !rightWb || !leftSheet || !rightSheet) {
      toast.error("اختر أو الصق الملفين أولاً.");
      return;
    }
    setComparing(true);
    try {
      const mappings = autoMapColumns(leftSheet, rightSheet);
      setActiveColumnMappings(mappings);
      const config: CompareConfig = {
        ...DEFAULT_COMPARE_CONFIG,
        mode: mode === "multi_file" ? "file_vs_file" : mode,
        leftSheetName: leftSheet.name,
        rightSheetName: rightSheet.name,
        keyColIndicesLeft: keyColsLeft,
        keyColIndicesRight: keyColsRight,
        columnMappings: mappings,
        formulaMode,
      };
      const jobId = `job-${Date.now()}`;
      const finish = (res: CompareResult) => {
        setResult(res);
        setStatusFilter("all");
        setSelectedGroupId(res.groups.find((g) => g.status !== "unchanged")?.id ?? null);
        const initDec: Record<string, MergeIdentityDecision> = {};
        for (const g of res.groups) initDec[g.id] = suggestMergeDecision(g);
        setDecisions(initDec);
        setComparing(false);
        toast.success(`اكتملت المقارنة في ${res.elapsedMs} مللي ثانية (${res.counters.totalGroups} مجموعة).`);
      };

      // Use dedicated Web Worker for large sheets (>= 500 rows) to keep UI responsive
      const useWorker =
        typeof Worker !== "undefined" &&
        (leftSheet.rowCount >= 500 || rightSheet.rowCount >= 500);
      if (useWorker) {
        try {
          workerRef.current?.terminate();
          const w = new Worker(
            new URL("../../modules/boq-compare/workers/compare.worker.ts", import.meta.url),
            { type: "module" },
          );
          workerRef.current = w;
          w.onmessage = (ev: MessageEvent<{ type: string; result?: CompareResult; error?: string }>) => {
            if (ev.data.type === "done" && ev.data.result) finish(ev.data.result);
            else if (ev.data.type === "error") {
              setComparing(false);
              toast.error(ev.data.error || "تعذر تنفيذ المقارنة في الخلفية");
            }
          };
          w.onerror = () => {
            // Safe fallback to main thread if worker bundling fails
            finish(runCompareEngine({ leftWorkbook: leftWb, rightWorkbook: rightWb, config, jobId }));
          };
          w.postMessage({ type: "compare", jobId, leftWorkbook: leftWb, rightWorkbook: rightWb, config });
          return;
        } catch {
          // Fall back cleanly to synchronous engine
        }
      }
      finish(runCompareEngine({ leftWorkbook: leftWb, rightWorkbook: rightWb, config, jobId }));
    } catch (err: any) {
      setComparing(false);
      toast.error(err?.message || "تعذر تنفيذ المقارنة");
    }
  };

  const reverseSides = () => {
    const tmpWb = leftWb;
    const tmpBuf = leftRawBuffer;
    const tmpBufName = leftRawSourceName;
    const tmpSha = leftRawSha256;
    const tmpSh = leftSheetName;
    const tmpKeys = keyColsLeft;
    setLeftWb(rightWb);
    setRightWb(tmpWb);
    setLeftRawBuffer(rightRawBuffer);
    setRightRawBuffer(tmpBuf);
    setLeftRawSourceName(rightRawSourceName);
    setRightRawSourceName(tmpBufName);
    setLeftRawSha256(rightRawSha256);
    setRightRawSha256(tmpSha);
    setLeftSheetName(rightSheetName);
    setRightSheetName(tmpSh);
    setKeyColsLeft(keyColsRight);
    setKeyColsRight(tmpKeys);
    setResult(null);
  };

  const filteredGroups = useMemo(() => {
    if (!result) return [];
    const q = searchQuery.trim().toLowerCase();
    return result.groups.filter((g) => {
      if (statusFilter === "diffs_only" && g.status === "unchanged") return false;
      if (statusFilter !== "all" && statusFilter !== "diffs_only" && g.status !== statusFilter) return false;
      if (!q) return true;
      return (
        g.keyValue.toLowerCase().includes(q) ||
        g.tags.some((t) => t.toLowerCase().includes(q)) ||
        Object.values(g.leftRow?.cells ?? {}).some((c) => c.displayText.toLowerCase().includes(q)) ||
        Object.values(g.rightRow?.cells ?? {}).some((c) => c.displayText.toLowerCase().includes(q))
      );
    });
  }, [result, statusFilter, searchQuery]);

  const metadataDiffs = useMemo(() => {
    if (!leftMeta || !rightMeta) return [];
    return compareWorkbookMetadata(leftMeta, rightMeta);
  }, [leftMeta, rightMeta]);

  const activeGroup = useMemo(
    () => result?.groups.find((g) => g.id === selectedGroupId) ?? filteredGroups[0] ?? null,
    [result, selectedGroupId, filteredGroups],
  );

  const multiFileRows = useMemo(() => {
    if (mode !== "multi_file" || !multiRefWb || multiTargetWbs.length === 0) return [];
    return compareOneToMany({ reference: multiRefWb, targets: multiTargetWbs });
  }, [mode, multiRefWb, multiTargetWbs]);

  const multiPanes = useMemo<MultiWorkbookPaneConfig[]>(() => {
    const allWbs = [multiRefWb, ...multiTargetWbs].filter((w): w is CanonicalWorkbook => Boolean(w)).slice(0, 4);
    return allWbs.map((wb) => {
      const pref = multiPanePrefs[wb.id];
      const sh = wb.sheets.find((s) => s.name === pref?.sheetName) ?? wb.sheets[0];
      const defaultValCol = Math.min(4, Math.max(0, (sh?.colCount ?? 1) - 1));
      return {
        id: wb.id,
        workbook: wb,
        sheetName: pref?.sheetName ?? sh?.name ?? "",
        keyCols: pref?.keyCols ?? [0],
        valueCol: pref?.valueCol ?? defaultValCol,
      };
    });
  }, [multiRefWb, multiTargetWbs, multiPanePrefs]);

  const handleLoadThreeFileDemo = () => {
    const refWb = parsePastedTextToWorkbook({
      text: "البند\tالوصف\tالوحدة\tالكمية\tالسعر\nS1\tحديد التسليح\tton\t10\t2800\nS2\tالخرسانة\tm3\t30\t250\nS3\tالعزل\tm2\t20\t45\nS4\tالمباني\tm2\t50\t120",
      label: "BOQ_المرجع.xlsx",
    });
    const offerA = parsePastedTextToWorkbook({
      text: "البند\tالوصف\tالوحدة\tالكمية\tالسعر\nS1\tحديد التسليح\tton\t10\t2750\nS2\tالخرسانة\tm3\t30\t240\nS3\tالعزل\tm2\t20\t50\nS4\tالمباني\tm2\t50\t120",
      label: "Offer-A.xlsx",
    });
    const offerB = parsePastedTextToWorkbook({
      text: "البند\tالوصف\tالوحدة\tالكمية\tالسعر\nS2\tالخرسانة\tm3\t30\t260\nS1\tحديد التسليح\tton\t10\t2900\nS3\tالعزل\tm2\t20\t42\nS5\tدهانات خارجية\tm2\t40\t35",
      label: "Offer-B.xlsx",
    });
    setMultiRefWb(refWb);
    setMultiTargetWbs([offerA, offerB]);
    setMultiRefIdx(0);
    setMultiPanePrefs({});
    toast.info("تم تحميل 3 مصنفات متجاورة (مع اختلاف ترتيب الصفوف وإضافة بند جديد).");
  };

  const handleMoveMultiPane = (idx: number, dir: "left" | "right") => {
    const all = [multiRefWb, ...multiTargetWbs].filter((w): w is CanonicalWorkbook => Boolean(w));
    const targetIdx = dir === "left" ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= all.length) return;
    const next = [...all];
    const tmp = next[idx]!;
    next[idx] = next[targetIdx]!;
    next[targetIdx] = tmp;
    setMultiRefWb(next[0] ?? null);
    setMultiTargetWbs(next.slice(1));
    if (multiRefIdx === idx) setMultiRefIdx(targetIdx);
    else if (multiRefIdx === targetIdx) setMultiRefIdx(idx);
  };

  const handleRemoveMultiPane = (id: string) => {
    const all = [multiRefWb, ...multiTargetWbs]
      .filter((w): w is CanonicalWorkbook => Boolean(w))
      .filter((w) => w.id !== id);
    setMultiRefWb(all[0] ?? null);
    setMultiTargetWbs(all.slice(1));
    setMultiRefIdx(0);
  };

  const multiAllToAll = useMemo(() => {
    if (mode !== "multi_file" || multiTargetWbs.length < 2) return [];
    return computeAllToAllMatrix(multiTargetWbs);
  }, [mode, multiTargetWbs]);

  const threeWayPreview = useMemo(() => {
    if (mode !== "three_way" || !threeWayBaseWb || !threeWayCompanyWb || !threeWayOwnerWb) {
      return [];
    }
    const toRows = (wb: CanonicalWorkbook) =>
      (wb.sheets[0]?.rows ?? []).map((r) => ({
        key: String(r.cells[0]?.rawValue ?? "").trim(),
        description: String(r.cells[1]?.rawValue ?? ""),
        value: (r.cells[4]?.rawValue ?? r.cells[3]?.rawValue ?? null) as number | string | null,
      }));
    return compareThreeWayRows({
      baseRows: toRows(threeWayBaseWb),
      companyRows: toRows(threeWayCompanyWb),
      ownerRows: toRows(threeWayOwnerWb),
    });
  }, [mode, threeWayBaseWb, threeWayCompanyWb, threeWayOwnerWb]);

  return (
    <div className={cn("space-y-4 p-4 md:p-6", fullscreen && "fixed inset-0 z-50 bg-background overflow-auto")}>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2 text-foreground">
            <GitCompare className="h-5 w-5 text-primary dark:text-blue-400" />
            مركز مقارنة الملفات | Compare &amp; Merge
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            معالجة محلية بالكامل داخل المتصفح (Excel / XLSM / XLS / CSV / لصق) — لا تُرفع ملفاتك للخادم في وضع المقارنة المحلية.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="outline" size="sm" onClick={loadExplicitExample}>
            <Sparkles className="h-3.5 w-3.5 ms-1" />
            جرّب مثالاً
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setFullscreen((v) => !v)}>
            {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to="/boq-revisions">
              <GitBranch className="h-3.5 w-3.5 ms-1" />
              سجل الإصدارات
            </Link>
          </Button>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="flex flex-wrap gap-1.5 border-b pb-2">
        {MODE_OPTIONS.map((m) => (
          <button
            key={m.key}
            type="button"
            onClick={() => setMode(m.key)}
            className={cn(
              "px-3 py-1.5 rounded text-xs font-medium transition-colors",
              mode === m.key
                ? "bg-primary text-primary-foreground"
                : "bg-muted/60 text-foreground/80 hover:bg-muted hover:text-foreground",
            )}
          >
            {m.label}
          </button>
        ))}
      </div>

      {mode === "multi_file" ? (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm">مقارنة متعددة الملفات (مرجع واحد × عدة عروض موردين)</CardTitle>
              <CardDescription className="text-xs">اسحب ملف المرجع ثم أسقط ملفين أو أكثر لعروض الموردين لإبراز أقل وأعلى سعر والمفقود.</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex rounded border bg-muted/40 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setMultiViewLayout("excel_grid")}
                  className={cn(
                    "px-2 py-0.5 rounded transition-colors",
                    multiViewLayout === "excel_grid" ? "bg-background font-bold shadow-sm" : "text-muted-foreground",
                  )}
                >
                  شبكات Excel متجاورة (V3.2)
                </button>
                <button
                  type="button"
                  onClick={() => setMultiViewLayout("matrix")}
                  className={cn(
                    "px-2 py-0.5 rounded transition-colors",
                    multiViewLayout === "matrix" ? "bg-background font-bold shadow-sm" : "text-muted-foreground",
                  )}
                >
                  جدول مقارنة الموردين
                </button>
              </div>
              <input
                ref={multiAddFileRef}
                type="file"
                multiple
                accept=".xlsx,.xlsm,.xls,.csv"
                className="hidden"
                onChange={async (e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  if (files.length === 0) return;
                  const parsed = await Promise.all(
                    files.map(async (f) => parseWorkbookArrayBuffer({ buffer: await f.arrayBuffer(), fileName: f.name })),
                  );
                  if (!multiRefWb) {
                    setMultiRefWb(parsed[0] ?? null);
                    setMultiTargetWbs((prev) => [...prev, ...parsed.slice(1)].slice(0, 3));
                  } else {
                    setMultiTargetWbs((prev) => [...prev, ...parsed].slice(0, 3));
                  }
                  toast.success(`تمت إضافة ${parsed.length} مصنف(ات) إلى المساحة.`);
                }}
              />
              <Button
                size="sm"
                variant="outline"
                onClick={handleLoadThreeFileDemo}
              >
                <Sparkles className="h-3.5 w-3.5 ms-1" />
                جرّب مثال 3 مصنفات
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {multiViewLayout === "excel_grid" ? (
              <MultiWorkbookWorkspace
                panes={multiPanes}
                referencePaneIdx={multiRefIdx}
                onSetReferencePane={setMultiRefIdx}
                onMovePane={handleMoveMultiPane}
                onRemovePane={handleRemoveMultiPane}
                onChangePaneSheet={(id, sheetName) =>
                  setMultiPanePrefs((prev) => ({ ...prev, [id]: { ...prev[id], sheetName } }))
                }
                onChangePaneKeyCols={(id, keyCols) =>
                  setMultiPanePrefs((prev) => ({ ...prev, [id]: { ...prev[id], keyCols } }))
                }
                onChangePaneValueCol={(id, valueCol) =>
                  setMultiPanePrefs((prev) => ({ ...prev, [id]: { ...prev[id], valueCol } }))
                }
                onAddFile={() => multiAddFileRef.current?.click()}
                onLoadThreeFileDemo={handleLoadThreeFileDemo}
              />
            ) : (
            <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <FileDropZone
                label="ملف المرجع (BOQ)"
                selectedFiles={multiRefWb ? [{ name: multiRefWb.fileName }] : []}
                onRemoveFile={() => setMultiRefWb(null)}
                onFilesSelected={async (files) => {
                  const f = files[0];
                  if (!f) return;
                  setMultiRefWb(parseWorkbookArrayBuffer({ buffer: await f.arrayBuffer(), fileName: f.name }));
                }}
              />
              <FileDropZone
                multiple
                label="اسحب ملفات الموردين (ملفان أو أكثر)"
                selectedFiles={multiTargetWbs.map((w) => ({ name: w.fileName }))}
                onRemoveFile={(idx) => setMultiTargetWbs((prev) => prev.filter((_, i) => i !== idx))}
                onFilesSelected={async (files) => {
                  const parsed = await Promise.all(
                    files.map(async (f) => parseWorkbookArrayBuffer({ buffer: await f.arrayBuffer(), fileName: f.name })),
                  );
                  setMultiTargetWbs((prev) => [...prev, ...parsed]);
                }}
              />
            </div>

            {multiFileRows.length > 0 && (
              <div className="overflow-x-auto border border-border rounded bg-card">
                <table className="w-full text-xs">
                  <thead className="bg-muted text-foreground border-b border-border">
                    <tr>
                      <th className="p-2 text-start">البند</th>
                      <th className="p-2 text-start">الوصف</th>
                      <th className="p-2 text-end">المرجع</th>
                      {multiTargetWbs.map((w) => (
                        <th key={w.id} className="p-2 text-end font-mono">{w.fileName}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {multiFileRows.map((row) => (
                      <tr key={row.key} className="odd:bg-card even:bg-muted/15 hover:bg-muted/35">
                        <td className="p-2 font-mono font-bold text-foreground">{row.key}</td>
                        <td className="p-2 text-foreground">{row.description}</td>
                        <td className="p-2 text-end font-mono text-foreground">{row.refValue ?? "—"}</td>
                        {row.offers.map((o) => (
                          <td
                            key={o.sourceName}
                            className={cn(
                              "p-2 text-end font-mono",
                              o.status === "lowest" && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold",
                              o.status === "highest" && "bg-rose-500/15 text-rose-700 dark:text-rose-300",
                              o.status === "missing" && "bg-amber-500/10 text-amber-700 dark:text-amber-300",
                            )}
                          >
                            {o.value === null ? "مفقود" : o.value.toLocaleString("en-US")}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {multiAllToAll.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {multiAllToAll.map((p) => (
                  <div key={`${p.leftName}-${p.rightName}`} className="rounded border p-2 bg-muted/20">
                    <div className="font-mono text-[11px] truncate">{p.leftName} ⇄ {p.rightName}</div>
                    <div className="text-[11px] text-muted-foreground mt-0.5">
                      مشترك: {p.sharedKeys} · مختلف: <strong>{p.differentKeys}</strong>
                    </div>
                  </div>
                ))}
              </div>
            )}
            </>
            )}
          </CardContent>
        </Card>
      ) : mode === "three_way" ? (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm">المقارنة الثلاثية (A الأصل ← B تسعير الشركة ← C ملحق المالك)</CardTitle>
              <CardDescription className="text-xs">اختر الملفات الثلاثة الفعلية لاكتشاف التعارضات قبل أي دمج.</CardDescription>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setThreeWayBaseWb(parsePastedTextToWorkbook({ text: EXAMPLE_LEFT_TSV, label: "A_الأصل.xlsx" }));
                setThreeWayCompanyWb(parsePastedTextToWorkbook({ text: EXAMPLE_LEFT_TSV.replace("350", "365"), label: "B_الشركة.xlsx" }));
                setThreeWayOwnerWb(parsePastedTextToWorkbook({ text: EXAMPLE_RIGHT_TSV, label: "C_المالك.xlsx" }));
                toast.info("تم تحميل مثال ثلاثي صريح.");
              }}
            >
              <Sparkles className="h-3.5 w-3.5 ms-1" />
              جرّب مثالاً ثلاثياً
            </Button>
          </CardHeader>
          <CardContent className="space-y-3 overflow-x-auto">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
              {([
                ["A — الأصل المشترك", threeWayBaseWb, setThreeWayBaseWb],
                ["B — تسعير الشركة", threeWayCompanyWb, setThreeWayCompanyWb],
                ["C — ملحق المالك", threeWayOwnerWb, setThreeWayOwnerWb],
              ] as const).map(([label, wb, setter]) => (
                <div key={label} className="rounded border p-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold">{label}</div>
                    <div className="text-[10px] text-muted-foreground truncate">{wb ? wb.fileName : "لم يُحدد بعد"}</div>
                  </div>
                  <label className="cursor-pointer rounded border px-2 py-1 text-[11px] hover:bg-muted shrink-0">
                    اختر ملفاً
                    <input
                      type="file"
                      accept=".xlsx,.xlsm,.xls,.csv"
                      className="hidden"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        setter(parseWorkbookArrayBuffer({ buffer: await f.arrayBuffer(), fileName: f.name }));
                      }}
                    />
                  </label>
                </div>
              ))}
            </div>
            {threeWayPreview.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground border border-dashed rounded">
                اختر الملفات الثلاثة أعلاه (أو اضغط «جرّب مثالاً ثلاثياً») لعرض التعارضات.
              </div>
            ) : (
            <table className="w-full text-xs">
              <thead className="bg-muted text-foreground border-b border-border">
                <tr>
                  <th className="p-2 text-start">البند</th>
                  <th className="p-2 text-start">الوصف</th>
                  <th className="p-2 text-center">الأصل (A)</th>
                  <th className="p-2 text-center">الشركة (B)</th>
                  <th className="p-2 text-center">المالك (C)</th>
                  <th className="p-2 text-start">التشخيص</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {threeWayPreview.map((e) => (
                  <tr key={e.key} className={e.resolution.startsWith("conflict") ? "bg-destructive/10" : "odd:bg-card even:bg-muted/15"}>
                    <td className="p-2 font-mono font-bold text-foreground">{e.key}</td>
                    <td className="p-2 text-foreground">{e.description}</td>
                    <td className="p-2 text-center font-mono text-foreground">{e.baseValue ?? "—"}</td>
                    <td className="p-2 text-center font-mono text-foreground">{e.companyValue ?? "—"}</td>
                    <td className="p-2 text-center font-mono text-foreground">{e.ownerValue ?? "—"}</td>
                    <td className="p-2">
                      <Badge variant={e.resolution.startsWith("conflict") ? "destructive" : "secondary"}>
                        {e.note}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          {mode === "revision_vs_revision" && (
            <Card className="border-primary/30 bg-primary/5">
              <CardContent className="p-3 flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold">اختر إصدارين من قاعدة البيانات (Supabase):</span>
                <select
                  className="h-8 rounded border bg-background px-2 text-xs"
                  value={selectedBaseRevId}
                  onChange={(e) => setSelectedBaseRevId(e.target.value)}
                >
                  <option value="">— الإصدار المرجعي —</option>
                  {dbRevisions.map((r) => (
                    <option key={r.id} value={r.id}>{r.revLabel} ({r.state})</option>
                  ))}
                </select>
                <select
                  className="h-8 rounded border bg-background px-2 text-xs"
                  value={selectedNewRevId}
                  onChange={(e) => setSelectedNewRevId(e.target.value)}
                >
                  <option value="">— الإصدار الجديد —</option>
                  {dbRevisions.map((r) => (
                    <option key={r.id} value={r.id}>{r.revLabel} ({r.state})</option>
                  ))}
                </select>
                <Button size="sm" onClick={() => void loadSelectedDbRevisions()}>
                  تحميل الإصدارين للمقارنة
                </Button>
              </CardContent>
            </Card>
          )}
          {/* Setup Screen — Side-by-Side Source Panels */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {(["left", "right"] as const).map((side) => {
              const wb = side === "left" ? leftWb : rightWb;
              const sh = side === "left" ? leftSheet : rightSheet;
              const fileRef = side === "left" ? leftFileRef : rightFileRef;
              const sheetName = side === "left" ? leftSheetName : rightSheetName;
              const keyIdxs = side === "left" ? keyColsLeft : keyColsRight;
              const setKeyIdxs = side === "left" ? setKeyColsLeft : setKeyColsRight;
              const toggleKeyCol = (colIdx: number) => {
                setKeyIdxs((prev) => {
                  if (prev.includes(colIdx)) {
                    return prev.length > 1 ? prev.filter((c) => c !== colIdx) : prev;
                  }
                  return [...prev, colIdx].sort((a, b) => a - b);
                });
                setResult(null);
              };
              return (
                <Card key={side} className="border-border/70">
                  <CardHeader className="py-2.5 px-3 border-b bg-muted/20 flex flex-row items-center justify-between space-y-0">
                    <CardTitle className="text-xs font-bold">
                      {side === "left" ? "FILE 1 — الأصل" : "FILE 2 — الجديد"}
                    </CardTitle>
                    <div className="flex items-center gap-1">
                      <input
                        ref={fileRef}
                        type="file"
                        accept=".xlsx,.xlsm,.xls,.csv"
                        className="hidden"
                        onChange={(e) => void handleFileUpload(side, e.target.files?.[0])}
                      />
                      <Button size="sm" variant="outline" className="h-6 text-[11px]" onClick={() => fileRef.current?.click()}>
                        <FileSpreadsheet className="h-3 w-3 ms-1" />
                        فتح ملف
                      </Button>
                      <Button size="sm" variant="ghost" className="h-6 text-[11px]" onClick={() => setPasteTarget(side)}>
                        <ClipboardPaste className="h-3 w-3 ms-1" />
                        لصق
                      </Button>
                    </div>
                  </CardHeader>
                  <CardContent className="p-3 space-y-2 text-xs">
                    {!wb ? (
                      <FileDropZone
                        accept=".xlsx,.xlsm,.xls,.csv,.xml,.txt"
                        label="اسحب ملف Excel / CSV / XML وأفلته هنا"
                        hint="أو انقر للتصفح — معالجة محلية بالكامل"
                        onFilesSelected={(files) => void handleFileUpload(side, files[0])}
                      />
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-[11px] truncate max-w-[200px]">{wb.fileName}</span>
                          <Badge variant="outline" className="font-mono text-[10px]">{sh?.rowCount ?? 0} صف</Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            className="h-7 rounded border bg-background px-1.5 text-[11px]"
                            value={sheetName}
                            onChange={(e) => {
                              const nextName = e.target.value;
                              if (side === "left") setLeftSheetName(nextName);
                              else setRightSheetName(nextName);
                              setResult(null);
                            }}
                          >
                            {wb.sheets.map((s) => (
                              <option key={s.name} value={s.name}>
                                {s.name} ({s.rowCount})
                              </option>
                            ))}
                          </select>
                          <select
                            className="h-7 rounded border bg-background px-1.5 text-[11px]"
                            value={keyIdxs[0] ?? 0}
                            onChange={(e) => {
                              const primary = Number(e.target.value);
                              setKeyIdxs([primary]);
                              setResult(null);
                            }}
                          >
                            {(sh?.headers ?? []).map((h, i) => (
                              <option key={i} value={i}>KEY: {h}</option>
                            ))}
                          </select>
                          {keyIdxs.length > 1 && (
                            <Badge variant="secondary" className="text-[10px]">
                              مفتاح مركب ({keyIdxs.length})
                            </Badge>
                          )}
                        </div>
                        {(sh?.headers ?? []).length > 1 && (
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            <span className="text-[10px] text-muted-foreground ms-1">مفاتيح مركبة:</span>
                            {(sh?.headers ?? []).slice(0, 8).map((h, i) => {
                              const active = keyIdxs.includes(i);
                              return (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() => toggleKeyCol(i)}
                                  className={`px-1.5 py-0.5 rounded border text-[10px] transition-colors ${
                                    active
                                      ? "bg-primary text-primary-foreground border-primary font-semibold"
                                      : "bg-background hover:bg-muted text-muted-foreground border-border"
                                  }`}
                                  title={active ? "إزالة من المفتاح المركب" : "إضافة للمفتاح المركب"}
                                >
                                  {h || `Col ${i + 1}`}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        {/* Hygiene toolbar */}
                        <div className="flex flex-wrap gap-1 pt-1">
                          <Button size="sm" variant="ghost" className="h-6 text-[10px] px-2" onClick={() => applyHygiene(side, "trim")}>
                            <Scissors className="h-3 w-3 ms-1" />Trim
                          </Button>
                          <Button size="sm" variant="ghost" className="h-6 text-[10px] px-2" onClick={() => applyHygiene(side, "empty")}>
                            <Trash2 className="h-3 w-3 ms-1" />Del Empty
                          </Button>
                          <Button size="sm" variant="ghost" className="h-6 text-[10px] px-2" onClick={() => applyHygiene(side, "dedup")}>
                            <Layers className="h-3 w-3 ms-1" />Dedup
                          </Button>
                          <Button size="sm" variant="ghost" className="h-6 text-[10px] px-2" onClick={() => applyHygiene(side, "sort")}>
                            Sort
                          </Button>
                          <Button size="sm" variant="ghost" className="h-6 text-[10px] px-2" onClick={() => applyHygiene(side, "copy")}>
                            <Copy className="h-3 w-3 ms-1" />Copy
                          </Button>
                        </div>
                      </>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {/* Compare Control Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/20 p-2.5 text-xs">
            <div className="flex items-center gap-2 flex-wrap">
              <Button size="sm" disabled={!leftWb || !rightWb || comparing} onClick={runComparison}>
                <Play className="h-3.5 w-3.5 ms-1" />
                {comparing ? "جاري المقارنة..." : "مقارنة الملفات ⇄"}
              </Button>
              <Button size="sm" variant="outline" disabled={!leftWb && !rightWb} onClick={reverseSides}>
                <ArrowLeftRight className="h-3.5 w-3.5 ms-1" />
                عكس الطرفين
              </Button>
              <select
                className="h-8 rounded border bg-background px-2 text-xs"
                value={formulaMode}
                onChange={(e) => setFormulaMode(e.target.value as FormulaCompareMode)}
              >
                <option value="r1c1">مقارنة المعادلات: نسبية R1C1</option>
                <option value="literal">مقارنة المعادلات: حرفية</option>
              </select>
            </div>
            {result ? (
              <div className="flex items-center gap-1.5 flex-wrap">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(buildDiffTsv(result));
                    toast.success("تم نسخ جدول الاختلافات إلى الحافظة.");
                  }}
                >
                  <Copy className="h-3.5 w-3.5 ms-1" />
                  نسخ
                </Button>
                <Button size="sm" variant="outline" onClick={() => downloadHtmlDiffReport(result)}>
                  <Download className="h-3.5 w-3.5 ms-1" />
                  HTML
                </Button>
                <Button size="sm" variant="outline" onClick={() => downloadCsvDiffReport(result)}>
                  CSV
                </Button>
                <Button size="sm" variant="outline" onClick={() => downloadJsonDiffReport(result)}>
                  JSON
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const href = buildComparisonEmailLink({
                      subject: `تقرير مقارنة: ${result.leftFileName} vs ${result.rightFileName}`,
                      body: `إجمالي الصفوف: ${result.counters.totalGroups}\nمضاف: ${result.counters.addedRows} | محذوف: ${result.counters.deletedRows} | معدّل: ${result.counters.modifiedRows}\nصافي الفرق: ${result.counters.netVariance}`,
                    });
                    window.location.href = href;
                  }}
                >
                  بريد
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    void exportStyledExcelReport(result)
                      .then(() => toast.success("تم تصدير تقرير Excel الملوّن (ExcelJS)."))
                      .catch((e: any) => toast.error(e?.message || "تعذر تصدير Excel"));
                  }}
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 ms-1" />
                  Excel ملوّن
                </Button>
                {leftWb?.revisionId && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={approvingAddendum}
                    onClick={() => void approveAddendumToNewRev()}
                  >
                    {approvingAddendum ? "جاري الاعتماد..." : "اعتماد الملحق في REV جديد"}
                  </Button>
                )}
              </div>
            ) : null}
          </div>

          {/* Results Workspace */}
          {result ? (
            <div className="space-y-3">
              {/* Clickable Counters */}
              <div className="flex flex-wrap gap-2 text-xs">
                {([
                  ["all", `الكل (${result.counters.totalGroups})`],
                  ["diffs_only", "الفروق فقط"],
                  ["unchanged", `مطابق (${result.counters.unchangedRows})`],
                  ["added", `مضاف (${result.counters.addedRows})`],
                  ["deleted", `محذوف (${result.counters.deletedRows})`],
                  ["modified", `معدّل (${result.counters.modifiedRows})`],
                  ["formula_changed", `معادلة (${result.counters.formulaChangedRows})`],
                  ["moved", `منقول (${result.counters.movedRows})`],
                  ["ambiguous", `ملتبس (${result.counters.ambiguousRows})`],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStatusFilter(key)}
                    className={cn(
                      "px-2.5 py-1 rounded-full border text-xs font-medium transition-colors",
                      statusFilter === key
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background hover:bg-muted border-border",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Financial Impact Bar */}
              <div className="grid grid-cols-2 md:grid-cols-6 gap-2 text-xs">
                <Card><CardContent className="p-2.5"><div className="text-muted-foreground">الأصل</div><div className="font-mono font-bold text-foreground">{fmtSAR(result.counters.baseTotal)}</div></CardContent></Card>
                <Card><CardContent className="p-2.5"><div className="text-muted-foreground">الجديد</div><div className="font-mono font-bold text-foreground">{fmtSAR(result.counters.newTotal)}</div></CardContent></Card>
                <Card><CardContent className="p-2.5"><div className="text-muted-foreground">أثر الكمية</div><div className="font-mono font-bold text-sky-700 dark:text-sky-300">{fmtSAR(result.counters.quantityImpact)}</div></CardContent></Card>
                <Card><CardContent className="p-2.5"><div className="text-muted-foreground">أثر السعر</div><div className="font-mono font-bold text-amber-700 dark:text-amber-300">{fmtSAR(result.counters.priceImpact)}</div></CardContent></Card>
                <Card><CardContent className="p-2.5"><div className="text-muted-foreground">صافي الفرق</div><div className="font-mono font-bold text-primary dark:text-blue-400">{fmtSAR(result.counters.netVariance)}</div></CardContent></Card>
                <Card>
                  <CardContent className="p-2.5 flex items-center gap-1.5">
                    {result.counters.reconciled ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-300" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-amber-700 dark:text-amber-300" />
                    )}
                    <span className="font-semibold text-foreground">
                      {result.counters.reconciled ? "متوازن حتى الهللة" : "فرق للمراجعة"}
                    </span>
                  </CardContent>
                </Card>
              </div>

              {/* Toolbar: View Toggle & Search */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-1">
                  <Button size="sm" variant={viewLayout === "excel_v3" ? "default" : "outline"} className="h-7 text-[11px]" onClick={() => setViewLayout("excel_v3")}>
                    <FileSpreadsheet className="h-3.5 w-3.5 ms-1" />مصنفات Excel التفاعلية (V3.0)
                  </Button>
                  <Button size="sm" variant={viewLayout === "side_by_side" ? "default" : "outline"} className="h-7 text-[11px]" onClick={() => setViewLayout("side_by_side")}>
                    <Columns2 className="h-3.5 w-3.5 ms-1" />متجاور (ملخص)
                  </Button>
                  <Button size="sm" variant={viewLayout === "unified" ? "default" : "outline"} className="h-7 text-[11px]" onClick={() => setViewLayout("unified")}>
                    <Rows3 className="h-3.5 w-3.5 ms-1" />موحد
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <Filter className="h-3.5 w-3.5 text-muted-foreground" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="بحث بالمفتاح أو النص أو الوسم..."
                    className="h-7 rounded border bg-background px-2 text-xs w-56"
                  />
                </div>
              </div>

              {viewLayout === "excel_v3" ? (
                <ExcelCompareWorkspace
                  leftWorkbook={leftWb}
                  rightWorkbook={rightWb}
                  leftSheetName={leftSheetName}
                  rightSheetName={rightSheetName}
                  compareResult={result}
                  leftRawBuffer={leftRawBuffer}
                  leftRawSourceName={leftRawSourceName}
                  leftRawSha256={leftRawSha256}
                  columnMappings={activeColumnMappings}
                  onSelectLeftSheet={(name) => {
                    if (name !== leftSheetName) {
                      setLeftSheetName(name);
                      setResult(null);
                      toast.info(`تم تغيير الورقة المرجعية إلى «${name}» — اضغط مقارنة لتحديث الفروق.`);
                    }
                  }}
                  onSelectRightSheet={(name) => {
                    if (name !== rightSheetName) {
                      setRightSheetName(name);
                      setResult(null);
                      toast.info(`تم تغيير الورقة المقارنة إلى «${name}» — اضغط مقارنة لتحديث الفروق.`);
                    }
                  }}
                />
              ) : (
              <>
              {/* Diff Grid */}
              <Card className="overflow-hidden">
                <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 z-10 bg-muted text-foreground border-b border-border">
                      <tr>
                        <th className="p-2 text-start">الحالة</th>
                        <th className="p-2 text-start">المفتاح</th>
                        <th className="p-2 text-start">الوسوم / المواصفات</th>
                        <th className="p-2 text-end">أثر الكمية</th>
                        <th className="p-2 text-end">أثر السعر</th>
                        <th className="p-2 text-end">صافي الفرق</th>
                        <th className="p-2 text-center">قرار الدمج</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {filteredGroups.map((g) => {
                        const meta = STATUS_META[g.status];
                        return (
                          <tr
                            key={g.id}
                            onClick={() => setSelectedGroupId(g.id)}
                            className={cn(
                              "cursor-pointer hover:bg-accent/50 transition-colors",
                              meta.rowCls,
                              selectedGroupId === g.id && "ring-1 ring-inset ring-primary",
                            )}
                          >
                            <td className="p-2">
                              <Badge variant="secondary" className={meta.badge}>{meta.label}</Badge>
                            </td>
                            <td className="p-2 font-mono font-bold text-foreground">{g.keyValue}</td>
                            <td className="p-2">
                              <div className="flex flex-wrap gap-1">
                                {g.tags.map((t) => (
                                  <Badge key={t} variant="outline" className="text-[10px]">{t}</Badge>
                                ))}
                              </div>
                              {g.rateTransferBlockReason ? (
                                <div className="text-[10px] text-amber-700 dark:text-amber-300 mt-0.5">{g.rateTransferBlockReason}</div>
                              ) : null}
                            </td>
                            <td className="p-2 text-end font-mono text-foreground">{fmtSAR(g.quantityImpact)}</td>
                            <td className="p-2 text-end font-mono text-foreground">{fmtSAR(g.priceImpact)}</td>
                            <td className="p-2 text-end font-mono font-bold text-foreground">{fmtSAR(g.netDelta)}</td>
                            <td className="p-2 text-center">
                              <select
                                value={decisions[g.id] ?? "pending"}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) =>
                                  setDecisions((prev) => ({
                                    ...prev,
                                    [g.id]: e.target.value as MergeIdentityDecision,
                                  }))
                                }
                                className="h-6 rounded border border-border bg-background text-foreground px-1 text-[10px]"
                              >
                                <option value="accept_new">قبول التعديل</option>
                                <option value="keep_old">الاحتفاظ بالقديم</option>
                                <option value="review_rate">مراجعة السعر</option>
                                <option value="mark_unpriced">جديد غير مسعّر</option>
                                <option value="exclude_deleted">استبعاد المحذوف</option>
                                <option value="manual_conflict">قرار يدوي</option>
                              </select>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>

              {/* Selected Row Inspector */}
              {activeGroup ? (
                <Card>
                  <CardHeader className="py-2.5 px-3 border-b bg-muted/20">
                    <CardTitle className="text-xs font-bold">
                      تفاصيل الفرق: <span className="font-mono">{activeGroup.keyValue}</span> ({activeGroup.matchBasis})
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-3 overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="border-b border-border bg-muted/60 text-foreground">
                        <tr>
                          <th className="p-1.5 text-start">العمود</th>
                          <th className="p-1.5 text-start">الأصل</th>
                          <th className="p-1.5 text-start">الجديد</th>
                          <th className="p-1.5 text-start">حالة المعادلة</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/50">
                        {activeGroup.cellDiffs.map((cd, idx) => (
                          <tr
                            key={idx}
                            className={cn(
                              cd.formulaChanged
                                ? "bg-purple-500/10"
                                : cd.valueChanged
                                  ? "bg-amber-500/10"
                                  : "odd:bg-card even:bg-muted/15",
                            )}
                          >
                            <td className="p-1.5 font-medium text-foreground">{cd.colLabel}</td>
                            <td className="p-1.5 font-mono text-foreground">
                              {cd.leftCell?.displayText ?? "—"}
                              {cd.leftCell?.formula ? (
                                <span className="block text-[10px] text-purple-700 dark:text-purple-300">{cd.leftCell.formula}</span>
                              ) : null}
                            </td>
                            <td className="p-1.5 font-mono text-foreground">
                              {cd.rightCell?.displayText ?? "—"}
                              {cd.rightCell?.formula ? (
                                <span className="block text-[10px] text-purple-700 dark:text-purple-300">{cd.rightCell.formula}</span>
                              ) : null}
                            </td>
                            <td className="p-1.5 text-[10px] text-muted-foreground">{cd.formulaState}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </CardContent>
                </Card>
              ) : null}
              </>
              )}

              {/* Workbook Metadata Diffs (Comments / Defined Names / Formats / VBA) */}
              {metadataDiffs.length > 0 ? (
                <Card>
                  <CardHeader className="py-2.5 px-3 border-b bg-muted/20">
                    <CardTitle className="text-xs font-bold">
                      فروق البيانات الوصفية (التنسيقات / التعليقات / الأسماء المعرّفة / VBA) — {metadataDiffs.length}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-2 overflow-x-auto max-h-56 overflow-y-auto">
                    <table className="w-full text-xs">
                      <thead className="border-b border-border bg-muted/60 text-foreground">
                        <tr>
                          <th className="p-1.5 text-start">النوع</th>
                          <th className="p-1.5 text-start">المرجع</th>
                          <th className="p-1.5 text-start">الحالة</th>
                          <th className="p-1.5 text-start">قبل</th>
                          <th className="p-1.5 text-start">بعد</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {metadataDiffs.map((md, idx) => (
                          <tr key={idx}>
                            <td className="p-1.5 font-mono">{md.kind}</td>
                            <td className="p-1.5 font-mono">{md.key}</td>
                            <td className="p-1.5"><Badge variant="outline" className="text-[10px]">{md.status}</Badge></td>
                            <td className="p-1.5 font-mono text-muted-foreground max-w-[180px] truncate">{md.before || "—"}</td>
                            <td className="p-1.5 font-mono max-w-[180px] truncate">{md.after || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </CardContent>
                </Card>
              ) : null}
            </div>
          ) : null}
        </>
      )}

      {/* Paste Dialog */}
      <Dialog open={pasteTarget !== null} onOpenChange={(open) => !open && setPasteTarget(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              لصق نطاق بيانات من Excel ({pasteTarget === "left" ? "الأصل" : "الجديد"})
            </DialogTitle>
          </DialogHeader>
          <textarea
            rows={8}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="الصق الصفوف المنسوخة من Excel (مفصولة بـ Tab أو فاصلة)..."
            className="w-full rounded border bg-background p-2 font-mono text-xs"
            dir="auto"
          />
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setPasteTarget(null)}>إلغاء</Button>
            <Button size="sm" onClick={applyPaste}>تحميل النطاق</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
