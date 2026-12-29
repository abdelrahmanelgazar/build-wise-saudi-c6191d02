import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  extractWorkbookMetadataFromBuffer,
  extractWorkbookMetadataFromBufferAsync,
  parseWorkbookArrayBufferAsync,
} from "../modules/boq-compare/adapters/excelAdapter";
import { revisionToCanonicalWorkbook } from "../modules/boq-compare/adapters/dbRevisionAdapter";
import {
  decompressOvbaRle,
  extractVbaModulesFromXlsmBuffer,
} from "../modules/boq-compare/adapters/vbaProjectParser";
import { runCompareEngine } from "../modules/boq-compare/engine/diffEngine";
import { autoMapColumns } from "../modules/boq-compare/engine/columnAligner";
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
import {
  buildDiffCsv,
  buildStyledExcelReportBuffer,
  exportStyledHtmlReport,
} from "../modules/boq-compare/export/reportExport";
import { DEFAULT_COMPARE_CONFIG } from "../modules/boq-compare/types/config";
import type { CanonicalSheet, CanonicalWorkbook } from "../modules/boq-compare/types/canonical";
import type { CompareResult } from "../modules/boq-compare/types/diff";
import {
  MAX_EMAIL_ATTACHMENT_BYTES,
  MAX_IDEMPOTENCY_RECEIPTS,
  MAX_MOCK_OUTBOX_ENTRIES,
  MockEmailProvider,
  defaultMockEmailProvider,
  executeSendComparisonEmail,
  resetCompareEmailTestState,
} from "../lib/compare-email-fn";

// ── Helpers to build genuine binary OLE2 CFB + MS-OVBA RLE .xlsm fixtures ──

function encodeOvbaLiteralCompressed(raw: Uint8Array): Uint8Array {
  const out: number[] = [0x01];
  let offset = 0;
  while (offset < raw.length) {
    const slice = raw.subarray(offset, Math.min(raw.length, offset + 2048));
    offset += slice.length;
    const chunkBody: number[] = [];
    for (let i = 0; i < slice.length; i += 8) {
      chunkBody.push(0x00); // 8 literal tokens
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

  // PROJECTVERSION (0x0009): fixed size=4, followed by 4+2=6 bytes
  pushU16(0x0009);
  pushU32(4);
  pushU32(1);
  pushU16(0);

  // PROJECTMODULES (0x000F)
  pushU16(0x000f);
  pushU32(2);
  pushU16(modules.length);

  for (const mod of modules) {
    // MODULENAME (0x0019)
    pushU16(0x0019);
    pushU32(mod.name.length);
    pushAscii(mod.name);
    // MODULESTREAMNAME (0x001A)
    pushU16(0x001a);
    pushU32(mod.name.length);
    pushAscii(mod.name);
    // MODULEOFFSET (0x0031)
    pushU16(0x0031);
    pushU32(4);
    pushU32(mod.textOffset);
    // MODULETERMINATOR (0x002B)
    pushU16(0x002b);
    pushU32(0);
  }

  return encodeOvbaLiteralCompressed(new Uint8Array(bytes));
}

function buildMinimalVbaProjectBin(modules: Record<string, string>, projectText = 'Name="VBAProject"\r\n'): Uint8Array {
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

  const smallStreams: Array<{ name: string; data: Uint8Array; inVba: boolean }> = [
    { name: "PROJECT", data: projectBytes, inVba: false },
    { name: "dir", data: dirCompressed, inVba: true },
    ...moduleEntries.map((m) => ({ name: m.name, data: m.compressed, inVba: true })),
  ];

  // Pack all streams (< 4096 bytes) into 64-byte MiniStream sectors to exercise MiniFAT too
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

  // Build Directory entries (Root=0, PROJECT=1, VBA=2, dir=3, modules=4..)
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
    dv.setUint8(0x43, 1); // black node
    dv.setUint32(0x44, left, true);
    dv.setUint32(0x48, right, true);
    dv.setUint32(0x4c, child, true);
    dv.setUint32(0x74, startSec, true);
    dv.setUint32(0x78, size, true);
  };

  // Allocate regular 512B sectors:
  // Sector 0: FAT
  // Sector 1..dirSectorCount: Directory
  // Next: MiniFAT (1 sector)
  // Next: MiniStream sectors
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

  // Root entry points to MiniStream
  writeDirEntry(0, "Root Entry", 5, NO_STREAM, NO_STREAM, 1, firstMiniStreamSec, miniStreamBytes.length);
  // PROJECT (1) -> rightSibling = VBA (2)
  writeDirEntry(1, "PROJECT", 2, NO_STREAM, 2, NO_STREAM, streamMiniStart[0]!, smallStreams[0]!.data.length);
  // VBA storage (2) -> child = dir (3)
  writeDirEntry(2, "VBA", 1, NO_STREAM, NO_STREAM, 3, 0, 0);
  // dir + modules (3..N) linked via rightSibling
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
  // Signature D0 CF 11 E0 A1 B1 1A E1
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) => hdr.setUint8(i, b));
  hdr.setUint16(0x18, 0x003e, true);
  hdr.setUint16(0x1a, 0x0003, true);
  hdr.setUint16(0x1c, 0xfffe, true);
  hdr.setUint16(0x1e, 9, true); // 512-byte sectors
  hdr.setUint16(0x20, 6, true); // 64-byte mini sectors
  hdr.setUint32(0x2c, 1, true); // numFatSectors
  hdr.setUint32(0x30, firstDirSec, true);
  hdr.setUint32(0x38, 4096, true); // miniStreamCutoff
  hdr.setUint32(0x3c, firstMiniFatSec, true);
  hdr.setUint32(0x40, miniFatSecCount, true);
  hdr.setUint32(0x44, ENDOFCHAIN, true); // firstDifatSector
  hdr.setUint32(0x48, 0, true);
  for (let i = 0; i < 109; i += 1) {
    hdr.setUint32(0x4c + i * 4, i === 0 ? fatSecId : FREESECT, true);
  }

  // Write FAT sector
  const fatView = new DataView(out.buffer, (1 + fatSecId) * 512, 512);
  for (let i = 0; i < 128; i += 1) fatView.setUint32(i * 4, fat[i]!, true);

  // Write Directory sectors
  out.set(dirBytes, (1 + firstDirSec) * 512);

  // Write MiniFAT sectors
  const miniFatBuf = new Uint8Array(miniFatSecCount * 512).fill(0xff);
  const mfView = new DataView(miniFatBuf.buffer);
  miniFat.forEach((v, idx) => mfView.setUint32(idx * 4, v, true));
  out.set(miniFatBuf, (1 + firstMiniFatSec) * 512);

  // Write MiniStream sectors
  out.set(miniStreamBytes, (1 + firstMiniStreamSec) * 512);

  return out;
}

