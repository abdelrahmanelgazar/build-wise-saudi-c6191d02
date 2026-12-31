import { convertTextToNumbersSafely } from "../modules/boq-compare/engine/hygiene";
import { describe, it, expect } from "vitest";
import {
  DEFAULT_COMPARE_CONFIG,
  autoMapColumns,
  buildDiffTsv,
  compareThreeWayRows,
  deduplicateSheet,
  exportStyledHtmlReport,
  normalizeFormulaToR1C1,
  parsePastedTextToWorkbook,
  removeEmptyRows,
  runCompareEngine,
  trimSheetWhitespace,
} from "../modules/boq-compare";

describe("Unified BOQ Compare & Merge Center (W01–W10, D01–D02)", () => {
  it("W01 & W04: parses pasted TSV preserving leading-zero codes and runs Trim/DelEmpty/Dedup", () => {
    const wb = parsePastedTextToWorkbook({
      text: [
        "رقم البند\tالوصف\tالوحدة\tالكمية\tسعر الوحدة",
        "03.01\t  خرسانة   عادية  \tm3\t100\t250",
        "03.01\tخرسانة عادية\tm3\t100\t250",
        "\t\t\t\t",
      ].join("\n"),
    });
    const raw = wb.sheets[0]!;
    expect(raw.rows[0]?.cells[0]?.kind).toBe("string");
    expect(raw.rows[0]?.cells[0]?.rawValue).toBe("03.01");

    const trimmed = trimSheetWhitespace(raw);
    expect(trimmed.trimmedCells).toBeGreaterThanOrEqual(1);
    const noEmpty = removeEmptyRows(trimmed.sheet);
    expect(noEmpty.sheet.rowCount).toBe(2);
    const dedup = deduplicateSheet(noEmpty.sheet, [0]);
    expect(dedup.removedRows).toBe(1);
    expect(dedup.sheet.rowCount).toBe(1);
  });

  it("W06: normalizes relative R1C1 formulas across shifted rows while preserving absolute anchors", () => {
    const f10 = normalizeFormulaToR1C1("=D10*E10", 9, 5); // F10
    const f12 = normalizeFormulaToR1C1("=D12*E12", 11, 5); // F12
    expect(f10).toBe("=RC[-2]*RC[-1]");
    expect(f12).toBe("=RC[-2]*RC[-1]");
    expect(f10).toBe(f12);

    const abs = normalizeFormulaToR1C1("=D10*$E$1", 9, 5);
    expect(abs).toBe("=RC[-2]*R1C5");
  });

  it("W05 & Domain: detects C35->C40 spec diff, 500->650 qty, 350->375 rate = +68,750 net variance and blocks auto transfer", () => {
    const left = parsePastedTextToWorkbook({
      text: [
        "رقم البند\tبيان الأعمال\tالوحدة\tالكمية\tسعر الوحدة",
        "03.01.05\tتوريد وصب خرسانة مسلحة C35\tm3\t500\t350",
        "03.02.01\tحديد تسليح\tton\t100\t2800",
      ].join("\n"),
    });
    const right = parsePastedTextToWorkbook({
      text: [
        "Item No\tDescription\tUOM\tQty\tUnit Rate",
        "03.01.05\tتوريد وصب خرسانة مسلحة C40\tm3\t650\t375",
        "03.02.01\tحديد تسليح\tton\t120\t2700",
      ].join("\n"),
    });
    const mappings = autoMapColumns(left.sheets[0]!, right.sheets[0]!);
    const res = runCompareEngine({
      leftWorkbook: left,
      rightWorkbook: right,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: left.sheets[0]!.name,
        rightSheetName: right.sheets[0]!.name,
        columnMappings: mappings,
      },
    });
    const concrete = res.groups.find((g) => g.keyValue === "03.01.05")!;
    expect(concrete.rateTransferAllowed).toBe(false);
    expect(concrete.specDiffs.some((d) => d.before === "C35" && d.after === "C40")).toBe(true);
    expect(concrete.netDelta).toBe(68750);

    const iron = res.groups.find((g) => g.keyValue === "03.02.01")!;
    expect(iron.quantityImpact).toBe(56000);
    expect(iron.priceImpact).toBe(-12000);
    expect(iron.netDelta).toBe(44000);
    expect(res.counters.reconciled).toBe(true);

    // W09: exports
    expect(buildDiffTsv(res)).toContain("03.01.05");
    expect(exportStyledHtmlReport(res)).toContain("تقرير مقارنة المقايسات");
  });

  it("D01: detects three-way conflicts (modify-vs-modify, delete-vs-modify, spec-vs-price, agreed)", () => {
    const entries = compareThreeWayRows({
      baseRows: [
        { key: "K1", description: "Same", value: 100 },
        { key: "K2", description: "Agreed", value: 100 },
        { key: "K3", description: "Both mod", value: 100 },
        { key: "K4", description: "Del vs mod", value: 100 },
        { key: "K5", description: "Spec vs price", value: 100, spec: "C35" },
      ],
      companyRows: [
        { key: "K1", description: "Same", value: 100 },
        { key: "K2", description: "Agreed", value: 120 },
        { key: "K3", description: "Both mod", value: 110 },
        { key: "K4", description: "Del vs mod", value: 130 },
        { key: "K5", description: "Spec vs price", value: 115, spec: "C35" },
      ],
      ownerRows: [
        { key: "K1", description: "Same", value: 100 },
        { key: "K2", description: "Agreed", value: 120 },
        { key: "K3", description: "Both mod", value: 140 },
        { key: "K5", description: "Spec vs price", value: 100, spec: "C40" },
      ],
    });
    const byKey = Object.fromEntries(entries.map((e) => [e.key, e.resolution]));
    expect(byKey["K1"]).toBe("unchanged");
    expect(byKey["K2"]).toBe("agreed");
    expect(byKey["K3"]).toBe("conflict_both_modified");
    expect(byKey["K4"]).toBe("conflict_delete_vs_modify");
    expect(byKey["K5"]).toBe("conflict_spec_vs_price");
  });

  it("Performance gate: compares 3,000 rows vs 3,000 rows in under 2,000ms after parse", () => {
    const hdr = "رقم البند\tبيان الأعمال\tالوحدة\tالكمية\tسعر الوحدة";
    const mkLines = (priceOffset: number) =>
      [hdr, ...Array.from({ length: 3000 }, (_, i) => `B-${i + 1}\tعمل إنشائي ${i + 1}\tm3\t10\t${100 + (i % 50) + priceOffset}`)].join("\n");

    const left = parsePastedTextToWorkbook({ text: mkLines(0), label: "L.xlsx" });
    const right = parsePastedTextToWorkbook({ text: mkLines(5), label: "R.xlsx" });
    const mappings = autoMapColumns(left.sheets[0]!, right.sheets[0]!);
    const res = runCompareEngine({
      leftWorkbook: left,
      rightWorkbook: right,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: left.sheets[0]!.name,
        rightSheetName: right.sheets[0]!.name,
        columnMappings: mappings,
      },
    });
    expect(res.counters.totalGroups).toBe(3000);
    expect(res.counters.modifiedRows).toBe(3000);
    expect(res.elapsedMs).toBeLessThan(2000);
  });

  it("Scaling benchmark: compares 5,000 rows and 10,000 rows within budget", () => {
    const hdr = "رقم البند\tبيان الأعمال\tالوحدة\tالكمية\tسعر الوحدة";
    for (const size of [5000, 10000]) {
      const mkLines = (priceOffset: number) =>
        [hdr, ...Array.from({ length: size }, (_, i) => `K-${i + 1}\tبند ${i + 1}\tm3\t5\t${100 + priceOffset}`)].join("\n");
      const left = parsePastedTextToWorkbook({ text: mkLines(0), label: "L.xlsx" });
      const right = parsePastedTextToWorkbook({ text: mkLines(2), label: "R.xlsx" });
      const mappings = autoMapColumns(left.sheets[0]!, right.sheets[0]!);
      const res = runCompareEngine({
        leftWorkbook: left,
        rightWorkbook: right,
        config: {
          ...DEFAULT_COMPARE_CONFIG,
          leftSheetName: left.sheets[0]!.name,
          rightSheetName: right.sheets[0]!.name,
          columnMappings: mappings,
        },
      });
      expect(res.counters.totalGroups).toBe(size);
      expect(res.counters.modifiedRows).toBe(size);
      expect(res.elapsedMs).toBeLessThan(4000);
    }
  });

  it("Identical BOQ with duplicate keys (A.1.1 x3, NEW x3), spaced headers, and missing formula caches reports ZERO diffs", () => {
    const tsv = [
      "I T E M\tD E S C R I P T I O N\tU N I T\tQTY.\tU / RATE\tTOTAL SR.",
      "A.1.1\tExcavation for foundations\tm3\t126\t0\t0",
      "NEW\tDemolition steel RHS 300x200\tLm\t32.1\t0\t0",
      "NEW\tDemolition steel RHS 400x200\tLm\t80.43\t0\t0",
      "\tSub Total for the Above Scope of Works.\t\t\t\t0",
      "A.1.1\tExcavation for foundations\tm3\t116.79\t0\t0",
      "NEW\tDemolition steel RHS 300x200\tLm\t32.1\t0\t0",
      "A.1.1\tExcavation for foundations\tm3\t264.6\t0\t0",
      "\tSub Total for the Above Scope of Works.\t\t\t\t0",
    ].join("\n");

    const left = parsePastedTextToWorkbook({ text: tsv, label: "A_C_D_Left.xlsx" });
    const right = parsePastedTextToWorkbook({ text: tsv, label: "A_C_D_Right.xlsx" });

    // Attach identical formula with missing cached result on both sides
    for (const wb of [left, right]) {
      const row = wb.sheets[0]!.rows[0]!;
      const cell = row.cells[5]!;
      cell.formula = "=E2*D2";
      cell.cachedResultState = "missing";
    }

    const mappings = autoMapColumns(left.sheets[0]!, right.sheets[0]!);
    const res = runCompareEngine({
      leftWorkbook: left,
      rightWorkbook: right,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: left.sheets[0]!.name,
        rightSheetName: right.sheets[0]!.name,
        columnMappings: mappings,
      },
    });

    expect(res.counters.modifiedRows).toBe(0);
    expect(res.counters.addedRows).toBe(0);
    expect(res.counters.deletedRows).toBe(0);
    expect(res.counters.ambiguousRows).toBe(0);
    expect(res.counters.formulaChangedRows).toBe(0);
    expect(res.counters.unchangedRows).toBe(8);
  });

  it("convertTextToNumbersSafely converts numeric strings without stripping leading zeros from BOQ codes", () => {
    const wb = parsePastedTextToWorkbook({
      text: "Code\tQty\tQuoteNo\n03.30.01\t1,250.50\t00001095\n01\t42\t007",
      label: "Hygiene.xlsx",
    });
    const res = convertTextToNumbersSafely(wb.sheets[0]!);
    expect(res.sheet.rows[0]!.cells[0]!.rawValue).toBe("03.30.01");
    expect(res.sheet.rows[0]!.cells[2]!.rawValue).toBe("00001095");
    expect(res.sheet.rows[1]!.cells[0]!.rawValue).toBe("01");
    expect(res.sheet.rows[1]!.cells[2]!.rawValue).toBe("007");
    expect(res.skippedLeadingZeroCells).toBeGreaterThanOrEqual(4);
  });
});
