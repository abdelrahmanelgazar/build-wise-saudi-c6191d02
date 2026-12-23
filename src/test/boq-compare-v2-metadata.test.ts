import { describe, it, expect } from "vitest";
import {
  buildComparisonEmailLink,
  compareWorkbookMetadata,
} from "../modules/boq-compare/engine/workbookMetadataDiff";

describe("Workbook Metadata Diff & Email Export (V2.0 Phase 3/4)", () => {
  it("detects formatting, comments, defined names, and read-only VBA module diffs", () => {
    const diffs = compareWorkbookMetadata(
      {
        fileName: "old.xlsm",
        formats: { A1: { fillHex: "#FFFFFF", bold: false } },
        comments: { B2: "ملاحظة قديمة" },
        definedNames: { TAX_RATE: "0.15" },
        vbaModules: { Module1: "Sub Calc()\nEnd Sub" },
      },
      {
        fileName: "new.xlsm",
        formats: { A1: { fillHex: "#FEF3C7", bold: true } },
        comments: { B2: "ملاحظة محدثة", C3: "تعليق جديد" },
        definedNames: { TAX_RATE: "0.15" },
        vbaModules: { Module1: "Sub Calc()\n  ' updated\nEnd Sub" },
      },
    );

    expect(diffs.filter((d) => d.kind === "format").length).toBe(1);
    expect(diffs.filter((d) => d.kind === "comment").length).toBe(2);
    expect(diffs.filter((d) => d.kind === "defined_name").length).toBe(0);
    expect(diffs.filter((d) => d.kind === "vba_module").length).toBe(1);
  });

  it("builds a properly URL-encoded mailto link for report sharing", () => {
    const url = buildComparisonEmailLink({
      recipient: "estimator@company.sa",
      subject: "تقرير مقارنة المقايسات",
      body: "صافي الفرق: +44,000 ريال",
    });
    expect(url.startsWith("mailto:estimator%40company.sa?subject=")).toBe(true);
    expect(url).toContain("body=");
  });
});