async function buildXlsmWithVba(params: {
  vbaProjectBin?: Uint8Array;
  signed?: boolean;
  amountFmt?: string;
  commentText?: string;
  definedNameRef?: string;
}): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("BOQ");
  ws.addRow(["Code", "Desc", "Price"]);
  ws.addRow(["001", "Concrete", 250]);
  const priceCell = ws.getCell("C2");
  priceCell.numFmt = params.amountFmt ?? "#,##0.00";
  priceCell.font = { bold: true, color: { argb: "FF1D4ED8" } };
  priceCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
  priceCell.border = { bottom: { style: "thin" } };
  priceCell.alignment = { horizontal: "right", wrapText: true };
  if (params.commentText) {
    priceCell.note = params.commentText;
  }
  if (params.definedNameRef) {
    wb.definedNames.add(params.definedNameRef, "TAX_RATE");
  }
  const xlsxBuf = await wb.xlsx.writeBuffer();
  const zip = await JSZip.loadAsync(xlsxBuf);
  if (params.vbaProjectBin) {
    zip.file("xl/vbaProject.bin", params.vbaProjectBin);
  }
  if (params.signed) {
    zip.file("xl/vbaProjectSignature.bin", new Uint8Array([1, 2, 3, 4]));
  }
  const ab = await zip.generateAsync({ type: "arraybuffer" });
  return ab;
}

