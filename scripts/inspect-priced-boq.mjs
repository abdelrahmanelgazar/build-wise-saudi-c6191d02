import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as XLSX from "xlsx";

const [ownerPath, pricedPath] = process.argv.slice(2);
if (!ownerPath || !pricedPath)
  throw new Error("Usage: node scripts/inspect-priced-boq.mjs owner.xlsx priced.xlsx");
function load(path) {
  const bytes = readFileSync(path);
  return {
    hash: createHash("sha256").update(bytes).digest("hex"),
    book: XLSX.read(bytes, { type: "buffer" }),
  };
}
const owner = load(ownerPath),
  priced = load(pricedPath);
const norm = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
const headers = new Map(
  Object.entries({
    material: "material",
    "acc.": "accessories",
    rft: "reinforcement",
    "transp. and other": "transport_or_other",
    "sub.": "subcontract",
    total: "direct",
    "total * overhead": "sellingRate",
    "company mark-up": "factor",
    cost: "directAmount",
    price: "sellingAmount",
    "true or false": "check",
  }),
);
const sheets = [];
for (const name of owner.book.SheetNames) {
  const original = owner.book.Sheets[name],
    sheet = priced.book.Sheets[name];
  const report = { name, status: "no-recognized-table", items: [] };
  sheets.push(report);
  if (!sheet) {
    report.status = "sheet-missing";
    continue;
  }
  const cells = Object.entries(sheet).filter(([address]) => /^[A-Z]+\d+$/.test(address));
  const header = cells.find(([, cell]) => norm(cell.v) === "company mark-up");
  if (!header) continue;
  const headerRow = XLSX.utils.decode_cell(header[0]).r;
  const columns = new Map(),
    roles = {};
  for (const [address, cell] of cells) {
    const pos = XLSX.utils.decode_cell(address);
    if (pos.r !== headerRow) continue;
    const label = norm(cell.v),
      key = headers.get(label);
    if (key) columns.set(key, XLSX.utils.encode_col(pos.c));
    if (/\bitem$/.test(label)) roles.code = XLSX.utils.encode_col(pos.c);
    if (/\bqty$/.test(label)) roles.qty = XLSX.utils.encode_col(pos.c);
    if (/\bunit$/.test(label)) roles.unit = XLSX.utils.encode_col(pos.c);
    if (/item description/.test(label)) roles.description = XLSX.utils.encode_col(pos.c);
  }
  if (!roles.code || !roles.qty || !columns.has("direct")) continue;
  report.status = "recognized";
  report.columns = Object.fromEntries(columns);
  for (const [address, cell] of cells) {
    const match = /^([A-Z]+)(\d+)$/.exec(address);
    if (match[1] !== roles.code || !cell.v || Number(match[2]) <= headerRow + 1) continue;
    const row = match[2],
      rawQty = sheet[roles.qty + row]?.v;
    const quantity =
      typeof rawQty === "string" && /^\d+(?:,\d{3})*(?:\.\d+)?$/.test(rawQty.trim())
        ? Number(rawQty.replaceAll(",", ""))
        : rawQty;
    if (typeof quantity !== "number") continue;
    const flags = [];
    if (
      [roles.code, roles.unit, roles.description, roles.qty]
        .filter(Boolean)
        .some((col) => norm(original[col + row]?.v) !== norm(sheet[col + row]?.v))
    )
      flags.push("owner-row-changed");
    const fields = {};
    const sourceSheets = new Set();
    for (const [role, col] of columns) {
      const ref = col + row,
        c = sheet[ref];
      if (!c || c.v == null) continue;
      fields[role] = { ref, value: c.v, formula: c.f ?? null };
      for (const hit of String(c.f ?? "").matchAll(/'((?:[^']|'')+)'!\$?[A-Z]+\$?\d+/g))
        sourceSheets.add(hit[1].replaceAll("''", "'"));
    }
    const resources = [];
    for (const source of sourceSheets) {
      const detail = priced.book.Sheets[source];
      if (!detail) continue;
      for (const [ref, seq] of Object.entries(detail)) {
        if (!/^A\d+$/.test(ref) || !/^\d+\.\d+\.\d+$/.test(String(seq.v))) continue;
        const n = ref.slice(1),
          value = (col) => detail[col + n]?.v;
        if (
          typeof value("D") !== "number" ||
          typeof value("E") !== "number" ||
          typeof value("F") !== "number"
        )
          continue;
        resources.push({
          source,
          ref,
          description: value("B"),
          unit: value("C"),
          quantity: value("D"),
          rate: value("E"),
          amount: value("F"),
          amountFormula: detail["F" + n]?.f ?? null,
        });
      }
    }
    const direct = fields.direct?.value;
    if (typeof direct !== "number") flags.push("direct-unresolved");
    if (
      resources.length &&
      Math.abs(resources.reduce((sum, r) => sum + r.amount, 0) - direct) > 0.01
    )
      flags.push("detail-needs-reconciliation");
    if (
      typeof direct === "number" &&
      typeof fields.directAmount?.value === "number" &&
      Math.abs(direct * quantity - fields.directAmount.value) > 0.01
    )
      flags.push("direct-amount-difference");
    if (fields.check?.value === false) flags.push("source-check-failed");
    const status = flags.length ? "review" : resources.length ? "detail-candidate" : "summary-only";
    report.items.push({
      status,
      code: cell.v,
      row: Number(row),
      quantity,
      unit: sheet[roles.unit + row]?.v,
      fields,
      resources,
      flags,
    });
  }
}
console.log(
  JSON.stringify(
    {
      ownerHash: owner.hash,
      pricedHash: priced.hash,
      extraSheets: priced.book.SheetNames.filter((n) => !owner.book.SheetNames.includes(n)),
      sheets,
    },
    null,
    2,
  ),
);
