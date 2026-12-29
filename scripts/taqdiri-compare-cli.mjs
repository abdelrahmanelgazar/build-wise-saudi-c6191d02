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

const VALID_FORMATS = new Set(["text", "json", "csv"]);

function parseArgs(argv) {
  const positional = [];
  const opts = { format: "text", keys: [], sheet: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--format") {
      if (i + 1 >= argv.length) {
        throw new Error("--format requires a value (text|json|csv)");
      }
      opts.format = argv[++i];
    } else if (a === "--key") {
      if (i + 1 >= argv.length) {
        throw new Error("--key requires a column name");
      }
      opts.keys.push(argv[++i]);
    } else if (a === "--sheet") {
      if (i + 1 >= argv.length) {
        throw new Error("--sheet requires a worksheet name");
      }
      opts.sheet = argv[++i];
    } else if (a === "--out") {
      if (i + 1 >= argv.length) {
        throw new Error("--out requires an output file path");
      }
      opts.out = argv[++i];
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node scripts/taqdiri-compare-cli.mjs <fileA> <fileB> [--sheet <name>] [--key <col> ...] [--format text|json|csv] [--out <path>]",
      );
      process.exit(0);
    } else if (a === "-L" || a === "--label") {
      // SVN / GNU diff label flag passes `-L <label>` before positional file paths
      if (i + 1 < argv.length) i += 1;
    } else if (/^-[duwibcUN]+[0-9]*$/.test(a) || a === "--unified" || a === "--strip-trailing-cr") {
      // Standard VCS external diff flags (e.g. SVN `-u`, Perforce `-du`)
      continue;
    } else if (a.startsWith("-")) {
      throw new Error(`Unknown option: ${a}`);
    } else {
      positional.push(a);
    }
  }

  if (!VALID_FORMATS.has(opts.format)) {
    throw new Error(`Unsupported --format "${opts.format}". Expected text, json, or csv.`);
  }
  if (positional.length !== 2) {
    throw new Error("Two file paths (<fileA> <fileB>) are required. Use --help for usage.");
  }

  return { fileA: positional[0], fileB: positional[1], opts };
}

function formatSheetCell(cell) {
  if (!cell) return "";
  if (cell.f) {
    const cached =
      cell.w !== undefined && cell.w !== ""
        ? String(cell.w)
        : cell.v !== undefined && cell.v !== null
          ? String(cell.v)
          : "";
    return cached !== "" ? `${cached} [=${cell.f}]` : `=${cell.f}`;
  }
  if (cell.w !== undefined) return String(cell.w);
  if (cell.v !== undefined && cell.v !== null) return XLSX.utils.format_cell(cell);
  return "";
}

function readTabularFile(filePath, sheetName) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".xlsx" || ext === ".xlsm" || ext === ".xls" || ext === ".csv") {
    const wb =
      ext === ".csv"
        ? XLSX.read(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""), {
            type: "string",
            cellFormula: true,
          })
        : XLSX.read(fs.readFileSync(filePath), {
            type: "buffer",
            cellFormula: true,
          });
    if (sheetName && !wb.Sheets[sheetName]) {
      throw new Error(`Worksheet "${sheetName}" not found in ${filePath}`);
    }
    const target = sheetName ? sheetName : wb.SheetNames[0];
    if (!target || !wb.Sheets[target]) {
      throw new Error(`No worksheet found in ${filePath}`);
    }
    const ws = wb.Sheets[target];
    const ref = ws["!ref"];
    if (!ref) {
      return { mode: "table", sheet: target, rawHeaders: [], headers: [], rows: [] };
    }
    const range = XLSX.utils.decode_range(ref);
    const rawHeaders = [];
    for (let c = range.s.c; c <= range.e.c; c += 1) {
      const cell = ws[XLSX.utils.encode_cell({ r: range.s.r, c })];
      rawHeaders.push(formatSheetCell(cell));
    }
    const seenHeaderCounts = new Map();
    const headers = rawHeaders.map((h) => {
      const next = (seenHeaderCounts.get(h) ?? 0) + 1;
      seenHeaderCounts.set(h, next);
      return next === 1 ? h : `${h}#${next}`;
    });
    const dataRows = [];
    for (let r = range.s.r + 1; r <= range.e.r; r += 1) {
      const obj = {};
      for (let c = range.s.c; c <= range.e.c; c += 1) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        const header = headers[c - range.s.c];
        if (header !== undefined) {
          obj[header] = formatSheetCell(cell);
        }
      }
      dataRows.push(obj);
    }
    return { mode: "table", sheet: target, rawHeaders, headers, rows: dataRows };
  }
  const text = fs.readFileSync(filePath, "utf8");
  const lines = text.split(/\r?\n/);
  const rows = lines.map((line, idx) => ({ line_no: String(idx + 1), content: line }));
  return { mode: "text", sheet: path.basename(filePath), rawHeaders: ["line_no", "content"], headers: ["line_no", "content"], rows };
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
  validateHeaders(fileLabel, table.rawHeaders ?? table.headers, keys);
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
  const esc = (v) => {
    const raw = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(raw) || /^[\t\r\n ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = ["Key,Status,Column,Left,Right"];
  for (const d of diffs) {
    lines.push([d.key, d.status, d.column, d.left, d.right].map(esc).join(","));
  }
  return `\uFEFF${lines.join("\n")}`;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error("Error:", err?.message || err);
    process.exit(2);
  }

  const { fileA, fileB, opts } = parsed;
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
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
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
