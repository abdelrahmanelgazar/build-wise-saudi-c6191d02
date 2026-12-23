#!/usr/bin/env node
/**
 * Taqdiri Compare Pro CLI — Local read-only diff tool for Excel / CSV / XML / TXT.
 * Designed for Git / SVN / Perforce external diff integration without uploading files.
 *
 * Exit codes:
 *   0 = files are identical
 *   1 = differences found
 *   2 = invalid arguments, invalid keys or read error
 */
import fs from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";

function parseArgs(argv) {
  const positional = [];
  const opts = { format: "text", keys: [], sheet: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--format" && argv[i + 1]) {
      opts.format = argv[++i];
    } else if (a === "--key") {
      const column = argv[i + 1];
      if (!column?.trim() || column.startsWith("--")) {
        throw new Error("--key requires a column name.");
      }
      opts.keys.push(column);
      i += 1;
    } else if (a === "--sheet" && argv[i + 1]) {
      opts.sheet = argv[++i];
    } else if (a === "--out" && argv[i + 1]) {
      opts.out = argv[++i];
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node scripts/taqdiri-compare-cli.mjs <fileA> <fileB> [--sheet <name>] [--key <col> ...] [--format text|json|csv] [--out <path>]\nRepeat --key to match by a composite key.",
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
    const worksheet = wb.Sheets[target];
    const rows = XLSX.utils.sheet_to_json(worksheet, { defval: "", raw: false });
    let headers = [];
    if (worksheet["!ref"]) {
      const range = XLSX.utils.decode_range(worksheet["!ref"]);
      range.e.r = range.s.r;
      [headers = []] = XLSX.utils.sheet_to_json(worksheet, {
        header: 1,
        range: XLSX.utils.encode_range(range),
        defval: "",
        raw: false,
      });
    }
    return { sheet: target, headers, rows };
  }
  const text = fs.readFileSync(filePath, "utf8");
  const lines = text.split(/\r?\n/);
  const rows = lines.map((line, idx) => ({ line_no: String(idx + 1), content: line }));
  return { sheet: path.basename(filePath), headers: ["line_no", "content"], rows };
}

function indexRows({ headers, rows, sheet }, keyColumns, filePath) {
  const source = `${filePath} (sheet ${JSON.stringify(sheet)})`;
  for (const column of keyColumns) {
    const count = headers.filter((header) => header === column).length;
    if (count !== 1) {
      throw new Error(`${source}: key column ${JSON.stringify(column)} must appear exactly once (found ${count}).`);
    }
  }

  const indexed = new Map();
  for (const [index, row] of rows.entries()) {
    const rowNumber = (row.__rowNum__ ?? index) + 1;
    const parts = keyColumns.map((column) => {
      const value = Object.hasOwn(row, column) ? String(row[column] ?? "").trim().toLowerCase() : "";
      if (!value) {
        throw new Error(`${source}: blank key in column ${JSON.stringify(column)} at row ${rowNumber}.`);
      }
      return value;
    });
    const key = parts.length > 1 ? JSON.stringify(parts) : (parts[0] ?? `__row_${index + 1}`);
    const previous = indexed.get(key);
    if (previous) {
      throw new Error(
        `${source}: duplicate key ${key} at rows ${previous.rowNumber} and ${rowNumber}. Use a unique key or repeat --key to form a composite key.`,
      );
    }
    indexed.set(key, { row, rowNumber });
  }
  return indexed;
}

function diffRows(leftMap, rightMap) {
  const allKeys = Array.from(new Set([...leftMap.keys(), ...rightMap.keys()]));
  const diffs = [];

  for (const k of allKeys) {
    const l = leftMap.get(k)?.row;
    const r = rightMap.get(k)?.row;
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
  try {
    const { fileA, fileB, opts } = parseArgs(process.argv.slice(2));
    if (!fileA || !fileB) {
      throw new Error("Two file paths are required. Use --help for usage.");
    }
    if (!fs.existsSync(fileA) || !fs.existsSync(fileB)) {
      throw new Error("One or both input files do not exist.");
    }
    if (new Set(opts.keys).size !== opts.keys.length) {
      throw new Error("Each --key column must be specified only once.");
    }
    const a = readTabularFile(fileA, opts.sheet);
    const b = readTabularFile(fileB, opts.sheet);
    const diffs = diffRows(indexRows(a, opts.keys, fileA), indexRows(b, opts.keys, fileB));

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
