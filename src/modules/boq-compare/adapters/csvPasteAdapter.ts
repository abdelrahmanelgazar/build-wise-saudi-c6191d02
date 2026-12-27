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

export function parsePastedTextToWorkbook(params: {
  text: string;
  label?: string;
}): CanonicalWorkbook {
  const lines = params.text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((l) => l.trim().length > 0);
  const first = lines[0] ?? "";
  const delim = first.includes("\t") ? "\t" : first.includes(";") ? ";" : ",";

  const matrix = lines.map((line) => line.split(delim).map((v) => v.trim()));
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
