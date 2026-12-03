import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { estimationClient } from "@/lib/estimation-client";
import { fmtSAR } from "@/lib/format";
import { previewUomConversion } from "@/lib/uom-registry";
import { getAllBreakdownTemplates } from "@/lib/breakdown-library";
import type { MarkupSettings } from "@/lib/estimation-calc";
import type { ComparisonItemRecord } from "@/lib/boq-comparison-service";
import {
  comparisonResourceTypes,
  comparisonRowCost,
  priceComparisonDraft,
  validComparisonRows,
  type ComparisonDraftRow,
} from "@/lib/boq-comparison-draft";

const emptyRow: ComparisonDraftRow = {
  description_ar: "",
  resource_type: "material",
  unit: "",
  quantity: 1,
  unit_price: 0,
  waste_pct: 0,
};
const resourceLabels = ["مواد", "معدات", "عمالة", "مقاول باطن", "اختبارات وضبط الجودة"];

function proposedRows(item: ComparisonItemRecord): ComparisonDraftRow[] {
  const templates = getAllBreakdownTemplates();
  const candidateId = item.selectedCandidateId ?? item.proposedCandidateId;
  const template = templates.find((entry) => entry.id === candidateId)
    ?? templates.find((entry) => entry.code === item.proposedCandidateCode);
  if (!template) return [];
  const conversion = previewUomConversion({
    fromUom: template.unit,
    toUom: item.ownerUnit,
    quantity: 1,
    unitPrice: 1,
  });
  if (!conversion.compatible) return [];
  const usedSourceIndices = new Set<number>();
  return template.items.map((row) => {
    const rowId = (row as { id?: string }).id;
    let matchedIdx = rowId
      ? item.priceSources.findIndex(
          (src, idx) => !usedSourceIndices.has(idx) && (src as { resourceId?: string }).resourceId === rowId,
        )
      : -1;
    if (matchedIdx === -1) {
      matchedIdx = item.priceSources.findIndex(
        (src, idx) =>
          !usedSourceIndices.has(idx) &&
          src.resourceName.trim() === row.description_ar.trim(),
      );
    }
    if (matchedIdx !== -1) usedSourceIndices.add(matchedIdx);
    const matchedSource = matchedIdx !== -1 ? item.priceSources[matchedIdx] : undefined;
    return {
      description_ar: row.description_ar,
      unit: row.unit,
      resource_type: row.resource_type,
      material_category: row.material_category ?? "primary",
      waste_pct: row.waste_pct ?? 0,
      quantity: row.quantity / conversion.conversionFactor,
      unit_price: matchedSource?.unitPrice ?? 0,
    };
  });
}

