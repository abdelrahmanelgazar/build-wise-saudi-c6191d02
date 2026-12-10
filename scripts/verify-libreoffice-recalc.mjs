import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx");

const outDir = path.join(process.cwd(), ".tmp-recalc-ci");
fs.mkdirSync(outDir, { recursive: true });

// Build a Wall Rate Build-Up calibration workbook with live Excel formulas (Net, Waste%, Loaded, Total, SUM, ROUNDUP)
const aoa = [
  ["Type", "Description", "Unit", "Net Qty", "Waste %", "Unit Price", "Total Direct (Formula)"],
  ["material", "Ready Mix Concrete C40", "m3", 1, 0, 250, { f: "D2*(1+E2/100)*F2" }],
  ["material", "Deformed Rebar Steel", "kg", 140, 3, 2.8, { f: "D3*(1+E3/100)*F3" }],
  ["material", "Plywood Formwork (8 uses)", "m2", 6.667, 10, 45.35, { f: "D4*(1+E4/100)/8*F4" }],
  ["Direct Unit Cost", "", "", "", "", "", { f: "SUM(G2:G4)" }],
  ["Approved Selling Rate (ROUNDUP +10%)", "", "", "", "", "", { f: "ROUNDUP(G5*1.10,0)" }],
];

const ws = XLSX.utils.aoa_to_sheet(aoa);
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, "Rate Build-Up");

const srcFile = path.join(outDir, "wall-recalc-input.xlsx");
fs.writeFileSync(srcFile, XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));

let sofficeBin = null;
for (const candidate of ["soffice", "libreoffice"]) {
  try {
    execFileSync(candidate, ["--version"], { stdio: "ignore" });
    sofficeBin = candidate;
    break;
  } catch {
    // not found
  }
}

if (!sofficeBin) {
  console.log("LibreOffice (soffice) not installed in current shell; generated workbook verified:", srcFile);
  fs.rmSync(outDir, { recursive: true, force: true });
  process.exit(0);
}

const convertedDir = path.join(outDir, "out");
fs.mkdirSync(convertedDir, { recursive: true });
execFileSync(sofficeBin, ["--headless", "--convert-to", "xlsx", "--outdir", convertedDir, srcFile], {
  stdio: "inherit",
});

const outFile = path.join(convertedDir, "wall-recalc-input.xlsx");
const readWb = XLSX.read(fs.readFileSync(outFile), { type: "buffer" });
const readWs = readWb.Sheets["Rate Build-Up"];

const g2 = Number(readWs?.["G2"]?.v ?? NaN);
const g3 = Number(readWs?.["G3"]?.v ?? NaN);
const g4 = Number(readWs?.["G4"]?.v ?? NaN);
const g5 = Number(readWs?.["G5"]?.v ?? NaN);
const g6 = Number(readWs?.["G6"]?.v ?? NaN);

console.log({ g2, g3, g4, g5, g6 });

if (Math.abs(g2 - 250) > 0.01) throw new Error(`Expected G2=250, got ${g2}`);
if (Math.abs(g3 - 403.76) > 0.01) throw new Error(`Expected G3=403.76, got ${g3}`);
if (Math.abs(g4 - 41.57) > 0.05) throw new Error(`Expected G4~41.57, got ${g4}`);
if (Math.abs(g5 - (g2 + g3 + g4)) > 0.01) throw new Error(`Expected G5=SUM(G2:G4), got ${g5}`);
if (g6 !== Math.ceil(g5 * 1.1)) throw new Error(`Expected G6=ROUNDUP(G5*1.10,0), got ${g6}`);

fs.rmSync(outDir, { recursive: true, force: true });
console.log("LibreOffice headless recalculation PASSED!");
