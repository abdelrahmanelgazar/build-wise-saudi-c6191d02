#!/usr/bin/env node
/**
 * Taqdiri Compare Pro CLI — Local read-only diff tool for Excel / CSV / XML / TXT.
 * Designed for Git / SVN / Perforce external diff integration without uploading files.
 *
 * Exit codes:
 *   0 = files are identical
 *   1 = differences found
 *   2 = invalid arguments, invalid keys, or read error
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
    } else if (a === "--key" && argv[i + 1]) {
      opts.keys.push(argv[++i]);
    } else if (a === "--sheet" && argv[i + 1]) {
      opts.sheet = argv[++i];
    } else if (a === "--out" && argv[i + 1]) {
      opts.out = argv[++i];
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node scripts/taqdiri-compare-cli.mjs <fileA> <fileB> [--sheet <name>] [--key <col> ...] [--format text|json|csv] [--out <path>]",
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
    const matrix = XLSX.utils.sheet_to_json(wb.Sheets[target], { header: 1, defval: "", raw: false });
    const headers = Array.isArray(matrix[0]) ? matrix[0].map((h) => String(h ?? "")) : [];
    const dataRows = matrix.slice(1).map((arr) => {
      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = String(arr[idx] ?? "");
      });
      return obj;
    });
    return { mode: "table", sheet: target, headers, rows: dataRows };
  }
  const text = fs.readFileSync(filePath, "utf8");
  const lines = text.split(/\r?\n/);
  const rows = lines.map((line, idx) => ({ line_no: String(idx + 1), content: line }));
  return { mode: "text", sheet: path.basename(filePath), headers: ["line_no", "content"], rows };
}

function validateHeaders(fileLabel, headers, keys) {
  for (const keyCol of keys) {
    const count = headers.filter((h) => h === keyCol).length;
    if (count !== 1) {
      throw new Error(`${fileLabel}: key column "${keyCol}" must appear exactly once (found ${count})`);
    }
  }
}

function buildKeyMap(fileLabel, table, keys) {
  validateHeaders(fileLabel, table.headers, keys);
  const map = new Map();
  const seenRow = new Map();

  table.rows.forEach((row, idx) => {
    const rowNo = idx + 2; // Excel 1-indexed row (header is row 1)
    let keyStr;
    if (keys.length === 0) {
      keyStr = `__row_${idx + 1}`;
    } else if (keys.length === 1) {
      const col = keys[0];
      const val = String(row[col] ?? "").trim().toLowerCase();
      if (!val) {
        throw new Error(`${fileLabel}: blank key in column "${col}" at row ${rowNo}`);
      }
      keyStr = val;
    } else {
      const parts = [];
      for (const col of keys) {
        const val = String(row[col] ?? "").trim().toLowerCase();
        if (!val) {
          throw new Error(`${fileLabel}: blank key in column "${col}" at row ${rowNo}`);
        }
        parts.push(val);
      }
      keyStr = JSON.stringify(parts);
    }

    if (seenRow.has(keyStr)) {
      throw new Error(
        `${fileLabel}: duplicate key ${keyStr} at rows ${seenRow.get(keyStr)} and ${rowNo}`,
      );
    }
    seenRow.set(keyStr, rowNo);
    map.set(keyStr, row);
  });

  return map;
}

function diffRows(fileA, aTable, fileB, bTable, keys) {
  const leftMap = buildKeyMap(fileA, aTable, keys);
  const rightMap = buildKeyMap(fileB, bTable, keys);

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
    const diffs = diffRows(fileA, a, fileB, b, opts.keys);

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
