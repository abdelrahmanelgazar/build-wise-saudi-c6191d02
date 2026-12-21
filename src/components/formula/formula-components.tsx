import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  X,
  Search,
  AlertCircle,
  Sigma,
  Sparkles,
  RotateCcw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  FORMULA_FUNCTIONS_REGISTRY,
  searchFormulaFunctions,
  evaluateUnifiedFormula,
  cycleReferenceAnchor,
  type FormulaFunctionCategory,
  type FormulaFunctionDef,
  type FormulaFieldKey,
  type PercentInterpretationMode,
  type FormulaEvalResult,
} from "@/lib/formula-engine";

export interface FormulaParameterOption {
  name: string;
  label?: string | undefined;
  value: number;
  unit?: string | undefined;
}

export interface FormulaRefOption {
  token: string;
  label: string;
  value: number;
  unit?: string | undefined;
}

const CATEGORY_LABELS: Record<FormulaFunctionCategory | "all", { ar: string; en: string }> = {
  all: { ar: "الكل", en: "All" },
  popular: { ar: "الأكثر استخداماً", en: "Popular" },
  math: { ar: "رياضية", en: "Math" },
  rounding: { ar: "التقريب", en: "Rounding" },
  logical: { ar: "منطقية", en: "Logical" },
  statistical: { ar: "إحصائية", en: "Statistical" },
<<<<<<< HEAD
  lookup: { ar: "البحث والمراجع", en: "Lookup & Refs" },
=======
<<<<<<< HEAD
  lookup: { ar: "البحث والمراجع", en: "Lookup & Refs" },
=======
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
};

function getTrailingFunctionPrefix(text: string, caret: number): { prefix: string; start: number } | null {
  if (!text.trimStart().startsWith("=")) return null;
  const before = text.slice(0, caret);
  const m = before.match(/([a-zA-Z]+)$/);
  if (!m || !m[1]) return null;
  return { prefix: m[1].toUpperCase(), start: caret - m[1].length };
}

export interface FormulaAutocompleteProps {
  query: string;
  onSelect: (fn: FormulaFunctionDef) => void;
  isRtl?: boolean;
  className?: string;
}

export const FormulaAutocomplete: React.FC<FormulaAutocompleteProps> = ({
  query,
  onSelect,
  isRtl = true,
  className,
}) => {
  const matches = useMemo(() => {
    const q = query.trim().toUpperCase();
    if (!q) return [];
    return FORMULA_FUNCTIONS_REGISTRY.filter((fn) => fn.name.startsWith(q)).slice(0, 8);
  }, [query]);

  if (matches.length === 0) return null;

  return (
    <div
      className={cn(
        "absolute z-50 mt-1 w-64 max-h-56 overflow-auto rounded-md border border-border bg-popover text-popover-foreground shadow-lg",
        isRtl ? "right-0" : "left-0",
        className,
      )}
      role="listbox"
      aria-label={isRtl ? "اقتراحات الدوال" : "Function suggestions"}
    >
      {matches.map((fn) => (
        <button
          key={fn.name}
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(fn);
          }}
          className="w-full px-2.5 py-1.5 text-start hover:bg-accent flex flex-col gap-0.5 border-b border-border/40 last:border-b-0"
        >
          <span className="font-mono text-xs font-semibold text-primary" dir="ltr">
            {fn.name}()
          </span>
          <span className="text-[11px] text-muted-foreground truncate">
            {isRtl ? fn.descriptionAr : fn.descriptionEn}
          </span>
        </button>
      ))}
    </div>
  );
};

export interface FormulaFunctionPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialExpression: string;
  cellAddress?: string | undefined;
  unitLabel?: string | undefined;
  targetField?: FormulaFieldKey | undefined;
  percentMode?: PercentInterpretationMode | undefined;
  params?: Record<string, number> | undefined;
  parameterOptions?: FormulaParameterOption[] | undefined;
  refOptions?: FormulaRefOption[] | undefined;
  resolveCell?: ((ref: string, targetField?: FormulaFieldKey) => number) | undefined;
  isRtl?: boolean | undefined;
  onApply: (expression: string, evalResult: FormulaEvalResult) => void;
}

