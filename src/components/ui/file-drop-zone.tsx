import React, { useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, RotateCcw, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface RejectedFileEntry {
  name: string;
  reason: string;
}

export interface FileValidationOutcome {
  accepted: File[];
  rejected: RejectedFileEntry[];
  errorMessage: string | null;
}

export function validateFileSelection(
  fileList: FileList | File[] | null,
  options: {
    accept?: string;
    multiple?: boolean;
    maxSizeMb?: number;
  },
): FileValidationOutcome {
  const files = fileList ? Array.from(fileList) : [];
  if (files.length === 0) {
    return { accepted: [], rejected: [], errorMessage: null };
  }

  const accept = options.accept ?? ".xlsx,.xlsm,.xls,.csv,.xml,.txt";
  const multiple = options.multiple ?? false;
  const maxSizeMb = options.maxSizeMb ?? 50;
  const maxBytes = maxSizeMb * 1024 * 1024;

  if (!multiple && files.length > 1) {
    return {
      accepted: [],
      rejected: files.map((f) => ({
        name: f.name,
        reason: "يسمح هذا الحقل باختيار ملف واحد فقط في كل مرة.",
      })),
      errorMessage: `تم رفض الاختيار: يُسمح بملف واحد فقط (تم تمرير ${files.length} ملفات).`,
    };
  }

  const acceptedTokens = accept
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const allowAll =
    acceptedTokens.length === 0 || acceptedTokens.includes("*") || acceptedTokens.includes("*/*");
  const acceptedExts = acceptedTokens.filter((s) => s.startsWith("."));

  const accepted: File[] = [];
  const rejected: RejectedFileEntry[] = [];

  for (const f of files) {
    const ext = `.${f.name.split(".").pop()?.toLowerCase() ?? ""}`;
    if (!allowAll && acceptedExts.length > 0 && !acceptedExts.includes(ext)) {
      rejected.push({
        name: f.name,
        reason: `نوع الملف غير مدعوم (${ext || "بدون امتداد"}) — المسموح: ${acceptedExts.join("، ")}`,
      });
      continue;
    }
    if (f.size > maxBytes) {
      rejected.push({
        name: f.name,
        reason: `حجم الملف (${(f.size / (1024 * 1024)).toFixed(1)} MB) يتجاوز الحد الأقصى ${maxSizeMb} MB.`,
      });
      continue;
    }
    accepted.push(f);
  }

  let errorMessage: string | null = null;
  if (accepted.length === 0 && rejected.length > 0) {
    errorMessage = `${rejected[0]!.reason}: ${rejected[0]!.name}`;
  } else if (!multiple && rejected.length > 0) {
    errorMessage = `${rejected[0]!.reason}: ${rejected[0]!.name}`;
  }

  return { accepted, rejected, errorMessage };
}

export interface FileDropZoneProps {
  accept?: string;
  multiple?: boolean;
  maxSizeMb?: number;
  label?: string;
  hint?: string;
  selectedFiles?: Array<{ name: string; size?: number }>;
  onFilesSelected: (files: File[]) => void;
  onRemoveFile?: (index: number) => void;
  confirmOverwrite?: boolean;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}

export const FileDropZone: React.FC<FileDropZoneProps> = ({
  accept = ".xlsx,.xlsm,.xls,.csv,.xml,.txt",
  multiple = false,
  maxSizeMb = 50,
  label = "اسحب الملف وأفلته هنا أو انقر للاختيار",
  hint = "XLSX, XLSM, XLS, CSV, XML, TXT",
  selectedFiles = [],
  onFilesSelected,
  onRemoveFile,
  confirmOverwrite = true,
  disabled = false,
  className,
  "data-testid": testId,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [batchSummary, setBatchSummary] = useState<{
    acceptedNames: string[];
    rejected: RejectedFileEntry[];
  } | null>(null);
  const [pendingOverwriteFile, setPendingOverwriteFile] = useState<File | null>(null);

  const validateAndEmit = (fileList: FileList | File[] | null) => {
    if (!fileList || fileList.length === 0 || disabled) return;
    const outcome = validateFileSelection(fileList, { accept, multiple, maxSizeMb });

    if (outcome.errorMessage && outcome.accepted.length === 0) {
      setErrorText(outcome.errorMessage);
      setBatchSummary(
        multiple && outcome.rejected.length > 0
          ? { acceptedNames: [], rejected: outcome.rejected }
          : null,
      );
      setPendingOverwriteFile(null);
      if (inputRef.current) inputRef.current.value = "";
      return;
    }

    if (multiple) {
      setErrorText(
        outcome.rejected.length > 0
          ? `تم قبول ${outcome.accepted.length} ملف ورفض ${outcome.rejected.length} ملف.`
          : null,
      );
      setBatchSummary(
        outcome.accepted.length > 0 || outcome.rejected.length > 0
          ? {
              acceptedNames: outcome.accepted.map((f) => f.name),
              rejected: outcome.rejected,
            }
          : null,
      );
      if (outcome.accepted.length > 0) {
        onFilesSelected(outcome.accepted);
      }
      if (inputRef.current) inputRef.current.value = "";
      return;
    }

    // Single-file mode
    setBatchSummary(null);
    const chosen = outcome.accepted[0];
    if (!chosen) {
      setErrorText(outcome.errorMessage);
      if (inputRef.current) inputRef.current.value = "";
      return;
    }

    setErrorText(null);
    if (confirmOverwrite && selectedFiles.length > 0) {
      setPendingOverwriteFile(chosen);
    } else {
      setPendingOverwriteFile(null);
      onFilesSelected([chosen]);
    }
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <div className={cn("space-y-1.5", className)} data-testid={testId ?? "file-drop-zone"}>
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        onClick={() => !disabled && inputRef.current?.click()}
        onKeyDown={(e) => {
          if (!disabled && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          validateAndEmit(e.dataTransfer.files);
        }}
        className={cn(
          "rounded-md border border-dashed p-4 text-center transition-colors cursor-pointer select-none",
          dragging
            ? "border-primary bg-primary/10 text-primary"
            : "border-border bg-muted/20 hover:bg-muted/40 text-muted-foreground",
          disabled && "opacity-50 cursor-not-allowed",
        )}
      >
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          multiple={multiple}
          disabled={disabled}
          className="hidden"
          onChange={(e) => validateAndEmit(e.target.files)}
        />
        <div className="flex flex-col items-center gap-1">
          <Upload className={cn("h-5 w-5", dragging ? "text-primary" : "text-muted-foreground")} />
          <span className="text-xs font-medium text-foreground">{label}</span>
          <span className="text-[10px] text-muted-foreground">{hint}</span>
        </div>
      </div>

      {errorText ? (
        <div
          className="text-[11px] text-destructive px-1 flex items-center justify-between gap-2"
          role="alert"
          data-testid="dropzone-error"
        >
          <span>{errorText}</span>
        </div>
      ) : null}

      {pendingOverwriteFile ? (
        <div
          role="alertdialog"
          aria-label="تأكيد استبدال الملف"
          data-testid="dropzone-overwrite-warning"
          className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] space-y-1.5"
        >
          <div className="flex items-center gap-1.5 font-medium text-amber-900 dark:text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span>
              يوجد ملف محمّل مسبقاً («{selectedFiles[0]?.name}»). هل تريد استبداله بالملف «
              {pendingOverwriteFile.name}»؟
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              className="h-6 px-2 text-[10px]"
              data-testid="dropzone-overwrite-confirm"
              onClick={() => {
                const f = pendingOverwriteFile;
                setPendingOverwriteFile(null);
                onFilesSelected([f]);
              }}
            >
              تأكيد الاستبدال
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-6 px-2 text-[10px]"
              data-testid="dropzone-overwrite-cancel"
              onClick={() => setPendingOverwriteFile(null)}
            >
              إلغاء
            </Button>
          </div>
        </div>
      ) : null}

      {multiple && batchSummary && (batchSummary.acceptedNames.length > 0 || batchSummary.rejected.length > 0) ? (
        <div
          data-testid="dropzone-batch-summary"
          className="rounded border bg-muted/30 p-2 text-[11px] space-y-1"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" />
                مقبول: {batchSummary.acceptedNames.length}
              </span>
              {batchSummary.rejected.length > 0 ? (
                <span className="inline-flex items-center gap-1 text-destructive font-medium">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  مرفوض: {batchSummary.rejected.length}
                </span>
              ) : null}
            </div>
            {batchSummary.rejected.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[10px] gap-1"
                data-testid="dropzone-retry-btn"
                onClick={() => inputRef.current?.click()}
              >
                <RotateCcw className="h-3 w-3" />
                إعادة المحاولة
              </Button>
            ) : null}
          </div>
          {batchSummary.rejected.length > 0 ? (
            <ul className="space-y-0.5 text-[10px] text-destructive ps-4 list-disc">
              {batchSummary.rejected.map((r, idx) => (
                <li key={`${r.name}-${idx}`}>
                  <span className="font-mono">{r.name}</span>: {r.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {selectedFiles.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {selectedFiles.map((f, idx) => (
            <span
              key={`${f.name}-${idx}`}
              className="inline-flex items-center gap-1 rounded border bg-background px-2 py-0.5 text-[11px]"
            >
              <FileSpreadsheet className="h-3 w-3 text-emerald-600 shrink-0" />
              <span className="font-mono max-w-[180px] truncate">{f.name}</span>
              {onRemoveFile ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveFile(idx);
                  }}
                  className="hover:text-destructive"
                  aria-label={`إزالة ${f.name}`}
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
};
