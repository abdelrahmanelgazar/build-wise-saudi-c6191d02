#!/usr/bin/env node
/**
 * Taqdiri Compare Pro CLI — Local read-only diff tool for Excel / CSV / XML / TXT.
 * Designed for Git / SVN / Perforce external diff integration without uploading files.
 *
 * Exit codes:
 *   0 = files are identical
 *   1 = differences found
 *   2 = invalid arguments or read error
 */
import fs from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";

function parseArgs(argv) {
  const positional = [];
  const opts = { format: "text", key: null, sheet: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--format" && argv[i + 1]) {
      opts.format = argv[++i];
    } else if (a === "--key" && argv[i + 1]) {
      opts.key = argv[++i];
    } else if (a === "--sheet" && argv[i + 1]) {
      opts.sheet = argv[++i];
    } else if (a === "--out" && argv[i + 1]) {
      opts.out = argv[++i];
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node scripts/taqdiri-compare-cli.mjs <fileA> <fileB> [--sheet <name>] [--key <col>] [--format text|json|csv] [--out <path>]",
      );
      process.exit(0);
    } else {
      positional.push(a);
    }
  }
  return { fileA: positional[0], fileB: positional[1], opts };
}

function readTabularFile(filePath, sheetName) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".xlsx" || ext === ".xlsm" || ext === ".xls" || ext === ".csv") {
    const buf = fs.readFileSync(filePath);
    const wb = XLSX.read(buf, { type: "buffer", cellFormula: true });
    const target = sheetName && wb.Sheets[sheetName] ? sheetName : wb.SheetNames[0];
    if (!target || !wb.Sheets[target]) {
      throw new Error(`No worksheet found in ${filePath}`);
    }
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[target], { defval: "", raw: false });
    return { mode: "table", sheet: target, rows };
  }
  const text = fs.readFileSync(filePath, "utf8");
  const lines = text.split(/\r?\n/);
  const rows = lines.map((line, idx) => ({ line_no: String(idx + 1), content: line }));
  return { mode: "text", sheet: path.basename(filePath), rows };
}

function diffRows(leftRows, rightRows, keyCol) {
  const makeKey = (row, idx) => {
    if (keyCol && Object.prototype.hasOwnProperty.call(row, keyCol)) {
      return String(row[keyCol] ?? "").trim().toLowerCase();
    }
    return `__row_${idx + 1}`;
  };

  const leftMap = new Map();
  const rightMap = new Map();
  leftRows.forEach((r, idx) => leftMap.set(makeKey(r, idx), r));
  rightRows.forEach((r, idx) => rightMap.set(makeKey(r, idx), r));

  const allKeys = Array.from(new Set([...leftMap.keys(), ...rightMap.keys()]));
  const diffs = [];

  for (const k of allKeys) {
    const l = leftMap.get(k);
    const r = rightMap.get(k);
    if (!l && r) {
      diffs.push({ key: k, status: "added", column: "*", left: "", right: JSON.stringify(r) });
      continue;
    }
    if (l && !r) {
      diffs.push({ key: k, status: "removed", column: "*", left: JSON.stringify(l), right: "" });
      continue;
    }
    const cols = Array.from(new Set([...Object.keys(l), ...Object.keys(r)]));
    for (const col of cols) {
      const lv = String(l[col] ?? "").trim();
      const rv = String(r[col] ?? "").trim();
      if (lv !== rv) {
        diffs.push({ key: k, status: "modified", column: col, left: lv, right: rv });
      }
    }
  }
  return diffs;
}

function toCsv(diffs) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = ["Key,Status,Column,Left,Right"];
  for (const d of diffs) {
    lines.push([d.key, d.status, d.column, d.left, d.right].map(esc).join(","));
  }
  return `\uFEFF${lines.join("\n")}`;
}

function main() {
  const { fileA, fileB, opts } = parseArgs(process.argv.slice(2));
  if (!fileA || !fileB) {
    console.error("Error: two file paths are required. Use --help for usage.");
    process.exit(2);
  }
  if (!fs.existsSync(fileA) || !fs.existsSync(fileB)) {
    console.error("Error: one or both input files do not exist.");
    process.exit(2);
  }

  try {
    const a = readTabularFile(fileA, opts.sheet);
    const b = readTabularFile(fileB, opts.sheet);
    const diffs = diffRows(a.rows, b.rows, opts.key);

    const payload = {
      fileA: path.resolve(fileA),
      fileB: path.resolve(fileB),
      sheetA: a.sheet,
      sheetB: b.sheet,
      totalDiffs: diffs.length,
      diffs,
    };

    let output = "";
    if (opts.format === "json") {
      output = JSON.stringify(payload, null, 2);
    } else if (opts.format === "csv") {
      output = toCsv(diffs);
    } else {
      if (diffs.length === 0) {
        output = `IDENTICAL: ${fileA} === ${fileB}`;
      } else {
        output = [
          `DIFF FOUND (${diffs.length}): ${fileA} vs ${fileB}`,
          ...diffs.slice(0, 50).map((d) => `  [${d.status.toUpperCase()}] key=${d.key} col=${d.column}: "${d.left}" -> "${d.right}"`),
          diffs.length > 50 ? `  ... (${diffs.length - 50} more differences)` : "",
        ]
          .filter(Boolean)
          .join("\n");
      }
    }

    if (opts.out) {
      fs.writeFileSync(opts.out, output, "utf8");
    } else {
      console.log(output);
    }

    process.exit(diffs.length === 0 ? 0 : 1);
  } catch (err) {
    console.error("Error:", err?.message || err);
    process.exit(2);
  }
}

main();
