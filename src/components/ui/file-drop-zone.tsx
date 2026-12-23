import React, { useRef, useState } from "react";
import { FileSpreadsheet, Upload, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface FileDropZoneProps {
  accept?: string;
  multiple?: boolean;
  maxSizeMb?: number;
  label?: string;
  hint?: string;
  selectedFiles?: Array<{ name: string; size?: number }>;
  onFilesSelected: (files: File[]) => void;
  onRemoveFile?: (index: number) => void;
  disabled?: boolean;
  className?: string;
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
  disabled = false,
  className,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const validateAndEmit = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || disabled) return;
    const maxBytes = maxSizeMb * 1024 * 1024;
    const acceptedTokens = accept
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const allowAll =
      acceptedTokens.length === 0 || acceptedTokens.includes("*") || acceptedTokens.includes("*/*");
    const acceptedExts = acceptedTokens.filter((s) => s.startsWith("."));

    const valid: File[] = [];
    for (const f of Array.from(fileList)) {
      const ext = `.${f.name.split(".").pop()?.toLowerCase() ?? ""}`;
      if (!allowAll && acceptedExts.length > 0 && !acceptedExts.includes(ext)) {
        setErrorText(`نوع الملف غير مدعوم: ${f.name}`);
        continue;
      }
      if (f.size > maxBytes) {
        setErrorText(`حجم الملف يتجاوز ${maxSizeMb} MB: ${f.name}`);
        continue;
      }
      valid.push(f);
    }

    if (valid.length > 0) {
      setErrorText(null);
      onFilesSelected(multiple ? valid : [valid[0]!]);
    }
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <div className={cn("space-y-1.5", className)}>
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
        <div className="text-[11px] text-destructive px-1" role="alert">
          {errorText}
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
