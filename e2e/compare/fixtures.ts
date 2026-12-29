import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";

export function createTempFixturesDir(prefix = "taqdiri-e2e-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cleanupTempFixturesDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures on Windows file handles
  }
}

async function writeWorkbook(wb: ExcelJS.Workbook, filePath: string): Promise<string> {
  await wb.xlsx.writeFile(filePath);
  return filePath;
}

export interface MultiWorkbookFixtures {
  ref3: string;
  offerA3: string;
  offerB3: string;
  offerC4: string;
  offerD5: string;
  reorderedIdenticalA: string;
  reorderedIdenticalB: string;
  incompatibleUnitOffer: string;
}

export async function createMultiWorkbookFixtures(dir: string): Promise<MultiWorkbookFixtures> {
  // 1) Reference workbook (Code | Unit | Qty | Rate | Total | Notes)
  const wbRef = new ExcelJS.Workbook();
  const wsRef = wbRef.addWorksheet("BOQ");
  wsRef.addRow(["Item Code", "Unit", "Quantity", "Unit Price", "Total", "Notes"]);
  const row2 = wsRef.addRow([
    "04-01-01",
    "ton",
    10,
    3000,
    { formula: "C2*D2", result: 30000 },
    "Base Concrete & Steel",
  ]);
  row2.getCell(4).numFmt = "#,##0.00";
  row2.getCell(4).font = { bold: true, color: { argb: "FF1E293B" } };
  row2.getCell(4).note = "Reference market rate";

  for (let i = 2; i <= 11; i += 1) {
    const code = `04-01-${String(i).padStart(2, "0")}`;
    const qty = 10 + i;
    const rate = 100 + i * 5;
    wsRef.addRow([code, "m3", qty, rate, { formula: `C${i + 1}*D${i + 1}`, result: qty * rate }, `Item ${i}`]);
  }
  wbRef.definedNames.add("'BOQ'!$D$2", "ApprovedRate");

  // 2) Offer A (Reordered columns: Item Code | Unit Price | Unit | Quantity | Total | Notes)
  //    Contains: 4 SAR/kg (= 4000 SAR/ton vs Ref 3000 SAR/ton), changed formula with same cached value,
  //    changed numFmt/fill/comment, and 10x5 copy block rows
  const wbA = new ExcelJS.Workbook();
  const wsA = wbA.addWorksheet("BOQ");
  wsA.addRow(["Item Code", "Unit Price", "Unit", "Quantity", "Total", "Notes"]);
  const rA2 = wsA.addRow([
    "04-01-01",
    4,
    "kg",
    10000,
    { formula: "10*3000", result: 30000 },
    "Base Concrete & Steel",
  ]);
  rA2.getCell(2).numFmt = "0.0";
  rA2.getCell(2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
  rA2.getCell(2).note = "Offer A priced per kg";

  for (let i = 2; i <= 11; i += 1) {
    const code = `04-01-${String(i).padStart(2, "0")}`;
    const qty = 10 + i;
    const rate = 110 + i * 5;
    wsA.addRow([code, rate, "m3", qty, { formula: `B${i + 1}*D${i + 1}`, result: qty * rate }, `Offer A ${i}`]);
  }
  wbA.definedNames.add("'BOQ'!$B$2", "ApprovedRate");

  // 3) Offer B (Shifted rows: 518 filler rows so 04-01-01 sits at row 520, column E520!)
  const wbB = new ExcelJS.Workbook();
  const wsB = wbB.addWorksheet("BOQ");
  wsB.addRow(["Item Code", "Description", "Unit", "Quantity", "Unit Price", "Total"]);
  for (let r = 1; r <= 518; r += 1) {
    wsB.addRow([`PRE-${String(r).padStart(4, "0")}`, `Preliminaries ${r}`, "ls", 1, 50, { formula: `D${r + 1}*E${r + 1}`, result: 50 }]);
  }
  // Row 520 = 04-01-01 -> Unit Price is at E520!
  wsB.addRow(["04-01-01", "Base Concrete & Steel", "ton", 10, 3250, { formula: "D520*E520", result: 32500 }]);
  wsB.addRow(["99-99-01", "Added Waterproofing", "m2", 100, 45, { formula: "D521*E521", result: 4500 }]);

  // 4) Offer C (4th workbook)
  const wbC = new ExcelJS.Workbook();
  const wsC = wbC.addWorksheet("BOQ");
  wsC.addRow(["Item Code", "Unit", "Quantity", "Unit Price", "Total", "Notes"]);
  wsC.addRow(["04-01-01", "ton", 10, 3100, { formula: "C2*D2", result: 31000 }, "Offer C"]);

  // 5) Offer D (5th workbook — hidden pane test when 4 visible)
  const wbD = new ExcelJS.Workbook();
  const wsD = wbD.addWorksheet("BOQ");
  wsD.addRow(["Item Code", "Unit", "Quantity", "Unit Price", "Total", "Notes"]);
  wsD.addRow(["04-01-01", "ton", 10, 2950, { formula: "C2*D2", result: 29500 }, "Offer D Hidden Pane 5"]);

  // 6) Reordered identical columns (Code | Unit | Price vs Code | Price | Unit -> 0 diffs)
  const wbIdentA = new ExcelJS.Workbook();
  wbIdentA.addWorksheet("BOQ").addRows([
    ["Code", "Unit", "Price"],
    ["A", "ton", 3000],
  ]);
  const wbIdentB = new ExcelJS.Workbook();
  wbIdentB.addWorksheet("BOQ").addRows([
    ["Code", "Price", "Unit"],
    ["A", 3000, "ton"],
  ]);

  // 7) Incompatible unit (m2 vs ton) for blocked ranking UI check
  const wbIncompat = new ExcelJS.Workbook();
  wbIncompat.addWorksheet("BOQ").addRows([
    ["Item Code", "Unit", "Quantity", "Unit Price", "Total", "Notes"],
    ["04-01-01", "m2", 10, 200, 2000, "Incompatible unit"],
  ]);

  return {
    ref3: await writeWorkbook(wbRef, path.join(dir, "BOQ_Ref.xlsx")),
    offerA3: await writeWorkbook(wbA, path.join(dir, "Offer_A.xlsx")),
    offerB3: await writeWorkbook(wbB, path.join(dir, "Offer_B.xlsx")),
    offerC4: await writeWorkbook(wbC, path.join(dir, "Offer_C.xlsx")),
    offerD5: await writeWorkbook(wbD, path.join(dir, "Offer_D.xlsx")),
    reorderedIdenticalA: await writeWorkbook(wbIdentA, path.join(dir, "Reordered_A.xlsx")),
    reorderedIdenticalB: await writeWorkbook(wbIdentB, path.join(dir, "Reordered_B.xlsx")),
    incompatibleUnitOffer: await writeWorkbook(wbIncompat, path.join(dir, "Offer_Incompat.xlsx")),
  };
}

export interface MergeFixtures {
  left: string;
  right: string;
  unsafeUnresolved: string;
  ambiguousTotals: string;
}

export async function createMergeFixtures(dir: string): Promise<MergeFixtures> {
  const wbL = new ExcelJS.Workbook();
  const wsL = wbL.addWorksheet("BOQ");
  wsL.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]);
  wsL.addRow(["001", "Obsolete", 10, 50, { formula: "C2*D2", result: 500 }]);
  wsL.addRow(["002", "Concrete", 10, 100, { formula: "C$3*D$3", result: 1000 }]);
  wsL.addRow(["003", "Masonry", 30, 100, { formula: "$C$4*D$4", result: 3000 }]);
  wsL.addRow(["004", "LinkedSurviving", 5, 0, { formula: "C5*D5", result: 0 }]);
  wsL.addRow(["Total", "", "", "", { formula: "SUM(E2:E5)", result: 4500 }]);
  wbL.addWorksheet("Summary").getCell("C5").value = { formula: "BOQ!E4", result: 3000 };

  const wbR = new ExcelJS.Workbook();
  const wsR = wbR.addWorksheet("BOQ");
  wsR.addRow(["Quantity", "Item Code", "Description", "Rate", "Total"]);
  wsR.addRow([10, "002", "Concrete", 100, { formula: "A$2*D$2", result: 1000 }]);
  wsR.addRow([30, "003", "Masonry", 100, { formula: "$A3*D$3", result: 3000 }]);
  wsR.addRow([5, "004", "LinkedSurviving", 0, { formula: "A4*D6", result: 1500 }]);
  wsR.addRow([25, "005", "NewSteel", 100, { formula: "A5*D5", result: 2500 }]);
  wsR.addRow([10, "006", "NewSteelDerived", 300, { formula: "A6*D5", result: 1000 }]);

  const wbUnsafe = new ExcelJS.Workbook();
  const wsUnsafe = wbUnsafe.addWorksheet("BOQ");
  wsUnsafe.addRow(["Item Code", "Description", "Quantity"]);
  wsUnsafe.addRow(["001", "Concrete", 15]);
  wsUnsafe.addRow(["002", "Magic", { formula: "UNSUPPORTED_FN(C2)", result: 20 }]);
  wsUnsafe.addRow(["Total", "", { formula: "SUM(C2:C3)", result: 35 }]);

  const wbAmbig = new ExcelJS.Workbook();
  const wsAmbig = wbAmbig.addWorksheet("BOQ");
  wsAmbig.addRow(["Item Code", "Description", "Quantity", "Rate", "Total"]);
  wsAmbig.addRow(["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }]);
  wsAmbig.addRow(["", "Sub Total", "", "", { formula: "SUM(E2:E2)", result: 1000 }]);
  wsAmbig.addRow(["", "Grand Total", "", "", { formula: "SUM(E2:E2)", result: 1000 }]);

  return {
    left: await writeWorkbook(wbL, path.join(dir, "Merge_Left.xlsx")),
    right: await writeWorkbook(wbR, path.join(dir, "Merge_Right.xlsx")),
    unsafeUnresolved: await writeWorkbook(wbUnsafe, path.join(dir, "Merge_Unsafe.xlsx")),
    ambiguousTotals: await writeWorkbook(wbAmbig, path.join(dir, "Merge_Ambiguous.xlsx")),
  };
}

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

function buildMinimalVbaDir(moduleName: string): Uint8Array {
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
  pushU16(1);
  pushU16(0x0019);
  pushU32(moduleName.length);
  pushAscii(moduleName);
  pushU16(0x001a);
  pushU32(moduleName.length);
  pushAscii(moduleName);
  pushU16(0x0031);
  pushU32(4);
  pushU32(0);
  pushU16(0x002b);
  pushU32(0);
  return encodeOvbaLiteralCompressed(new Uint8Array(bytes));
}

function buildMinimalCfb(streams: Array<{ name: string; data: Uint8Array; inVba: boolean }>): Uint8Array {
  const ENDOFCHAIN = 0xfffffffe;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;
  const NO_STREAM = 0xffffffff;

  // Build regular 512-byte sectors (simpler for fixtures when >= 1 sector each)
  const dirEntries: Array<{
    name: string;
    type: number;
    left: number;
    right: number;
    child: number;
    startSect: number;
    size: number;
  }> = [];

  const fat: number[] = [];
  const dataSectors: Uint8Array[] = [];

  const allocData = (raw: Uint8Array): number => {
    const start = dataSectors.length;
    const count = Math.max(1, Math.ceil(raw.length / 512));
    for (let i = 0; i < count; i += 1) {
      const sec = new Uint8Array(512);
      sec.set(raw.subarray(i * 512, Math.min(raw.length, (i + 1) * 512)));
      dataSectors.push(sec);
      fat.push(i === count - 1 ? ENDOFCHAIN : start + i + 1);
    }
    return start;
  };

  // Reserve stream data with >= 4096 padding or use regular sectors by keeping cutoff standard:
  // Actually MS-CFB miniStreamCutoff is 4096, so pad fixture streams to 4096 in regular sectors cleanly!
  const padToMinStream = (raw: Uint8Array): { buf: Uint8Array; origLen: number } => {
    if (raw.length >= 4096) return { buf: raw, origLen: raw.length };
    const buf = new Uint8Array(4096);
    buf.set(raw);
    return { buf, origLen: 4096 };
  };

  const allocated = streams.map((s) => {
    const padded = padToMinStream(s.data);
    return { ...s, start: allocData(padded.buf), size: padded.origLen };
  });

  // Directory entries: 0=Root, 1=VBA, 2+=streams
  const vbaChildren = allocated.filter((s) => s.inVba);
  const rootChildren = allocated.filter((s) => !s.inVba);
  const vbaIdx = 1;

  dirEntries.push({
    name: "Root Entry",
    type: 5,
    left: NO_STREAM,
    right: NO_STREAM,
    child: vbaIdx,
    startSect: ENDOFCHAIN,
    size: 0,
  });

  const firstRootSibling = rootChildren.length > 0 ? 2 : NO_STREAM;
  dirEntries.push({
    name: "VBA",
    type: 1,
    left: NO_STREAM,
    right: firstRootSibling,
    child: vbaChildren.length > 0 ? 2 + rootChildren.length : NO_STREAM,
    startSect: 0,
    size: 0,
  });

  rootChildren.forEach((s, idx) => {
    const myIdx = 2 + idx;
    const nextIdx = idx + 1 < rootChildren.length ? myIdx + 1 : NO_STREAM;
    dirEntries.push({
      name: s.name,
      type: 2,
      left: NO_STREAM,
      right: nextIdx,
      child: NO_STREAM,
      startSect: s.start,
      size: s.size,
    });
  });

  vbaChildren.forEach((s, idx) => {
    const myIdx = 2 + rootChildren.length + idx;
    const nextIdx = idx + 1 < vbaChildren.length ? myIdx + 1 : NO_STREAM;
    dirEntries.push({
      name: s.name,
      type: 2,
      left: NO_STREAM,
      right: nextIdx,
      child: NO_STREAM,
      startSect: s.start,
      size: s.size,
    });
  });

  const dirSectorCount = Math.max(1, Math.ceil((dirEntries.length * 128) / 512));
  const dirStart = dataSectors.length;
  const dirBytes = new Uint8Array(dirSectorCount * 512);
  const writeU16 = (b: Uint8Array, o: number, v: number) => {
    b[o] = v & 0xff;
    b[o + 1] = (v >> 8) & 0xff;
  };
  const writeU32 = (b: Uint8Array, o: number, v: number) => {
    b[o] = v & 0xff;
    b[o + 1] = (v >> 8) & 0xff;
    b[o + 2] = (v >> 16) & 0xff;
    b[o + 3] = (v >> 24) & 0xff;
  };
  dirEntries.forEach((e, idx) => {
    const base = idx * 128;
    for (let i = 0; i < e.name.length; i += 1) writeU16(dirBytes, base + i * 2, e.name.charCodeAt(i));
    writeU16(dirBytes, base + 0x40, (e.name.length + 1) * 2);
    dirBytes[base + 0x42] = e.type;
    dirBytes[base + 0x43] = 1;
    writeU32(dirBytes, base + 0x44, e.left);
    writeU32(dirBytes, base + 0x48, e.right);
    writeU32(dirBytes, base + 0x4c, e.child);
    writeU32(dirBytes, base + 0x74, e.startSect);
    writeU32(dirBytes, base + 0x78, e.size);
  });
  for (let i = 0; i < dirSectorCount; i += 1) {
    dataSectors.push(dirBytes.subarray(i * 512, (i + 1) * 512));
    fat.push(i === dirSectorCount - 1 ? ENDOFCHAIN : dirStart + i + 1);
  }

  const fatSectorIndex = dataSectors.length;
  fat.push(FATSECT);
  const fatSec = new Uint8Array(512);
  for (let i = 0; i < 128; i += 1) {
    writeU32(fatSec, i * 4, i < fat.length ? fat[i]! : FREESECT);
  }
  dataSectors.push(fatSec);

  const header = new Uint8Array(512);
  header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  writeU16(header, 0x18, 0x003e);
  writeU16(header, 0x1a, 0x0003);
  writeU16(header, 0x1c, 0xfffe);
  writeU16(header, 0x1e, 9);
  writeU16(header, 0x20, 6);
  writeU32(header, 0x2c, 1); // numFatSectors
  writeU32(header, 0x30, dirStart);
  writeU32(header, 0x38, 4096);
  writeU32(header, 0x3c, ENDOFCHAIN);
  writeU32(header, 0x44, ENDOFCHAIN);
  writeU32(header, 0x4c, fatSectorIndex);
  for (let i = 1; i < 109; i += 1) writeU32(header, 0x4c + i * 4, FREESECT);

  const total = new Uint8Array(512 + dataSectors.length * 512);
  total.set(header, 0);
  dataSectors.forEach((s, i) => total.set(s, 512 + i * 512));
  return total;
}

export async function createXlsmVbaFixtures(dir: string): Promise<{
  macroA: string;
  macroB: string;
  macroLocked: string;
}> {
  const buildXlsm = async (fileName: string, vbaBin: Uint8Array, signed = false) => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("BOQ").addRows([
      ["Item Code", "Price"],
      ["001", 1000],
    ]);
    const raw = await wb.xlsx.writeBuffer();
    const zip = await JSZip.loadAsync(raw);
    zip.file("xl/vbaProject.bin", vbaBin);
    if (signed) {
      zip.file("xl/vbaProjectSignature.bin", new Uint8Array([0x30, 0x82, 0x00, 0x04]));
    }
    const out = await zip.generateAsync({ type: "uint8array" });
    const fullPath = path.join(dir, fileName);
    fs.writeFileSync(fullPath, out);
    return fullPath;
  };

  const makeBin = (src: string) =>
    buildMinimalCfb([
      { name: "PROJECT", data: new TextEncoder().encode('Name="VBAProject"\r\n'), inVba: false },
      { name: "dir", data: buildMinimalVbaDir("Module1"), inVba: true },
      { name: "Module1", data: encodeOvbaLiteralCompressed(new TextEncoder().encode(src)), inVba: true },
    ]);

  return {
    macroA: await buildXlsm("Macro_A.xlsm", makeBin("Sub Calc()\n  Rate = 100\nEnd Sub\n"), false),
    macroB: await buildXlsm("Macro_B.xlsm", makeBin("Sub Calc()\n  Rate = 250\nEnd Sub\n"), true),
    macroLocked: await buildXlsm("Macro_Locked.xlsm", new Uint8Array([0x00, 0x01, 0x02, 0x03]), false),
  };
}

