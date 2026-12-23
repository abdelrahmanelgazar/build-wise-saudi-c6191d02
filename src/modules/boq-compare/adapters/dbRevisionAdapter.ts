/**
 * Adapter converting Taqdiri `BoqRevisionRecord` into `CanonicalWorkbook`
 * so Revision vs Revision and Project vs File share the exact same diff pipeline.
 */

import type { BoqRevisionRecord } from "@/lib/boq-revisions/types";
import type { CanonicalCell, CanonicalRow, CanonicalWorkbook } from "../types/canonical";

const HEADERS = ["رقم البند", "بيان الأعمال", "الوحدة", "الكمية", "سعر الوحدة", "الإجمالي", "القسم"];

export function revisionToCanonicalWorkbook(rev: BoqRevisionRecord): CanonicalWorkbook {
  const rows: CanonicalRow[] = rev.items.map((item, idx) => {
    const rIdx = idx + 1;
    const total =
      item.unitPrice !== null ? Math.round((item.quantity * item.unitPrice + Number.EPSILON) * 100) / 100 : null;
    const makeCell = (colIndex: number, colLetter: string, raw: string | number | null): CanonicalCell => ({
      address: `${colLetter}${rIdx + 1}`,
      colIndex,
      rowIndex: rIdx,
      kind: raw === null ? "empty" : typeof raw === "number" ? "number" : "string",
      rawValue: raw,
      displayText: raw === null ? "" : String(raw),
      cachedResultState: "not_formula",
    });

    return {
      sourceRowIndex: rIdx,
      lineageId: item.lineageId,
      boqItemId: item.id,
      section: item.section ?? null,
      cells: {
        0: makeCell(0, "A", item.itemCode),
        1: makeCell(1, "B", item.descriptionAr),
        2: makeCell(2, "C", item.unit),
        3: makeCell(3, "D", item.quantity),
        4: makeCell(4, "E", item.unitPrice),
        5: makeCell(5, "F", total),
        6: makeCell(6, "G", item.section ?? ""),
      },
    };
  });

  return {
    id: `wb-rev-${rev.id}`,
    sourceKind: "revision",
    fileName: `${rev.revLabel} (${rev.reason || "إصدار"})`,
    revisionId: rev.id,
    revisionLabel: rev.revLabel,
    sha256: rev.contentHash,
    sheets: [
      {
        name: rev.revLabel,
        orderIndex: 0,
        isHidden: false,
        rowCount: rows.length,
        colCount: HEADERS.length,
        headers: HEADERS,
        headerRowIndex: 0,
        rows,
        mergedRanges: [],
        warnings: [],
      },
    ],
    warnings: [],
    rowLimitWarning: rows.length >= 5000,
    createdAt: rev.createdAt,
  };
}
