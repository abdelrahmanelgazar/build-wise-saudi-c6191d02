import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

describe("Taqdiri Compare Pro CLI row keys", () => {
  let directory: string;
  const headers = ["Section", "Item Code", "Quantity", "Rate", "Total"];

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "taqdiri-compare-"));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function writeWorkbook(filename: string, rows: (string | number)[][]) {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([headers, ...rows]), "BOQ");
    XLSX.writeFile(workbook, join(directory, filename));
  }

  function compare(...args: string[]) {
    return spawnSync(process.execPath, [
      "scripts/taqdiri-compare-cli.mjs",
      join(directory, "old.xlsx"),
      join(directory, "addendum.xlsx"),
      "--format", "json", ...args,
    ], { encoding: "utf8" });
  }

  it("rejects duplicate item codes and reports the SAR 500 change by section and item code", () => {
    writeWorkbook("old.xlsx", [["Concrete", "001", 10, 100, 1000], ["Steel", "001", 20, 100, 2000]]);
    writeWorkbook("addendum.xlsx", [["Steel", "001", 20, 100, 2000], ["Concrete", "001", 15, 100, 1500]]);
    const report = join(directory, "report.json");
    const duplicate = compare("--key", "Item Code", "--out", report);
    expect(duplicate.status).toBe(2);
    expect(duplicate.stderr).toMatch(/old\.xlsx.*duplicate key 001 at rows 2 and 3/);
    expect(duplicate.stdout).toBe("");
    expect(existsSync(report)).toBe(false);

    const composite = compare("--key", "Section", "--key", "Item Code");
    expect(composite.status).toBe(1);
    const { diffs, totalDiffs } = JSON.parse(composite.stdout);
    expect(totalDiffs).toBe(2);
    expect(diffs).toEqual([
      { key: '["concrete","001"]', status: "modified", column: "Quantity", left: "10", right: "15" },
      { key: '["concrete","001"]', status: "modified", column: "Total", left: "1000", right: "1500" },
    ]);
    expect(Number(diffs[1].right) - Number(diffs[1].left)).toBe(500);
  });

  it("rejects blank parts of a composite key on the addendum side", () => {
    writeWorkbook("old.xlsx", [["Concrete", "001", 10, 100, 1000]]);
    writeWorkbook("addendum.xlsx", [["Concrete", "  ", 15, 100, 1500]]);
    const result = compare("--key", "Section", "--key", "Item Code");
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/addendum\.xlsx.*blank key in column "Item Code" at row 2/);
  });

  it("validates missing headers even when there are no data rows", () => {
    writeWorkbook("old.xlsx", []);
    writeWorkbook("addendum.xlsx", []);
    const result = compare("--key", "Unknown");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('key column "Unknown" must appear exactly once (found 0)');
    expect(compare("--key", "Item Code").status).toBe(0);
  });

  it("rejects normalized duplicate keys on the addendum side", () => {
    writeWorkbook("old.xlsx", [["Concrete", "AB", 10, 100, 1000]]);
    writeWorkbook("addendum.xlsx", [["Concrete", "AB", 15, 100, 1500], ["Steel", " ab ", 20, 100, 2000]]);
    const result = compare("--key", "Item Code");
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/addendum\.xlsx.*duplicate key ab/);
    expect(compare().status).toBe(1);
  });
});
