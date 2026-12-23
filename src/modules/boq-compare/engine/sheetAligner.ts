import type { CanonicalSheet } from "../types/canonical";

export interface SheetAlignment {
  leftSheet: CanonicalSheet | null;
  rightSheet: CanonicalSheet | null;
  status: "matched" | "renamed" | "added" | "deleted";
  confidence: number;
}

function headerOverlap(a: string[], b: string[]): number {
  const sa = new Set(a.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const sb = new Set(b.map((s) => s.trim().toLowerCase()).filter(Boolean));
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  return inter / (sa.size + sb.size - inter);
}

export function alignSheets(leftSheets: CanonicalSheet[], rightSheets: CanonicalSheet[]): SheetAlignment[] {
  const usedRight = new Set<string>();
  const out: SheetAlignment[] = [];

  for (const ls of leftSheets) {
    const exact = rightSheets.find((rs) => !usedRight.has(rs.name) && rs.name.toLowerCase() === ls.name.toLowerCase());
    if (exact) {
      usedRight.add(exact.name);
      out.push({ leftSheet: ls, rightSheet: exact, status: "matched", confidence: 1 });
      continue;
    }
    const candidates = rightSheets
      .filter((rs) => !usedRight.has(rs.name))
      .map((rs) => ({ sheet: rs, score: headerOverlap(ls.headers, rs.headers) }))
      .sort((a, b) => b.score - a.score);
    if (candidates[0] && candidates[0].score >= 0.6) {
      usedRight.add(candidates[0].sheet.name);
      out.push({ leftSheet: ls, rightSheet: candidates[0].sheet, status: "renamed", confidence: candidates[0].score });
    } else {
      out.push({ leftSheet: ls, rightSheet: null, status: "deleted", confidence: 1 });
    }
  }

  for (const rs of rightSheets) {
    if (!usedRight.has(rs.name)) {
      out.push({ leftSheet: null, rightSheet: rs, status: "added", confidence: 1 });
    }
  }
  return out;
}
