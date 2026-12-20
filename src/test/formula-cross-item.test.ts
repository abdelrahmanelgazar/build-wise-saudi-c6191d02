import { describe, it, expect } from "vitest";
import {
  createScopedCrossItemResolver,
  evaluateWithCrossItemGraph,
  extractCrossItemDependencies,
  type CrossItemSnapshot,
} from "../lib/formula-cross-item-service";

describe("Cross-Item Formula Resolver (Stage 8)", () => {
  const items: CrossItemSnapshot[] = [
    {
      id: "boq-1",
      item_code: "A-101",
      workspace_id: "ws-a",
      project_id: "proj-1",
      quantity: 100,
      unit_price: 250,
    },
    {
      id: "boq-2",
      item_code: "A-102",
      workspace_id: "ws-a",
      project_id: "proj-1",
      quantity: 50,
      unit_price: 400,
    },
    {
      id: "boq-other-ws",
      item_code: "SECRET-01",
      workspace_id: "ws-b",
      project_id: "proj-1",
      unit_price: 9999,
    },
    {
      id: "boq-other-proj",
      item_code: "OTHER-PROJ",
      workspace_id: "ws-a",
      project_id: "proj-2",
      unit_price: 7777,
    },
  ];

  it("extracts cross-item dependencies cleanly", () => {
    expect(extractCrossItemDependencies('=ITEM("A-101","unit_price")+ITEM("a-102","quantity")')).toEqual([
      "ITEM:A-101.unit_price",
      "ITEM:A-102.quantity",
    ]);
  });

  it("allows reading authorized fields within the same workspace & project", () => {
    const res = evaluateWithCrossItemGraph({
      sourceItemKey: "A-102",
      sourceField: "unit_price",
      expression: '=ITEM("A-101","unit_price")*1.2',
      workspaceId: "ws-a",
      projectId: "proj-1",
      items,
    });
    expect(res.ok).toBe(true);
    expect(res.value).toBe(300);
  });

  it("blocks cross-workspace, cross-project, and unauthorized field access", () => {
    const resolver = createScopedCrossItemResolver({
      workspaceId: "ws-a",
      projectId: "proj-1",
      items,
    });
    expect(() => resolver("SECRET-01", "unit_price")).toThrow(/PERMISSION_DENIED/);
    expect(() => resolver("OTHER-PROJ", "unit_price")).toThrow(/PERMISSION_DENIED/);
    expect(() => resolver("A-101", "notes")).toThrow(/PERMISSION_DENIED/);
  });

  it("detects cross-item circular dependencies and refuses evaluation", () => {
    const res = evaluateWithCrossItemGraph({
      sourceItemKey: "A-101",
      sourceField: "unit_price",
      expression: '=ITEM("A-102","unit_price")+10',
      workspaceId: "ws-a",
      projectId: "proj-1",
      items,
      existingDeps: {
        "ITEM:A-102.unit_price": ["ITEM:A-101.unit_price"],
      },
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("CIRCULAR_DEPENDENCY");
  });
});
