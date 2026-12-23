/**
 * Safe read-only line/text/XML adapter (V2.0) — zero script or macro execution.
 */

import type { CanonicalCell, CanonicalRow, CanonicalWorkbook } from "../types/canonical";

export function parseTextOrXmlToWorkbook(params: {
  text: string;
  fileName: string;
}): CanonicalWorkbook {
  const isXml = params.fileName.toLowerCase().endsWith(".xml");
  const lines = params.text.replace(/\r\n/g, "\n").split("\n");
  const rows: CanonicalRow[] = lines.map((line, idx) => {
    const cells: Record<number, CanonicalCell> = {
      0: {
        address: `A${idx + 1}`,
        colIndex: 0,
        rowIndex: idx,
        kind: "number",
        rawValue: idx + 1,
        displayText: String(idx + 1),
        cachedResultState: "not_formula",
      },
      1: {
        address: `B${idx + 1}`,
        colIndex: 1,
        rowIndex: idx,
        kind: "string",
        rawValue: line,
        displayText: line,
        cachedResultState: "not_formula",
      },
    };
    return { sourceRowIndex: idx, cells, isEmpty: line.trim() === "" };
  });

  return {
    id: `txt-${Date.now()}`,
    sourceKind: "csv",
    fileName: params.fileName,
    sheets: [
      {
        name: isXml ? "XML" : "TEXT",
        orderIndex: 0,
        isHidden: false,
        rowCount: rows.length,
        colCount: 2,
        headers: ["Line", "Content"],
        headerRowIndex: 0,
        rows,
        mergedRanges: [],
        warnings: isXml ? ["تمت قراءة XML كنص آمن دون تنفيذ أي كائنات خارجية."] : [],
      },
    ],
    warnings: [],
    rowLimitWarning: rows.length >= 5000,
    createdAt: new Date().toISOString(),
  };
}
