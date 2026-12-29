/**
 * Clipboard Paste & CSV text adapter (local browser-only).
 * Automatically detects tab vs comma vs semicolon delimiter.
 */

import type { CanonicalCell, CanonicalRow, CanonicalWorkbook } from "../types/canonical";

function colIdxToLetter(idx: number): string {
  let n = idx;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode((n % 26) + 65) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

function detectCsvDelimiter(normalizedText: string): "\t" | ";" | "," {
  let inQuotes = false;
  let seenTab = false;
  let seenSemicolon = false;
  let hasContent = false;

  for (let i = 0; i < normalizedText.length; i += 1) {
    const ch = normalizedText[i]!;
    if (ch === '"') {
      if (inQuotes && normalizedText[i + 1] === '"') {
        i += 1;
        hasContent = true;
        continue;
      }
      inQuotes = !inQuotes;
      hasContent = true;
      continue;
    }
    if (!inQuotes) {
      if (ch === "\n") {
        if (hasContent) break;
        continue;
      }
      if (ch.trim().length > 0) hasContent = true;
      if (ch === "\t") seenTab = true;
      else if (ch === ";") seenSemicolon = true;
    } else {
      hasContent = true;
    }
  }

  return seenTab ? "\t" : seenSemicolon ? ";" : ",";
}

function parseRfc4180Matrix(text: string): string[][] {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const delim = detectCsvDelimiter(normalized);

  const matrix: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;

  const pushRowIfNonEmpty = () => {
    currentRow.push(field.trim());
    if (currentRow.some((cell) => cell.length > 0)) {
      matrix.push(currentRow);
    }
    currentRow = [];
    field = "";
  };

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.trim().length === 0) {
      field = "";
      inQuotes = true;
    } else if (ch === delim) {
      currentRow.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      pushRowIfNonEmpty();
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || currentRow.length > 0) {
    pushRowIfNonEmpty();
  }

  return matrix;
}

export function parsePastedTextToWorkbook(params: {
  text: string;
  label?: string;
}): CanonicalWorkbook {
  const matrix = parseRfc4180Matrix(params.text);
  const headers = matrix[0] ?? ["Col A"];
  const colCount = Math.max(headers.length, ...matrix.map((r) => r.length));

  const rows: CanonicalRow[] = matrix.slice(1).map((arr, idx) => {
    const sourceRowIndex = idx + 1;
    const cells: Record<number, CanonicalCell> = {};
    for (let c = 0; c < colCount; c++) {
      const raw = arr[c] ?? "";
      if (raw === "") continue;
      // Preserve leading-zero item codes (e.g. "03.01") as strings!
      const isLeadingZeroCode = /^0\d+/.test(raw) && !raw.startsWith("0.");
      const numVal = !isLeadingZeroCode && /^-?\d+(?:\.\d+)?$/.test(raw.replace(/,/g, ""))
        ? Number(raw.replace(/,/g, ""))
        : null;
      cells[c] = {
        address: `${colIdxToLetter(c)}${sourceRowIndex + 1}`,
        colIndex: c,
        rowIndex: sourceRowIndex,
        kind: numVal !== null ? "number" : "string",
        rawValue: numVal !== null ? numVal : raw,
        displayText: raw,
        cachedResultState: "not_formula",
      };
    }
    return { sourceRowIndex, cells, isEmpty: Object.keys(cells).length === 0 };
  });

  return {
    id: `paste-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sourceKind: "paste",
    fileName: params.label || "نطاق ملصق (Paste)",
    sheets: [
      {
        name: "Pasted",
        orderIndex: 0,
        isHidden: false,
        rowCount: rows.length,
        colCount,
        headers,
        headerRowIndex: 0,
        rows,
        mergedRanges: [],
        warnings: ["النطاق الملصق قد يفقد المعادلات والتنسيقات الأصلية."],
      },
    ],
    warnings: [],
    rowLimitWarning: rows.length >= 5000,
    createdAt: new Date().toISOString(),
  };
}
