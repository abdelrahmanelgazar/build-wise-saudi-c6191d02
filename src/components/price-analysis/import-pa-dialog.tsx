import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { estimationClient } from "@/lib/estimation-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Upload, FileSpreadsheet, AlertCircle, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { fmtSAR } from "@/lib/format";
import { useActiveProjectId } from "@/lib/active-project";
import { syncBoqItemBreakdownFromPa, syncCoverageRecordFromAnalysis } from "@/lib/pa-sync";
import {
  parseExternalAnalysisWorkbook,
  type ExternalAnalysisPreview,
  type ImportPurpose,
} from "@/lib/pa-import-engine";

export function ImportPaDialog({
  boqItemId,
  triggerLabel = "استيراد Excel",
}: {
  boqItemId: string;
  triggerLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [fileBytes, setFileBytes] = useState<Uint8Array | null>(null);
  const [fileName, setFileName] = useState("");
  const [selectedSheet, setSelectedSheet] = useState<string>("");
  const [sourceBasis, setSourceBasis] = useState<"per_unit" | "batch_total">("per_unit");
  const [itemBaseQty, setItemBaseQty] = useState<number>(1);
  const [includesWaste, setIncludesWaste] = useState<boolean>(false);
  const [importPurpose, setImportPurpose] = useState<ImportPurpose>("editable_direct");
  const [parsed, setParsed] = useState<ExternalAnalysisPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replace, setReplace] = useState(true);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const qc = useQueryClient();
  const projectId = useActiveProjectId();

  const runPreview = async (
    bytes: Uint8Array,
    name: string,
    opts?: {
      sheetName?: string;
      basis?: "per_unit" | "batch_total";
      baseQty?: number;
      inclWaste?: boolean;
      purpose?: ImportPurpose;
    },
  ) => {
    setError(null);
    try {
      const preview = await parseExternalAnalysisWorkbook({
        bytes,
        fileName: name,
        ...(opts?.sheetName ? { sheetName: opts.sheetName } : {}),
        sourceBasis: opts?.basis ?? sourceBasis,
        itemBaseQty: opts?.baseQty ?? itemBaseQty,
        includesWaste: opts?.inclWaste ?? includesWaste,
        importPurpose: opts?.purpose ?? importPurpose,
      });
      if (preview.items.length === 0) {
        throw new Error("لم يتم العثور على صفوف موارد صالحة بعد تصفية المجاميع والعناوين.");
      }
      setParsed(preview);
      setSelectedSheet(preview.sheetName);
    } catch (e) {
      setParsed(null);
      setError((e as Error).message);
    }
  };

  const onFile = async (file: File) => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    setFileBytes(bytes);
    setFileName(file.name);
    await runPreview(bytes, file.name);
  };

  const importMut = useMutation({
    mutationFn: async () => {
      if (!parsed) return;
      if (importPurpose === "historical_selling_reference") {
        throw new Error(
          "HISTORICAL_REFERENCE_ONLY: العينة مصنّفة كمرجع بيع تاريخي فقط — لا تُدرج كتحليل مباشر قبل إثبات أساس التكلفة والموارد.",
        );
      }

      const { data: u } = await estimationClient.auth.getUser();
      const userId = u.user?.id;
      if (!userId) throw new Error("غير مسجل دخول");

      // Validate rows BEFORE mutating existing DB rows (prevents partial delete on failure)
      const rowsToInsert = parsed.items.map((it, idx) => ({
        boq_item_id: boqItemId,
        user_id: userId,
        project_id: projectId,
        resource_type: it.resource_type,
        description_ar: it.description_ar,
        unit: it.unit || "وحدة",
        quantity: it.normalizedQuantity,
        waste_pct: it.waste_pct,
        unit_price: it.unit_price,
        formula_expression: it.originalFormula ?? null,
        source_ref: {
          fileName: parsed.fileName,
          fileSha256: parsed.fileSha256,
          sheetName: it.sheetName,
          rowIndex: it.rowIndex,
          headerFingerprint: parsed.headerFingerprint,
        },
        sort_order: idx,
      }));

      if (rowsToInsert.length === 0) {
        throw new Error("لا توجد سطور صالحة للاستيراد.");
      }

      let previousRows: Array<Record<string, unknown>> = [];
      if (replace) {
        const { data: prevData } = await estimationClient
          .from("price_analysis_items")
          .select("*")
          .eq("boq_item_id", boqItemId);
        previousRows = (prevData as Array<Record<string, unknown>> | null) ?? [];

        const { error: delErr } = await estimationClient
          .from("price_analysis_items")
          .delete()
          .eq("boq_item_id", boqItemId);
        if (delErr) throw delErr;
      }

      const { error: insErr } = await estimationClient.from("price_analysis_items").insert(rowsToInsert as any);
      if (insErr) {
        if (replace && previousRows.length > 0) {
          await estimationClient.from("price_analysis_items").insert(previousRows as any);
        }
        throw insErr;
      }

      // Save reusable import map fingerprint
      try {
        await (estimationClient as any).from("analysis_import_mappings").insert({
          workspace_id: userId,
          project_id: projectId,
          name: `${parsed.fileName} (${parsed.sheetName})`,
          mapping_version: 1,
          header_fingerprint: parsed.headerFingerprint,
          sheet_name: parsed.sheetName,
          header_row_index: parsed.headerRowIndex,
          source_file_sha256: parsed.fileSha256,
          created_by: userId,
        });
      } catch {
        // non-fatal mapping persistence
      }

      // Direct cost ONLY from Excel — target tender markup rules stay owned by the tender!
      await syncBoqItemBreakdownFromPa(boqItemId);
      if (parsed.parameters.length > 0) {
        await estimationClient
          .from("boq_items")
          .update({ analysis_parameters: parsed.parameters as any } as any)
          .eq("id", boqItemId);
      }
      await syncCoverageRecordFromAnalysis({
        projectId,
        boqItemId,
        userId,
        assemblyId: "excel-import-pa",
        assemblyCode: "EXCEL-PA-V4",
        coverageStatus: "matched",
        evidenceNote: `استيراد Excel مرن (${parsed.items.length} سطور · ${parsed.sheetName} · صف الرأس ${parsed.headerRowIndex + 1})`,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pa_items", boqItemId] });
      qc.invalidateQueries({ queryKey: ["pa_items_project", projectId] });
      qc.invalidateQueries({ queryKey: ["pa_markup", boqItemId] });
      qc.invalidateQueries({ queryKey: ["boq_items"] });
      toast.success("تم الاستيراد المرن بالتكلفة المباشرة ومزامنة جدول الكميات!");
      setOpen(false);
      setParsed(null);
      setFileBytes(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
          <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-500" />
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto" dir="rtl">
        <DialogHeader>
          <DialogTitle>معالج استيراد تحليل السعر المرن (V4.0)</DialogTitle>
          <DialogDescription className="text-xs">
            يفحص كل أوراق وصفوف الملف (بما فيها الجداول بعد الصف 30 وأعمدة <strong>Rate (SAR)</strong>)، ويوحّد وحدات الأساس والهالك قبل التطبيق.
          </DialogDescription>
        </DialogHeader>

        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,.xls"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onFile(f);
          }}
        />

        {!parsed && !error && (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex h-32 w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-border bg-muted/20 hover:bg-muted/40"
          >
            <FileSpreadsheet className="h-8 w-8 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">اضغط لاختيار مصنف تحليل Excel (.xlsx)</span>
          </button>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">فشل القراءة</div>
              <div className="text-xs mt-0.5">{error}</div>
              <Button size="sm" variant="ghost" className="mt-2 h-7 text-xs" onClick={() => fileRef.current?.click()}>
                اختر ملف آخر
              </Button>
            </div>
          </div>
        )}

        {parsed && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-md border border-border bg-muted/20 p-2.5">
              <div>
                <Label className="text-[10px]">الورقة المستهدفة</Label>
                <Select
                  value={selectedSheet || parsed.sheetName}
                  onValueChange={(v) => {
                    setSelectedSheet(v);
                    if (fileBytes) void runPreview(fileBytes, fileName, { sheetName: v });
                  }}
                >
                  <SelectTrigger className="mt-1 h-7 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {parsed.availableSheets.map((s) => (
                      <SelectItem key={s.sheetName} value={s.sheetName} className="text-xs">
                        {s.sheetName} {s.headerRowIndex !== null ? `(رأس ص${s.headerRowIndex + 1})` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="text-[10px]">غرض الاستيراد</Label>
                <Select
                  value={importPurpose}
                  onValueChange={(v) => {
                    const p = v as ImportPurpose;
                    setImportPurpose(p);
                    if (fileBytes) void runPreview(fileBytes, fileName, { sheetName: selectedSheet, purpose: p });
                  }}
                >
                  <SelectTrigger className="mt-1 h-7 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="editable_direct">تحليل مباشر قابل للتحرير</SelectItem>
                    <SelectItem value="subcontractor_lump">حزمة مقاول باطن مباشر</SelectItem>
                    <SelectItem value="historical_selling_reference">مرجع بيع تاريخي (للمقارنة)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="text-[10px]">أساس الكمية</Label>
                <Select
                  value={sourceBasis}
                  onValueChange={(v) => {
                    const b = v as "per_unit" | "batch_total";
                    setSourceBasis(b);
                    if (fileBytes) void runPreview(fileBytes, fileName, { sheetName: selectedSheet, basis: b });
                  }}
                >
                  <SelectTrigger className="mt-1 h-7 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="per_unit">لكل وحدة بند (1)</SelectItem>
                    <SelectItem value="batch_total">لإجمالي دفعة تحليل</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="text-[10px]">أساس الدفعة / الهالك</Label>
                <div className="flex items-center gap-1 mt-1">
                  {sourceBasis === "batch_total" && (
                    <Input
                      type="number"
                      min={0.01}
                      value={itemBaseQty}
                      onChange={(e) => {
                        const q = Math.max(0.01, Number(e.target.value) || 1);
                        setItemBaseQty(q);
                        if (fileBytes) void runPreview(fileBytes, fileName, { sheetName: selectedSheet, baseQty: q });
                      }}
                      className="h-7 w-16 text-xs"
                    />
                  )}
                  <label className="flex items-center gap-1 text-[10px]">
                    <input
                      type="checkbox"
                      checked={includesWaste}
                      onChange={(e) => {
                        setIncludesWaste(e.target.checked);
                        if (fileBytes) void runPreview(fileBytes, fileName, { sheetName: selectedSheet, inclWaste: e.target.checked });
                      }}
                    />
                    شامل الهالك
                  </label>
                </div>
              </div>
            </div>

            {/* Reconciliation Summary */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/25 bg-primary/5 p-2.5">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <span>
                  صف الرأس: <strong>{parsed.headerRowIndex + 1}</strong> · الموارد: <strong>{parsed.items.length}</strong> · المجاميع المستبعدة:{" "}
                  <strong>{parsed.excludedSubtotals.length}</strong>
                </span>
              </div>
              <div className="flex items-center gap-3 font-mono">
                <span>المصدر: <strong>{fmtSAR(parsed.sourceDirectTotal)}</strong></span>
                <span>محرك تقديري: <strong className="text-primary">{fmtSAR(parsed.engineDirectTotal)}</strong></span>
                <Badge variant={Math.abs(parsed.reconciliationDiff) < 0.05 ? "default" : "secondary"} className="text-[10px]">
                  فرق: {parsed.reconciliationDiff}
                </Badge>
              </div>
            </div>

            {parsed.warnings.length > 0 && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-amber-700 dark:text-amber-300 space-y-0.5">
                {parsed.warnings.map((w) => <div key={w}>• {w}</div>)}
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
              استبدال سطور التحليل الحالية (لا ينقل نسب هامش المصدر فوق سياسة العطاء)
            </label>

            <div className="max-h-56 overflow-auto rounded border border-border">
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 bg-muted/50 text-[10px]">
                  <tr>
                    <th className="px-2 py-1 text-start">النوع</th>
                    <th className="px-2 py-1 text-start">الوصف</th>
                    <th className="px-2 py-1">الوحدة</th>
                    <th className="px-2 py-1">الكمية الموحدة</th>
                    <th className="px-2 py-1">الهالك %</th>
                    <th className="px-2 py-1">التكلفة</th>
                  </tr>
                </thead>
                <tbody>
                  {parsed.items.slice(0, 60).map((it, i) => (
                    <tr key={i} className="border-t border-border/60">
                      <td className="px-2 py-1 text-start">{it.resource_type}</td>
                      <td className="px-2 py-1 text-start">{it.description_ar}</td>
                      <td className="px-2 py-1 text-center">{it.unit}</td>
                      <td className="px-2 py-1 text-center font-mono">{it.normalizedQuantity}</td>
                      <td className="px-2 py-1 text-center font-mono">{it.waste_pct}%</td>
                      <td className="px-2 py-1 text-center font-mono">{it.unit_price}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>إلغاء</Button>
          <Button
            onClick={() => importMut.mutate()}
            disabled={!parsed || importMut.isPending || importPurpose === "historical_selling_reference"}
          >
            {importMut.isPending ? "جاري الاستيراد…" : "تطبيق المسودة ومزامنة المقايسة"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
