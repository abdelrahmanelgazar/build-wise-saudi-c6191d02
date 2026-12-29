import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createServer } from "vite";
import ExcelJS from "exceljs";
import * as XLSX from "xlsx";

const allowMissingLocal = process.argv.includes("--allow-missing-local");
const outDir = path.join(process.cwd(), ".tmp-recalc-ci");
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

async function toArrayBuffer(wb) {
  const raw = await wb.xlsx.writeBuffer();
  return raw instanceof ArrayBuffer
    ? raw
    : new Uint8Array(raw).slice().buffer;
}

function readCellFormulaAndResult(cellValue) {
  if (cellValue && typeof cellValue === "object" && "formula" in cellValue) {
    return {
      formula: cellValue.formula,
      result: cellValue.result !== undefined ? Number(cellValue.result) : NaN,
    };
  }
  return { formula: null, result: Number(cellValue ?? NaN) };
}

async function generateCalibrationAndMergedWorkbooks() {
  // 1. Calibration workbook (Wall Rate Build-Up)
  const aoa = [
    ["Type", "Description", "Unit", "Net Qty", "Waste %", "Unit Price", "Total Direct (Formula)"],
    ["material", "Ready Mix Concrete C40", "m3", 1, 0, 250, { f: "D2*(1+E2/100)*F2" }],
    ["material", "Deformed Rebar Steel", "kg", 140, 3, 2.8, { f: "D3*(1+E3/100)*F3" }],
    ["material", "Plywood Formwork (8 uses)", "m2", 6.667, 10, 45.35, { f: "D4*(1+E4/100)/8*F4" }],
    ["Direct Unit Cost", "", "", "", "", "", { f: "SUM(G2:G4)" }],
    ["Approved Selling Rate (ROUNDUP +10%)", "", "", "", "", "", { f: "ROUNDUP(G5*1.10,0)" }],
  ];
  const calWs = XLSX.utils.aoa_to_sheet(aoa);
  const calWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(calWb, calWs, "Rate Build-Up");
  const calFile = path.join(outDir, "wall-recalc-input.xlsx");
  fs.writeFileSync(calFile, XLSX.write(calWb, { type: "buffer", bookType: "xlsx" }));

  // 2. Load real TypeScript merge engine via Vite ssrLoadModule
  const vite = await createServer({
    configFile: false,
    cacheDir: path.join(outDir, ".vite"),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
    resolve: {
      alias: { "@": path.resolve(process.cwd(), "src") },
    },
  });

  try {
    const changeSetMod = await vite.ssrLoadModule("/src/modules/boq-compare/engine/changeSet.ts");
    const adapterMod = await vite.ssrLoadModule("/src/modules/boq-compare/adapters/excelAdapter.ts");
    const columnAlignerMod = await vite.ssrLoadModule("/src/modules/boq-compare/engine/columnAligner.ts");

    const { createEmptyChangeSet, applyMergeDecision, buildMergedXlsxBuffer } = changeSetMod;
    const { parseWorkbookArrayBuffer } = adapterMod;
    const { autoMapColumns } = columnAlignerMod;

    // Case A (1,500): Quantity change 10 -> 15 on item 001 with formula =C2*D2
    const wb1500L = new ExcelJS.Workbook();
    wb1500L.addWorksheet("BOQ").addRows([
      ["Item Code", "Description", "Quantity", "Rate", "Total"],
      ["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }],
    ]);
    const buf1500L = await toArrayBuffer(wb1500L);
    const parsed1500L = parseWorkbookArrayBuffer({ buffer: buf1500L, fileName: "L1500.xlsx" });
    let cs1500 = createEmptyChangeSet();
    cs1500 = applyMergeDecision(cs1500, {
      diffId: "qty-001",
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 2,
      value: 15,
      formula: null,
    });
    const merged1500 = await buildMergedXlsxBuffer(
      parsed1500L.sheets[0],
      parsed1500L.sheets[0],
      cs1500,
      { originalWorkbookBuffer: buf1500L },
    );
    const file1500 = path.join(outDir, "merge-case-1500.xlsx");
    fs.writeFileSync(file1500, Buffer.from(merged1500));

    // Case B (4,000): Deleting Steel row shifts Masonry C4*D4 -> C3*D3 and Total SUM(E2:E3) = 4,000
    const wb4000L = new ExcelJS.Workbook();
    wb4000L.addWorksheet("BOQ").addRows([
      ["Item Code", "Description", "Quantity", "Rate", "Total"],
      ["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }],
      ["002", "Steel", 20, 100, { formula: "C3*D3", result: 2000 }],
      ["003", "Masonry", 30, 100, { formula: "C4*D4", result: 3000 }],
      ["Total", "", "", "", { formula: "SUM(E2:E4)", result: 6000 }],
    ]);
    const buf4000L = await toArrayBuffer(wb4000L);
    const parsed4000L = parseWorkbookArrayBuffer({ buffer: buf4000L, fileName: "L4000.xlsx" });
    let cs4000 = createEmptyChangeSet();
    cs4000 = applyMergeDecision(cs4000, {
      diffId: "del-steel",
      action: "delete_row",
      sheetName: "BOQ",
      leftRowIndex: 2,
      rightRowIndex: null,
      colIndex: null,
      value: null,
      formula: null,
    });
    const merged4000 = await buildMergedXlsxBuffer(
      parsed4000L.sheets[0],
      parsed4000L.sheets[0],
      cs4000,
      { originalWorkbookBuffer: buf4000L },
    );
    const file4000 = path.join(outDir, "merge-case-4000.xlsx");
    fs.writeFileSync(file4000, Buffer.from(merged4000));

    // Case C (2,500): Added row across reordered columns translates A3*D3 -> C3*D3 = 2,500
    const wb2500L = new ExcelJS.Workbook();
    wb2500L.addWorksheet("BOQ").addRows([
      ["Item Code", "Description", "Quantity", "Rate", "Total"],
      ["001", "Concrete", 10, 100, { formula: "C2*D2", result: 1000 }],
    ]);
    const wb2500R = new ExcelJS.Workbook();
    wb2500R.addWorksheet("BOQ").addRows([
      ["Quantity", "Item Code", "Description", "Rate", "Total"],
      [10, "001", "Concrete", 100, { formula: "A2*D2", result: 1000 }],
      [25, "002", "Steel", 100, { formula: "A3*D3", result: 2500 }],
    ]);
    const buf2500L = await toArrayBuffer(wb2500L);
    const buf2500R = await toArrayBuffer(wb2500R);
    const parsed2500L = parseWorkbookArrayBuffer({ buffer: buf2500L, fileName: "L2500.xlsx" });
    const parsed2500R = parseWorkbookArrayBuffer({ buffer: buf2500R, fileName: "R2500.xlsx" });
    const mappings2500 = autoMapColumns(parsed2500L.sheets[0], parsed2500R.sheets[0]);
    let cs2500 = createEmptyChangeSet();
    cs2500 = applyMergeDecision(cs2500, {
      diffId: "add-002",
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: null,
      rightRowIndex: 2,
      colIndex: null,
      value: null,
      formula: null,
    });
    const merged2500 = await buildMergedXlsxBuffer(
      parsed2500L.sheets[0],
      parsed2500R.sheets[0],
      cs2500,
      {
        originalWorkbookBuffer: buf2500L,
        columnMappings: mappings2500,
      },
    );
    const file2500 = path.join(outDir, "merge-case-2500.xlsx");
    fs.writeFileSync(file2500, Buffer.from(merged2500));

    // Verify internal pre-LibreOffice ExcelJS outputs too
    const check1500 = new ExcelJS.Workbook();
    await check1500.xlsx.load(merged1500);
    const c1500 = readCellFormulaAndResult(check1500.getWorksheet("BOQ").getCell("E2").value);
    if (c1500.formula !== "C2*D2" || c1500.result !== 1500) {
      throw new Error(`Pre-check merge-case-1500 failed: ${JSON.stringify(c1500)}`);
    }

    const check4000 = new ExcelJS.Workbook();
    await check4000.xlsx.load(merged4000);
    const c4000Masonry = readCellFormulaAndResult(check4000.getWorksheet("BOQ").getCell("E3").value);
    const c4000Total = readCellFormulaAndResult(check4000.getWorksheet("BOQ").getCell("E4").value);
    if (c4000Masonry.formula !== "C3*D3" || c4000Total.formula !== "SUM(E2:E3)" || c4000Total.result !== 4000) {
      throw new Error(`Pre-check merge-case-4000 failed: ${JSON.stringify({ c4000Masonry, c4000Total })}`);
    }

    const check2500 = new ExcelJS.Workbook();
    await check2500.xlsx.load(merged2500);
    const c2500 = readCellFormulaAndResult(check2500.getWorksheet("BOQ").getCell("E3").value);
    if (c2500.formula !== "C3*D3" || c2500.result !== 2500) {
      throw new Error(`Pre-check merge-case-2500 failed: ${JSON.stringify(c2500)}`);
    }

    // Case D (Stage C EXACT conditional): IF(EXACT(B2,"ALT A"),500,0) vs IF(EXACT(B2,"ALTA"),500,0)
    // 1) B2 = "Other" -> both formulas evaluate to 0, 0
    const wbExactOther = new ExcelJS.Workbook();
    wbExactOther.addWorksheet("BOQ").addRows([
      ["Item Code", "Option", "AltA_Formula", "AltANoSpace_Formula"],
      [
        "A01",
        "Other",
        { formula: 'IF(EXACT(B2,"ALT A"),500,0)', result: 0 },
        { formula: 'IF(EXACT(B2,"ALTA"),500,0)', result: 0 },
      ],
    ]);
    const bufExactOther = await toArrayBuffer(wbExactOther);
    const fileExactOther = path.join(outDir, "exact-case-other.xlsx");
    fs.writeFileSync(fileExactOther, Buffer.from(bufExactOther));

    // 2) B2 changed via merge engine from "Other" -> "ALT A" -> formulas preserved & stale cache stripped -> LibreOffice yields 500, 0
    const parsedExactOther = parseWorkbookArrayBuffer({
      buffer: bufExactOther,
      fileName: "ExactOther.xlsx",
    });
    let csExactAltA = createEmptyChangeSet();
    csExactAltA = applyMergeDecision(csExactAltA, {
      diffId: "opt-a01",
      action: "accept_right",
      sheetName: "BOQ",
      leftRowIndex: 1,
      rightRowIndex: 1,
      colIndex: 1,
      value: "ALT A",
      formula: null,
    });
    const mergedExactAltA = await buildMergedXlsxBuffer(
      parsedExactOther.sheets[0],
      parsedExactOther.sheets[0],
      csExactAltA,
      { originalWorkbookBuffer: bufExactOther },
    );
    const fileExactAltA = path.join(outDir, "exact-case-alt-a.xlsx");
    fs.writeFileSync(fileExactAltA, Buffer.from(mergedExactAltA));

    // Pre-check EXACT workbooks before LibreOffice recalculation (using XLSX.read so cached 0 is preserved accurately)
    const checkExactOther = XLSX.read(Buffer.from(bufExactOther), { type: "buffer" });
    const exactOtherWs = checkExactOther.Sheets["BOQ"];
    if (
      exactOtherWs?.["B2"]?.v !== "Other" ||
      exactOtherWs?.["C2"]?.f !== 'IF(EXACT(B2,"ALT A"),500,0)' ||
      Number(exactOtherWs?.["C2"]?.v) !== 0 ||
      exactOtherWs?.["D2"]?.f !== 'IF(EXACT(B2,"ALTA"),500,0)' ||
      Number(exactOtherWs?.["D2"]?.v) !== 0
    ) {
      throw new Error(
        `Pre-check exact-case-other failed: ${JSON.stringify({ B2: exactOtherWs?.["B2"], C2: exactOtherWs?.["C2"], D2: exactOtherWs?.["D2"] })}`,
      );
    }

    const checkExactAltA = new ExcelJS.Workbook();
    await checkExactAltA.xlsx.load(mergedExactAltA);
    const exactAltAWs = checkExactAltA.getWorksheet("BOQ");
    const preAltAC2 = readCellFormulaAndResult(exactAltAWs.getCell("C2").value);
    const preAltAD2 = readCellFormulaAndResult(exactAltAWs.getCell("D2").value);
    if (
      exactAltAWs.getCell("B2").value !== "ALT A" ||
      preAltAC2.formula !== 'IF(EXACT(B2,"ALT A"),500,0)' ||
      !Number.isNaN(preAltAC2.result) ||
      preAltAD2.formula !== 'IF(EXACT(B2,"ALTA"),500,0)' ||
      !Number.isNaN(preAltAD2.result)
    ) {
      throw new Error(`Pre-check exact-case-alt-a failed: ${JSON.stringify({ preAltAC2, preAltAD2 })}`);
    }

    return { calFile, file1500, file4000, file2500, fileExactOther, fileExactAltA };
  } finally {
    await vite.close();
  }
}

function findSofficeExecutable() {
  const candidates = [
    "soffice",
    "libreoffice",
    "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
    "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
  ];

  for (const candidate of candidates) {
    const isAbsoluteWinPath = /^[A-Za-z]:\\/.test(candidate);
    if (isAbsoluteWinPath && !fs.existsSync(candidate)) {
      continue;
    }
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore" });
      return candidate;
    } catch {
      // not found or not executable
    }
  }
  return null;
}

async function main() {
  const files = await generateCalibrationAndMergedWorkbooks();
  const sofficeBin = findSofficeExecutable();

  if (!sofficeBin) {
    fs.rmSync(outDir, { recursive: true, force: true });
    if (allowMissingLocal) {
      console.log(
        "LibreOffice (soffice) not installed locally; generated & pre-verified 1500/4000/2500 + EXACT conditional workbooks via changeSet.ts (--allow-missing-local).",
      );
      process.exit(0);
    }
    console.error(
      "FAIL: LibreOffice (soffice) is not installed in PATH or standard Windows installation directories. Headless recalculation gate cannot be verified (use --allow-missing-local for calibration-only generation).",
    );
    process.exit(1);
  }

  const convertedDir = path.join(outDir, "out");
  fs.mkdirSync(convertedDir, { recursive: true });

  for (const srcPath of [
    files.calFile,
    files.file1500,
    files.file4000,
    files.file2500,
    files.fileExactOther,
    files.fileExactAltA,
  ]) {
    execFileSync(
      sofficeBin,
      ["--headless", "--convert-to", "xlsx", "--outdir", convertedDir, srcPath],
      { stdio: "inherit" },
    );
  }

  // 1. Verify Wall Rate Build-Up calibration workbook
  const readCalWb = XLSX.read(fs.readFileSync(path.join(convertedDir, "wall-recalc-input.xlsx")), {
    type: "buffer",
  });
  const readCalWs = readCalWb.Sheets["Rate Build-Up"];
  const g2 = Number(readCalWs?.["G2"]?.v ?? NaN);
  const g3 = Number(readCalWs?.["G3"]?.v ?? NaN);
  const g4 = Number(readCalWs?.["G4"]?.v ?? NaN);
  const g5 = Number(readCalWs?.["G5"]?.v ?? NaN);
  const g6 = Number(readCalWs?.["G6"]?.v ?? NaN);

  if (Math.abs(g2 - 250) > 0.01) throw new Error(`Expected G2=250, got ${g2}`);
  if (Math.abs(g3 - 403.76) > 0.01) throw new Error(`Expected G3=403.76, got ${g3}`);
  if (Math.abs(g4 - 41.57) > 0.05) throw new Error(`Expected G4~41.57, got ${g4}`);
  if (Math.abs(g5 - (g2 + g3 + g4)) > 0.01) throw new Error(`Expected G5=SUM(G2:G4), got ${g5}`);
  if (g6 !== Math.ceil(g5 * 1.1)) throw new Error(`Expected G6=ROUNDUP(G5*1.10,0), got ${g6}`);

  // 2. Verify merged 1,500 case
  const lo1500 = new ExcelJS.Workbook();
  await lo1500.xlsx.load(fs.readFileSync(path.join(convertedDir, "merge-case-1500.xlsx")));
  const res1500 = readCellFormulaAndResult(lo1500.getWorksheet("BOQ").getCell("E2").value);
  if (res1500.formula !== "C2*D2" || res1500.result !== 1500) {
    throw new Error(`LibreOffice 1500 check failed: ${JSON.stringify(res1500)}`);
  }

  // 3. Verify merged 4,000 case
  const lo4000 = new ExcelJS.Workbook();
  await lo4000.xlsx.load(fs.readFileSync(path.join(convertedDir, "merge-case-4000.xlsx")));
  const res4000Masonry = readCellFormulaAndResult(lo4000.getWorksheet("BOQ").getCell("E3").value);
  const res4000Total = readCellFormulaAndResult(lo4000.getWorksheet("BOQ").getCell("E4").value);
  if (res4000Masonry.formula !== "C3*D3" || res4000Masonry.result !== 3000) {
    throw new Error(`LibreOffice 4000 masonry check failed: ${JSON.stringify(res4000Masonry)}`);
  }
  if (res4000Total.formula !== "SUM(E2:E3)" || res4000Total.result !== 4000) {
    throw new Error(`LibreOffice 4000 total check failed: ${JSON.stringify(res4000Total)}`);
  }

  // 4. Verify merged 2,500 case
  const lo2500 = new ExcelJS.Workbook();
  await lo2500.xlsx.load(fs.readFileSync(path.join(convertedDir, "merge-case-2500.xlsx")));
  const res2500 = readCellFormulaAndResult(lo2500.getWorksheet("BOQ").getCell("E3").value);
  if (res2500.formula !== "C3*D3" || res2500.result !== 2500) {
    throw new Error(`LibreOffice 2500 check failed: ${JSON.stringify(res2500)}`);
  }

  // 5. Verify Stage C EXACT conditional cases ("Other" -> 0, 0; "ALT A" -> 500, 0)
  const loExactOther = XLSX.read(fs.readFileSync(path.join(convertedDir, "exact-case-other.xlsx")), {
    type: "buffer",
  });
  const loExactOtherWs = loExactOther.Sheets["BOQ"];
  if (
    loExactOtherWs?.["B2"]?.v !== "Other" ||
    loExactOtherWs?.["C2"]?.f !== 'IF(EXACT(B2,"ALT A"),500,0)' ||
    Number(loExactOtherWs?.["C2"]?.v ?? NaN) !== 0 ||
    loExactOtherWs?.["D2"]?.f !== 'IF(EXACT(B2,"ALTA"),500,0)' ||
    Number(loExactOtherWs?.["D2"]?.v ?? NaN) !== 0
  ) {
    throw new Error(
      `LibreOffice EXACT(Other) check failed: ${JSON.stringify({ B2: loExactOtherWs?.["B2"], C2: loExactOtherWs?.["C2"], D2: loExactOtherWs?.["D2"] })}`,
    );
  }

  const loExactAltA = XLSX.read(fs.readFileSync(path.join(convertedDir, "exact-case-alt-a.xlsx")), {
    type: "buffer",
  });
  const loExactAltAWs = loExactAltA.Sheets["BOQ"];
  if (
    loExactAltAWs?.["B2"]?.v !== "ALT A" ||
    loExactAltAWs?.["C2"]?.f !== 'IF(EXACT(B2,"ALT A"),500,0)' ||
    Number(loExactAltAWs?.["C2"]?.v ?? NaN) !== 500 ||
    loExactAltAWs?.["D2"]?.f !== 'IF(EXACT(B2,"ALTA"),500,0)' ||
    Number(loExactAltAWs?.["D2"]?.v ?? NaN) !== 0
  ) {
    throw new Error(
      `LibreOffice EXACT(ALT A) check failed: ${JSON.stringify({ B2: loExactAltAWs?.["B2"], C2: loExactAltAWs?.["C2"], D2: loExactAltAWs?.["D2"] })}`,
    );
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  console.log("LibreOffice headless recalculation PASSED (calibration + 1500 + 4000 + 2500 + EXACT conditional workbooks)!");
}

main().catch((err) => {
  fs.rmSync(outDir, { recursive: true, force: true });
  console.error(err);
  process.exit(1);
});
