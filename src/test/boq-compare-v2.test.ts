import { describe, it, expect } from "vitest";
import {
  DEFAULT_COMPARE_CONFIG,
  autoMapColumns,
  buildDiffCsv,
  compareOneToMany,
  computeAllToAllMatrix,
  parsePastedTextToWorkbook,
  parseTextOrXmlToWorkbook,
  runCompareEngine,
} from "../modules/boq-compare";

describe("File Comparison Center V2.0 (Multi-File, XML/TXT, CSV/JSON Export)", () => {
  it("compares 1 reference BOQ against 3 supplier quotes (lowest/highest/equal/missing)", () => {
    const ref = parsePastedTextToWorkbook({
      text: [
        "البند\tالوصف\tالوحدة\tالكمية\tالسعر",
        "S1\tحديد التسليح\tton\t10\t2800",
        "S2\tالخرسانة\tm3\t10\t250",
        "S3\tأعمال الدهانات\tm2\t10\t30",
      ].join("\n"),
      label: "Reference",
    });
    const supA = parsePastedTextToWorkbook({
      text: [
        "البند\tالوصف\tالوحدة\tالكمية\tالسعر",
        "S1\tحديد التسليح\tton\t10\t2700",
        "S2\tالخرسانة\tm3\t10\t265",
        "S3\tأعمال الدهانات\tm2\t10\t28",
      ].join("\n"),
      label: "Supplier A",
    });
    const supB = parsePastedTextToWorkbook({
      text: [
        "البند\tالوصف\tالوحدة\tالكمية\tالسعر",
        "S1\tحديد التسليح\tton\t10\t2950",
        "S2\tالخرسانة\tm3\t10\t240",
      ].join("\n"),
      label: "Supplier B",
    });
    const supC = parsePastedTextToWorkbook({
      text: [
        "البند\tالوصف\tالوحدة\tالكمية\tالسعر",
        "S1\tحديد التسليح\tton\t10\t2800",
        "S2\tالخرسانة\tm3\t10\t235",
        "S3\tأعمال الدهانات\tm2\t10\t35",
      ].join("\n"),
      label: "Supplier C",
    });

    const rows = compareOneToMany({ reference: ref, targets: [supA, supB, supC] });
    const rebar = rows.find((r) => r.key === "S1")!;
    expect(rebar.lowestSource).toBe("Supplier A");
    expect(rebar.lowestValue).toBe(2700);
    expect(rebar.offers.find((o) => o.sourceName === "Supplier A")?.status).toBe("lowest");
    expect(rebar.offers.find((o) => o.sourceName === "Supplier B")?.status).toBe("highest");
    expect(rebar.offers.find((o) => o.sourceName === "Supplier C")?.status).toBe("equal");

    const paint = rows.find((r) => r.key === "S3")!;
    expect(paint.offers.find((o) => o.sourceName === "Supplier B")?.status).toBe("missing");

    const matrix = computeAllToAllMatrix([supA, supB, supC]);
    expect(matrix.length).toBe(3);
    expect(matrix[0]?.sharedKeys).toBe(2);
    expect(matrix[0]?.differentKeys).toBe(2);
  });

  it("parses XML and TXT safely and exports UTF-8 CSV with BOM", () => {
    const xmlWb = parseTextOrXmlToWorkbook({
      text: "<boq><item code='01'>Concrete</item></boq>",
      fileName: "sample.xml",
    });
    expect(xmlWb.sheets[0]?.name).toBe("XML");
    expect(xmlWb.sheets[0]?.rows.length).toBe(1);

    const l = parsePastedTextToWorkbook({ text: "K\tD\tU\tQ\tP\nA\tX\tm\t1\t10" });
    const r = parsePastedTextToWorkbook({ text: "K\tD\tU\tQ\tP\nA\tX\tm\t1\t15" });
    const res = runCompareEngine({
      leftWorkbook: l,
      rightWorkbook: r,
      config: {
        ...DEFAULT_COMPARE_CONFIG,
        leftSheetName: l.sheets[0]!.name,
        rightSheetName: r.sheets[0]!.name,
        columnMappings: autoMapColumns(l.sheets[0]!, r.sheets[0]!),
      },
    });
    const csv = buildDiffCsv(res);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.toLowerCase()).toContain('"a"');
  });
});
