// @vitest-environment jsdom
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { FileDropZone, validateFileSelection } from "../components/ui/file-drop-zone";
import {
  MockEmailProvider,
  defaultMockEmailProvider,
  executeSendComparisonEmail,
  resetCompareEmailTestState,
} from "../lib/compare-email-fn";
import { parsePastedTextToWorkbook } from "../modules/boq-compare/adapters/csvPasteAdapter";
import {
  extractWorkbookMetadataFromBufferAsync,
  parseWorkbookArrayBuffer,
  parseWorkbookArrayBufferAsync,
} from "../modules/boq-compare/adapters/excelAdapter";
import { parseTextOrXmlToWorkbook } from "../modules/boq-compare/adapters/textXmlAdapter";
import { extractVbaModulesFromXlsmBuffer } from "../modules/boq-compare/adapters/vbaProjectParser";
import { autoMapColumns } from "../modules/boq-compare/engine/columnAligner";
import { runCompareEngine } from "../modules/boq-compare/engine/diffEngine";
import {
  buildMultiWorkbookAlignment,
  type MultiWorkbookPaneConfig,
} from "../modules/boq-compare/engine/multiWorkbookAlignment";
import { compareWorkbookMetadata } from "../modules/boq-compare/engine/workbookMetadataDiff";
import {
  buildMultiDiffCsv,
  buildMultiDiffHtml,
  buildMultiDiffJson,
  buildMultiDiffXlsxBuffer,
} from "../modules/boq-compare/export/multiReportExport";
import type { CanonicalSheet, CanonicalWorkbook } from "../modules/boq-compare/types/canonical";
import { DEFAULT_COMPARE_CONFIG } from "../modules/boq-compare/types/config";

// ── Pure-TS OLE2 CFB + MS-OVBA RLE .xlsm test fixture builder (zero macro execution) ──

function encodeOvbaLiteralCompressed(raw: Uint8Array): Uint8Array {
  const out: number[] = [0x01];
  let offset = 0;
  while (offset < raw.length) {
    const slice = raw.subarray(offset, Math.min(raw.length, offset + 2048));
    offset += slice.length;
    const chunkBody: number[] = [];
    for (let i = 0; i < slice.length; i += 8) {
      chunkBody.push(0x00);
      for (let j = 0; j < 8 && i + j < slice.length; j += 1) {
        chunkBody.push(slice[i + j]!);
      }
    }
    const totalChunkSize = 2 + chunkBody.length;
    const header = 0x8000 | 0x3000 | (totalChunkSize - 3);
    out.push(header & 0xff, (header >> 8) & 0xff, ...chunkBody);
  }
  return new Uint8Array(out);
}

function buildVbaDirStream(modules: Array<{ name: string; textOffset: number }>): Uint8Array {
  const bytes: number[] = [];
  const pushU16 = (v: number) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const pushU32 = (v: number) =>
    bytes.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
  const pushAscii = (s: string) => {
    for (let i = 0; i < s.length; i += 1) bytes.push(s.charCodeAt(i) & 0xff);
  };

  pushU16(0x0009);
  pushU32(4);
  pushU32(1);
  pushU16(0);

  pushU16(0x000f);
  pushU32(2);
  pushU16(modules.length);

  for (const mod of modules) {
    pushU16(0x0019);
    pushU32(mod.name.length);
    pushAscii(mod.name);
    pushU16(0x001a);
    pushU32(mod.name.length);
    pushAscii(mod.name);
    pushU16(0x0031);
    pushU32(4);
    pushU32(mod.textOffset);
    pushU16(0x002b);
    pushU32(0);
  }

  return encodeOvbaLiteralCompressed(new Uint8Array(bytes));
}

