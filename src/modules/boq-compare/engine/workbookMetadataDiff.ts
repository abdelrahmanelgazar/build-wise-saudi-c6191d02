/**
 * Phase 3/4 Workbook Metadata Diff Engine (V2.0 / V3.2.3 R5):
 * - Cell formatting (numFmt, fill color, font color, bold, border, alignment)
 * - Comments / notes diff
 * - Defined Names diff
 * - Read-only VBA module source diff & locked/signed status (zero macro execution!)
 * - Safe mailto: report summary link builder
 */

import type { CellStyleSnapshot } from "../types/canonical";

export type CellFormatSnapshot = CellStyleSnapshot;

export interface WorkbookMetadataSnapshot {
  fileName: string;
  formats?: Record<string, CellFormatSnapshot>;
  comments?: Record<string, string>;
  definedNames?: Record<string, string>;
  vbaModules?: Record<string, string>;
  vbaStatus?: "none" | "extracted" | "locked_or_unreadable";
  hasVbaProject?: boolean;
  hasDigitalSignature?: boolean;
  vbaWarning?: string;
}

export interface MetadataDiffEntry {
  kind:
    | "format"
    | "comment"
    | "defined_name"
    | "vba_module"
    | "vba_status"
    | "digital_signature";
  key: string;
  status: "added" | "deleted" | "modified" | "warning";
  before: string;
  after: string;
}

function serializeFormat(fmt: CellFormatSnapshot | undefined): string {
  if (!fmt) return "";
  const normalized: CellFormatSnapshot = {};
  if (fmt.numFmt) normalized.numFmt = fmt.numFmt;
  if (fmt.fillHex) normalized.fillHex = fmt.fillHex.toUpperCase();
  if (fmt.fontHex) normalized.fontHex = fmt.fontHex.toUpperCase();
  if (fmt.bold !== undefined) normalized.bold = fmt.bold;
  if (fmt.borderStyle) normalized.borderStyle = fmt.borderStyle;
  if (fmt.alignment) normalized.alignment = fmt.alignment;
  if (Object.keys(normalized).length === 0) return "";
  return JSON.stringify(normalized);
}

function diffStringRecord(
  kind: "comment" | "defined_name" | "vba_module",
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

  // Format diffs (serialized deterministically across all style properties)
  const lf = left.formats ?? {};
  const rf = right.formats ?? {};
  for (const key of new Set([...Object.keys(lf), ...Object.keys(rf)])) {
    const a = serializeFormat(lf[key]);
    const b = serializeFormat(rf[key]);
    if (!a && b) out.push({ kind: "format", key, status: "added", before: "", after: b });
    else if (a && !b) out.push({ kind: "format", key, status: "deleted", before: a, after: "" });
    else if (a !== b) out.push({ kind: "format", key, status: "modified", before: a, after: b });
  }

  out.push(...diffStringRecord("comment", left.comments, right.comments));
  out.push(...diffStringRecord("defined_name", left.definedNames, right.definedNames));
  out.push(...diffStringRecord("vba_module", left.vbaModules, right.vbaModules));

  // Distinguish locked/unreadable VBA projects explicitly
  const leftVbaStatus = left.vbaStatus;
  const rightVbaStatus = right.vbaStatus;
  if (
    leftVbaStatus === "locked_or_unreadable" ||
    rightVbaStatus === "locked_or_unreadable"
  ) {
    out.push({
      kind: "vba_status",
      key: "vbaProject.bin",
      status: "warning",
      before: leftVbaStatus ?? "none",
      after: rightVbaStatus ?? "none",
    });
  } else if (leftVbaStatus && rightVbaStatus && leftVbaStatus !== rightVbaStatus) {
    out.push({
      kind: "vba_status",
      key: "vbaProject.bin",
      status: "modified",
      before: leftVbaStatus,
      after: rightVbaStatus,
    });
  }

  if (
    (left.hasDigitalSignature !== undefined || right.hasDigitalSignature !== undefined) &&
    Boolean(left.hasDigitalSignature) !== Boolean(right.hasDigitalSignature)
  ) {
    out.push({
      kind: "digital_signature",
      key: "vbaProjectSignature",
      status: "modified",
      before: String(Boolean(left.hasDigitalSignature)),
      after: String(Boolean(right.hasDigitalSignature)),
    });
  }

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