export interface HeavyPerfFixtures {
  files: [string, string, string, string];
  rowsPerWorkbook: number;
  colsPerWorkbook: number;
  expectedDiffCount: number;
}

/**
 * Generates 4 real .xlsx workbooks x 10,000 rows x 12 columns with live formulas
 * and exactly 5,000 known differences (2,500 modified cells in Offer-A + 2,500 in Offer-B).
 */
export async function createHeavyPerfWorkbooks(
  dir: string,
  options?: { rows?: number; diffCount?: number },
): Promise<HeavyPerfFixtures> {
  const rows = options?.rows ?? 10_000;
  const diffCount = options?.diffCount ?? 5_000;
  const halfDiff = Math.floor(diffCount / 2);

  const headers = [
    "Item Code",
    "Section",
    "Description AR",
    "Description EN",
    "Unit",
    "Quantity",
    "Unit Price",
    "Total",
    "Category",
    "Location",
    "Spec",
    "Notes",
  ];

  const specs: Array<{ name: string; modifyStart: number; modifyEnd: number }> = [
    { name: "Perf_Ref.xlsx", modifyStart: -1, modifyEnd: -1 },
    { name: "Perf_OfferA.xlsx", modifyStart: 0, modifyEnd: halfDiff },
    { name: "Perf_OfferB.xlsx", modifyStart: halfDiff, modifyEnd: diffCount },
    { name: "Perf_OfferC.xlsx", modifyStart: -1, modifyEnd: -1 },
  ];

  const filePaths: string[] = [];
  for (const spec of specs) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("BOQ");
    ws.addRow(headers);
    for (let i = 0; i < rows; i += 1) {
      const excelRow = i + 2;
      const qty = 10 + (i % 50);
      const isModified = i >= spec.modifyStart && i < spec.modifyEnd;
      const rate = 100 + (i % 200);
      ws.addRow([
        `ITEM-${String(i + 1).padStart(5, "0")}`,
        `SEC-${(i % 10) + 1}`,
        `بند أعمال رقم ${i + 1}`,
        `Work Item ${i + 1}`,
        "m2",
        qty,
        rate,
        { formula: `F${excelRow}*G${excelRow}`, result: qty * rate },
        "Civil",
        "Riyadh",
        "C35",
        isModified ? `Modified-${spec.name}` : "Standard",
      ]);
    }
    const outPath = path.join(dir, spec.name);
    await wb.xlsx.writeFile(outPath);
    filePaths.push(outPath);
  }

  return {
    files: filePaths as [string, string, string, string],
    rowsPerWorkbook: rows,
    colsPerWorkbook: headers.length,
    expectedDiffCount: diffCount,
  };
}

export function createInvalidFixtures(dir: string): { corruptXlsx: string; invalidText: string } {
  const corruptXlsx = path.join(dir, "corrupt.xlsx");
  fs.writeFileSync(corruptXlsx, Buffer.from("NOT_A_VALID_ZIP_OR_XLSX_BINARY_PAYLOAD"));
  const invalidText = path.join(dir, "notes.txt");
  fs.writeFileSync(invalidText, "plain text file not accepted as workbook");
  return { corruptXlsx, invalidText };
}
