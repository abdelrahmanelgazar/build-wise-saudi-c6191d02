import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  executeLocalQuery,
  type LocalFilter,
  type LocalQueryRequest,
  type Row,
  type Table,
} from "../../scripts/local-estimation-query";
import { mergeClients } from "@/lib/client-tender-service";
import { estimationClient } from "@/lib/estimation-client";
import * as localDevModule from "@/lib/local-development";
import { restoreProjectBackup, type ProjectBackupSnapshot } from "@/lib/project-backup";
import {
  clearLocalIdempotencyLedgerForTest,
  saveUnifiedResourceAndQuote,
} from "@/lib/quote-document-service";
import {
  archiveCompany,
  clearProjectCreateReceiptsForTest,
  createClientAndLink,
  createCompany,
  createProjectScoped,
  resolveResourcePriceTier,
  updateCompany,
  type WorkspaceClient,
} from "@/lib/workspace-company-service";

function createTestLocalDbClient(options?: {
  userId?: string;
  initialTables?: Partial<Record<Table, Row[]>>;
}) {
  let rawJson = JSON.stringify(options?.initialTables ?? {});
  const userId = options?.userId ?? "11111111-1111-4111-8111-111111111111";
  const read = () => rawJson;
  const write = (next: string) => {
    rawJson = next;
  };

  class TestQueryBuilder {
    private filters: LocalFilter[] = [];
    private orders: { column: string; ascending?: boolean; nullsFirst?: boolean }[] = [];
    private operation: LocalQueryRequest["operation"] = "read";
    private values: Row[] = [];
    private conflict: string[] = [];
    private columns: string | undefined;
    private head = false;
    private count = false;
    private cardinality: LocalQueryRequest["cardinality"] = "many";

    constructor(private readonly table: Table) {}

    select(columns = "*", opts?: { head?: boolean; count?: string }) {
      this.columns = columns;
      this.head = !!opts?.head;
      this.count = !!opts?.count;
      return this;
    }

    eq(column: string, value: unknown) {
      this.filters.push([column, value]);
      return this;
    }

    neq(column: string, value: unknown) {
      this.filters.push([column, "neq", value]);
      return this;
    }

    is(column: string, value: unknown) {
      this.filters.push([column, "is", value]);
      return this;
    }

    in(column: string, values: unknown[]) {
      this.filters.push([column, "in", values]);
      return this;
    }

    order(column: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) {
      this.orders.push({ column, ...opts });
      return this;
    }

    insert(values: Row | Row[]) {
      this.operation = "insert";
      this.values = Array.isArray(values) ? values : [values];
      return this;
    }

    upsert(values: Row | Row[], opts: { onConflict: string }) {
      this.insert(values);
      this.operation = "upsert";
      this.conflict = opts.onConflict.split(",");
      return this;
    }

    update(values: Row) {
      this.operation = "update";
      this.values = [values];
      return this;
    }

    delete() {
      this.operation = "delete";
      return this;
    }

    single() {
      this.cardinality = "single";
      return this;
    }

    maybeSingle() {
      this.cardinality = "optional";
      return this;
    }

    then<T>(
      resolve: (res: { data: any; count: number | null; error: any }) => T,
      reject?: (err: unknown) => T,
    ) {
      return Promise.resolve(
        executeLocalQuery(
          {
            table: this.table,
            filters: this.filters,
            orders: this.orders,
            operation: this.operation,
            values: this.values,
            conflict: this.conflict,
            ...(this.columns === undefined ? {} : { columns: this.columns }),
            head: this.head,
            count: this.count,
            cardinality: this.cardinality,
          },
          read,
          write,
        ),
      ).then(resolve, reject);
    }
  }

  return {
    auth: {
      async getUser() {
        return { data: { user: { id: userId } }, error: null };
      },
    },
    from(table: Table) {
      return new TestQueryBuilder(table);
    },
    getTables(): Partial<Record<Table, Row[]>> {
      return JSON.parse(rawJson);
    },
  } as unknown as WorkspaceClient & {
    getTables: () => Partial<Record<Table, Row[]>>;
  };
}