export function ComparisonDraftEditor({
  item,
  markups,
  isEn,
  startImport,
  baseline,
}: {
  item: ComparisonItemRecord;
  markups: MarkupSettings;
  isEn: boolean;
  startImport: boolean;
  baseline: { updatedAt: string; revision: number };
}) {
  const t = (ar: string, en: string) => (isEn ? en : ar);
  const [rows, setRows] = useState(
    () => item.draft?.rows ?? (startImport ? [] : proposedRows(item)),
  );
  const [version, setVersion] = useState(item.updatedAt);
  const [scopeNote, setScopeNote] = useState(item.draft?.scopeNote ?? "");
  const [replace, setReplace] = useState(item.replaceExistingAnalysis);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [importOpen, setImportOpen] = useState(startImport);
  const [file, setFile] = useState<File>();
  const [sheets, setSheets] = useState<string[]>([]);
  const [sheet, setSheet] = useState("");
  const [sourceQty, setSourceQty] = useState(1);
  const [directConfirmed, setDirectConfirmed] = useState(false);
  const [includesWaste, setIncludesWaste] = useState(false);
  const [preview, setPreview] = useState<ComparisonDraftRow[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const financials = priceComparisonDraft(rows, item.ownerQuantity, markups);
  const conflicts = item.uomConflict || item.scopeConflict || item.matchStatus !== "EXACT_MATCH";

  async function readFile() {
    if (!file) return;
    setBusy(true);
    setMessage("");
    setPreview([]);
    setSelected([]);
    try {
      let extracted: ComparisonDraftRow[];
      if (/\.xlsx?$/i.test(file.name)) {
        const { inspectExternalWorkbookForAnalysis, parseExternalAnalysisWorkbook } =
          await import("@/lib/pa-import-engine");
        const bytes = new Uint8Array(await file.arrayBuffer());
        setSheets(inspectExternalWorkbookForAnalysis(bytes).workbook.SheetNames);
        const result = await parseExternalAnalysisWorkbook({
          bytes,
          fileName: file.name,
          ...(sheet ? { sheetName: sheet } : {}),
          sourceBasis: sourceQty === 1 ? "per_unit" : "batch_total",
          itemBaseQty: sourceQty,
          includesWaste,
        });
        setSheet(result.sheetName);
        setMessage(result.warnings.join(" · "));
        extracted = result.items.map((row) => ({
          description_ar: row.description_ar,
          unit: row.unit,
          resource_type: row.resource_type,
          quantity: row.normalizedQuantity,
          unit_price: row.unit_price,
          waste_pct: row.waste_pct,
          is_waste_inclusive: includesWaste,
          notes: [row.notes, result.fileName, result.fileSha256, row.sheetName + ":" + row.rowIndex]
            .filter(Boolean)
            .join(" · "),
        }));
      } else {
        const { detectAndRedactBankAccount, extractQuoteDraftFromFile } =
          await import("@/lib/quote-document-extractor");
        const result = await extractQuoteDraftFromFile(file, [], (progress) =>
          setMessage(progress.message),
        );
        setMessage([result.currency, ...result.warnings].join(" · "));
        const excluded = new Set(
          result.triageLines
            ?.filter(
              (line) =>
                line.isBankAccountRedacted ||
                ["quote_header", "terms_and_charges", "summary_or_excluded"].includes(line.bucket),
            )
            .map((line) => line.linkedItemId) ?? [],
        );
        extracted = result.lines
          .filter(
            (line) =>
              !excluded.has(line.id) &&
              !detectAndRedactBankAccount(line.evidence.rawText).isBankLine,
          )
          .map((line) => ({
            description_ar: line.description,
            unit: line.unit,
            resource_type: "subcontractor",
            quantity: line.quantity == null ? 0 : line.quantity / sourceQty,
            unit_price: result.currency === "SAR" ? (line.netExclVatPrice ?? 0) : 0,
            notes: [
              result.fileName,
              result.sha256,
              line.evidence.pageNumber && "Page " + line.evidence.pageNumber,
              line.evidence.rowNumber && "Row " + line.evidence.rowNumber,
              line.reviewReason,
            ]
              .filter(Boolean)
              .join(" · "),
          }));
      }
      setPreview(extracted);
      if (!extracted.length)
        setMessage(
          t("لم تُستخرج صفوف قابلة للمراجعة من الملف.", "No rows could be extracted for review."),
        );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function save(approve: boolean) {
    if (approve && (!validComparisonRows(rows) || (conflicts && !scopeNote.trim()))) return;
    setBusy(true);
    try {
      const { data: owner, error: ownerError } = await estimationClient
        .from("boq_items")
        .select("id,updated_at,analysis_revision")
        .eq("project_id", item.projectId)
        .eq("id", item.boqItemId)
        .single();
      if (ownerError || !owner) throw new Error(ownerError?.message ?? "BOQ item unavailable");
      if (
        owner.updated_at !== baseline.updatedAt ||
        (owner.analysis_revision ?? 1) !== baseline.revision
      ) {
        throw new Error(
          t(
            "تغيّر بند المقايسة منذ فتح المسودة. راجع البند الحالي قبل إعادة التسعير.",
            "The BOQ item changed after the draft was opened.",
          ),
        );
      }
      const { data: auth } = await estimationClient.auth.getUser();
      if (!auth.user) throw new Error("Sign in required");
      const now = new Date().toISOString();
      const { data, error } = await estimationClient
        .from("boq_comparison_items")
        .update({
          comparison_draft: {
            rows,
            scopeNote,
            boqUpdatedAt: owner.updated_at,
            analysisRevision: owner.analysis_revision ?? 1,
          },
          review_decision: approve ? "approved" : "pending_decision",
          replace_existing_analysis: replace,
          decided_at: now,
          decided_by: auth.user.id,
          apply_status: "not_applied",
          apply_error: null,
          direct_unit_cost: financials.directUnitCost,
          proposed_unit_rate: financials.approvedUnitRate,
          line_total_selling: financials.lineSellingPrice,
          updated_at: now,
        } as any)
        .eq("id", item.id)
        .eq("batch_id", item.batchId)
        .eq("updated_at", version)
        .select("updated_at");
      if (error || !data?.length)
        throw new Error(
          error?.message ??
            t(
              "تغيّرت المسودة في تبويب آخر. أعد تحميل الصفحة.",
              "The draft changed in another tab. Reload this page.",
            ),
        );
      setVersion((data[0] as any).updated_at);
      toast.success(
        approve
          ? t(
              "تم الاعتماد للتطبيق من شاشة المقارنة",
              "Approved for application from the review page",
            )
          : t("تم حفظ المسودة", "Draft saved"),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const edit = (index: number, patch: Partial<ComparisonDraftRow>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  return (
    <main className="space-y-4 p-5">
      <h1 className="text-xl font-semibold">
        {t("مسودة تحليل السعر", "Rate analysis draft")} · {item.itemNo}
      </h1>
      <p>{item.ownerDescription}</p>
      {!rows.length && !startImport && (
        <p role="status" className="rounded border p-2 text-sm">
          {t("تعذّر تحميل موارد متوافقة من النموذج. راجع وحدة البند ومصدر المقترح، أو استورد التحليل من الملف.", "No compatible template resources were loaded. Review the unit and proposal source, or import the analysis.")}
        </p>
      )}
      <p>
        {item.ownerQuantity} {item.ownerUnit}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setRows([...rows, { ...emptyRow }])}>
          {t("إضافة مورد", "Add resource")}
        </Button>
        <Button variant="outline" onClick={() => setImportOpen(!importOpen)}>
          {t("استيراد من ملف خارجي", "Import external file")}
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => void save(false)}>
          {t("حفظ مسودة", "Save draft")}
        </Button>
        <Button
          disabled={
            busy ||
            !validComparisonRows(rows) ||
            (conflicts && !scopeNote.trim()) ||
            (item.existingDirectUnitCost !== null && !replace)
          }
          onClick={() => void save(true)}
        >
          {t("اعتماد التسعير المعدّل", "Approve edited pricing")}
        </Button>
      </div>
      {importOpen && (
        <section className="space-y-3 rounded border p-3">
          <Input
            type="file"
            accept=".xlsx,.xls,.pdf,.png,.jpg,.jpeg,.webp,.bmp,.tif,.tiff"
            onChange={(event) => {
              setFile(event.target.files?.[0]);
              setSheets([]);
              setSheet("");
              setPreview([]);
              setSelected([]);
              setDirectConfirmed(false);
            }}
          />
          {sheets.length > 0 && (
            <select
              value={sheet}
              onChange={(event) => {
                setSheet(event.target.value);
                setPreview([]);
                setSelected([]);
              }}
            >
              {sheets.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          )}
          <label className="flex items-center gap-2">
            {t("كمية البند التي تغطيها أرقام الملف", "BOQ quantity covered by file")}{" "}
            <Input
              className="w-32"
              type="number"
              min="0.000001"
              value={sourceQty}
              onChange={(e) => {
                setSourceQty(Number(e.target.value));
                setPreview([]);
              }}
            />
          </label>
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={includesWaste}
              onChange={(e) => {
                setIncludesWaste(e.target.checked);
                setPreview([]);
              }}
            />
            {t("الاستهلاك المستورد يشمل الهالك", "Imported consumption includes waste")}
          </label>
          <Button disabled={!file || busy || sourceQty <= 0} onClick={() => void readFile()}>
            {t("قراءة ومعاينة الملف", "Read and preview file")}
          </Button>
          {message && <p role="status">{message}</p>}
          {preview.map((row, i) => (
            <label className="flex gap-2" key={i}>
              <input
                type="checkbox"
                checked={selected.includes(i)}
                onChange={(e) =>
                  setSelected(
                    e.target.checked ? [...selected, i] : selected.filter((value) => value !== i),
                  )
                }
              />
              {row.description_ar} · {row.quantity} {row.unit} ·{" "}
              {row.unit_price || t("سعر مطلوب", "Price required")}
            </label>
          ))}
          {preview.length > 0 && (
            <>
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  checked={directConfirmed}
                  onChange={(e) => setDirectConfirmed(e.target.checked)}
                />
                {t(
                  "راجعت النطاق والوحدات والأسعار وأؤكد أنها تكلفة مباشرة بالريال قبل الضريبة",
                  "I verified scope, units and direct SAR rates before tax",
                )}
              </label>
              <div className="flex gap-2">
                {[false, true].map((replaceRows) => (
                  <Button
                    key={String(replaceRows)}
                    variant="outline"
                    disabled={!directConfirmed || !selected.length}
                    onClick={() => {
                      const imported = preview.filter((_, i) => selected.includes(i));
                      setRows(replaceRows ? imported : [...rows, ...imported]);
                      setPreview([]);
                      setSelected([]);
                      setImportOpen(false);
                    }}
                  >
                    {replaceRows
                      ? t("استبدال صفوف المسودة", "Replace draft rows")
                      : t("إضافة المحدد للمسودة", "Append selected rows")}
                  </Button>
                ))}
              </div>
            </>
          )}
        </section>
      )}
      <div className="overflow-auto">
        <table className="w-full min-w-[900px] text-sm">
          <thead>
            <tr>
              {[
                t("الفئة", "Category"),
                t("المورد", "Resource"),
                t("الوحدة", "UOM"),
                t("الاستهلاك", "Consumption"),
                t("سعر المورد", "Rate"),
                t("الهالك %", "Waste %"),
                t("التكلفة", "Cost"),
                t("المصدر / الملاحظات", "Source / notes"),
                "",
              ].map((value) => (
                <th key={value}>{value}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                <td>
                  <select
                    value={row.resource_type}
                    onChange={(e) =>
                      edit(i, {
                        resource_type: e.target.value as ComparisonDraftRow["resource_type"],
                        waste_pct: 0,
                      })
                    }
                  >
                    {comparisonResourceTypes.map((type, n) => (
                      <option key={type} value={type}>
                        {isEn ? type : resourceLabels[n]}
                      </option>
                    ))}
                  </select>
                </td>
                {(["description_ar", "unit", "quantity", "unit_price", "waste_pct"] as const).map(
                  (field) => (
                    <td key={field}>
                      <Input
                        aria-label={field}
                        type={field === "description_ar" || field === "unit" ? "text" : "number"}
                        step="any"
                        disabled={field === "waste_pct" && row.resource_type !== "material"}
                        value={row[field] ?? 0}
                        onChange={(e) =>
                          edit(i, {
                            [field]:
                              e.target.type === "number" ? Number(e.target.value) : e.target.value,
                          })
                        }
                      />
                    </td>
                  ),
                )}
                <td className="whitespace-nowrap">{fmtSAR(comparisonRowCost(row))}</td>
                <td>
                  {row.resource_type === "material" && (
                    <label className="flex gap-1">
                      <input
                        type="checkbox"
                        checked={!!row.is_waste_inclusive}
                        onChange={(e) => edit(i, { is_waste_inclusive: e.target.checked })}
                      />
                      {t("?????? ?????", "Waste included")}
                    </label>
                  )}
                  <Input
                    aria-label="Notes"
                    value={row.notes ?? ""}
                    onChange={(e) => edit(i, { notes: e.target.value })}
                  />
                </td>
                <td>
                  <Button variant="ghost" onClick={() => setRows(rows.filter((_, j) => i !== j))}>
                    {t("حذف", "Remove")}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        {t(
          "التكلفة المباشرة / فئة البيع / إجمالي قيمة البند",
          "Direct cost / Selling rate / Amount",
        )}{" "}
        · {fmtSAR(financials.directUnitCost)} / {fmtSAR(financials.approvedUnitRate)} /{" "}
        {fmtSAR(financials.lineSellingPrice)}
      </p>
      <p>
        {t("فئة البيع الحالية", "Current selling rate")} ·{" "}
        {item.existingUnitRate == null ? "—" : fmtSAR(item.existingUnitRate)}
      </p>
      <Input
        placeholder={t(
          "سبب التعديل ودليل تسوية اختلاف الوحدة أو النطاق",
          "Reason for change and evidence resolving unit or scope differences",
        )}
        value={scopeNote}
        onChange={(e) => setScopeNote(e.target.value)}
      />
      {item.existingDirectUnitCost !== null && (
        <label className="flex gap-2">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          {t("استبدال التحليل القائم عند التطبيق", "Replace existing analysis at application")}
        </label>
      )}
    </main>
  );
}
