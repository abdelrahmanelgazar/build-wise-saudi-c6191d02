import { readFileSync } from "node:fs";
import * as XLSX from "xlsx";
import { expect, it } from "vitest";
import { matchBoqItemToTemplates } from "@/lib/boq-matching-engine";

const workbookPath = process.env["TAQDIRI_REVIEW_WORKBOOK"];

it.skipIf(!workbookPath)("ranks twenty actual civil BOQ rows without modifying their source", () => {
  const workbook = XLSX.read(readFileSync(workbookPath!), { type: "buffer" });
  const items = workbook.SheetNames.slice(1, 4).flatMap((sheetName) => {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName]!, {
      header: 1,
      blankrows: true,
    });
    return rows.flatMap(([heading, code, unit, description, , , , quantity], index) =>
      typeof code === "string" && /^\d{2}-\d{2}-\d{2}$/.test(code) &&
      typeof unit === "string" && typeof description === "string" &&
      typeof quantity === "number" && quantity > 0
        ? [{
            boqItemId: `${sheetName}:${index + 1}`,
            itemNo: code,
            descriptionAr: description,
            unit,
            parentDescription: typeof heading === "string" ? heading : sheetName,
          }]
        : [],
    );
  }).slice(0, 20);
  expect(items).toHaveLength(20);
  const results = items.map((item) => matchBoqItemToTemplates(item));
  for (const [index, result] of results.entries()) {
    expect(result.descriptionAr).toBe(items[index]!.descriptionAr);
    expect(result.selectedCandidate?.structuralVerdict).not.toBe("incompatible");
  }
  const suggested = results.filter((result) => result.topCandidates.some(
    (candidate) => candidate.structuralVerdict === "compatible" || candidate.structuralVerdict === "adaptable",
  )).length;
  process.stdout.write(`Actual BOQ rows: ${items.length}. Rows with a compatible or adaptable candidate: ${suggested}.\n`);
});