describe("Gate 2 Challenger Regression Suite: DB/RLS, Local Store & 3-Tier Pricing", () => {
  beforeEach(() => {
    clearProjectCreateReceiptsForTest();
    clearLocalIdempotencyLedgerForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects whitespace/empty names, handles local store filters (.is/.in/.neq), and enforces ON DELETE RESTRICT after archiving", async () => {
    const wsId = "ws-boundary";
    const userId = "user-boundary";
    const db = createTestLocalDbClient({
      userId,
      initialTables: {
        workspaces: [{ id: wsId, name: "مساحة", owner_user_id: userId }],
      },
    });

    await expect(createCompany({ workspaceId: wsId, name: "   \t\n " }, { client: db })).rejects.toThrow(
      "VALIDATION_FAILED",
    );
    const comp = await createCompany({ workspaceId: wsId, name: "شركة أ" }, { client: db });
    await expect(updateCompany(comp.id, { name: "   " }, { client: db })).rejects.toThrow("VALIDATION_FAILED");
    await expect(
      createClientAndLink({ workspaceId: wsId, companyId: comp.id, name: "   " }, { client: db }),
    ).rejects.toThrow("VALIDATION_FAILED");

    const { client, link } = await createClientAndLink(
      { workspaceId: wsId, companyId: comp.id, name: "عميل 1" },
      { client: db },
    );
    const proj = await createProjectScoped(
      {
        workspaceId: wsId,
        companyId: comp.id,
        clientId: client.id,
        companyClientLinkId: link.id,
        name: "مشروع 1",
      },
      { client: db },
    );

    await (db as any).from("resources").insert({
      id: "res-1",
      workspace_id: wsId,
      company_id: comp.id,
      user_id: userId,
      name_ar: "رمل",
      unit: "م3",
      unit_price: 55,
    });

    // LocalQuery .is / .in / .neq operators
    const nonArchived = await (db as any).from("companies").select("*").is("archived_at", null);
    expect(nonArchived.data).toHaveLength(1);
    const emptyIn = await (db as any).from("companies").select("*").in("id", []);
    expect(emptyIn.data).toHaveLength(0);
    const neqProj = await (db as any).from("projects").select("*").neq("id", "other");
    expect(neqProj.data).toHaveLength(1);
    expect(neqProj.data[0].id).toBe(proj["id"]);

    // Soft-archiving preserves resources.company_id and hard delete remains blocked by ON DELETE RESTRICT
    await archiveCompany(comp.id, { client: db });
    const archivedRes = db.getTables().resources?.find((r) => r["id"] === "res-1");
    expect(archivedRes?.["company_id"]).toBe(comp.id);

    const hardDel = await (db as any).from("companies").delete().eq("id", comp.id);
    expect(String(hardDel.error?.message ?? hardDel.error)).toContain("ON DELETE RESTRICT");
  });

  it("falls through unit_price <= 0 and null across Tier 2 -> Tier 3 -> Tier 4 needs_pricing", () => {
    const wsId = "ws-tier";
    const compId = "comp-tier";
    const resources = [
      { id: "r-c-0", workspace_id: wsId, company_id: compId, project_id: null, code: "R1", name_ar: "رمل", unit: "م3", unit_price: 0 },
      { id: "r-c-neg", workspace_id: wsId, company_id: compId, project_id: null, code: "R2", name_ar: "بحص", unit: "م3", unit_price: -20 },
      { id: "r-ws-1", workspace_id: wsId, company_id: null, project_id: null, code: "R1", name_ar: "رمل", unit: "م3", unit_price: 70 },
      { id: "r-ws-2", workspace_id: wsId, company_id: null, project_id: null, code: "R2", name_ar: "بحص", unit: "م3", unit_price: 0 },
    ];

    const fallthroughToWs = resolveResourcePriceTier({
      resource: { code: "R1", name_ar: "رمل", unit: "م3" },
      companyId: compId,
      workspaceId: wsId,
      resources,
    });
    expect(fallthroughToWs.tier).toBe("workspace_base");
    expect(fallthroughToWs.unitPrice).toBe(70);

    const fallthroughToNeedsPricing = resolveResourcePriceTier({
      resource: { code: "R2", name_ar: "بحص", unit: "م3" },
      companyId: compId,
      workspaceId: wsId,
      resources,
    });
    expect(fallthroughToNeedsPricing.tier).toBe("needs_pricing");
    expect(fallthroughToNeedsPricing.unitPrice).toBeNull();
  });

  it("REGRESSION: resolveResourcePriceTier matches active company supplier quote & PA items even when resource has code", () => {
    const wsId = "ws-quote-code";
    const compA = "comp-a";
    const resolvedFromQuote = resolveResourcePriceTier({
      resource: { code: "PUMP-01", name_ar: "مضخة خرسانة", unit: "م3" },
      companyId: compA,
      workspaceId: wsId,
      supplierQuotes: [{ id: "sq-1", company_id: compA, status: "quoted", validity_date: "2099-01-01" }],
      supplierQuoteItems: [
        { id: "sqi-1", quote_id: "sq-1", specification: "مضخة خرسانة", pricing_unit: "م3", unit_price: 45 },
      ],
    });
    expect(resolvedFromQuote.tier).toBe("company_custom");
    expect(resolvedFromQuote.unitPrice).toBe(45);

    const resolvedFromPa = resolveResourcePriceTier({
      resource: { code: "CONC-40", name_ar: "خرسانة C40", unit: "م3" },
      projectId: "proj-1",
      companyId: compA,
      workspaceId: wsId,
      paItems: [
        { id: "pa-1", project_id: "proj-1", description_ar: "خرسانة C40", unit: "م3", unit_price: 260 },
      ],
    });
    expect(resolvedFromPa.tier).toBe("project_rate");
    expect(resolvedFromPa.unitPrice).toBe(260);
  });

  it("REGRESSION: frozen revisions (approved/submitted/archived) never pull live Tier 2/Tier 3 catalog rates when frozen rate is unset", () => {
    const wsId = "ws-frozen";
    const compA = "comp-a";
    for (const state of ["approved", "submitted", "archived"] as const) {
      const resolved = resolveResourcePriceTier({
        resource: { code: "C40", name_ar: "خرسانة C40", unit: "م3", unit_price: null },
        projectId: "proj-1",
        companyId: compA,
        workspaceId: wsId,
        projectBoqRevisionState: state,
        frozenRevisionUnitPrice: null,
        resources: [
          {
            id: "r-live",
            workspace_id: wsId,
            company_id: compA,
            project_id: null,
            code: "C40",
            name_ar: "خرسانة C40",
            unit: "م3",
            unit_price: 300,
          },
        ],
      });
      expect(resolved.tier).toBe("needs_pricing");
      expect(resolved.unitPrice).toBeNull();
    }
  });

  it("REGRESSION: mergeClients rejects self-merge (sourceId === targetId) instead of archiving the client", async () => {
    const wsId = "ws-self-merge";
    const userId = "user-self-merge";
    const db = createTestLocalDbClient({
      userId,
      initialTables: {
        workspaces: [{ id: wsId, name: "مساحة", owner_user_id: userId }],
      },
    });
    const comp = await createCompany({ workspaceId: wsId, name: "شركة" }, { client: db });
    const { client } = await createClientAndLink(
      { workspaceId: wsId, companyId: comp.id, name: "عميل" },
      { client: db },
    );
    vi.spyOn(estimationClient, "from").mockImplementation((t: any) => (db as any).from(t));

    await expect(mergeClients(client.id, client.id, "self-merge")).rejects.toThrow();
  });

  it("REGRESSION: saveUnifiedResourceAndQuote rejects explicit cross-company companyId in local mode", async () => {
    const wsId = "ws-quote-cross";
    const userId = "user-quote-cross";
    const db = createTestLocalDbClient({
      userId,
      initialTables: {
        workspaces: [{ id: wsId, name: "مساحة", owner_user_id: userId }],
      },
    });
    const compA = await createCompany({ workspaceId: wsId, name: "شركة A" }, { client: db });
    const compB = await createCompany({ workspaceId: wsId, name: "شركة B" }, { client: db });
    const { client: cliA, link: linkA } = await createClientAndLink(
      { workspaceId: wsId, companyId: compA.id, name: "عميل A" },
      { client: db },
    );
    const projA = await createProjectScoped(
      {
        workspaceId: wsId,
        companyId: compA.id,
        clientId: cliA.id,
        companyClientLinkId: linkA.id,
        name: "مشروع A",
      },
      { client: db },
    );

    vi.spyOn(localDevModule, "isLocalDevelopment").mockReturnValue(true);
    vi.spyOn(estimationClient, "from").mockImplementation((t: any) => (db as any).from(t));

    await expect(
      saveUnifiedResourceAndQuote({
        projectId: String(projA["id"]),
        workspaceId: wsId,
        companyId: compB.id,
        userId,
        idempotencyKey: "cross-comp-quote-1",
        quote: { supplierName: "مورد" },
        items: [
          {
            id: "line-1",
            decision: "approved",
            specification: "خرسانة",
            pricingUnit: "م3",
            resourceType: "material",
            packSize: 1,
            packPrice: 200,
            originalUnitPrice: 200,
            taxBasis: "excluded",
            evidence: { pageNumber: 1, cellRef: "A1", rawText: "خرسانة 200" },
          },
        ],
      }),
    ).rejects.toThrow("CROSS_COMPANY");
  });

  it("REGRESSION: restoreProjectBackup rejects cross-company link mismatch & cross-workspace target company", async () => {
    const ws1 = "ws-1";
    const ws2 = "ws-2";
    const userId = "user-backup";
    const db = createTestLocalDbClient({
      userId,
      initialTables: {
        workspaces: [
          { id: ws1, name: "ws1", owner_user_id: userId },
          { id: ws2, name: "ws2", owner_user_id: userId },
        ],
      },
    });
    const compA = await createCompany({ workspaceId: ws1, name: "شركة A" }, { client: db });
    const compB = await createCompany({ workspaceId: ws2, name: "شركة B" }, { client: db });
    const { client: cliA, link: linkA } = await createClientAndLink(
      { workspaceId: ws1, companyId: compA.id, name: "عميل A" },
      { client: db },
    );
    const { client: cliB } = await createClientAndLink(
      { workspaceId: ws2, companyId: compB.id, name: "عميل B" },
      { client: db },
    );

    const snap: ProjectBackupSnapshot = {
      version: "2.1.0",
      exported_at: new Date().toISOString(),
      project: {
        id: "proj-orig",
        workspace_id: ws1,
        user_id: userId,
        company_id: compA.id,
        client_id: cliA.id,
        company_client_link_id: linkA.id,
        name: "مشروع أ",
      },
      boq_items: [],
      price_analysis_items: [],
      price_analysis_markup: [],
      resources: [],
      metadata: { totalItems: 0, totalAnalyses: 0, estimatedValue: 0 },
    };

    await expect(
      restoreProjectBackup(snap, {
        mode: "clone_as_new",
        targetCompanyId: compB.id,
        targetClientId: cliB.id,
        targetCompanyClientLinkId: linkA.id,
        client: db as unknown as typeof estimationClient,
      }),
    ).rejects.toThrow();
  });

  it("REGRESSION: migration 000033 resources_insert_scoped must not allow company-scoped guests to insert workspace base resources", () => {
    const sql33 = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase/migrations/20261225000033_freelance_multi_company_workspace.sql",
      ),
      "utf8",
    );
    const match = sql33.match(
      /CREATE POLICY resources_insert_scoped ON public\.resources[\s\S]*?;/i,
    );
    expect(match).not.toBeNull();
    // Base workspace catalog writes (ELSE branch when company_id IS NULL AND project_id IS NULL)
    // must require can_create_company_in_workspace, NOT has_active_workspace_access (which includes company-scoped guests).
    expect(match![0]).not.toMatch(/ELSE[\s\S]*?has_active_workspace_access/i);
  });
});