function buildMinimalVbaProjectBin(
  modules: Record<string, string>,
  projectText = 'Name="VBAProject"\r\n',
): Uint8Array {
  const ENDOFCHAIN = 0xfffffffe;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;
  const NO_STREAM = 0xffffffff;

  const moduleEntries = Object.entries(modules).map(([name, source]) => ({
    name,
    compressed: encodeOvbaLiteralCompressed(new TextEncoder().encode(source)),
  }));
  const dirCompressed = buildVbaDirStream(
    moduleEntries.map((m) => ({ name: m.name, textOffset: 0 })),
  );
  const projectBytes = new TextEncoder().encode(projectText);

  const smallStreams: Array<{ name: string; data: Uint8Array }> = [
    { name: "PROJECT", data: projectBytes },
    { name: "dir", data: dirCompressed },
    ...moduleEntries.map((m) => ({ name: m.name, data: m.compressed })),
  ];

  const miniFat: number[] = [];
  const miniChunks: Uint8Array[] = [];
  const streamMiniStart: number[] = [];

  for (const s of smallStreams) {
    const startMini = miniFat.length;
    streamMiniStart.push(startMini);
    const numMini = Math.max(1, Math.ceil(s.data.length / 64));
    for (let i = 0; i < numMini; i += 1) {
      const sec = new Uint8Array(64);
      sec.set(s.data.subarray(i * 64, (i + 1) * 64));
      miniChunks.push(sec);
      miniFat.push(i === numMini - 1 ? ENDOFCHAIN : startMini + i + 1);
    }
  }

  const miniStreamBytes = new Uint8Array(miniChunks.length * 64);
  miniChunks.forEach((c, idx) => miniStreamBytes.set(c, idx * 64));

  const dirEntryCount = 3 + (smallStreams.length - 1);
  const dirSectorCount = Math.ceil((dirEntryCount * 128) / 512);
  const dirBytes = new Uint8Array(dirSectorCount * 512);

  const writeDirEntry = (
    idx: number,
    name: string,
    type: number,
    left: number,
    right: number,
    child: number,
    startSec: number,
    size: number,
  ) => {
    const base = idx * 128;
    const dv = new DataView(dirBytes.buffer, base, 128);
    for (let i = 0; i < name.length; i += 1) {
      dv.setUint16(i * 2, name.charCodeAt(i), true);
    }
    dv.setUint16(0x40, (name.length + 1) * 2, true);
    dv.setUint8(0x42, type);
    dv.setUint8(0x43, 1);
    dv.setUint32(0x44, left, true);
    dv.setUint32(0x48, right, true);
    dv.setUint32(0x4c, child, true);
    dv.setUint32(0x74, startSec, true);
    dv.setUint32(0x78, size, true);
  };

  const fatSecId = 0;
  const firstDirSec = 1;
  const firstMiniFatSec = firstDirSec + dirSectorCount;
  const miniFatSecCount = Math.max(1, Math.ceil((miniFat.length * 4) / 512));
  const firstMiniStreamSec = firstMiniFatSec + miniFatSecCount;
  const miniStreamSecCount = Math.max(1, Math.ceil(miniStreamBytes.length / 512));
  const totalSectors = firstMiniStreamSec + miniStreamSecCount;

  const fat = new Uint32Array(128).fill(FREESECT);
  fat[fatSecId] = FATSECT;
  for (let i = 0; i < dirSectorCount; i += 1) {
    fat[firstDirSec + i] = i === dirSectorCount - 1 ? ENDOFCHAIN : firstDirSec + i + 1;
  }
  for (let i = 0; i < miniFatSecCount; i += 1) {
    fat[firstMiniFatSec + i] = i === miniFatSecCount - 1 ? ENDOFCHAIN : firstMiniFatSec + i + 1;
  }
  for (let i = 0; i < miniStreamSecCount; i += 1) {
    fat[firstMiniStreamSec + i] =
      i === miniStreamSecCount - 1 ? ENDOFCHAIN : firstMiniStreamSec + i + 1;
  }

  writeDirEntry(0, "Root Entry", 5, NO_STREAM, NO_STREAM, 1, firstMiniStreamSec, miniStreamBytes.length);
  writeDirEntry(1, "PROJECT", 2, NO_STREAM, 2, NO_STREAM, streamMiniStart[0]!, smallStreams[0]!.data.length);
  writeDirEntry(2, "VBA", 1, NO_STREAM, NO_STREAM, 3, 0, 0);
  for (let i = 1; i < smallStreams.length; i += 1) {
    const entryIdx = 2 + i;
    const nextIdx = i + 1 < smallStreams.length ? entryIdx + 1 : NO_STREAM;
    writeDirEntry(
      entryIdx,
      smallStreams[i]!.name,
      2,
      NO_STREAM,
      nextIdx,
      NO_STREAM,
      streamMiniStart[i]!,
      smallStreams[i]!.data.length,
    );
  }

  const out = new Uint8Array((1 + totalSectors) * 512);
  const hdr = new DataView(out.buffer, 0, 512);
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) => hdr.setUint8(i, b));
  hdr.setUint16(0x18, 0x003e, true);
  hdr.setUint16(0x1a, 0x0003, true);
  hdr.setUint16(0x1c, 0xfffe, true);
  hdr.setUint16(0x1e, 9, true);
  hdr.setUint16(0x20, 6, true);
  hdr.setUint32(0x2c, 1, true);
  hdr.setUint32(0x30, firstDirSec, true);
  hdr.setUint32(0x38, 4096, true);
  hdr.setUint32(0x3c, firstMiniFatSec, true);
  hdr.setUint32(0x40, miniFatSecCount, true);
  hdr.setUint32(0x44, ENDOFCHAIN, true);
  hdr.setUint32(0x48, 0, true);
  for (let i = 0; i < 109; i += 1) {
    hdr.setUint32(0x4c + i * 4, i === 0 ? fatSecId : FREESECT, true);
  }

  const fatView = new DataView(out.buffer, (1 + fatSecId) * 512, 512);
  for (let i = 0; i < 128; i += 1) fatView.setUint32(i * 4, fat[i]!, true);
  out.set(dirBytes, (1 + firstDirSec) * 512);

  const miniFatBuf = new Uint8Array(miniFatSecCount * 512).fill(0xff);
  const mfView = new DataView(miniFatBuf.buffer);
  miniFat.forEach((v, idx) => mfView.setUint32(idx * 4, v, true));
  out.set(miniFatBuf, (1 + firstMiniFatSec) * 512);
  out.set(miniStreamBytes, (1 + firstMiniStreamSec) * 512);

  return out;
}

async function buildStyledXlsmBuffer(params: {
  vbaProjectBin?: Uint8Array;
  bold: boolean;
  fontArgb: string;
  fillArgb: string;
  borderStyle: "thin" | "medium";
  horizontal: "right" | "center";
  wrapText: boolean;
  numFmt: string;
  comment: string;
  definedNameRef: string;
}): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("BOQ");
  ws.addRow(["Code", "Desc", "Price"]);
  ws.addRow(["001", "Concrete", 250]);
  const cell = ws.getCell("C2");
  cell.numFmt = params.numFmt;
  cell.font = { bold: params.bold, color: { argb: params.fontArgb } };
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: params.fillArgb } };
  cell.border = { bottom: { style: params.borderStyle } };
  cell.alignment = { horizontal: params.horizontal, wrapText: params.wrapText };
  cell.note = params.comment;
  wb.definedNames.add(params.definedNameRef, "TAX_RATE");

  const xlsxBuf = await wb.xlsx.writeBuffer();
  const zip = await JSZip.loadAsync(xlsxBuf);
  if (params.vbaProjectBin) {
    zip.file("xl/vbaProject.bin", params.vbaProjectBin);
  }
  return zip.generateAsync({ type: "arraybuffer" });
}

