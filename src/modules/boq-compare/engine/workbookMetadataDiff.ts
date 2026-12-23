/**
 * Phase 3/4 Workbook Metadata Diff Engine (V2.0):
 * - Cell formatting (fill color, font color, bold, border)
 * - Comments / notes diff
 * - Defined Names diff
 * - Read-only VBA module source diff (zero macro execution!)
 * - Safe mailto: report summary link builder
 */

export interface CellFormatSnapshot {
  fillHex?: string;
  fontHex?: string;
  bold?: boolean;
  borderStyle?: string;
}

export interface WorkbookMetadataSnapshot {
  fileName: string;
  formats?: Record<string, CellFormatSnapshot>;
  comments?: Record<string, string>;
  definedNames?: Record<string, string>;
  vbaModules?: Record<string, string>;
}

export interface MetadataDiffEntry {
  kind: "format" | "comment" | "defined_name" | "vba_module";
  key: string;
  status: "added" | "deleted" | "modified";
  before: string;
  after: string;
}

function diffStringRecord(
  kind: MetadataDiffEntry["kind"],
  left: Record<string, string> = {},
  right: Record<string, string> = {},
): MetadataDiffEntry[] {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  const out: MetadataDiffEntry[] = [];
  for (const key of keys) {
    const hasL = Object.prototype.hasOwnProperty.call(left, key);
    const hasR = Object.prototype.hasOwnProperty.call(right, key);
    if (hasL && !hasR) {
      out.push({ kind, key, status: "deleted", before: left[key]!, after: "" });
    } else if (!hasL && hasR) {
      out.push({ kind, key, status: "added", before: "", after: right[key]! });
    } else if (left[key] !== right[key]) {
      out.push({ kind, key, status: "modified", before: left[key]!, after: right[key]! });
    }
  }
  return out;
}

export function compareWorkbookMetadata(
  left: WorkbookMetadataSnapshot,
  right: WorkbookMetadataSnapshot,
): MetadataDiffEntry[] {
  const out: MetadataDiffEntry[] = [];

  // Format diffs (serialized deterministically)
  const lf = left.formats ?? {};
  const rf = right.formats ?? {};
  for (const key of new Set([...Object.keys(lf), ...Object.keys(rf)])) {
    const a = lf[key] ? JSON.stringify(lf[key]) : "";
    const b = rf[key] ? JSON.stringify(rf[key]) : "";
    if (!a && b) out.push({ kind: "format", key, status: "added", before: "", after: b });
    else if (a && !b) out.push({ kind: "format", key, status: "deleted", before: a, after: "" });
    else if (a !== b) out.push({ kind: "format", key, status: "modified", before: a, after: b });
  }

  out.push(...diffStringRecord("comment", left.comments, right.comments));
  out.push(...diffStringRecord("defined_name", left.definedNames, right.definedNames));
  out.push(...diffStringRecord("vba_module", left.vbaModules, right.vbaModules));
  return out;
}

export function buildComparisonEmailLink(params: {
  recipient?: string;
  subject: string;
  body: string;
}): string {
  const to = encodeURIComponent(params.recipient ?? "");
  const subj = encodeURIComponent(params.subject);
  const body = encodeURIComponent(params.body);
  return `mailto:${to}?subject=${subj}&body=${body}`;
}