function makeSimpleWorkbook(
  fileName: string,
  headers: string[],
  rows: Array<Array<string | number>>,
  options?: { isHidden?: boolean },
): CanonicalWorkbook {
  const sheet: CanonicalSheet = {
    name: "BOQ",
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

describe("V3.2.3 R5 — Metadata, Pure-TS VBA, Safe Reports, Mock Email, REV SQL, CLI/VCS & Recalc Gate", () => {
  it("1. Pure-TS MS-OVBA RLE decompresses back-reference CopyTokens & extracts real VBA modules from unencrypted .xlsm", async () => {
    // Verify MS-OVBA §2.4.1 CopyToken decompression on "Sub A()\nSub A()\n"
    const copyPayload = new Uint8Array([
      0x01,
      0x0e, 0xb0, // compressed chunk, size = (0x00e + 3) = 17 bytes
      0x00, // 8 literals: "Sub A()\n"
      0x53, 0x75, 0x62, 0x20, 0x41, 0x28, 0x29, 0x0a,
      0x01, // bit 0 = copy token (offset=8, len=8)
      0x75, 0x00, // bitCount=4 => offset=(7+1)=8, len=(5+3)=8 -> 0x7005 -> wait: (7<<12)|5 = 0x7005!
    ]);
    // Write 0x7005 LE: 0x05, 0x70
    copyPayload[copyPayload.length - 2] = 0x05;
    copyPayload[copyPayload.length - 1] = 0x70;
    const decompressed = new TextDecoder().decode(decompressOvbaRle(copyPayload));
    expect(decompressed).toBe("Sub A()\nSub A()\n");

    const vbaOld = buildMinimalVbaProjectBin({
      Module1: 'Attribute VB_Name = "Module1"\r\nSub Calc()\r\n  Range("C2").Value = 100\r\nEnd Sub\r\n',
    });
    const vbaNew = buildMinimalVbaProjectBin({
      Module1: 'Attribute VB_Name = "Module1"\r\nSub Calc()\r\n  Range("C2").Value = 250\r\nEnd Sub\r\n',
      Module2: 'Attribute VB_Name = "Module2"\r\nFunction Vat(x)\r\n  Vat = x * 0.15\r\nEnd Function\r\n',
    });

    const bufOld = await buildXlsmWithVba({
      vbaProjectBin: vbaOld,
      amountFmt: "#,##0.00",
      commentText: "سعر أولي",
      definedNameRef: "BOQ!$C$2",
    });
    const bufNew = await buildXlsmWithVba({
      vbaProjectBin: vbaNew,
      signed: true,
      amountFmt: "0.00%",
      commentText: "سعر معتمد",
      definedNameRef: "BOQ!$D$2",
    });

    const vbaRes = await extractVbaModulesFromXlsmBuffer(bufOld);
    expect(vbaRes.status).toBe("extracted");
    expect(vbaRes.hasVbaProject).toBe(true);
    expect(vbaRes.hasDigitalSignature).toBe(false);
    expect(vbaRes.modules["Module1"]).toContain('Range("C2").Value = 100');

    const metaOld = await extractWorkbookMetadataFromBufferAsync({ buffer: bufOld, fileName: "old.xlsm" });
    const metaNew = await extractWorkbookMetadataFromBufferAsync({ buffer: bufNew, fileName: "new.xlsm" });

    expect(metaNew.hasDigitalSignature).toBe(true);
    expect(metaOld.formats?.["BOQ!C2"]?.numFmt).toBe("#,##0.00");
    expect(metaOld.formats?.["BOQ!C2"]?.bold).toBe(true);
    expect(metaOld.formats?.["BOQ!C2"]?.fillHex).toBe("#FEF3C7");
    expect(metaOld.formats?.["BOQ!C2"]?.fontHex).toBe("#1D4ED8");
    expect(metaOld.comments?.["BOQ!C2"]).toBe("سعر أولي");
    expect(metaOld.definedNames?.["TAX_RATE"]).toContain("$C$2");

    const diffs = compareWorkbookMetadata(metaOld, metaNew);
    expect(diffs.some((d) => d.kind === "format" && d.key === "BOQ!C2")).toBe(true);
    expect(diffs.some((d) => d.kind === "comment" && d.key === "BOQ!C2")).toBe(true);
    expect(diffs.some((d) => d.kind === "defined_name" && d.key === "TAX_RATE")).toBe(true);
    expect(diffs.some((d) => d.kind === "vba_module" && d.key === "Module1" && d.status === "modified")).toBe(true);
    expect(diffs.some((d) => d.kind === "vba_module" && d.key === "Module2" && d.status === "added")).toBe(true);
    expect(diffs.some((d) => d.kind === "digital_signature")).toBe(true);

    // Also verify sync extractor puts numFmt in numFmt (not borderStyle) and async parser populates CanonicalCell.style + comment
    const syncMeta = extractWorkbookMetadataFromBuffer({ buffer: bufOld, fileName: "old.xlsm" });
    expect(syncMeta.formats?.["BOQ!C2"]?.numFmt).toBe("#,##0.00");
    expect(syncMeta.formats?.["BOQ!C2"]?.borderStyle).toBeUndefined();

    const parsedAsync = await parseWorkbookArrayBufferAsync({ buffer: bufOld, fileName: "old.xlsm" });
    const c2 = parsedAsync.sheets[0]!.rows[0]!.cells[2]!;
    expect(c2.comment).toBe("سعر أولي");
    expect(c2.style?.bold).toBe(true);
    expect(c2.style?.fillHex).toBe("#FEF3C7");
    expect(c2.style?.numFmt).toBe("#,##0.00");
  });

  it("2. Locked or corrupted .xlsm returns status='locked_or_unreadable' and surfaces metadata warning", async () => {
    const corruptXlsm = await buildXlsmWithVba({
      vbaProjectBin: new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0x01, 0x02, 0x03]),
    });
    const resCorrupt = await extractVbaModulesFromXlsmBuffer(corruptXlsm);
    expect(resCorrupt.status).toBe("locked_or_unreadable");
    expect(resCorrupt.hasVbaProject).toBe(true);
    expect(resCorrupt.modules).toEqual({});

    const lockedBin = buildMinimalVbaProjectBin(
      { Module1: "Sub Secret()\r\nEnd Sub\r\n" },
      'Name="VBAProject"\r\nProtectionState=Locked\r\n',
    );
    const lockedXlsm = await buildXlsmWithVba({ vbaProjectBin: lockedBin });
    const resLocked = await extractVbaModulesFromXlsmBuffer(lockedXlsm);
    expect(resLocked.status).toBe("locked_or_unreadable");

    const plainXlsx = await buildXlsmWithVba({});
    const resPlain = await extractVbaModulesFromXlsmBuffer(plainXlsx);
    expect(resPlain.status).toBe("none");
    expect(resPlain.hasVbaProject).toBe(false);

    const metaLocked = await extractWorkbookMetadataFromBufferAsync({
      buffer: lockedXlsm,
      fileName: "locked.xlsm",
    });
    const metaPlain = await extractWorkbookMetadataFromBufferAsync({
      buffer: plainXlsx,
      fileName: "plain.xlsx",
    });
    const diffs = compareWorkbookMetadata(metaPlain, metaLocked);
    expect(diffs.some((d) => d.kind === "vba_status" && d.status === "warning")).toBe(true);
  });

  it("3. Safe Reports neutralize formula injection (=,+,-,@,\\t,\\r), escape HTML XSS, and support 5,000-diff all/filtered/selected XLSX round-trip", async () => {
    // A. Two-file reportExport.ts safety
    const maliciousResult: CompareResult = {
      jobId: "job-sec",
      leftFileName: '<img src=x onerror="alert(1)">left.xlsx',
      rightFileName: "right.xlsx",
      leftSheetName: "BOQ<script>",
      rightSheetName: "BOQ",
      elapsedMs: 5,
      counters: {
        totalGroups: 2,
        unchangedRows: 0,
        addedRows: 0,
        deletedRows: 0,
        modifiedRows: 2,
        formulaChangedRows: 0,
        movedRows: 0,
        ambiguousRows: 0,
        conflictRows: 0,
        changedCells: 2,
        baseTotal: 100,
        newTotal: 200,
        quantityImpact: 0,
        priceImpact: 100,
        additionImpact: 0,
        deletionImpact: 0,
        scopeChangeImpact: 0,
        netVariance: 100,
        variancePct: 100,
        reconciled: true,
      },
      groups: [
        {
          id: "g1",
          status: "modified",
          tags: ["=CMD('calc')", "<script>xss()</script>"],
          matchBasis: "exact_key",
          confidence: 1,
          leftRow: null,
          rightRow: null,
          keyValue: '=CMD("evil")',
          moved: false,
          cellDiffs: [],
          specDiffs: [],
          rateTransferAllowed: true,
          quantityImpact: -10,
          priceImpact: 100,
          additionImpact: 0,
          deletionImpact: 0,
          scopeChangeImpact: 0,
          netDelta: 100,
        },
        {
          id: "g2",
          status: "added",
          tags: ["\t=1+1", "+SUM(A1:A2)", "@HYPERLINK()"],
          matchBasis: "exact_key",
          confidence: 1,
          leftRow: null,
          rightRow: null,
          keyValue: "\r=2+2",
          moved: false,
          cellDiffs: [],
          specDiffs: [],
          rateTransferAllowed: true,
          quantityImpact: 0,
          priceImpact: 0,
          additionImpact: 50,
          deletionImpact: 0,
          scopeChangeImpact: 0,
          netDelta: 50,
        },
      ],
      warnings: [],
    };

    const html2 = exportStyledHtmlReport(maliciousResult);
    expect(html2).not.toContain("<script>");
    expect(html2).not.toContain('<img src=x onerror="alert(1)">');
    expect(html2).toContain("&lt;script&gt;");

    const csv2 = buildDiffCsv(maliciousResult);
    expect(csv2.startsWith("\uFEFF")).toBe(true);
    expect(csv2).toContain("'=CMD(\"\"evil\"\")");
    expect(csv2).toContain("'\r=2+2");

    const xlsx2Buf = await buildStyledExcelReportBuffer(maliciousResult);
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(xlsx2Buf);
    const ws2 = wb2.getWorksheet("Differences")!;
    expect(ws2.getCell("B2").value).toBe("'=CMD(\"evil\")");
    // XML 1.0 normalizes raw CR (\r) inside text nodes to LF (\n) on XLSX reload, still safely quoted with leading '
    expect(String(ws2.getCell("B3").value).startsWith("'")).toBe(true);
    expect(String(ws2.getCell("B3").value)).toContain("=2+2");

    // B. Multi-workbook 5,000-diff export round-trip with hidden pane + all/filtered/selected scopes
    const rowsA = Array.from({ length: 5000 }, (_, i) => [
      `K-${i}`,
      i === 0 ? "=CMD('calc')" : i === 1 ? "+1+1" : i === 2 ? "-1+1" : i === 3 ? "@SUM(1,1)" : i === 4 ? "\t=9" : "\r=8",
      100 + i,
    ]);
    const rowsB = Array.from({ length: 5000 }, (_, i) => [
      `K-${i}`,
      i === 0 ? "<script>alert(1)</script>" : "Updated",
      200 + i,
    ]);
    const wbA = makeSimpleWorkbook("Ref.xlsx", ["Code", "Desc", "Rate"], rowsA);
    const wbB = makeSimpleWorkbook("OfferB.xlsx", ["Code", "Desc", "Rate"], rowsB, { isHidden: true });
    const panes: MultiWorkbookPaneConfig[] = [
      { id: "p0", workbook: wbA, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
      { id: "p1", workbook: wbB, sheetName: "BOQ", keyCols: [0], valueCol: 2 },
    ];
    const alignment = buildMultiWorkbookAlignment(panes, 0);
    expect(alignment.diffItems.length).toBeGreaterThanOrEqual(5000);

    // Scope: all (5,000+ items)
    const allXlsxBuf = await buildMultiDiffXlsxBuffer(panes, alignment, {
      scope: "all",
      referencePaneIdx: 0,
    });
    const reopenedAll = new ExcelJS.Workbook();
    await reopenedAll.xlsx.load(allXlsxBuf);
    expect(reopenedAll.getWorksheet("Differences")!.rowCount).toBe(alignment.diffItems.length + 1);
    const diffSheetAll = reopenedAll.getWorksheet("Differences")!;
    expect(String(diffSheetAll.getCell("G2").value)).toBe("'=CMD('calc')");
    // Verify color-coded fill on modified row
    expect((diffSheetAll.getRow(2).getCell(1).fill as { fgColor?: { argb?: string } })?.fgColor?.argb).toBe("FFFEF3C7");
    const summaryText = reopenedAll.getWorksheet("Summary")!.getSheetValues().flat().join(" ");
    expect(summaryText).toContain("Ref.xlsx");
    expect(summaryText).toContain("hidden=true");

    // Scope: filtered (200 items)
    const filtered = alignment.diffItems.slice(0, 200);
    const filteredBuf = await buildMultiDiffXlsxBuffer(panes, alignment, {
      scope: "filtered",
      filteredItems: filtered,
      referencePaneIdx: 0,
    });
    const reopenedFiltered = new ExcelJS.Workbook();
    await reopenedFiltered.xlsx.load(filteredBuf);
    expect(reopenedFiltered.getWorksheet("Differences")!.rowCount).toBe(201);

    // Scope: selected (3 items)
    const selectedIds = new Set([
      alignment.diffItems[0]!.id,
      alignment.diffItems[2]!.id,
      alignment.diffItems[4]!.id,
    ]);
    const selectedBuf = await buildMultiDiffXlsxBuffer(panes, alignment, {
      scope: "selected",
      selectedIds,
      referencePaneIdx: 0,
    });
    const reopenedSelected = new ExcelJS.Workbook();
    await reopenedSelected.xlsx.load(selectedBuf);
    expect(reopenedSelected.getWorksheet("Differences")!.rowCount).toBe(4);

    const multiCsv = buildMultiDiffCsv(panes, alignment, { scope: "selected", selectedIds });
    expect(multiCsv.startsWith("\uFEFF")).toBe(true);
    expect(multiCsv).toContain("'=CMD('calc')");
    expect(multiCsv).toContain("[مخفي]");

    const multiHtml = buildMultiDiffHtml(panes, alignment, { scope: "selected", selectedIds });
    expect(multiHtml).not.toContain("<script>");
    expect(multiHtml).toContain("&lt;script&gt;");
    expect(multiHtml).toContain("ورقة مخفية");

    const multiJson = JSON.parse(
      buildMultiDiffJson(panes, alignment, { scope: "selected", selectedIds, referencePaneIdx: 0 }),
    );
    expect(multiJson.scope).toBe("selected");
    expect(multiJson.diffCount).toBe(3);
    expect(multiJson.hiddenPaneCount).toBe(1);
  });

  it("4. Mock Server Email validates payload, 10MB cap, idempotency, failure+retry, and disabled live mode", async () => {
    const sampleBase64 = Buffer.from("hello report").toString("base64");

    // Disabled when no live provider is configured
    const disabledRes = await executeSendComparisonEmail(
      {
        recipient: "est@company.sa",
        subject: "BOQ Report",
        bodySummary: "Summary",
        attachmentName: "report.xlsx",
        attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        attachmentBase64: sampleBase64,
        operationId: "op-disabled",
        providerMode: "configured",
      },
      { liveConfigured: false },
    );
    expect(disabledRes.ok).toBe(false);
    expect(disabledRes.status).toBe("disabled");

    // Validation failures
    const badEmail = await executeSendComparisonEmail({
      recipient: "invalid-email",
      subject: "Test",
      bodySummary: "Summary",
      attachmentName: "report.csv",
      attachmentMimeType: "text/csv",
      attachmentBase64: sampleBase64,
      operationId: "op-bad-email",
      providerMode: "mock",
    });
    expect(badEmail.ok).toBe(false);
    expect(badEmail.status).toBe("failed");

    const oversizedBase64 = Buffer.alloc(MAX_EMAIL_ATTACHMENT_BYTES + 64, 65).toString("base64");
    const tooLarge = await executeSendComparisonEmail({
      recipient: "est@company.sa",
      subject: "Too Large",
      bodySummary: "Summary",
      attachmentName: "huge.xlsx",
      attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      attachmentBase64: oversizedBase64,
      operationId: "op-too-large",
      providerMode: "mock",
    });
    expect(tooLarge.ok).toBe(false);
    expect(tooLarge.error).toContain("10 MB");

    // Simulated failure -> retry with same operationId -> idempotent deduplication
    const provider = new MockEmailProvider();
    provider.setSimulatedFailure(1, "SMTP timeout");

    const firstAttempt = await executeSendComparisonEmail(
      {
        recipient: "est@company.sa",
        subject: "تقرير المقارنة",
        bodySummary: "Net delta: +500 SAR",
        attachmentName: "compare.xlsx",
        attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        attachmentBase64: sampleBase64,
        operationId: "op-retry-1",
        providerMode: "mock",
      },
      { provider },
    );
    expect(firstAttempt.ok).toBe(false);
    expect(firstAttempt.status).toBe("failed");
    expect(provider.getOutbox()).toHaveLength(0);

    const retryAttempt = await executeSendComparisonEmail(
      {
        recipient: "est@company.sa",
        subject: "تقرير المقارنة",
        bodySummary: "Net delta: +500 SAR",
        attachmentName: "compare.xlsx",
        attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        attachmentBase64: sampleBase64,
        operationId: "op-retry-1",
        providerMode: "mock",
      },
      { provider },
    );
    expect(retryAttempt.ok).toBe(true);
    expect(retryAttempt.status).toBe("sent_mock");
    expect(retryAttempt.deduplicated).toBe(false);
    expect(provider.getOutbox()).toHaveLength(1);

    const duplicateCall = await executeSendComparisonEmail(
      {
        recipient: "est@company.sa",
        subject: "تقرير المقارنة",
        bodySummary: "Net delta: +500 SAR",
        attachmentName: "compare.xlsx",
        attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        attachmentBase64: sampleBase64,
        operationId: "op-retry-1",
        providerMode: "mock",
      },
      { provider },
    );
    expect(duplicateCall.ok).toBe(true);
    expect(duplicateCall.deduplicated).toBe(true);
    expect(provider.getOutbox()).toHaveLength(1);
    expect(defaultMockEmailProvider.getOutbox()).toHaveLength(0);

    // User-scoped idempotency: same operationId for different users must NOT collide
    const userARes = await executeSendComparisonEmail(
      {
        recipient: "a@company.sa",
        subject: "Report A",
        bodySummary: "Delta A",
        attachmentName: "a.xlsx",
        attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        attachmentBase64: sampleBase64,
        operationId: "shared-op-id",
        providerMode: "mock",
      },
      { provider, userId: "user-a" },
    );
    const userBRes = await executeSendComparisonEmail(
      {
        recipient: "b@company.sa",
        subject: "Report B",
        bodySummary: "Delta B",
        attachmentName: "b.xlsx",
        attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        attachmentBase64: sampleBase64,
        operationId: "shared-op-id",
        providerMode: "mock",
      },
      { provider, userId: "user-b" },
    );
    expect(userARes.ok).toBe(true);
    expect(userARes.deduplicated).toBe(false);
    expect(userBRes.ok).toBe(true);
    expect(userBRes.deduplicated).toBe(false);
    expect(userBRes.messageId).not.toBe(userARes.messageId);

    const userADup = await executeSendComparisonEmail(
      {
        recipient: "a@company.sa",
        subject: "Report A",
        bodySummary: "Delta A",
        attachmentName: "a.xlsx",
        attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        attachmentBase64: sampleBase64,
        operationId: "shared-op-id",
        providerMode: "mock",
      },
      { provider, userId: "user-a" },
    );
    expect(userADup.ok).toBe(true);
    expect(userADup.deduplicated).toBe(true);
    expect(userADup.messageId).toBe(userARes.messageId);

    // Bounded outbox & bounded idempotencyReceipts (LRU eviction after MAX_IDEMPOTENCY_RECEIPTS)
    for (let i = 0; i < MAX_IDEMPOTENCY_RECEIPTS + 5; i += 1) {
      const r = await executeSendComparisonEmail(
        {
          recipient: "bound@company.sa",
          subject: `Bound ${i}`,
          bodySummary: "Summary",
          attachmentName: "bound.xlsx",
          attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          attachmentBase64: sampleBase64,
          operationId: `op-bound-${i}`,
          providerMode: "mock",
        },
        { provider, userId: "user-bound" },
      );
      expect(r.ok).toBe(true);
    }
    expect(provider.getOutbox().length).toBeLessThanOrEqual(MAX_MOCK_OUTBOX_ENTRIES);
    expect(provider.getOutbox()).toHaveLength(MAX_MOCK_OUTBOX_ENTRIES);
    // Oldest operationId ("op-bound-0") was evicted once > MAX_IDEMPOTENCY_RECEIPTS entries were recorded
    const evictedRetry = await executeSendComparisonEmail(
      {
        recipient: "bound@company.sa",
        subject: "Bound 0",
        bodySummary: "Summary",
        attachmentName: "bound.xlsx",
        attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        attachmentBase64: sampleBase64,
        operationId: "op-bound-0",
        providerMode: "mock",
      },
      { provider, userId: "user-bound" },
    );
    expect(evictedRetry.ok).toBe(true);
    expect(evictedRetry.deduplicated).toBe(false);

    // Production mock guard: mock mode rejected when NODE_ENV=production outside Vitest/Playwright
    const prevNodeEnv = process.env["NODE_ENV"];
    const prevVitest = process.env["VITEST"];
    const prevPlaywright = process.env["PLAYWRIGHT_TEST"];
    try {
      process.env["NODE_ENV"] = "production";
      delete process.env["VITEST"];
      delete process.env["PLAYWRIGHT_TEST"];
      const prodBlocked = await executeSendComparisonEmail(
        {
          recipient: "est@company.sa",
          subject: "Prod Mock Guard",
          bodySummary: "Summary",
          attachmentName: "compare.xlsx",
          attachmentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          attachmentBase64: sampleBase64,
          operationId: "op-prod-guard",
          providerMode: "mock",
        },
        { provider, userId: "user-prod" },
      );
      expect(prodBlocked.ok).toBe(false);
      expect(prodBlocked.status).toBe("disabled");
      expect(prodBlocked.provider).toBe("mock-blocked");
    } finally {
      if (prevNodeEnv === undefined) delete process.env["NODE_ENV"];
      else process.env["NODE_ENV"] = prevNodeEnv;
      if (prevVitest === undefined) delete process.env["VITEST"];
      else process.env["VITEST"] = prevVitest;
      if (prevPlaywright === undefined) delete process.env["PLAYWRIGHT_TEST"];
      else process.env["PLAYWRIGHT_TEST"] = prevPlaywright;
    }
  });

  it("5. REV SQL migration contract & halala-exact revisionToCanonicalWorkbook parity", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/20261228000035_approve_boq_addendum_integrity.sql"),
      "utf8",
    );
    expect(sql).toContain("DROP FUNCTION IF EXISTS public.approve_boq_addendum(uuid, text, text, jsonb, text);");
    expect(sql).toContain("p_expected_source_hash text DEFAULT NULL");
    expect(sql).not.toContain("has_active_workspace_access");
    expect(sql).toContain("public.can_access_project(v_uid, project_id, true)");
    expect(sql).toContain("public.is_active_approved_user(v_uid)");
    expect(sql).toContain("SOURCE_HASH_MISMATCH");
    expect(sql).toContain("v_action = 'add'");
    expect(sql).toContain("boq_revision_receipts");

    // Halala-exact parity between DB revision adapter and file-vs-file comparison
    const revWb = revisionToCanonicalWorkbook({
      id: "rev-1",
      scopeId: "scope-1",
      workspaceId: "ws-1",
      projectId: "proj-1",
      tenderId: null,
      revNo: 1,
      revLabel: "REV.01",
      parentRevisionId: null,
      creationMode: "baseline",
      reason: "Baseline",
      ownerRef: null,
      state: "approved",
      rowVersion: 1,
      contentHash: "hash-1",
      calcEngineVersion: "v1",
      currency: "SAR",
      vatRate: 15,
      roundingPolicy: "round_2",
      totalDirectCost: 1219.19,
      totalSellingPrice: 1219.19,
      totalVat: 182.88,
      totalGrossPrice: 1402.07,
      createdBy: "user-1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: [
        {
          id: "i1",
          boqRevisionId: "rev-1",
          lineageId: "lin-1",
          itemCode: "001",
          descriptionAr: "Concrete",
          unit: "m3",
          quantity: 12.345,
          unitPrice: 98.76,
          directUnitCost: 98.76,
          section: "03",
        },
      ],
    });
    const fileWb = makeSimpleWorkbook(
      "file.xlsx",
      ["رقم البند", "بيان الأعمال", "الوحدة", "الكمية", "سعر الوحدة", "الإجمالي", "القسم"],
      [["001", "Concrete", "m3", 12.345, 98.76, 1219.19, "03"]],
    );
    const cmp = runCompareEngine({
      leftWorkbook: revWb,
      rightWorkbook: fileWb,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: revWb.sheets[0]!.name,
        rightSheetName: fileWb.sheets[0]!.name,
        columnMappings: autoMapColumns(revWb.sheets[0]!, fileWb.sheets[0]!),
      },
    });
    expect(cmp.counters.netVariance).toBe(0);
    expect(cmp.counters.unchangedRows).toBe(1);
  });

  it("6. CLI & VCS: clean docs, real git difftool with Arabic path + spaces (exit 0/1/2), and SVN/Perforce contracts", () => {
    const cliDoc = readFileSync(join(process.cwd(), "docs/TAQDIRI_COMPARE_CLI_AR.md"), "utf8");
    expect(cliDoc).not.toMatch(/<<<<<<<|=======|>>>>>>>/);

    const repoDir = makeTempDir("taqdiri-git-diff-");
    const arabicFile = "مقايسة المشروع الأولى.xlsx";
    const fullPath = join(repoDir, arabicFile);
    const cliScript = join(process.cwd(), "scripts/taqdiri-compare-cli.mjs").replace(/\\/g, "/");

    const writeBoq = (qty: number) => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([
          ["Item Code", "Quantity", "Rate"],
          ["001", qty, 100],
        ]),
        "BOQ",
      );
      XLSX.writeFile(wb, fullPath);
    };

    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "ci@taqdiri.local"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Taqdiri CI"], { cwd: repoDir });
    execFileSync(
      "git",
      ["config", "--local", "difftool.taqdiri.cmd", `node "${cliScript}" "$LOCAL" "$REMOTE" --key "Item Code"`],
      { cwd: repoDir },
    );

    writeBoq(10);
    execFileSync("git", ["add", arabicFile], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "initial arabic boq"], { cwd: repoDir, stdio: "ignore" });

    // Exit 0 when identical via direct CLI invocation
    const resIdentical = spawnSync(
      process.execPath,
      ["scripts/taqdiri-compare-cli.mjs", fullPath, fullPath, "--key", "Item Code"],
      { encoding: "utf8" },
    );
    expect(resIdentical.status).toBe(0);

    // Modify working tree and run REAL `git difftool --tool=taqdiri --no-prompt`
    writeBoq(25);
    const gitDiff = spawnSync(
      "git",
      ["difftool", "--tool=taqdiri", "--no-prompt", "--", arabicFile],
      { cwd: repoDir, encoding: "utf8" },
    );
    expect(gitDiff.status).toBe(0); // git difftool returns 0 while running tool; stdout carries tool diff!
    expect(gitDiff.stdout).toContain("DIFF FOUND");
    expect(gitDiff.stdout).toContain('"10" -> "25"');

    // SVN wrapper contract (`-u -L labelA -L labelB fileA fileB`) and Perforce (`-du fileA fileB`)
    const secondFile = join(repoDir, "نسخة معدلة.xlsx");
    writeFileSync(secondFile, readFileSync(fullPath));
    const svnWrap = spawnSync(
      process.execPath,
      [
        "scripts/taqdiri-compare-cli.mjs",
        "-u",
        "-L",
        "old (rev 1)",
        "-L",
        "new (working)",
        fullPath,
        secondFile,
      ],
      { encoding: "utf8" },
    );
    expect(svnWrap.status).toBe(0);

    // Modify secondFile back to 10 and test Perforce `-du` exit 1
    const wbOld = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wbOld,
      XLSX.utils.aoa_to_sheet([
        ["Item Code", "Quantity", "Rate"],
        ["001", 10, 100],
      ]),
      "BOQ",
    );
    XLSX.writeFile(wbOld, secondFile);

    const p4Wrap = spawnSync(
      process.execPath,
      ["scripts/taqdiri-compare-cli.mjs", "-du", fullPath, secondFile, "--key", "Item Code"],
      { encoding: "utf8" },
    );
    expect(p4Wrap.status).toBe(1);

    // Missing file -> exit 2
    const missingExit = spawnSync(
      process.execPath,
      ["scripts/taqdiri-compare-cli.mjs", fullPath, join(repoDir, "missing.xlsx")],
      { encoding: "utf8" },
    );
    expect(missingExit.status).toBe(2);
  });

  it(
    "7. verify-libreoffice-recalc.mjs fails non-zero when soffice is missing and passes only with --allow-missing-local",
    () => {
      const emptyPathDir = makeTempDir("no-soffice-path-");
      const envWithoutSoffice = { ...process.env, PATH: emptyPathDir };

      const strictRun = spawnSync(process.execPath, ["scripts/verify-libreoffice-recalc.mjs"], {
        env: envWithoutSoffice,
        encoding: "utf8",
      });
      expect(strictRun.status).toBe(1);
      expect(strictRun.stderr).toContain("LibreOffice (soffice) is not installed");

      const calOnlyRun = spawnSync(
        process.execPath,
        ["scripts/verify-libreoffice-recalc.mjs", "--allow-missing-local"],
        { env: envWithoutSoffice, encoding: "utf8" },
      );
      expect(calOnlyRun.status).toBe(0);
      expect(calOnlyRun.stdout).toContain("1500/4000/2500");
    },
    20_000,
  );
});
