import type { CanonicalSheet } from "../types/canonical";
import type { CanonicalFieldRole } from "../types/config";

const HEADER_ALIASES: Record<CanonicalFieldRole, string[]> = {
  item_code: ["item no", "item no.", "item code", "code", "sr", "no", "no.", "رقم البند", "كود البند", "البند", "م"],
  description_ar: ["description", "item description", "work description", "بيان الأعمال", "بيان الاعمال", "الوصف", "وصف البند", "البيان"],
  description_en: ["description en", "english description", "description_en", "الوصف الإنجليزي"],
  unit: ["unit", "uom", "units", "الوحدة", "الوحده", "وحدة القياس"],
  quantity: ["qty", "quantity", "الكمية", "الكميه", "كمية"],
  unit_price: ["rate", "unit rate", "unit price", "price", "الفئة", "الفئه", "السعر", "سعر الوحدة"],
  total: ["amount", "total", "line total", "الإجمالي", "الاجمالي", "القيمة", "المبلغ"],
  section: ["section", "division", "category", "القسم", "الباب", "الفئة"],
  notes: ["notes", "remarks", "comment", "ملاحظات"],
  other: [],
};

function normalizeHeaderForRole(header: string): string {
  const collapsed = header.trim().toLowerCase().replace(/\s+/g, " ");
  // Handle spaced-out headers like "I T E M" -> "item", "D E S C R I P T I O N" -> "description"
  const tokens = collapsed.split(" ");
  if (tokens.length >= 3 && tokens.every((t) => t.length === 1 && /^[a-z0-9]$/.test(t))) {
    return tokens.join("");
  }
  return collapsed;
}

export function inferCanonicalRole(header: string): CanonicalFieldRole {
  const norm = normalizeHeaderForRole(header);
  if (!norm) return "other";
  // 1) Exact match pass first so "unit rate" never collides with "unit"
  for (const [role, aliases] of Object.entries(HEADER_ALIASES) as Array<[CanonicalFieldRole, string[]]>) {
    if (role === "other") continue;
    if (aliases.some((a) => norm === a)) return role;
  }
  // 2) Substring fallback checking most specific roles first
  const specificityOrder: CanonicalFieldRole[] = [
    "unit_price",
    "description_en",
    "description_ar",
    "item_code",
    "quantity",
    "total",
    "unit",
    "section",
    "notes",
  ];
  for (const role of specificityOrder) {
    if (HEADER_ALIASES[role].some((a) => a.length > 1 && norm.includes(a))) return role;
  }
  return "other";
}

export function detectHeaderRowIndex(matrix: Array<Array<string | number | boolean | null>>): number {
  let bestIdx = 0;
  let bestScore = -1;
  const maxScan = Math.min(matrix.length, 20);
  for (let r = 0; r < maxScan; r++) {
    const row = matrix[r] ?? [];
    let score = 0;
    for (const cell of row) {
      if (typeof cell !== "string") continue;
      if (inferCanonicalRole(cell) !== "other") score += 2;
      else if (cell.trim().length > 0) score += 0.1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = r;
    }
  }
  return bestIdx;
}

export function analyzeKeyColumn(sheet: CanonicalSheet, keyColIndices: number[]): {
  blankCount: number;
  duplicateCount: number;
  uniqueCount: number;
} {
  const counts = new Map<string, number>();
  let blankCount = 0;
  for (const row of sheet.rows) {
    const key = keyColIndices
      .map((ci) => String(row.cells[ci]?.rawValue ?? "").trim().toLowerCase())
      .join("||");
    if (!key || key === "||") {
      blankCount++;
      continue;
    }
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let duplicateCount = 0;
  for (const cnt of counts.values()) {
    if (cnt > 1) duplicateCount += cnt - 1;
  }
  return { blankCount, duplicateCount, uniqueCount: counts.size };
}