export const FormulaFunctionPicker: React.FC<FormulaFunctionPickerProps> = ({
  open,
  onOpenChange,
  initialExpression,
  cellAddress,
  unitLabel,
  targetField,
  percentMode,
  params,
  parameterOptions = [],
  refOptions = [],
  resolveCell,
  isRtl = true,
  onApply,
}) => {
  const [draft, setDraft] = useState(initialExpression);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<FormulaFunctionCategory | "all">("all");
  const [tab, setTab] = useState<"functions" | "refs">("functions");
  const [selectedFn, setSelectedFn] = useState<FormulaFunctionDef | null>(
    FORMULA_FUNCTIONS_REGISTRY[0] ?? null,
  );
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(initialExpression);
      setSearch("");
      setCategory("all");
      setTab("functions");
    }
  }, [open, initialExpression]);

  const filteredFunctions = useMemo(
    () => searchFormulaFunctions(search, category),
    [search, category],
  );

  const preview: FormulaEvalResult = useMemo(() => {
    if (!draft.trim()) {
      return { ok: true, value: null, displayValue: null, isFormula: false, refs: [] };
    }
    return evaluateUnifiedFormula(draft, {
      params,
      resolveCell,
      targetField,
      percentMode,
    });
  }, [draft, params, resolveCell, targetField, percentMode]);

  const insertAtCaret = (snippet: string, moveInsideParens = false) => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const prefix = draft.trim().startsWith("=") ? draft : `=${draft}`;
    const offset = draft.trim().startsWith("=") ? 0 : 1;
    const next =
      prefix.slice(0, start + offset) + snippet + prefix.slice(end + offset);
    setDraft(next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = moveInsideParens
        ? start + offset + snippet.length - 1
        : start + offset + snippet.length;
      el.setSelectionRange(pos, pos);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl p-4 gap-3"
        dir={isRtl ? "rtl" : "ltr"}
      >
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex items-center gap-2 text-base">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded bg-primary/15 text-primary font-mono text-xs font-bold">
              ƒx
            </span>
            <span>
              {isRtl ? "إدراج دالة أو معادلة" : "Insert Function or Formula"}
            </span>
            {cellAddress ? (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground" dir="ltr">
                {cellAddress}
              </span>
            ) : null}
          </DialogTitle>
        </DialogHeader>

        {/* Wide LTR Formula Editor */}
        <div className="space-y-1.5">
          <Input
            ref={inputRef}
            dir="ltr"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="=ROUNDUP(180/17,2)"
            className="font-mono text-sm h-10 bg-background"
          />
          <div className="flex items-center justify-between text-xs px-1">
            {preview.ok ? (
              <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5" />
                <span>{isRtl ? "النتيجة المتوقعة:" : "Preview:"}</span>
                <strong className="font-mono tabular-nums" dir="ltr">
                  {preview.value === null ? "—" : preview.value.toLocaleString("en-US", { maximumFractionDigits: 4 })}
                </strong>
                {unitLabel ? <span className="text-muted-foreground">{unitLabel}</span> : null}
              </span>
            ) : (
              <span className="text-destructive flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5" />
                <span>{preview.errorMessage}</span>
              </span>
            )}
            {targetField === "waste_pct" ? (
              <span className="text-[11px] text-muted-foreground">
                {percentMode === "excel_decimal"
                  ? isRtl ? "وضع الهالك: عشري (Excel)" : "Waste mode: Excel decimal"
                  : isRtl ? "وضع الهالك: نقاط مئوية" : "Waste mode: Points"}
              </span>
            ) : null}
          </div>
        </div>

        {/* Mode Tabs */}
        <div className="flex items-center gap-1 border-b border-border pb-2">
          <button
            type="button"
            onClick={() => setTab("functions")}
            className={cn(
              "px-3 py-1 rounded text-xs font-medium transition-colors",
              tab === "functions"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-muted",
            )}
          >
<<<<<<< HEAD
            {isRtl
              ? `المتاحة (${FORMULA_FUNCTIONS_REGISTRY.length} دالة)`
              : `Functions (${FORMULA_FUNCTIONS_REGISTRY.length})`}
=======
<<<<<<< HEAD
            {isRtl
              ? `المتاحة (${FORMULA_FUNCTIONS_REGISTRY.length} دالة)`
              : `Functions (${FORMULA_FUNCTIONS_REGISTRY.length})`}
=======
            {isRtl ? "الدوال (19)" : "Functions (19)"}
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
          </button>
          <button
            type="button"
            onClick={() => setTab("refs")}
            className={cn(
              "px-3 py-1 rounded text-xs font-medium transition-colors",
              tab === "refs"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-muted",
            )}
          >
            {isRtl
              ? `المعاملات والمراجع (${parameterOptions.length + refOptions.length})`
              : `Parameters & Refs (${parameterOptions.length + refOptions.length})`}
          </button>
        </div>

        {tab === "functions" ? (
          <div className="space-y-2.5">
            <div className="relative">
              <Search className="h-3.5 w-3.5 absolute top-2.5 start-2.5 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={isRtl ? "ابحث عن دالة بالاسم أو الوصف (مثال: تقريب)" : "Search function by name or description"}
                className="ps-8 h-8 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {/* Categories */}
              <div className="flex md:flex-col gap-1 overflow-auto border border-border rounded-md p-1.5 bg-muted/20">
                {(Object.keys(CATEGORY_LABELS) as Array<FormulaFunctionCategory | "all">).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    className={cn(
                      "px-2.5 py-1.5 rounded text-xs text-start whitespace-nowrap transition-colors",
                      category === cat
                        ? "bg-primary/15 text-primary font-medium"
                        : "text-muted-foreground hover:bg-muted",
                    )}
                  >
                    {isRtl ? CATEGORY_LABELS[cat].ar : CATEGORY_LABELS[cat].en}
                  </button>
                ))}
              </div>

              {/* Function list */}
              <div className="md:col-span-2 max-h-48 overflow-auto border border-border rounded-md divide-y divide-border/50">
                {filteredFunctions.map((fn) => (
                  <div
                    key={fn.name}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedFn(fn)}
                    onDoubleClick={() => insertAtCaret(`${fn.name}()`, true)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedFn(fn);
                      }
                    }}
                    className={cn(
                      "w-full px-3 py-2 text-start flex items-center justify-between gap-2 hover:bg-accent transition-colors cursor-pointer",
                      selectedFn?.name === fn.name && "bg-primary/10",
                    )}
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-xs font-semibold text-primary" dir="ltr">
                        {fn.name}
                      </div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {isRtl ? fn.descriptionAr : fn.descriptionEn}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-[11px] shrink-0"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedFn(fn);
                        insertAtCaret(`${fn.name}()`, true);
                      }}
                    >
                      {isRtl ? "إدراج" : "Insert"}
                    </Button>
                  </div>
                ))}
                {filteredFunctions.length === 0 ? (
                  <div className="p-4 text-center text-xs text-muted-foreground">
                    {isRtl ? "لا توجد دوال مطابقة للبحث" : "No matching functions"}
                  </div>
                ) : null}
              </div>
            </div>

            {selectedFn ? (
              <div className="rounded-md border border-border bg-muted/30 p-2.5 text-xs space-y-1">
                <div className="font-mono font-semibold text-foreground" dir="ltr">
                  {selectedFn.signature}
                </div>
                <div className="text-muted-foreground">
                  {isRtl ? selectedFn.descriptionAr : selectedFn.descriptionEn}
                </div>
                <div className="text-[11px] flex items-center gap-1.5">
                  <span className="text-muted-foreground">{isRtl ? "مثال:" : "Example:"}</span>
                  <button
                    type="button"
                    dir="ltr"
                    onClick={() => setDraft(selectedFn.example)}
                    className="font-mono text-primary underline hover:no-underline"
                  >
                    {selectedFn.example}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="max-h-60 overflow-auto space-y-2 border border-border rounded-md p-2">
            {parameterOptions.length === 0 && refOptions.length === 0 ? (
              <div className="p-4 text-center text-xs text-muted-foreground">
                {isRtl
                  ? "لا توجد معاملات أو مراجع صفوف متاحة حالياً."
                  : "No parameters or row references available yet."}
              </div>
            ) : null}
            {parameterOptions.length > 0 ? (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-muted-foreground px-1">
                  {isRtl ? "المعاملات الهندسية" : "Engineering Parameters"}
                </div>
                {parameterOptions.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => insertAtCaret(p.name, false)}
                    className="w-full px-2.5 py-1.5 rounded hover:bg-accent flex items-center justify-between text-xs"
                  >
                    <span className="font-mono text-primary font-semibold" dir="ltr">{p.name}</span>
                    <span className="text-muted-foreground">
                      {p.label ? `${p.label} — ` : ""}
                      <strong className="font-mono" dir="ltr">{p.value}</strong>
                      {p.unit ? ` ${p.unit}` : ""}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
            {refOptions.length > 0 ? (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-muted-foreground px-1">
                  {isRtl ? "مراجع الخلايا والصفوف" : "Cell & Row References"}
                </div>
                {refOptions.map((r) => (
                  <button
                    key={r.token}
                    type="button"
                    onClick={() => insertAtCaret(r.token, false)}
                    className="w-full px-2.5 py-1.5 rounded hover:bg-accent flex items-center justify-between text-xs"
                  >
                    <span className="font-mono text-primary font-semibold" dir="ltr">{r.token}</span>
                    <span className="text-muted-foreground truncate max-w-[65%]">
                      {r.label} ({r.value})
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
          >
            {isRtl ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!preview.ok}
            onClick={() => {
              onApply(draft, preview);
              onOpenChange(false);
            }}
          >
            {isRtl ? "تطبيق المعادلة" : "Apply Formula"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export interface FormulaBarProps {
  cellAddress: string;
  draft: string;
  onDraftChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  onOpenPicker: () => void;
  preview: FormulaEvalResult | null;
  unitLabel?: string | undefined;
  showFormulas?: boolean | undefined;
  onToggleShowFormulas?: (() => void) | undefined;
  disabled?: boolean | undefined;
  isRtl?: boolean | undefined;
  className?: string | undefined;
}

export const FormulaBar: React.FC<FormulaBarProps> = ({
  cellAddress,
  draft,
  onDraftChange,
  onCommit,
  onCancel,
  onOpenPicker,
  preview,
  unitLabel,
  showFormulas = false,
  onToggleShowFormulas,
  disabled = false,
  isRtl = true,
  className,
}) => {
  return (
    <div
      className={cn(
        "flex items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-1 text-xs",
        className,
      )}
    >
      <span
        dir="ltr"
        className="min-w-[56px] text-center rounded bg-background border border-border px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground"
        title={isRtl ? "عنوان الخلية النشطة" : "Active cell address"}
      >
        {cellAddress || "—"}
      </span>

      <button
        type="button"
        disabled={disabled}
        onClick={onCancel}
        title={isRtl ? "إلغاء (Esc)" : "Cancel (Esc)"}
        className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-destructive/15 text-muted-foreground hover:text-destructive disabled:opacity-40"
      >
        <X className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={onCommit}
        title={isRtl ? "تطبيق (Enter)" : "Apply (Enter)"}
        className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-emerald-500/15 text-muted-foreground hover:text-emerald-600 disabled:opacity-40"
      >
        <Check className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={onOpenPicker}
        title={isRtl ? "إدراج دالة (Shift+F3)" : "Insert function (Shift+F3)"}
        className="h-6 px-1.5 inline-flex items-center justify-center rounded bg-primary/10 hover:bg-primary/20 text-primary font-mono text-[11px] font-bold disabled:opacity-40"
      >
        ƒx
      </button>

      <input
        type="text"
        dir="ltr"
        disabled={disabled}
        value={draft}
        onChange={(e) => onDraftChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onCommit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        placeholder={isRtl ? "اختر خلية أو اكتب = للمعادلة..." : "Select a cell or type = for a formula..."}
        className="flex-1 min-w-0 h-6 bg-background border border-border rounded px-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
      />

      {preview && draft.trim().startsWith("=") ? (
        preview.ok ? (
          <span
            dir="ltr"
            className="hidden sm:inline-flex items-center gap-1 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 px-2 py-0.5 font-mono text-[11px] shrink-0"
          >
            <span>=</span>
            <span>{preview.value === null ? "—" : preview.value.toLocaleString("en-US", { maximumFractionDigits: 4 })}</span>
            {unitLabel ? <span className="opacity-75">{unitLabel}</span> : null}
          </span>
        ) : (
          <span
            title={preview.errorMessage}
            className="hidden sm:inline-flex items-center gap-1 rounded bg-destructive/15 text-destructive px-2 py-0.5 text-[11px] shrink-0 max-w-[180px] truncate"
          >
            <AlertCircle className="h-3 w-3 shrink-0" />
            <span className="truncate">{preview.errorCode || "ERR"}</span>
          </span>
        )
      ) : null}

      {onToggleShowFormulas ? (
        <button
          type="button"
          onClick={onToggleShowFormulas}
          title={isRtl ? "تبديل عرض النتائج / المعادلات (Ctrl+`)" : "Toggle values / formulas (Ctrl+`)"}
          className={cn(
            "h-6 px-1.5 rounded border text-[11px] font-mono shrink-0",
            showFormulas
              ? "bg-primary text-primary-foreground border-primary"
              : "bg-background text-muted-foreground border-border hover:bg-muted",
          )}
        >
          <Sigma className="h-3 w-3 inline-block me-0.5" />
          {showFormulas ? "fx" : "123"}
        </button>
      ) : null}
    </div>
  );
};

export interface FormulaInputProps {
  value: number | null;
  formulaSource?: string | undefined;
  cellAddress?: string | undefined;
  unitLabel?: string | undefined;
  targetField?: FormulaFieldKey | undefined;
  percentMode?: PercentInterpretationMode | undefined;
  params?: Record<string, number> | undefined;
  parameterOptions?: FormulaParameterOption[] | undefined;
  refOptions?: FormulaRefOption[] | undefined;
  resolveCell?: ((ref: string, targetField?: FormulaFieldKey) => number) | undefined;
  showFormulas?: boolean | undefined;
  disabled?: boolean | undefined;
  isRtl?: boolean | undefined;
  placeholder?: string | undefined;
  className?: string | undefined;
  ariaLabel?: string | undefined;
  onFocusCell?: ((info: {
    cellAddress: string;
    draft: string;
    unitLabel?: string | undefined;
    preview: FormulaEvalResult | null;
  }) => void) | undefined;
  onCommit: (payload: {
    numericValue: number;
    formulaSource: string | null;
    evalResult: FormulaEvalResult;
  }) => void;
  onError?: ((message: string) => void) | undefined;
}

export const FormulaInput: React.FC<FormulaInputProps> = ({
  value,
  formulaSource,
  cellAddress,
  unitLabel,
  targetField,
  percentMode,
  params,
  parameterOptions,
  refOptions,
  resolveCell,
  showFormulas = false,
  disabled = false,
  isRtl = true,
  placeholder = "0",
  className,
  ariaLabel,
  onFocusCell,
  onCommit,
  onError,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [focused, setFocused] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draft, setDraft] = useState<string>("");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [caret, setCaret] = useState(0);

  const hasFormula = Boolean(formulaSource && formulaSource.trim().startsWith("="));

  const formatDisplay = () => {
    if (showFormulas && hasFormula) return formulaSource!;
    if (value === null || value === undefined || !Number.isFinite(value)) return "";
    return String(value);
  };

  const evalPreview = useMemo(() => {
    if (!focused) return null;
    return evaluateUnifiedFormula(draft, {
      params,
      resolveCell,
      targetField,
      percentMode,
    });
  }, [focused, draft, params, resolveCell, targetField, percentMode]);

  const autoPrefix = useMemo(() => {
    if (!focused) return null;
    return getTrailingFunctionPrefix(draft, caret);
  }, [focused, draft, caret]);

  const startEditing = () => {
    const initial = hasFormula ? formulaSource! : value === null || value === undefined ? "" : String(value);
    setDraft(initial);
    setErrorText(null);
    setFocused(true);
    if (cellAddress && onFocusCell) {
      onFocusCell({
        cellAddress,
        draft: initial,
        unitLabel,
        preview: evaluateUnifiedFormula(initial, {
          params,
          resolveCell,
          targetField,
          percentMode,
        }),
      });
    }
  };

  const commitValue = (rawToCommit: string) => {
    const trimmed = rawToCommit.trim();
    if (!trimmed) {
      setErrorText(null);
      setFocused(false);
      return;
    }
    const res = evaluateUnifiedFormula(trimmed, {
      params,
      resolveCell,
      targetField,
      percentMode,
    });
    if (!res.ok || res.value === null) {
      const msg = res.errorMessage || (isRtl ? "معادلة غير صالحة" : "Invalid formula");
      setErrorText(msg);
      onError?.(msg);
      // Keep last valid committed value and exit edit cleanly only on explicit cancel
      return;
    }
    setErrorText(null);
    setFocused(false);
    onCommit({
      numericValue: res.value,
      formulaSource: res.isFormula ? trimmed : null,
      evalResult: res,
    });
  };

  const cancelEditing = () => {
    setErrorText(null);
    setFocused(false);
  };

  const handleAutocompleteSelect = (fn: FormulaFunctionDef) => {
    if (!autoPrefix) return;
    const before = draft.slice(0, autoPrefix.start);
    const after = draft.slice(caret);
    const inserted = `${fn.name}()`;
    const next = before + inserted + after;
    const nextPos = before.length + fn.name.length + 1;
    setDraft(next);
    setCaret(nextPos);
    requestAnimationFrame(() => {
      if (!inputRef.current) return;
      inputRef.current.focus();
      inputRef.current.setSelectionRange(nextPos, nextPos);
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitValue(draft);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelEditing();
      inputRef.current?.blur();
    } else if (e.key === "F3" && e.shiftKey) {
      e.preventDefault();
      setPickerOpen(true);
    } else if (e.key === "F4") {
      const el = inputRef.current;
      if (!el) return;
      const pos = el.selectionStart ?? draft.length;
      const before = draft.slice(0, pos);
      const after = draft.slice(pos);
      const bm = before.match(/(\$?[A-E]\$?\d*)$/i);
      const am = after.match(/^(\$?[A-E]\$?\d*)/i);
      const fullTok = (bm?.[1] ?? "") + (am?.[1] ?? "");
      if (fullTok && /^\$?[A-E]\$?\d+$/i.test(fullTok)) {
        e.preventDefault();
        const toggled = cycleReferenceAnchor(fullTok);
        const start = pos - (bm?.[1]?.length ?? 0);
        const end = pos + (am?.[1]?.length ?? 0);
        const next = draft.slice(0, start) + toggled + draft.slice(end);
        setDraft(next);
        requestAnimationFrame(() => {
          el.setSelectionRange(start + toggled.length, start + toggled.length);
        });
      }
    }
  };

  return (
    <div className={cn("relative flex items-center group", className)}>
      <input
        ref={inputRef}
        type="text"
        dir="ltr"
        disabled={disabled}
        aria-label={ariaLabel || (hasFormula ? `${formulaSource} = ${value}` : undefined)}
        title={
          errorText
            ? errorText
            : hasFormula
              ? `${formulaSource} = ${value ?? ""}`
              : undefined
        }
        placeholder={placeholder}
        value={focused ? draft : formatDisplay()}
        onFocus={startEditing}
        onChange={(e) => {
          const val = e.target.value;
          setDraft(val);
          setCaret(e.target.selectionStart ?? val.length);
          setErrorText(null);
          if (cellAddress && onFocusCell) {
            onFocusCell({
              cellAddress,
              draft: val,
              unitLabel,
              preview: evaluateUnifiedFormula(val, {
                params,
                resolveCell,
                targetField,
                percentMode,
              }),
            });
          }
        }}
        onSelect={(e) => setCaret((e.target as HTMLInputElement).selectionStart ?? 0)}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (pickerOpen) return; // Don't commit just because focus moved to the fx dialog!
          if (!focused) return;
          if (!draft.trim()) {
            cancelEditing();
            return;
          }
          const res = evaluateUnifiedFormula(draft, {
            params,
            resolveCell,
            targetField,
            percentMode,
          });
          if (!res.ok) {
            setErrorText(res.errorMessage || (isRtl ? "معادلة غير صالحة" : "Invalid formula"));
            onError?.(res.errorMessage || "Invalid formula");
            setFocused(false);
            return;
          }
          commitValue(draft);
        }}
        className={cn(
          "h-7 w-full rounded border bg-background px-1.5 pe-6 font-mono text-xs tabular-nums text-end transition-colors focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50 disabled:cursor-not-allowed",
          hasFormula && !errorText && "border-primary/50 bg-primary/5",
          errorText && "border-destructive ring-1 ring-destructive/40 bg-destructive/5",
          !hasFormula && !errorText && "border-input",
        )}
      />

      {/* Always-visible fx trigger button (touch friendly & keyboard accessible) */}
      <button
        type="button"
        tabIndex={-1}
        disabled={disabled}
        onMouseDown={(e) => {
          // Prevent input blur before opening picker
          e.preventDefault();
        }}
        onClick={() => {
          if (!focused) startEditing();
          setPickerOpen(true);
        }}
        title={isRtl ? "محرر المعادلات والدوال (Shift+F3)" : "Formula & Function Editor (Shift+F3)"}
        className={cn(
          "absolute end-1 h-5 px-1 inline-flex items-center justify-center rounded font-mono text-[10px] font-bold transition-colors disabled:opacity-30",
          hasFormula
            ? "text-primary bg-primary/15 hover:bg-primary/25"
            : "text-muted-foreground/80 hover:text-primary hover:bg-primary/10",
        )}
      >
        ƒx
      </button>

      {errorText ? (
        <span
          className="absolute -bottom-4 start-0 z-30 flex items-center gap-0.5 rounded bg-destructive px-1 py-0.5 text-[9px] text-destructive-foreground whitespace-nowrap shadow"
          role="alert"
        >
          <AlertCircle className="h-2.5 w-2.5" />
          <span className="truncate max-w-[140px]">{errorText}</span>
        </span>
      ) : null}

      {focused && autoPrefix && !pickerOpen ? (
        <FormulaAutocomplete
          query={autoPrefix.prefix}
          onSelect={handleAutocompleteSelect}
          isRtl={isRtl}
          className="top-full"
        />
      ) : null}

      <FormulaFunctionPicker
        open={pickerOpen}
        onOpenChange={(open) => {
          setPickerOpen(open);
          if (!open) setFocused(false);
        }}
        initialExpression={focused ? draft : hasFormula ? formulaSource! : String(value ?? "")}
        cellAddress={cellAddress}
        unitLabel={unitLabel}
        targetField={targetField}
        percentMode={percentMode}
        params={params}
        parameterOptions={parameterOptions}
        refOptions={refOptions}
        resolveCell={resolveCell}
        isRtl={isRtl}
        onApply={(expr, res) => {
          if (res.ok && res.value !== null) {
            setErrorText(null);
            onCommit({
              numericValue: res.value,
              formulaSource: res.isFormula ? expr.trim() : null,
              evalResult: res,
            });
          }
        }}
      />
    </div>
  );
};