function makeSimpleWorkbook(
  fileName: string,
  headers: string[],
  rows: Array<Array<string | number>>,
  options?: { isHidden?: boolean; sheetName?: string },
): CanonicalWorkbook {
  const sheetName = options?.sheetName ?? "BOQ";
  const sheet: CanonicalSheet = {
    name: sheetName,
    orderIndex: 0,
    isHidden: Boolean(options?.isHidden),
    rowCount: rows.length,
    colCount: headers.length,
    headers,
    headerRowIndex: 0,
    rows: rows.map((arr, r) => ({
      sourceRowIndex: r + 1,
      cells: Object.fromEntries(
        arr.map((v, c) => [
          c,
          {
            address: `${String.fromCharCode(65 + c)}${r + 2}`,
            colIndex: c,
            rowIndex: r + 1,
            kind: typeof v === "number" ? "number" : "string",
            rawValue: v,
            displayText: String(v),
          },
        ]),
      ),
    })),
    mergedRanges: [],
    warnings: [],
  };
  return {
    id: fileName,
    sourceKind: "excel",
    fileName,
    sheets: [sheet],
    warnings: [],
    rowLimitWarning: false,
    createdAt: new Date().toISOString(),
  };
}

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "test" || entry === "node_modules") continue;
      out.push(...walkSourceFiles(full));
    } else if (full.endsWith(".ts") || full.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  resetCompareEmailTestState();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Stage F — Remaining Integrations (M4 Dropzones/Formats/XLSM-VBA, M5 5000-Diff 4-Format Reports & Mock Email, M6 CLI + Git Difftool)", () => {
  it("1. M4 Upload Audit: every FileDropZone & input[type=file] entrypoint across src/ uses FileDropZone or shared validateFileSelection", () => {
    const srcRoot = join(process.cwd(), "src");
    const files = walkSourceFiles(srcRoot);

    const dropzoneFiles: string[] = [];
    const rawFileInputFiles: string[] = [];

    for (const file of files) {
      const rel = relative(process.cwd(), file).replace(/\\/g, "/");
      const content = readFileSync(file, "utf8");
      if (content.includes("FileDropZone")) {
        dropzoneFiles.push(rel);
      }
      if (/type\s*=\s*["']file["']/.test(content)) {
        rawFileInputFiles.push(rel);
      }
    }

    const expectedEntrypoints = [
      "src/components/boq/import-excel-dialog.tsx",
      "src/components/price-analysis/comparison-draft-editor.tsx",
      "src/components/price-analysis/import-pa-dialog.tsx",
      "src/components/price-analysis/priced-boq-import-dialog.tsx",
      "src/components/resources/supplier-quotes-panel.tsx",
      "src/components/ui/file-drop-zone.tsx",
      "src/routes/_authenticated/boq-revision-compare.tsx",
      "src/routes/_authenticated/item-breakdown-library.tsx",
      "src/routes/_authenticated/projects.$projectId.tsx",
      "src/routes/_authenticated/resources.tsx",
      "src/routes/_authenticated/settings.tsx",
      "src/routes/_authenticated/tender-assurance.tsx",
    ];

    for (const expected of expectedEntrypoints) {
      expect(dropzoneFiles).toContain(expected);
    }

    // Only FileDropZone itself and boq-revision-compare.tsx (which delegates to validateFileSelection) render <input type="file">
    expect(rawFileInputFiles.sort()).toEqual([
      "src/components/ui/file-drop-zone.tsx",
      "src/routes/_authenticated/boq-revision-compare.tsx",
    ]);

    const compareRouteSrc = readFileSync(
      join(process.cwd(), "src/routes/_authenticated/boq-revision-compare.tsx"),
      "utf8",
    );
    expect(compareRouteSrc).toContain("validateFileSelection");
    expect(compareRouteSrc).toContain("header-overwrite-warning-");

    // Verify drag-drop vs click selection parity on FileDropZone
    const onFilesSelected = vi.fn();
    render(
      React.createElement(FileDropZone, {
        accept: ".xlsx,.csv",
        multiple: false,
        maxSizeMb: 1,
        onFilesSelected,
      }),
    );

    const dropButton = screen.getByRole("button");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const exeFile = new File(["MZ"], "evil.exe");
    const bigFile = new File([new Uint8Array(1024 * 1024 + 10)], "big.xlsx");
    const validFile = new File(["ok"], "valid.xlsx");

    // Click & drop reject unsupported extension identically
    fireEvent.change(input, { target: { files: [exeFile] } });
    expect(onFilesSelected).not.toHaveBeenCalled();
    expect(screen.getByTestId("dropzone-error").textContent).toContain("evil.exe");

    fireEvent.drop(dropButton, { dataTransfer: { files: [exeFile] } });
    expect(onFilesSelected).not.toHaveBeenCalled();
    expect(screen.getByTestId("dropzone-error").textContent).toContain("evil.exe");

    // Drop rejects > maxSizeMb identically to validateFileSelection
    fireEvent.drop(dropButton, { dataTransfer: { files: [bigFile] } });
    expect(onFilesSelected).not.toHaveBeenCalled();
    expect(screen.getByTestId("dropzone-error").textContent).toContain("big.xlsx");

    const directValidation = validateFileSelection([validFile, exeFile], {
      accept: ".xlsx,.csv",
      multiple: true,
      maxSizeMb: 1,
    });
    expect(directValidation.accepted.map((f) => f.name)).toEqual(["valid.xlsx"]);
    expect(directValidation.rejected).toHaveLength(1);

    fireEvent.drop(dropButton, { dataTransfer: { files: [validFile] } });
    expect(onFilesSelected).toHaveBeenCalledWith([validFile]);
  });

  it("2. XLSM VBA line diff + font/fill/border/alignment/numFmt + comments + definedNames + locked/corrupt XLSM safety", async () => {
    const vbaA = buildMinimalVbaProjectBin({
      Module1: [
        'Attribute VB_Name = "Module1"',
        "Sub ApplyMarkup()",
        "  Dim factor As Double",
        "  factor = 1.10",
        "End Sub",
      ].join("\r\n"),
    });
    const vbaB = buildMinimalVbaProjectBin({
      Module1: [
        'Attribute VB_Name = "Module1"',
        "Sub ApplyMarkup()",
        "  Dim factor As Double",
        "  factor = 1.25",
        "End Sub",
      ].join("\r\n"),
    });

    const bufA = await buildStyledXlsmBuffer({
      vbaProjectBin: vbaA,
      bold: true,
      fontArgb: "FF1D4ED8",
      fillArgb: "FFFEF3C7",
      borderStyle: "thin",
      horizontal: "right",
      wrapText: true,
      numFmt: "#,##0.00",
      comment: "ملاحظة المالك",
      definedNameRef: "BOQ!$C$2",
    });
    const bufB = await buildStyledXlsmBuffer({
      vbaProjectBin: vbaB,
      bold: false,
      fontArgb: "FFDC2626",
      fillArgb: "FFD1FAE5",
      borderStyle: "medium",
      horizontal: "center",
      wrapText: false,
      numFmt: '0.00" SAR"',
      comment: "ملاحظة المقاول",
      definedNameRef: "BOQ!$D$2",
    });

    const vbaResA = await extractVbaModulesFromXlsmBuffer(bufA);
    const vbaResB = await extractVbaModulesFromXlsmBuffer(bufB);
    expect(vbaResA.status).toBe("extracted");
    expect(vbaResB.status).toBe("extracted");
    expect(vbaResA.modules["Module1"]).toContain("factor = 1.10");
    expect(vbaResB.modules["Module1"]).toContain("factor = 1.25");

    const metaA = await extractWorkbookMetadataFromBufferAsync({ buffer: bufA, fileName: "A.xlsm" });
    const metaB = await extractWorkbookMetadataFromBufferAsync({ buffer: bufB, fileName: "B.xlsm" });

    // All 5 formatting properties extracted accurately
    expect(metaA.formats?.["BOQ!C2"]).toEqual({
      numFmt: "#,##0.00",
      fontHex: "#1D4ED8",
      bold: true,
      fillHex: "#FEF3C7",
      borderStyle: "bottom:thin",
      alignment: "h:right|wrap:1",
    });
    expect(metaB.formats?.["BOQ!C2"]).toEqual({
      numFmt: '0.00" SAR"',
      fontHex: "#DC2626",
      fillHex: "#D1FAE5",
      borderStyle: "bottom:medium",
      alignment: "h:center",
    });

    const metaDiffs = compareWorkbookMetadata(metaA, metaB);
    const vbaDiff = metaDiffs.find((d) => d.kind === "vba_module" && d.key === "Module1");
    expect(vbaDiff).toBeDefined();
    expect(vbaDiff!.status).toBe("modified");
    expect(vbaDiff!.before).toContain("factor = 1.10");
    expect(vbaDiff!.after).toContain("factor = 1.25");

    expect(metaDiffs.some((d) => d.kind === "format" && d.key === "BOQ!C2" && d.status === "modified")).toBe(true);
    expect(metaDiffs.some((d) => d.kind === "comment" && d.key === "BOQ!C2" && d.before === "ملاحظة المالك" && d.after === "ملاحظة المقاول")).toBe(true);
    expect(metaDiffs.some((d) => d.kind === "defined_name" && d.key === "TAX_RATE" && d.before.includes("$C$2") && d.after.includes("$D$2"))).toBe(true);

    // Multi-workbook alignment also flags format & comment differences simultaneously on BOQ!C2
    const wbA = await parseWorkbookArrayBufferAsync({ buffer: bufA, fileName: "A.xlsm" });
    const wbB = await parseWorkbookArrayBufferAsync({ buffer: bufB, fileName: "B.xlsm" });
    expect(wbA.warnings.some((w) => w.includes("دون تشغيل"))).toBe(true);

    const aligned = buildMultiWorkbookAlignment([
      { id: "p0", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p1", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ]);
    const priceDiff = aligned.diffItems.find((d) => d.colLabel === "Price");
    expect(priceDiff).toBeDefined();
    expect(priceDiff!.flags).toContain("format");
    expect(priceDiff!.flags).toContain("comment");

    // Locked (ProtectionState=Locked / Encrypted=1) and corrupt XLSM stay uninspected without executing macros
    const lockedBin = buildMinimalVbaProjectBin(
      { Module1: "Sub Auto_Open()\r\n  MsgBox \"boom\"\r\nEnd Sub\r\n" },
      'Name="VBAProject"\r\nEncrypted=1\r\n',
    );
    const lockedBuf = await buildStyledXlsmBuffer({
      vbaProjectBin: lockedBin,
      bold: false,
      fontArgb: "FF000000",
      fillArgb: "FFFFFFFF",
      borderStyle: "thin",
      horizontal: "right",
      wrapText: false,
      numFmt: "General",
      comment: "Locked",
      definedNameRef: "BOQ!$C$2",
    });
    const corruptBuf = await buildStyledXlsmBuffer({
      vbaProjectBin: new Uint8Array([0x00, 0xff, 0xaa, 0x55]),
      bold: false,
      fontArgb: "FF000000",
      fillArgb: "FFFFFFFF",
      borderStyle: "thin",
      horizontal: "right",
      wrapText: false,
      numFmt: "General",
      comment: "Corrupt",
      definedNameRef: "BOQ!$C$2",
    });

    const lockedVba = await extractVbaModulesFromXlsmBuffer(lockedBuf);
    const corruptVba = await extractVbaModulesFromXlsmBuffer(corruptBuf);
    expect(lockedVba.status).toBe("locked_or_unreadable");
    expect(lockedVba.modules).toEqual({});
    expect(lockedVba.warning).toBeTruthy();
    expect(corruptVba.status).toBe("locked_or_unreadable");
    expect(corruptVba.modules).toEqual({});

    const lockedMeta = await extractWorkbookMetadataFromBufferAsync({ buffer: lockedBuf, fileName: "locked.xlsm" });
    const lockedMetaDiffs = compareWorkbookMetadata(metaA, lockedMeta);
    expect(lockedMetaDiffs.some((d) => d.kind === "vba_status" && d.status === "warning" && d.after === "locked_or_unreadable")).toBe(true);
  });

  it("3a. Arabic UTF-8 CSV via parseWorkbookArrayBuffer preserves Arabic headers and computes netVariance", () => {
    // M4 UTF-8 Arabic CSV (with BOM and without BOM)
    const csvLeftText = "\uFEFFرقم البند,بيان الأعمال,الوحدة,الكمية,سعر الوحدة\n03.01,خرسانة مسلحة للأساسات,م3,100,350\n";
    const csvRightText = "\uFEFFرقم البند,بيان الأعمال,الوحدة,الكمية,سعر الوحدة\n03.01,خرسانة مسلحة للأساسات,م3,120,350\n";
    const csvLeftAb = new TextEncoder().encode(csvLeftText).buffer;
    const csvRightAb = new TextEncoder().encode(csvRightText).buffer;
    const csvLeftWb = parseWorkbookArrayBuffer({ buffer: csvLeftAb, fileName: "مقايسة_أولى.csv" });
    const csvRightWb = parseWorkbookArrayBuffer({ buffer: csvRightAb, fileName: "مقايسة_معدلة.csv" });

    expect(csvLeftWb.sourceKind).toBe("csv");
    expect(csvLeftWb.sheets[0]!.headers).toEqual([
      "رقم البند",
      "بيان الأعمال",
      "الوحدة",
      "الكمية",
      "سعر الوحدة",
    ]);
    const csvMappings = autoMapColumns(csvLeftWb.sheets[0]!, csvRightWb.sheets[0]!);
    const csvCmp = runCompareEngine({
      leftWorkbook: csvLeftWb,
      rightWorkbook: csvRightWb,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: csvLeftWb.sheets[0]!.name,
        rightSheetName: csvRightWb.sheets[0]!.name,
        columnMappings: csvMappings,
      },
    });
    expect(csvCmp.counters.modifiedRows).toBe(1);
    expect(csvCmp.counters.netVariance).toBe(7000); // +20 * 350

    // UTF-8 Arabic CSV WITHOUT BOM must decode identically and preserve numbers
    const noBomLeftAb = new TextEncoder().encode(
      "رقم البند,بيان الأعمال,الوحدة,الكمية,سعر الوحدة\n03.01,خرسانة مسلحة للأساسات,م3,100,350\n",
    ).buffer;
    const noBomRightAb = new TextEncoder().encode(
      "رقم البند,بيان الأعمال,الوحدة,الكمية,سعر الوحدة\n03.01,خرسانة مسلحة للأساسات,م3,120,350\n",
    ).buffer;
    const noBomLeftWb = parseWorkbookArrayBuffer({ buffer: noBomLeftAb, fileName: "بدون_بوم_1.csv" });
    const noBomRightWb = parseWorkbookArrayBuffer({ buffer: noBomRightAb, fileName: "بدون_بوم_2.csv" });
    expect(noBomLeftWb.sheets[0]!.headers).toEqual([
      "رقم البند",
      "بيان الأعمال",
      "الوحدة",
      "الكمية",
      "سعر الوحدة",
    ]);
    expect(noBomLeftWb.sheets[0]!.rows[0]!.cells[3]!.rawValue).toBe(100);
    expect(noBomLeftWb.sheets[0]!.rows[0]!.cells[4]!.rawValue).toBe(350);
    const noBomCmp = runCompareEngine({
      leftWorkbook: noBomLeftWb,
      rightWorkbook: noBomRightWb,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: noBomLeftWb.sheets[0]!.name,
        rightSheetName: noBomRightWb.sheets[0]!.name,
        columnMappings: autoMapColumns(noBomLeftWb.sheets[0]!, noBomRightWb.sheets[0]!),
      },
    });
    expect(noBomCmp.counters.modifiedRows).toBe(1);
    expect(noBomCmp.counters.netVariance).toBe(7000);
  });

  it("3b. Arabic CSV/TSV paste, XML (XXE-safe), and TXT comparison without code execution", () => {
    // A. Arabic UTF-8 CSV via parsePastedTextToWorkbook
    const csvLeftPasted = parsePastedTextToWorkbook({
      text: "رقم البند,بيان الأعمال,الوحدة,الكمية,سعر الوحدة\n03.01,خرسانة مسلحة للأساسات,م3,100,350\n",
      label: "مقايسة_أولى.csv",
    });
    const csvRightPasted = parsePastedTextToWorkbook({
      text: "رقم البند,بيان الأعمال,الوحدة,الكمية,سعر الوحدة\n03.01,خرسانة مسلحة للأساسات,م3,120,350\n",
      label: "مقايسة_معدلة.csv",
    });
    const csvPastedCmp = runCompareEngine({
      leftWorkbook: csvLeftPasted,
      rightWorkbook: csvRightPasted,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: csvLeftPasted.sheets[0]!.name,
        rightSheetName: csvRightPasted.sheets[0]!.name,
        columnMappings: autoMapColumns(csvLeftPasted.sheets[0]!, csvRightPasted.sheets[0]!),
      },
    });
    expect(csvPastedCmp.counters.modifiedRows).toBe(1);
    expect(csvPastedCmp.counters.netVariance).toBe(7000);

    // B. XML with XXE DOCTYPE entity & <script> payload (never resolved or executed)
    const xmlLeft = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE boq [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>',
      "<boq>",
      "  <item code=\"01\" desc=\"خرسانة عادية\">&xxe;<script>window.__xxeBoom = true</script></item>",
      "</boq>",
    ].join("\n");
    const xmlRight = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE boq [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>',
      "<boq>",
      "  <item code=\"01\" desc=\"خرسانة مقاومة للأملاح\">&xxe;<script>window.__xxeBoom = true</script></item>",
      "</boq>",
    ].join("\n");

    const xmlWbL = parseTextOrXmlToWorkbook({ text: xmlLeft, fileName: "boq_old.xml" });
    const xmlWbR = parseTextOrXmlToWorkbook({ text: xmlRight, fileName: "boq_new.xml" });
    expect(xmlWbL.sheets[0]!.name).toBe("XML");
    expect(xmlWbL.sheets[0]!.warnings[0]).toContain("دون تنفيذ");
    expect((globalThis as Record<string, unknown>)["__xxeBoom"]).toBeUndefined();
    const xmlLine4 = xmlWbL.sheets[0]!.rows[3]!.cells[1]!.displayText;
    expect(xmlLine4).toContain("&xxe;");
    expect(xmlLine4).not.toContain("root:x:0:0");

    const xmlCmp = runCompareEngine({
      leftWorkbook: xmlWbL,
      rightWorkbook: xmlWbR,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: "XML",
        rightSheetName: "XML",
        keyColIndicesLeft: [0],
        keyColIndicesRight: [0],
        columnMappings: autoMapColumns(xmlWbL.sheets[0]!, xmlWbR.sheets[0]!),
      },
    });
    expect(xmlCmp.counters.modifiedRows).toBe(1);
    expect(xmlCmp.groups.find((g) => g.status === "modified")?.keyValue).toBe("4");

    // C. TXT with Arabic BOQ & formula-like string treated strictly as inert text
    const txtL = parseTextOrXmlToWorkbook({
      text: "بند 1: توريد حديد\n=CMD|'/C calc'!A0\n",
      fileName: "notes_v1.txt",
    });
    const txtR = parseTextOrXmlToWorkbook({
      text: "بند 1: توريد حديد تسليح\n=CMD|'/C calc'!A0\n",
      fileName: "notes_v2.txt",
    });
    const txtCmp = runCompareEngine({
      leftWorkbook: txtL,
      rightWorkbook: txtR,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: "TEXT",
        rightSheetName: "TEXT",
        keyColIndicesLeft: [0],
        keyColIndicesRight: [0],
        columnMappings: autoMapColumns(txtL.sheets[0]!, txtR.sheets[0]!),
      },
    });
    expect(txtCmp.counters.modifiedRows).toBe(1);

    // D. Pasted TSV with Arabic headers & leading-zero codes
    const tsvL = parsePastedTextToWorkbook({
      text: "رقم البند\tبيان الأعمال\tالوحدة\tالكمية\tسعر الوحدة\n03.01\tأعمال الحفر\tم3\t50\t40",
      label: "لصق_1",
    });
    const tsvR = parsePastedTextToWorkbook({
      text: "رقم البند\tبيان الأعمال\tالوحدة\tالكمية\tسعر الوحدة\n03.01\tأعمال الحفر\tم3\t75\t40",
      label: "لصق_2",
    });
    expect(tsvL.sheets[0]!.rows[0]!.cells[0]!.rawValue).toBe("03.01");
    const tsvCmp = runCompareEngine({
      leftWorkbook: tsvL,
      rightWorkbook: tsvR,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: "Pasted",
        rightSheetName: "Pasted",
        columnMappings: autoMapColumns(tsvL.sheets[0]!, tsvR.sheets[0]!),
      },
    });
    expect(tsvCmp.counters.modifiedRows).toBe(1);
    expect(tsvCmp.counters.netVariance).toBe(1000);
  });

  it(
    "4. Exports ALL 4 report formats (JSON, CSV, XLSX reopened via ExcelJS, HTML) for 5,000 diffs + hidden sheet + hidden 5th workbook across all/filtered/selected scopes",
    async () => {
      const count = 5000;
      const baseRows = Array.from({ length: count }, (_, i) => [
        `K-${String(i + 1).padStart(4, "0")}`,
        "Concrete",
        100 + i,
      ]);
      const offer1Rows = Array.from({ length: count }, (_, i) => [
        `K-${String(i + 1).padStart(4, "0")}`,
        "Concrete",
        110 + i,
      ]);
      const offer2Rows = Array.from({ length: count }, (_, i) => [
        `K-${String(i + 1).padStart(4, "0")}`,
        "Concrete",
        120 + i,
      ]);
      const offer3Rows = Array.from({ length: count }, (_, i) => [
        `K-${String(i + 1).padStart(4, "0")}`,
        "Concrete",
        130 + i,
      ]);
      const offer4HiddenPaneRows = Array.from({ length: count }, (_, i) => [
        `K-${String(i + 1).padStart(4, "0")}`,
        "Concrete",
        140 + i,
      ]);

      const wb0 = makeSimpleWorkbook("Ref_Base.xlsx", ["Code", "Desc", "Rate"], baseRows);
      const wb1 = makeSimpleWorkbook("Offer_1.xlsx", ["Code", "Desc", "Rate"], offer1Rows);
      const wb2 = makeSimpleWorkbook("Offer_2_HiddenSheet.xlsx", ["Code", "Desc", "Rate"], offer2Rows, {
        isHidden: true,
        sheetName: "HiddenBOQ",
      });
      const wb3 = makeSimpleWorkbook("Offer_3.xlsx", ["Code", "Desc", "Rate"], offer3Rows);
      const wb4 = makeSimpleWorkbook("Offer_4_FifthPane.xlsx", ["Code", "Desc", "Rate"], offer4HiddenPaneRows);

      const panes: MultiWorkbookPaneConfig[] = [
        { id: "p0", workbook: wb0, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "p1", workbook: wb1, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "p2", workbook: wb2, sheetName: "HiddenBOQ", keyCols: [0], valueCol: 2 },
        { id: "p3", workbook: wb3, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
        { id: "p4", workbook: wb4, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      ];

      const alignment = buildMultiWorkbookAlignment(panes, 0);
      expect(alignment.diffItems).toHaveLength(5000);
      const expectedIds = alignment.diffItems.map((d) => d.id);
      const firstId = expectedIds[0]!;
      const lastId = expectedIds[4999]!;

      // A. Scope: ALL (5,000 diffs) across JSON, CSV, XLSX, HTML
      const jsonAll = JSON.parse(buildMultiDiffJson(panes, alignment, { scope: "all", referencePaneIdx: 0 }));
      expect(jsonAll.scope).toBe("all");
      expect(jsonAll.diffCount).toBe(5000);
      expect(jsonAll.hiddenPaneCount).toBe(2);
      expect(jsonAll.sources[2].isHiddenSheet).toBe(true);
      expect(jsonAll.sources[4].isHiddenViewportPane).toBe(true);
      const jsonIds = (jsonAll.diffs as Array<{ id: string }>).map((d) => d.id);
      expect(jsonIds).toEqual(expectedIds);
      expect(jsonIds[0]).toBe(firstId);
      expect(jsonIds[4999]).toBe(lastId);

      const csvAll = buildMultiDiffCsv(panes, alignment, { scope: "all", referencePaneIdx: 0 });
      expect(csvAll.startsWith("\uFEFF")).toBe(true);
      const csvLines = csvAll.slice(1).split("\r\n");
      expect(csvLines).toHaveLength(5001);
      expect(csvLines[0]).toContain("Offer_2_HiddenSheet.xlsx [مخفي]");
      expect(csvLines[0]).toContain("Offer_4_FifthPane.xlsx [مخفي]");
      const csvIds = csvLines.slice(1).map((line) => line.split(",")[0]!.replace(/^"|"$/g, ""));
      expect(csvIds).toEqual(expectedIds);
      expect(csvIds[0]).toBe(firstId);
      expect(csvIds[4999]).toBe(lastId);

      const xlsxAllBuf = await buildMultiDiffXlsxBuffer(panes, alignment, { scope: "all", referencePaneIdx: 0 });
      const reopenedAll = new ExcelJS.Workbook();
      await reopenedAll.xlsx.load(xlsxAllBuf);
      const diffWs = reopenedAll.getWorksheet("Differences")!;
      const summaryWs = reopenedAll.getWorksheet("Summary")!;
      expect(diffWs.rowCount).toBe(5001);
      const xlsxIds: string[] = [];
      for (let r = 2; r <= diffWs.rowCount; r += 1) {
        xlsxIds.push(String(diffWs.getCell(r, 1).value ?? ""));
      }
      expect(xlsxIds).toEqual(expectedIds);
      expect(xlsxIds[0]).toBe(firstId);
      expect(xlsxIds[4999]).toBe(lastId);
      const summaryFlat = summaryWs.getSheetValues().flat().map(String).join("\n");
      expect(summaryFlat).toContain("Offer_2_HiddenSheet.xlsx");
      expect(summaryFlat).toContain("Offer_4_FifthPane.xlsx");
      expect(summaryFlat).toContain("hidden=true");

      const htmlAll = buildMultiDiffHtml(panes, alignment, { scope: "all", referencePaneIdx: 0 });
      expect(htmlAll).toContain("عدد الفروق: 5000");
      expect(htmlAll).toContain("عدد المصنفات: 5");
      expect(htmlAll).toContain("المخفية: 2");
      expect(htmlAll).toContain("ورقة مخفية");
      expect(htmlAll).toContain("مصنف مخفي");
      const tbodyMatches = [...htmlAll.matchAll(/<tbody>([\s\S]*?)<\/tbody>/g)];
      expect(tbodyMatches).toHaveLength(2);
      const diffRowsHtml = tbodyMatches[1]![1]!.match(/<tr>/g) ?? [];
      expect(diffRowsHtml).toHaveLength(5000);
      expect(htmlAll).toContain("<th>المعرف</th>");
      expect(htmlAll).toContain(`<td><code>${firstId}</code></td>`);
      expect(htmlAll).toContain(`<td><code>${lastId}</code></td>`);
      expect(htmlAll).toContain("<td>K-0001</td>");
      expect(htmlAll).toContain("<td>K-5000</td>");

      // B. Scope: FILTERED (25 diffs) across all 4 formats
      const filteredItems = alignment.diffItems.slice(10, 35);
      const filteredIdsExpected = filteredItems.map((d) => d.id);
      const jsonFiltered = JSON.parse(
        buildMultiDiffJson(panes, alignment, { scope: "filtered", filteredItems, referencePaneIdx: 0 }),
      );
      expect(jsonFiltered.diffCount).toBe(25);
      expect((jsonFiltered.diffs as Array<{ id: string }>).map((d) => d.id)).toEqual(filteredIdsExpected);

      const csvFilteredLines = buildMultiDiffCsv(panes, alignment, {
        scope: "filtered",
        filteredItems,
        referencePaneIdx: 0,
      })
        .slice(1)
        .split("\r\n");
      expect(csvFilteredLines).toHaveLength(26);
      expect(csvFilteredLines.slice(1).map((l) => l.split(",")[0]!.replace(/^"|"$/g, ""))).toEqual(filteredIdsExpected);

      const xlsxFiltered = new ExcelJS.Workbook();
      await xlsxFiltered.xlsx.load(
        await buildMultiDiffXlsxBuffer(panes, alignment, {
          scope: "filtered",
          filteredItems,
          referencePaneIdx: 0,
        }),
      );
      expect(xlsxFiltered.getWorksheet("Differences")!.rowCount).toBe(26);

      const htmlFiltered = buildMultiDiffHtml(panes, alignment, {
        scope: "filtered",
        filteredItems,
        referencePaneIdx: 0,
      });
      expect(htmlFiltered).toContain("عدد الفروق: 25");

      // C. Scope: SELECTED (first, middle, last = 3 diffs) across all 4 formats
      const selectedIds = new Set([firstId, expectedIds[2500]!, lastId]);
      const jsonSelected = JSON.parse(
        buildMultiDiffJson(panes, alignment, { scope: "selected", selectedIds, referencePaneIdx: 0 }),
      );
      expect(jsonSelected.diffCount).toBe(3);
      expect((jsonSelected.diffs as Array<{ id: string }>).map((d) => d.id)).toEqual([
        firstId,
        expectedIds[2500]!,
        lastId,
      ]);

      const csvSelectedLines = buildMultiDiffCsv(panes, alignment, {
        scope: "selected",
        selectedIds,
        referencePaneIdx: 0,
      })
        .slice(1)
        .split("\r\n");
      expect(csvSelectedLines).toHaveLength(4);
      expect(csvSelectedLines.slice(1).map((l) => l.split(",")[0]!.replace(/^"|"$/g, ""))).toEqual([
        firstId,
        expectedIds[2500]!,
        lastId,
      ]);

      const xlsxSelected = new ExcelJS.Workbook();
      await xlsxSelected.xlsx.load(
        await buildMultiDiffXlsxBuffer(panes, alignment, {
          scope: "selected",
          selectedIds,
          referencePaneIdx: 0,
        }),
      );
      const selWs = xlsxSelected.getWorksheet("Differences")!;
      expect(selWs.rowCount).toBe(4);
      expect([selWs.getCell(2, 1).value, selWs.getCell(3, 1).value, selWs.getCell(4, 1).value]).toEqual([
        firstId,
        expectedIds[2500]!,
        lastId,
      ]);

      const htmlSelected = buildMultiDiffHtml(panes, alignment, {
        scope: "selected",
        selectedIds,
        referencePaneIdx: 0,
      });
      expect(htmlSelected).toContain("عدد الفروق: 3");
      expect(htmlSelected).toContain(`<td><code>${firstId}</code></td>`);
      expect(htmlSelected).toContain(`<td><code>${expectedIds[2500]!}</code></td>`);
      expect(htmlSelected).toContain(`<td><code>${lastId}</code></td>`);
      expect(htmlSelected).toContain("<td>K-0001</td>");
      expect(htmlSelected).toContain("<td>K-2501</td>");
      expect(htmlSelected).toContain("<td>K-5000</td>");
    },
    30_000,
  );

  it("5. MockEmailProvider verifies attachment metadata, idempotency deduplication, failure + retry, and live-delivery blocking", async () => {
    const payloadBytes = Buffer.from("تقرير مقارنة المقايسة — 5000 فرق", "utf8");
    const attachmentBase64 = payloadBytes.toString("base64");

    // A. Live delivery blocked both when unconfigured and when configured in verification runtime
    const unconfigured = await executeSendComparisonEmail(
      {
        recipient: "real.user@example.com",
        subject: "BOQ Report",
        bodySummary: "Summary",
        attachmentName: "report.xlsx",
        attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        attachmentBase64,
        operationId: "stage-f-live-unconfigured",
        providerMode: "configured",
      },
      { liveConfigured: false },
    );
    expect(unconfigured.ok).toBe(false);
    expect(unconfigured.status).toBe("disabled");
    expect(unconfigured.provider).toBe("none");

    const configuredBlocked = await executeSendComparisonEmail(
      {
        recipient: "real.user@example.com",
        subject: "BOQ Report",
        bodySummary: "Summary",
        attachmentName: "report.xlsx",
        attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        attachmentBase64,
        operationId: "stage-f-live-configured",
        providerMode: "configured",
      },
      { liveConfigured: true },
    );
    expect(configuredBlocked.ok).toBe(false);
    expect(configuredBlocked.status).toBe("disabled");
    expect(configuredBlocked.provider).toBe("live-blocked");

    // B. Simulated transient failure followed by retry with the same operationId
    const provider = new MockEmailProvider();
    provider.setSimulatedFailure(1, "Simulated 503 SMTP relay unavailable");

    const firstTry = await executeSendComparisonEmail(
      {
        recipient: "qa-sandbox@taqdiri.local",
        subject: "تقرير مقارنة متعدد",
        bodySummary: "5,000 diffs attached",
        attachmentName: "../unsafe/folder/report.csv",
        attachmentMimeType: "text/csv; charset=utf-8",
        attachmentBase64,
        operationId: "stage-f-retry-op",
        providerMode: "mock",
      },
      { provider, userId: "qa-user-1" },
    );
    expect(firstTry.ok).toBe(false);
    expect(firstTry.status).toBe("failed");
    expect(firstTry.error).toContain("Simulated 503");
    expect(provider.getOutbox()).toHaveLength(0);

    const retrySuccess = await executeSendComparisonEmail(
      {
        recipient: "qa-sandbox@taqdiri.local",
        subject: "تقرير مقارنة متعدد",
        bodySummary: "5,000 diffs attached",
        attachmentName: "../unsafe/folder/report.csv",
        attachmentMimeType: "text/csv; charset=utf-8",
        attachmentBase64,
        operationId: "stage-f-retry-op",
        providerMode: "mock",
      },
      { provider, userId: "qa-user-1" },
    );
    expect(retrySuccess.ok).toBe(true);
    expect(retrySuccess.status).toBe("sent_mock");
    expect(retrySuccess.deduplicated).toBe(false);
    expect(provider.getOutbox()).toHaveLength(1);

    const recorded = provider.getOutbox()[0]!;
    expect(recorded.attachmentName).toBe(".._unsafe_folder_report.csv");
    expect(recorded.attachmentMimeType).toBe("text/csv");
    expect(recorded.attachmentBytes).toBe(payloadBytes.byteLength);
    expect(recorded.operationId).toBe("stage-f-retry-op");

    // C. Idempotency deduplication & payload-mismatch rejection
    const dedup = await executeSendComparisonEmail(
      {
        recipient: "qa-sandbox@taqdiri.local",
        subject: "تقرير مقارنة متعدد",
        bodySummary: "5,000 diffs attached",
        attachmentName: "../unsafe/folder/report.csv",
        attachmentMimeType: "text/csv; charset=utf-8",
        attachmentBase64,
        operationId: "stage-f-retry-op",
        providerMode: "mock",
      },
      { provider, userId: "qa-user-1" },
    );
    expect(dedup.ok).toBe(true);
    expect(dedup.deduplicated).toBe(true);
    expect(dedup.messageId).toBe(retrySuccess.messageId);
    expect(provider.getOutbox()).toHaveLength(1);

    const collision = await executeSendComparisonEmail(
      {
        recipient: "qa-sandbox@taqdiri.local",
        subject: "DIFFERENT SUBJECT",
        bodySummary: "5,000 diffs attached",
        attachmentName: "../unsafe/folder/report.csv",
        attachmentMimeType: "text/csv; charset=utf-8",
        attachmentBase64,
        operationId: "stage-f-retry-op",
        providerMode: "mock",
      },
      { provider, userId: "qa-user-1" },
    );
    expect(collision.ok).toBe(false);
    expect(collision.status).toBe("failed");
    expect(defaultMockEmailProvider.getOutbox()).toHaveLength(0);
  });

  it(
    "6. CLI & isolated Git difftool: Arabic filenames with spaces, composite --key, duplicate key=2, identical=0, diff=1, invalid=2, without touching main .git/config",
    { timeout: 30_000 },
    () => {
    const mainGitConfigPath = join(process.cwd(), ".git", "config");
    const mainGitConfigBefore = existsSync(mainGitConfigPath) ? readFileSync(mainGitConfigPath, "utf8") : null;

    const workDir = makeTempDir("taqdiri-stagef-cli-");
    const fileA = join(workDir, "مقايسة المشروع الأول.xlsx");
    const fileACopy = join(workDir, "مقايسة المشروع الأول نسخة.xlsx");
    const fileB = join(workDir, "مقايسة المشروع المعدلة.xlsx");
    const dupFile = join(workDir, "مقايسة مكررة.xlsx");
    const cliPath = join(process.cwd(), "scripts", "taqdiri-compare-cli.mjs");

    const writeBoq = (targetPath: string, rows: Array<Array<string | number>>) => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([["Section", "Item Code", "Quantity", "Rate", "Total"], ...rows]),
        "BOQ",
      );
      XLSX.writeFile(wb, targetPath);
    };

    const rowsA = [
      ["Concrete", "001", 10, 100, 1000],
      ["Steel", "001", 20, 100, 2000],
    ];
    const rowsB = [
      ["Steel", "001", 20, 100, 2000],
      ["Concrete", "001", 15, 100, 1500],
    ];
    const rowsDup = [
      ["Concrete", "001", 10, 100, 1000],
      ["Concrete", "001", 12, 100, 1200],
    ];

    writeBoq(fileA, rowsA);
    writeBoq(fileACopy, rowsA);
    writeBoq(fileB, rowsB);
    writeBoq(dupFile, rowsDup);

    // Exit 0 when identical with Arabic filenames + spaces + composite keys
    const resIdentical = spawnSync(
      process.execPath,
      [cliPath, fileA, fileACopy, "--key", "Section", "--key", "Item Code", "--format", "json"],
      { encoding: "utf8" },
    );
    expect(resIdentical.status).toBe(0);
    expect(JSON.parse(resIdentical.stdout).totalDiffs).toBe(0);

    // Exit 1 when different with Arabic filenames + spaces + composite keys
    const outCsvPath = join(workDir, "تقرير الفروق.csv");
    const resDiff = spawnSync(
      process.execPath,
      [cliPath, fileA, fileB, "--key", "Section", "--key", "Item Code", "--format", "csv", "--out", outCsvPath],
      { encoding: "utf8" },
    );
    expect(resDiff.status).toBe(1);
    const outCsv = readFileSync(outCsvPath, "utf8");
    expect(outCsv.startsWith("\uFEFF")).toBe(true);
    expect(outCsv).toContain("Quantity");
    expect(outCsv).toContain("Total");

    // Exit 2 on duplicate composite key
    const resDup = spawnSync(
      process.execPath,
      [cliPath, dupFile, fileB, "--key", "Section", "--key", "Item Code"],
      { encoding: "utf8" },
    );
    expect(resDup.status).toBe(2);
    expect(resDup.stderr).toContain("duplicate key");

    // Exit 2 on invalid args
    const resInvalidFlag = spawnSync(
      process.execPath,
      [cliPath, fileA, fileB, "--unknown-flag"],
      { encoding: "utf8" },
    );
    expect(resInvalidFlag.status).toBe(2);

    const resMissingArg = spawnSync(process.execPath, [cliPath, fileA], { encoding: "utf8" });
    expect(resMissingArg.status).toBe(2);

    // Isolated `git init` repo with `git difftool --no-prompt --tool=taqdiri`
    const repoDir = makeTempDir("taqdiri-stagef-git-");
    const gitTargetName = "مقايسة المشروع الأول.xlsx";
    const gitTargetPath = join(repoDir, gitTargetName);
    const posixCli = cliPath.replace(/\\/g, "/");

    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "stagef@taqdiri.local"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Stage F QA"], { cwd: repoDir });
    execFileSync(
      "git",
      [
        "config",
        "--local",
        "difftool.taqdiri.cmd",
        `node "${posixCli}" "$LOCAL" "$REMOTE" --key Section --key "Item Code"`,
      ],
      { cwd: repoDir },
    );

    writeBoq(gitTargetPath, rowsA);
    execFileSync("git", ["add", gitTargetName], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "commit initial arabic boq"], { cwd: repoDir, stdio: "ignore" });

    writeBoq(gitTargetPath, rowsB);
    const gitDifftoolRes = spawnSync(
      "git",
      ["difftool", "--no-prompt", "--tool=taqdiri", "--", gitTargetName],
      { cwd: repoDir, encoding: "utf8" },
    );
    expect(gitDifftoolRes.status).toBe(0);
    expect(gitDifftoolRes.stdout).toContain("DIFF FOUND (2)");
    expect(gitDifftoolRes.stdout).toContain('key=["concrete","001"]');
    expect(gitDifftoolRes.stdout).toContain('"1000" -> "1500"');

    // Arabic UTF-8 CSV WITHOUT BOM via CLI
    const csvNoBomA = join(workDir, "مقايسة_بدون_بوم_1.csv");
    const csvNoBomB = join(workDir, "مقايسة_بدون_بوم_2.csv");
    writeFileSync(
      csvNoBomA,
      "رقم البند,بيان الأعمال,الوحدة,الكمية,سعر الوحدة\n03.01,خرسانة مسلحة للأساسات,م3,100,350\n",
      "utf8",
    );
    writeFileSync(
      csvNoBomB,
      "رقم البند,بيان الأعمال,الوحدة,الكمية,سعر الوحدة\n03.01,خرسانة مسلحة للأساسات,م3,120,350\n",
      "utf8",
    );
    const resCsvNoBomSame = spawnSync(
      process.execPath,
      [cliPath, csvNoBomA, csvNoBomA, "--key", "رقم البند", "--format", "json"],
      { encoding: "utf8" },
    );
    expect(resCsvNoBomSame.status).toBe(0);

    const resCsvNoBomDiff = spawnSync(
      process.execPath,
      [cliPath, csvNoBomA, csvNoBomB, "--key", "رقم البند", "--format", "json"],
      { encoding: "utf8" },
    );
    expect(resCsvNoBomDiff.status).toBe(1);
    const csvNoBomPayload = JSON.parse(resCsvNoBomDiff.stdout);
    expect(csvNoBomPayload.totalDiffs).toBe(1);
    expect(csvNoBomPayload.diffs[0]).toEqual({
      key: "03.01",
      status: "modified",
      column: "الكمية",
      left: "100",
      right: "120",
    });

    // Verify main repo .git/config remained untouched
    if (mainGitConfigBefore !== null) {
      expect(readFileSync(mainGitConfigPath, "utf8")).toBe(mainGitConfigBefore);
    }
  });
});
