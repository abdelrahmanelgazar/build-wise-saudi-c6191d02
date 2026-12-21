import { describe, it, expect } from "vitest";
import { scopeRowsByTender, scopeRowsByTenderAndRevision } from "../lib/tender-pricing-scope";

describe("BOQ Revision Scope Isolation (Project -> Tender -> BOQ Revision)", () => {
  const rows = [
    { id: "1", tender_id: null, boq_revision_id: "rev-base-0" },
    { id: "2", tender_id: null, boq_revision_id: "rev-base-1" },
    { id: "3", tender_id: "t-a", boq_revision_id: "rev-a-0" },
    { id: "4", tender_id: "t-a", boq_revision_id: "rev-a-1" },
    { id: "5", tender_id: "t-b", boq_revision_id: "rev-b-0" },
  ];

  it("keeps scopeRowsByTender backward compatible for existing callers", () => {
    expect(scopeRowsByTender(rows, null).map((r) => r.id)).toEqual(["1", "2"]);
    expect(scopeRowsByTender(rows, "t-a").map((r) => r.id)).toEqual(["3", "4"]);
    expect(scopeRowsByTender(rows, "t-b").map((r) => r.id)).toEqual(["5"]);
  });

  it("isolates rows strictly by BOTH tender_id and boq_revision_id", () => {
    expect(scopeRowsByTenderAndRevision(rows, null, "rev-base-0").map((r) => r.id)).toEqual(["1"]);
    expect(scopeRowsByTenderAndRevision(rows, null, "rev-base-1").map((r) => r.id)).toEqual(["2"]);
    expect(scopeRowsByTenderAndRevision(rows, "t-a", "rev-a-0").map((r) => r.id)).toEqual(["3"]);
    expect(scopeRowsByTenderAndRevision(rows, "t-a", "rev-a-1").map((r) => r.id)).toEqual(["4"]);
    // Cross-tender revision request returns empty (zero leakage!)
    expect(scopeRowsByTenderAndRevision(rows, "t-a", "rev-b-0")).toEqual([]);
    // Null revision falls back safely to tender scope
    expect(scopeRowsByTenderAndRevision(rows, "t-a", null).map((r) => r.id)).toEqual(["3", "4"]);
  });
});
