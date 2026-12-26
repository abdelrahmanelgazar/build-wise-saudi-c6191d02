import fs from "node:fs";
import path from "node:path";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeLocalQuery, type LocalFilter, type LocalQueryRequest, type Row, type Table } from "../../scripts/local-estimation-query";
import {
  clearActiveWorkspaceContext,
  getActiveCompanyId,
  setActiveCompanyId,
  setActiveProjectId,
  setActiveRevisionId,
  setActiveTenderId,
  switchActiveCompany,
  useActiveProjectId,
  useActiveRevisionId,
  useActiveTenderId,
} from "@/lib/active-project";
import { fetchClientsWithStats, mergeClients } from "@/lib/client-tender-service";
import { estimationClient } from "@/lib/estimation-client";
import * as localDevModule from "@/lib/local-development";
import { exportProjectBackup, restoreProjectBackup, type ProjectBackupSnapshot } from "@/lib/project-backup";
import {
  clearLocalIdempotencyLedgerForTest,
  saveUnifiedResourceAndQuote,
} from "@/lib/quote-document-service";
import { LanguageProvider } from "@/lib/i18n";
import { THEME_STORAGE_KEY, ThemeProvider, useTheme } from "@/lib/theme";
import {
  clearNewSearchParam,
  openNewClientCommand,
  openNewCompanyCommand,
  openNewProjectCommand,
  subscribeWorkspaceCommand,
} from "@/lib/workspace-nav-commands";
import { ProjectFormDialog } from "@/components/workspace/project-form-dialog";
import { ContextBar, shouldShowContextBar } from "@/components/workspace/context-bar";
import {
  archiveCompany,
  buildResourceMatchKey,
  clearProjectCreateReceiptsForTest,
  createClientAndLink,
  createCompany,
  createProjectScoped,
  findDuplicateClientsInWorkspace,
  isRevisionFrozen,
  linkExistingClientToCompany,
  linkLegacyProject,
  listAuthorizedCompanies,
  listCompanyClientLinks,
  listOrphanLegacyClients,
  listUnlinkedLegacyProjects,
  resolveActiveWorkspaceContext,
  resolveResourcePriceTier,
  type WorkspaceClient,
} from "@/lib/workspace-company-service";

vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-router")>(
    "@tanstack/react-router",
  );
  return {
    ...actual,
    Link: ({
      to,
      children,
      ...rest
    }: {
      to?: string;
      children?: React.ReactNode;
      [key: string]: unknown;
    }) =>
      React.createElement(
        "a",
        { href: typeof to === "string" ? to : "#", ...(rest as Record<string, unknown>) },
        children,
      ),
  };
});

function createTestLocalDbClient(options?: {
  userId?: string;
  initialTables?: Partial<Record<Table, Row[]>>;
  rpcHandler?: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  delayTables?: Partial<Record<Table, number>>;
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
      const delayMs = options?.delayTables?.[this.table] ?? 0;
      const run = async () => {
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        return executeLocalQuery(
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
        );
      };
      return run().then(resolve, reject);
    }
  }

  const client = {
    auth: {
      async getUser() {
        return { data: { user: { id: userId } }, error: null };
      },
    },
    from(table: Table) {
      return new TestQueryBuilder(table);
    },
    ...(options?.rpcHandler ? { rpc: options.rpcHandler } : {}),
    getTables(): Partial<Record<Table, Row[]>> {
      return JSON.parse(rawJson);
    },
  };

  return client as unknown as WorkspaceClient & {
    getTables: () => Partial<Record<Table, Row[]>>;
    rpc?: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  };
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "test") continue;
      out.push(...collectSourceFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function ensureWindowLocalStorage() {
  if (
    typeof window !== "undefined" &&
    (!window.localStorage || typeof window.localStorage.getItem !== "function")
  ) {
    const store = new Map<string, string>();
    const memoryStorage: Storage = {
      get length() {
        return store.size;
      },
      clear() {
        store.clear();
      },
      getItem(key: string) {
        return store.has(key) ? store.get(key)! : null;
      },
      key(index: number) {
        return Array.from(store.keys())[index] ?? null;
      },
      removeItem(key: string) {
        store.delete(key);
      },
      setItem(key: string, value: string) {
        store.set(key, String(value));
      },
    };
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      writable: true,
      value: memoryStorage,
    });
  }
}

describe("Freelance Multi-Company Workspace Acceptance Suite (M1 + M2)", () => {
  beforeEach(() => {
    ensureWindowLocalStorage();
    clearActiveWorkspaceContext();
    clearProjectCreateReceiptsForTest();
    clearLocalIdempotencyLedgerForTest();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    clearActiveWorkspaceContext();
    if (typeof document !== "undefined") {
      document.documentElement.classList.remove("dark");
      document.documentElement.style.colorScheme = "";
    }
  });

  describe("1. SQL Migrations (000033 & 000034) Critical Security & Integrity Invariants", () => {
    const mig33Path = path.resolve(
      process.cwd(),
      "supabase/migrations/20261225000033_freelance_multi_company_workspace.sql",
    );
    const mig34Path = path.resolve(
      process.cwd(),
      "supabase/migrations/20261225000034_legacy_linking_verification_and_constraints.sql",
    );
    const sql33 = fs.readFileSync(mig33Path, "utf8");
    const sql34 = fs.readFileSync(mig34Path, "utf8");

    it("creates explicit per-operation RLS policies with zero FOR ALL or USING (true) in 000033/000034", () => {
      const stripSqlComments = (sql: string) =>
        sql.replace(/--[^\r\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
      const clean33 = stripSqlComments(sql33);
      const clean34 = stripSqlComments(sql34);

      expect(clean33).not.toMatch(/CREATE\s+POLICY[^;]*?\bFOR\s+ALL\b/i);
      expect(clean33).not.toMatch(/CREATE\s+POLICY[^;]*?USING\s*\(\s*true\s*\)/i);
      expect(clean34).not.toMatch(/CREATE\s+POLICY[^;]*?\bFOR\s+ALL\b/i);

      const scopedTables = [
        "workspaces",
        "workspace_memberships",
        "companies",
        "clients",
        "company_client_links",
        "projects",
        "resources",
        "supplier_quotes",
        "supplier_quote_items",
        "tenders",
        "tender_submissions",
        "boq_items",
        "price_analysis_items",
        "price_analysis_markup",
        "project_files",
      ];

      for (const table of scopedTables) {
        expect(sql33).toMatch(new RegExp(`ON\\s+public\\.${table}\\s+FOR\\s+SELECT`, "i"));
        expect(sql33).toMatch(new RegExp(`ON\\s+public\\.${table}\\s+FOR\\s+INSERT`, "i"));
        expect(sql33).toMatch(new RegExp(`ON\\s+public\\.${table}\\s+FOR\\s+UPDATE`, "i"));
        expect(sql33).toMatch(new RegExp(`ON\\s+public\\.${table}\\s+FOR\\s+DELETE`, "i"));
      }

      // Legacy overlapping FOR ALL / USING(true) policies must be explicitly dropped
      expect(sql33).toContain("DROP POLICY IF EXISTS companies_data_admin_write ON public.companies");
      expect(sql33).toContain("DROP POLICY IF EXISTS companies_workspace_read ON public.companies");
      expect(sql33).toContain("DROP POLICY IF EXISTS clients_authenticated_rw ON public.clients");
      expect(sql33).toContain("DROP POLICY IF EXISTS supplier_quote_items_scoped_all ON public.supplier_quote_items");
    });

    it("prevents price bleed on company deletion via ON DELETE RESTRICT + archived_at (zero ON DELETE SET NULL on tenant/price links)", () => {
      const clean33 = sql33.replace(/--[^\r\n]*/g, "");
      // Only legacy_migration_audit audit columns may use ON DELETE SET NULL; tenant/price FKs must NEVER
      expect(clean33).not.toMatch(/company_id\s+uuid\s+REFERENCES[^;]*?\bON\s+DELETE\s+SET\s+NULL\b/i);
      expect(clean33).not.toMatch(/client_id\s+uuid\s+REFERENCES[^;]*?\bON\s+DELETE\s+SET\s+NULL\b/i);
      expect(clean33).not.toMatch(/company_client_link_id\s+uuid\s+REFERENCES[^;]*?\bON\s+DELETE\s+SET\s+NULL\b/i);
      expect(sql33).toMatch(/public\.resources[\s\S]*?company_id\s+uuid\s+REFERENCES\s+public\.companies\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
      expect(sql33).toMatch(/public\.supplier_quotes[\s\S]*?company_id\s+uuid\s+REFERENCES\s+public\.companies\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
      expect(sql33).toContain("ADD COLUMN IF NOT EXISTS archived_at timestamptz");
      expect(sql33).toContain("CREATE OR REPLACE FUNCTION public.archive_company_atomic");
      expect(sql33).toContain("FOREIGN KEY (company_client_link_id, company_id, client_id)");
    });

    it("locks workspace_id immutable on UPDATE across tenant tables", () => {
      expect(sql33).toContain("CREATE OR REPLACE FUNCTION public.lock_workspace_id_immutable()");
      for (const trg of [
        "trg_lock_companies_workspace_id",
        "trg_lock_clients_workspace_id",
        "trg_lock_ccl_workspace_id",
        "trg_lock_projects_workspace_id",
        "trg_lock_resources_workspace_id",
        "trg_lock_supplier_quotes_workspace_id",
      ]) {
        expect(sql33).toContain(trg);
      }
    });

    it("supports newly activated independent engineers with 0 company_access rows and explicit workspace ownership", () => {
      expect(sql33).toContain("CREATE TABLE IF NOT EXISTS private.workspace_memberships");
      expect(sql33).toContain("REVOKE ALL ON TABLE private.workspace_memberships FROM PUBLIC, anon, authenticated;");
      expect(sql33).toContain("CREATE OR REPLACE FUNCTION public.get_or_bootstrap_my_workspace()");
      expect(sql33).toContain("CREATE OR REPLACE FUNCTION public.can_create_company_in_workspace");
      expect(sql33).toContain("SELECT public.can_access_company(_user_id, _company_id, false);");

      // Explicit ownership rule: multi-admin conflict leaves owner_user_id NULL instead of promoting data_admin
      expect(sql33).toMatch(/WHEN[\s\S]*?m\.role\s*=\s*'data_admin'[\s\S]*?<=\s*1[\s\S]*?ELSE\s+NULL/i);
      expect(sql33).not.toMatch(/MIN\s*\(\s*m\.user_id/i);
    });

    it("implements 4-stage legacy migration audit, trigger editability on unlinked rows, and final verification lock", () => {
      expect(sql33).toContain("CREATE TABLE IF NOT EXISTS public.legacy_migration_audit");
      expect(sql33).toContain("CREATE OR REPLACE FUNCTION public.enforce_project_company_client_link()");
      expect(sql33).toContain("NEW.company_id IS NOT DISTINCT FROM OLD.company_id");
      expect(sql33).toContain("CREATE OR REPLACE FUNCTION public.link_legacy_project_atomic");

      expect(sql34).toContain("CREATE OR REPLACE FUNCTION public.get_legacy_linking_status");
      expect(sql34).toContain("ready_for_strict_constraints");
      expect(sql34).toContain("CREATE OR REPLACE FUNCTION public.finalize_legacy_project_constraints()");
      expect(sql34).toContain("FINALIZE_BLOCKED:");
      expect(sql34).toContain("ALTER COLUMN company_id SET NOT NULL");
    });
  });

  describe("2. Strict Multi-Company Isolation & Shared Client Support", () => {
    it("isolates same client/project names across two companies and scopes fetchClientsWithStats", async () => {
      const wsId = "ws-freelance-1";
      const userId = "user-eng-1";
      const db = createTestLocalDbClient({
        userId,
        initialTables: {
          workspaces: [{ id: wsId, name: "مكتب المهندس", owner_user_id: userId, mode: "freelance" }],
        },
      });

      const compA = await createCompany({ workspaceId: wsId, name: "شركة العالمية", code: "ALAMIYA" }, { client: db });
      const compB = await createCompany({ workspaceId: wsId, name: "شركة أوتاد الفهد", code: "AWTAD" }, { client: db });

      // Duplicate active company name in same workspace is rejected
      await expect(
        createCompany({ workspaceId: wsId, name: "  شركة العالمية " }, { client: db }),
      ).rejects.toThrow("DUPLICATE_COMPANY");

      // Each company can independently create a client & project with identical names
      const resA = await createClientAndLink(
        { workspaceId: wsId, companyId: compA.id, name: "وزارة الصحة", code: "MOH-A", type: "government" },
        { client: db },
      );
      const resB = await createClientAndLink(
        { workspaceId: wsId, companyId: compB.id, name: "وزارة الصحة", code: "MOH-B", type: "government" },
        { client: db },
      );

      expect(resA.client.id).not.toBe(resB.client.id);
      expect(resA.link.id).not.toBe(resB.link.id);

      const projA = await createProjectScoped(
        {
          workspaceId: wsId,
          companyId: compA.id,
          clientId: resA.client.id,
          companyClientLinkId: resA.link.id,
          name: "مشروع مبنى إداري",
          estimatedValue: 1_000_000,
        },
        { client: db },
      );
      const projB = await createProjectScoped(
        {
          workspaceId: wsId,
          companyId: compB.id,
          clientId: resB.client.id,
          companyClientLinkId: resB.link.id,
          name: "مشروع مبنى إداري",
          estimatedValue: 2_500_000,
        },
        { client: db },
      );

      expect(projA["id"]).not.toBe(projB["id"]);
      expect(projA["company_id"]).toBe(compA.id);
      expect(projB["company_id"]).toBe(compB.id);

      // Duplicate detection finds same-name client across companies in the workspace
      const dupsForB = await findDuplicateClientsInWorkspace("وزارة الصحة", {
        workspaceId: wsId,
        excludeCompanyId: compB.id,
        client: db,
      });
      expect(dupsForB.length).toBe(2);
      expect(dupsForB.some((d) => d.id === resA.client.id && !d.isLinkedToTargetCompany)).toBe(true);

      // Wire estimationClient to the same store so client-tender-service sees the exact rows
      vi.spyOn(estimationClient, "from").mockImplementation((table: any) => (db as any).from(table));

      const statsA = await fetchClientsWithStats({ workspaceId: wsId, companyId: compA.id });
      expect(statsA).toHaveLength(1);
      expect(statsA[0]!.id).toBe(resA.client.id);
      expect(statsA[0]!.projects_count).toBe(1);
      expect(statsA[0]!.total_value).toBe(1_000_000);

      const statsB = await fetchClientsWithStats({ workspaceId: wsId, companyId: compB.id });
      expect(statsB).toHaveLength(1);
      expect(statsB[0]!.id).toBe(resB.client.id);
      expect(statsB[0]!.projects_count).toBe(1);
      expect(statsB[0]!.total_value).toBe(2_500_000);

      // Archiving Company B hides it from active list while preserving historical resources/projects
      await archiveCompany(compB.id, { client: db });
      const activeCompanies = await listAuthorizedCompanies({ workspaceId: wsId, client: db });
      expect(activeCompanies.map((c) => c.id)).toEqual([compA.id]);
    });

    it("supports linking an existing client to a second company cleanly and updates company_client_link_id on mergeClients", async () => {
      const wsId = "ws-merge-1";
      const userId = "user-eng-2";
      const db = createTestLocalDbClient({
        userId,
        initialTables: {
          workspaces: [{ id: wsId, name: "مساحة العمل", owner_user_id: userId, mode: "freelance" }],
        },
      });

      const compA = await createCompany({ workspaceId: wsId, name: "شركة أ" }, { client: db });
      const compB = await createCompany({ workspaceId: wsId, name: "شركة ب" }, { client: db });

      const { client: primaryClient, link: linkA } = await createClientAndLink(
        { workspaceId: wsId, companyId: compA.id, name: "هيئة التطوير", code: "DEV-1" },
        { client: db },
      );

      // Link same client to Company B with Company B specific contact
      const linkB = await linkExistingClientToCompany(
        {
          workspaceId: wsId,
          companyId: compB.id,
          clientId: primaryClient.id,
          contactName: "م. خالد",
        },
        { client: db },
      );
      expect(linkB.id).not.toBe(linkA.id);
      expect(linkB.company_id).toBe(compB.id);
      expect(linkB.client_id).toBe(primaryClient.id);

      // Create duplicate client under Company B with a project, then merge into primaryClient
      const { client: dupClient, link: dupLink } = await createClientAndLink(
        { workspaceId: wsId, companyId: compB.id, name: "هيئة التطوير - مكرر", code: "DEV-DUP" },
        { client: db },
      );
      const projOnDup = await createProjectScoped(
        {
          workspaceId: wsId,
          companyId: compB.id,
          clientId: dupClient.id,
          companyClientLinkId: dupLink.id,
          name: "مشروع الطرق",
        },
        { client: db },
      );

      vi.spyOn(estimationClient, "from").mockImplementation((table: any) => (db as any).from(table));
      await mergeClients(dupClient.id, primaryClient.id, "توحيد العميل");

      const tables = db.getTables();
      const updatedProj = tables.projects?.find((p) => p["id"] === projOnDup["id"]);
      expect(updatedProj?.["client_id"]).toBe(primaryClient.id);
      // Critical: company_client_link_id must point to Company B <-> primaryClient link (linkB), NOT dupLink
      expect(updatedProj?.["company_client_link_id"]).toBe(linkB.id);
    });

    it("stamps company_id and workspace_id on supplier_quotes & resources in saveUnifiedResourceAndQuote and restoreProjectBackup", async () => {
      const wsId = "ws-quote-iso";
      const userId = "user-eng-3";
      const db = createTestLocalDbClient({
        userId,
        initialTables: {
          workspaces: [{ id: wsId, name: "مكتب تسعير", owner_user_id: userId, mode: "freelance" }],
        },
      });
      const compA = await createCompany({ workspaceId: wsId, name: "شركة ألف" }, { client: db });
      const compB = await createCompany({ workspaceId: wsId, name: "شركة باء" }, { client: db });
      const { client: cliA, link: linkA } = await createClientAndLink(
        { workspaceId: wsId, companyId: compA.id, name: "عميل ألف" },
        { client: db },
      );
      const { client: cliB, link: linkB } = await createClientAndLink(
        { workspaceId: wsId, companyId: compB.id, name: "عميل باء" },
        { client: db },
      );
      const projA = await createProjectScoped(
        { workspaceId: wsId, companyId: compA.id, clientId: cliA.id, companyClientLinkId: linkA.id, name: "مشروع ألف" },
        { client: db },
      );

      vi.spyOn(localDevModule, "isLocalDevelopment").mockReturnValue(true);
      vi.spyOn(estimationClient, "from").mockImplementation((table: any) => (db as any).from(table));

      const saveRes = await saveUnifiedResourceAndQuote({
        projectId: String(projA["id"]),
        userId,
        idempotencyKey: "idem-quote-comp-a",
        resource: {
          type: "material",
          code: "CONC-40",
          nameAr: "خرسانة جاهزة C40",
          unit: "م3",
          unitPrice: 245,
        },
        quote: {
          supplierName: "مصنع الرياض للخرسانة",
          quoteNo: "Q-A-01",
        },
        items: [
          {
            id: "line-1",
            decision: "approved",
            specification: "خرسانة جاهزة C40",
            pricingUnit: "م3",
            resourceType: "material",
            packSize: 1,
            packPrice: 245,
            originalUnitPrice: 245,
            taxBasis: "excluded",
            evidence: { pageNumber: 1, cellRef: "A1", rawText: "خرسانة جاهزة C40 | م3 | 245" },
          },
        ],
      });

      const tables = db.getTables();
      const savedQuote = tables.supplier_quotes?.find((q) => q["id"] === saveRes.quoteId);
      const savedResource = tables.resources?.find((r) => r["id"] === saveRes.resourceId);
      expect(savedQuote?.["company_id"]).toBe(compA.id);
      expect(savedQuote?.["workspace_id"]).toBe(wsId);
      expect(savedResource?.["company_id"]).toBe(compA.id);
      expect(savedResource?.["workspace_id"]).toBe(wsId);

      // Legacy backup cloned into Company B stamps Company B's workspace/company/client/link on project, resources, quotes
      const legacySnapshot: ProjectBackupSnapshot = {
        version: "2.1.0",
        exported_at: new Date().toISOString(),
        project: {
          id: "legacy-proj-99",
          user_id: userId,
          name: "مشروع نسخة احتياطية",
        },
        boq_items: [],
        price_analysis_items: [],
        price_analysis_markup: [],
        resources: [
          { id: "res-legacy-1", user_id: userId, project_id: "legacy-proj-99", type: "material", name_ar: "حديد", unit: "طن", unit_price: 2800 },
        ],
        supplier_quotes: [
          { id: "sq-legacy-1", workspace_id: wsId, project_id: "legacy-proj-99", supplier_name: "مورد قديم", created_by: userId },
        ],
        metadata: { totalItems: 0, totalAnalyses: 0, estimatedValue: 0 },
      };

      const restored = await restoreProjectBackup(legacySnapshot, {
        mode: "clone_as_new",
        newProjectName: "مشروع مستعاد لشركة باء",
        targetWorkspaceId: wsId,
        targetCompanyId: compB.id,
        targetClientId: cliB.id,
        targetCompanyClientLinkId: linkB.id,
        client: db as unknown as typeof estimationClient,
      });

      const afterRestore = db.getTables();
      const clonedProj = afterRestore.projects?.find((p) => p["id"] === restored.projectId);
      expect(clonedProj?.["company_id"]).toBe(compB.id);
      expect(clonedProj?.["client_id"]).toBe(cliB.id);
      expect(clonedProj?.["company_client_link_id"]).toBe(linkB.id);
      const clonedRes = afterRestore.resources?.find((r) => r["project_id"] === restored.projectId);
      expect(clonedRes?.["company_id"]).toBe(compB.id);
      expect(clonedRes?.["workspace_id"]).toBe(wsId);
      const clonedSq = afterRestore.supplier_quotes?.find((q) => q["project_id"] === restored.projectId);
      expect(clonedSq?.["company_id"]).toBe(compB.id);
    });

    it("exportProjectBackup reads clean project data without mutating company isolation", async () => {
      const wsId = "ws-exp";
      const userId = "user-exp";
      const db = createTestLocalDbClient({
        userId,
        initialTables: {
          workspaces: [{ id: wsId, name: "ws", owner_user_id: userId, mode: "freelance" }],
        },
      });
      const comp = await createCompany({ workspaceId: wsId, name: "شركة التصدير" }, { client: db });
      const { client, link } = await createClientAndLink({ workspaceId: wsId, companyId: comp.id, name: "عميل التصدير" }, { client: db });
      const proj = await createProjectScoped(
        { workspaceId: wsId, companyId: comp.id, clientId: client.id, companyClientLinkId: link.id, name: "مشروع التصدير" },
        { client: db },
      );
      vi.spyOn(estimationClient, "from").mockImplementation((table: any) => (db as any).from(table));
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      const snap = await exportProjectBackup(String(proj["id"]));
      expect(snap.project.company_id).toBe(comp.id);
      expect(snap.project.company_client_link_id).toBe(link.id);
    });
  });

  describe("3. Cross-Company Mismatches & ON DELETE RESTRICT", () => {
    it("rejects mismatched (companyId, clientId, companyClientLinkId) triples and blocks hard deletion when children exist", async () => {
      const wsId = "ws-restrict";
      const userId = "user-restrict";
      const db = createTestLocalDbClient({
        userId,
        initialTables: {
          workspaces: [{ id: wsId, name: "مساحة", owner_user_id: userId, mode: "freelance" }],
        },
      });

      const compA = await createCompany({ workspaceId: wsId, name: "شركة A" }, { client: db });
      const compB = await createCompany({ workspaceId: wsId, name: "شركة B" }, { client: db });
      const { client: cliA, link: linkA } = await createClientAndLink(
        { workspaceId: wsId, companyId: compA.id, name: "عميل A" },
        { client: db },
      );
      const { client: cliB, link: linkB } = await createClientAndLink(
        { workspaceId: wsId, companyId: compB.id, name: "عميل B" },
        { client: db },
      );

      // Missing link fields
      await expect(
        createProjectScoped(
          { workspaceId: wsId, companyId: compA.id, clientId: cliA.id, companyClientLinkId: "", name: "مرفوض" },
          { client: db },
        ),
      ).rejects.toThrow("VALIDATION_FAILED");

      // Cross-company mismatch: Company A with Company B's link
      await expect(
        createProjectScoped(
          {
            workspaceId: wsId,
            companyId: compA.id,
            clientId: cliB.id,
            companyClientLinkId: linkB.id,
            name: "مشروع متقاطع",
          },
          { client: db },
        ),
      ).rejects.toThrow("CROSS_COMPANY_LINK_MISMATCH");

      // Client mismatch: Company A + Client B + linkA
      await expect(
        createProjectScoped(
          {
            workspaceId: wsId,
            companyId: compA.id,
            clientId: cliB.id,
            companyClientLinkId: linkA.id,
            name: "عميل متقاطع",
          },
          { client: db },
        ),
      ).rejects.toThrow("CROSS_COMPANY_LINK_MISMATCH");

      // Valid project created
      await createProjectScoped(
        {
          workspaceId: wsId,
          companyId: compA.id,
          clientId: cliA.id,
          companyClientLinkId: linkA.id,
          name: "مشروع سليم",
        },
        { client: db },
      );

      // ON DELETE RESTRICT on companies, clients, company_client_links
      const delComp = await (db as any).from("companies").delete().eq("id", compA.id);
      expect(String(delComp.error?.message ?? delComp.error)).toContain("ON DELETE RESTRICT");

      const delClient = await (db as any).from("clients").delete().eq("id", cliA.id);
      expect(String(delClient.error?.message ?? delClient.error)).toContain("ON DELETE RESTRICT");

      const delLink = await (db as any).from("company_client_links").delete().eq("id", linkA.id);
      expect(String(delLink.error?.message ?? delLink.error)).toContain("ON DELETE RESTRICT");

      // Immutable workspace_id on UPDATE in local store
      const updWs = await (db as any).from("companies").update({ workspace_id: "ws-other" }).eq("id", compA.id);
      expect(String(updWs.error?.message ?? updWs.error)).toContain("IMMUTABLE_WORKSPACE_ID");
    });
  });

  describe("4. Company Switching, Async Stale-Request Cancellation & Guard Clearing", () => {
    it("aborts/ignores late listCompanyClientLinks responses from a previous company", async () => {
      const wsId = "ws-race";
      const userId = "user-race";
      const db = createTestLocalDbClient({
        userId,
        delayTables: { company_client_links: 25 },
        initialTables: {
          workspaces: [{ id: wsId, name: "ws", owner_user_id: userId, mode: "freelance" }],
        },
      });
      const compA = await createCompany({ workspaceId: wsId, name: "شركة 1" }, { client: db });
      const compB = await createCompany({ workspaceId: wsId, name: "شركة 2" }, { client: db });
      await createClientAndLink({ workspaceId: wsId, companyId: compA.id, name: "عميل 1" }, { client: db });
      const { client: cliB } = await createClientAndLink(
        { workspaceId: wsId, companyId: compB.id, name: "عميل 2" },
        { client: db },
      );

      let latestToken = 1;
      const ac1 = new AbortController();
      const firstPromise = listCompanyClientLinks(compA.id, {
        signal: ac1.signal,
        requestToken: 1,
        getLatestToken: () => latestToken,
        client: db,
      });

      // User immediately switches to Company B
      latestToken = 2;
      ac1.abort();
      const secondPromise = listCompanyClientLinks(compB.id, {
        requestToken: 2,
        getLatestToken: () => latestToken,
        client: db,
      });

      await expect(firstPromise).rejects.toMatchObject({ name: "AbortError" });
      const secondResult = await secondPromise;
      expect(secondResult).toHaveLength(1);
      expect(secondResult[0]!.client_id).toBe(cliB.id);
    });

    it("runs unsaved-changes guard, clears mismatched project/tender/revision, and clears on sign-out", () => {
      setActiveCompanyId("comp-a");
      setActiveProjectId("proj-a");
      setActiveTenderId("tender-a");
      setActiveRevisionId("rev-a");

      const invalidateQueries = vi.fn();

      // 1. Guard can block switch when unsaved changes exist
      switchActiveCompany("comp-b", {
        currentProjectCompanyId: "comp-a",
        guardNavigation: (_label, _proceed) => {
          // Simulate user cancelling navigation due to unsaved changes
        },
        queryClient: { invalidateQueries },
      });
      expect(getActiveCompanyId()).toBe("comp-a");
      expect(invalidateQueries).not.toHaveBeenCalled();

      // 2. When guard allows switch, mismatched project/tender/revision are cleared
      switchActiveCompany("comp-b", {
        currentProjectCompanyId: "comp-a",
        guardNavigation: (_label, proceed) => proceed(),
        queryClient: { invalidateQueries },
      });
      expect(getActiveCompanyId()).toBe("comp-b");
      expect(window.localStorage.getItem("taqdiri:active_project_id")).toBeNull();
      expect(window.localStorage.getItem("taqdiri:local-development:active-project")).toBeNull();
      expect(window.localStorage.getItem("taqdiri:active_tender_id")).toBeNull();
      expect(window.localStorage.getItem("taqdiri:active_revision_id")).toBeNull();
      expect(invalidateQueries).toHaveBeenCalledTimes(1);

      // 3. Switching to "All Companies" (null) keeps active project intact
      setActiveProjectId("proj-b");
      setActiveTenderId("tender-b");
      setActiveRevisionId("rev-b");
      switchActiveCompany(null, {
        currentProjectCompanyId: "comp-b",
        queryClient: { invalidateQueries },
      });
      expect(getActiveCompanyId()).toBeNull();
      expect(
        window.localStorage.getItem("taqdiri:active_project_id") ??
          window.localStorage.getItem("taqdiri:local-development:active-project"),
      ).toBe("proj-b");

      // 4. Sign-out clears full workspace context
      clearActiveWorkspaceContext();
      expect(getActiveCompanyId()).toBeNull();
      expect(useActiveProjectId).toBeDefined();
      expect(useActiveTenderId).toBeDefined();
      expect(useActiveRevisionId).toBeDefined();
      expect(window.localStorage.getItem("taqdiri:active_project_id")).toBeNull();
      expect(window.localStorage.getItem("taqdiri:active_tender_id")).toBeNull();
      expect(window.localStorage.getItem("taqdiri:active_revision_id")).toBeNull();
    });
  });

  describe("5. 3-Tier Resource Pricing Resolution, Match Key, Needs-Pricing & Frozen Revision", () => {
    it("computes deterministic buildResourceMatchKey (resource_code -> code -> normalized name|unit)", () => {
      expect(buildResourceMatchKey({ resource_code: " MAT-01 ", code: "X", name_ar: "أ", unit: "م" })).toBe(
        "rc:mat-01",
      );
      expect(buildResourceMatchKey({ code: " CONC-40 ", name_ar: "خرسانة", unit: "م3" })).toBe("code:conc-40");
      expect(buildResourceMatchKey({ name_ar: "  خَرَسَانَة   جَاهِزَة ", unit: " م3 " })).toBe(
        "nu:خرسانة جاهزة|م3",
      );
    });

    it("resolves Tier 1 -> Tier 2 (isolated per company, quote fallback) -> Tier 3 (workspace base) -> Tier 4 needs_pricing", () => {
      const wsId = "ws-price";
      const compA = "comp-a";
      const compB = "comp-b";
      const projA = "proj-a";

      const resources = [
        // Tier 3 workspace base (company_id = null, project_id = null)
        { id: "r-ws-conc", workspace_id: wsId, company_id: null, project_id: null, code: "C40", name_ar: "خرسانة C40", unit: "م3", unit_price: 220 },
        { id: "r-ws-rebar", workspace_id: wsId, company_id: null, project_id: null, code: "RBR", name_ar: "حديد تسليح", unit: "طن", unit_price: 2750 },
        // Tier 2 Company A custom override (250) and null/zero fallthrough on rebar
        { id: "r-ca-conc", workspace_id: wsId, company_id: compA, project_id: null, code: "C40", name_ar: "خرسانة C40", unit: "م3", unit_price: 250 },
        { id: "r-ca-rebar-unset", workspace_id: wsId, company_id: compA, project_id: null, code: "RBR", name_ar: "حديد تسليح", unit: "طن", unit_price: null },
        // Tier 2 Company B custom override (290) — must NEVER bleed to Company A
        { id: "r-cb-conc", workspace_id: wsId, company_id: compB, project_id: null, code: "C40", name_ar: "خرسانة C40", unit: "م3", unit_price: 290 },
      ];

      const supplierQuotes = [
        { id: "sq-a-active", company_id: compA, status: "quoted", validity_date: "2099-01-01" },
        { id: "sq-a-expired", company_id: compA, status: "expired", validity_date: "2020-01-01" },
        { id: "sq-b-active", company_id: compB, status: "quoted", validity_date: "2099-01-01" },
      ];
      const supplierQuoteItems = [
        { id: "sqi-a-pump", quote_id: "sq-a-active", specification: "مضخة خرسانة", pricing_unit: "م3", unit_price: 35 },
        { id: "sqi-a-expired", quote_id: "sq-a-expired", specification: "حديد تسليح", pricing_unit: "طن", unit_price: 1999 },
        { id: "sqi-b-pump", quote_id: "sq-b-active", specification: "مضخة خرسانة", pricing_unit: "م3", unit_price: 99 },
      ];

      // Tier 2 Company A custom resource wins over workspace base (250 vs 220)
      const tier2A = resolveResourcePriceTier({
        resource: { code: "C40", name_ar: "خرسانة C40", unit: "م3" },
        companyId: compA,
        workspaceId: wsId,
        resources,
        supplierQuotes,
        supplierQuoteItems,
      });
      expect(tier2A.tier).toBe("company_custom");
      expect(tier2A.unitPrice).toBe(250);

      // Company B gets 290 (isolated from Company A's 250)
      const tier2B = resolveResourcePriceTier({
        resource: { code: "C40", name_ar: "خرسانة C40", unit: "م3" },
        companyId: compB,
        workspaceId: wsId,
        resources,
        supplierQuotes,
        supplierQuoteItems,
      });
      expect(tier2B.tier).toBe("company_custom");
      expect(tier2B.unitPrice).toBe(290);

      // Null company custom price + expired quote fall through to Tier 3 workspace base (2750)
      const tier3Fallback = resolveResourcePriceTier({
        resource: { code: "RBR", name_ar: "حديد تسليح", unit: "طن" },
        companyId: compA,
        workspaceId: wsId,
        resources,
        supplierQuotes,
        supplierQuoteItems,
      });
      expect(tier3Fallback.tier).toBe("workspace_base");
      expect(tier3Fallback.unitPrice).toBe(2750);

      // Active Company A supplier quote applies ONLY to Company A (35, not Company B's 99)
      const tier2QuoteA = resolveResourcePriceTier({
        resource: { name_ar: "مضخة خرسانة", unit: "م3" },
        companyId: compA,
        workspaceId: wsId,
        resources,
        supplierQuotes,
        supplierQuoteItems,
      });
      expect(tier2QuoteA.tier).toBe("company_custom");
      expect(tier2QuoteA.unitPrice).toBe(35);

      // Tier 1 approved/frozen revision rate overrides catalog changes
      expect(isRevisionFrozen("approved")).toBe(true);
      expect(isRevisionFrozen("submitted")).toBe(true);
      expect(isRevisionFrozen("draft")).toBe(false);

      const frozenTier1 = resolveResourcePriceTier({
        resource: { code: "C40", name_ar: "خرسانة C40", unit: "م3" },
        projectId: projA,
        companyId: compA,
        workspaceId: wsId,
        projectBoqRevisionState: "approved",
        frozenRevisionUnitPrice: 215,
        resources,
      });
      expect(frozenTier1.tier).toBe("approved_project_revision");
      expect(frozenTier1.unitPrice).toBe(215);

      // Tier 4 explicit "needs_pricing" warning when no tier has a positive price
      const missingTier = resolveResourcePriceTier({
        resource: { code: "NEW-ITEM", name_ar: "بند غير مسعر", unit: "م2" },
        companyId: compA,
        workspaceId: wsId,
        resources,
        supplierQuotes,
        supplierQuoteItems,
      });
      expect(missingTier.tier).toBe("needs_pricing");
      expect(missingTier.unitPrice).toBeNull();
      expect(missingTier.warning).toContain("بحاجة إلى تسعير");
    });
  });

  describe("6. Legacy Unlinked Projects & Orphan Clients («بحاجة إلى ربط»)", () => {
    it("surfaces unlinked projects & orphan clients and links them atomically", async () => {
      const wsId = "ws-legacy";
      const userId = "user-legacy";
      const db = createTestLocalDbClient({
        userId,
        initialTables: {
          workspaces: [{ id: wsId, name: "مساحة قديمة", owner_user_id: userId, mode: "freelance" }],
          companies: [{ id: "comp-1", workspace_id: wsId, name: "شركة النخبة" }],
          clients: [
            { id: "cli-orphan-1", workspace_id: null, code: "ORPH-1", name: "عميل يتيم قديم", type: "private", status: "active" },
          ],
          projects: [
            {
              id: "proj-legacy-1",
              workspace_id: wsId,
              user_id: userId,
              name: "مشروع قديم غير مربوط",
              company_id: null,
              client_id: null,
              company_client_link_id: null,
              estimated_value: 500_000,
            },
          ],
          legacy_migration_audit: [
            { id: "aud-1", record_type: "entity_issue", entity_type: "project", entity_id: "proj-legacy-1", workspace_id: wsId, resolved_at: null },
          ],
        },
      });

      const unlinked = await listUnlinkedLegacyProjects({ workspaceId: wsId, client: db });
      expect(unlinked).toHaveLength(1);
      expect(unlinked[0]!.id).toBe("proj-legacy-1");
      expect(unlinked[0]!.reason).toBe("missing_company_and_client");

      const orphans = await listOrphanLegacyClients({ client: db });
      expect(orphans).toHaveLength(1);
      expect(orphans[0]!.id).toBe("cli-orphan-1");

      const linked = await linkLegacyProject(
        { projectId: "proj-legacy-1", companyId: "comp-1", clientId: "cli-orphan-1" },
        { client: db },
      );
      expect(linked.project["company_id"]).toBe("comp-1");
      expect(linked.project["client_id"]).toBe("cli-orphan-1");
      expect(linked.project["company_client_link_id"]).toBe(linked.link.id);

      // Orphan client workspace_id is claimed and unlinked queues become empty
      expect(await listUnlinkedLegacyProjects({ workspaceId: wsId, client: db })).toHaveLength(0);
      expect(await listOrphanLegacyClients({ client: db })).toHaveLength(0);
      const auditRow = db.getTables().legacy_migration_audit?.find((a) => a["entity_id"] === "proj-legacy-1");
      expect(auditRow?.["resolved_at"]).toBeTruthy();
    });
  });

  describe("7. Dynamic Workspace Resolution & Zero DEFAULT_WORKSPACE_ID (All src/)", () => {
    it("contains zero DEFAULT_WORKSPACE_ID or zero-UUID fallbacks across src/components, src/routes, src/lib, src/integrations", () => {
      const targetDirs = [
        path.resolve(process.cwd(), "src/components"),
        path.resolve(process.cwd(), "src/routes"),
        path.resolve(process.cwd(), "src/lib"),
        path.resolve(process.cwd(), "src/integrations"),
      ];
      const srcFiles = targetDirs.flatMap((d) => collectSourceFiles(d));
      const offenders: string[] = [];
      for (const file of srcFiles) {
        const content = fs.readFileSync(file, "utf8");
        if (
          content.includes("DEFAULT_WORKSPACE_ID") ||
          content.includes("00000000-0000-0000-0000-000000000000")
        ) {
          offenders.push(path.relative(process.cwd(), file));
        }
      }
      expect(offenders).toEqual([]);
    });

    it("resolves workspace dynamically via get_or_bootstrap_my_workspace RPC in cloud mode", async () => {
      vi.spyOn(localDevModule, "isLocalDevelopment").mockReturnValue(false);
      const rpcSpy = vi.fn().mockResolvedValue({
        data: {
          workspace_id: "ws-cloud-dynamic-99",
          workspace_name: "مساحة عملي",
          mode: "freelance",
          owner_user_id: "eng-user-99",
          is_owner: true,
          can_create_company: true,
          scope_mode: "all_companies",
          allowed_company_ids: [],
        },
        error: null,
      });

      const db = createTestLocalDbClient({
        userId: "eng-user-99",
        rpcHandler: rpcSpy,
      });

      const ctx = await resolveActiveWorkspaceContext({ client: db });
      expect(rpcSpy).toHaveBeenCalledWith("get_or_bootstrap_my_workspace");
      expect(ctx.workspaceId).toBe("ws-cloud-dynamic-99");
      expect(ctx.isOwner).toBe(true);
      expect(ctx.canCreateCompany).toBe(true);
      expect(ctx.allowedCompanyIds).toEqual([]);
    });
  });

  describe("8. M3 & M4 Navigation Commands, Settings Governance & Nested Inline Creation", () => {
    it("routes settings workspace_memberships mutations through manageWorkspaceMembershipServerFn and avoids /clients?newCompany=1", () => {
      const settingsCode = fs.readFileSync(
        path.resolve(process.cwd(), "src/routes/_authenticated/settings.tsx"),
        "utf8",
      );
      expect(settingsCode).toContain("manageWorkspaceMembershipServerFn");
      expect(settingsCode).not.toMatch(/supabase\s*\.from\(\s*["']workspace_memberships["']\s*\)/);
      expect(settingsCode).not.toMatch(/\.from\(\s*["']workspace_memberships["']\s*\)\s*\.update\b/);

      const allSrcFiles = collectSourceFiles(path.resolve(process.cwd(), "src"));
      for (const file of allSrcFiles) {
        const content = fs.readFileSync(file, "utf8");
        expect(content).not.toContain("/clients?newCompany=1");
      }

      const appShellCode = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/layout/app-shell.tsx"),
        "utf8",
      );
      expect(appShellCode).toContain("openNewCompanyCommand");
      expect(appShellCode).toContain("openNewClientCommand");
      expect(appShellCode).toContain("openNewProjectCommand");
      expect(appShellCode).toContain("<ContextBar");
    });

    it("supports repeated openNew* commands, guardNavigation, and clearNewSearchParam preserving view filters", () => {
      const calls: Array<{ to: string; search: Record<string, unknown>; replace?: boolean }> = [];
      let currentSearch: Record<string, unknown> = {
        tab: "active",
        q: "hospital",
        edit: "old-id",
        newCompany: "1",
      };
      const navigate = (opts: {
        to: string;
        search?: Record<string, unknown> | ((prev: Record<string, unknown>) => Record<string, unknown>);
        replace?: boolean;
      }) => {
        const nextSearch =
          typeof opts.search === "function" ? opts.search(currentSearch) : (opts.search ?? {});
        currentSearch = nextSearch;
        calls.push({ to: opts.to, search: nextSearch, ...(opts.replace ? { replace: opts.replace } : {}) });
      };

      const receivedEvents: string[] = [];
      const unsubscribe = subscribeWorkspaceCommand((detail) => {
        receivedEvents.push(detail.type);
      });

      // Blocked by guardNavigation
      openNewCompanyCommand({
        navigate,
        guardNavigation: (_label, _proceed) => {
          // blocked
        },
      });
      expect(calls).toHaveLength(0);
      expect(receivedEvents).toHaveLength(0);

      // Repeated clicks trigger navigation + command events cleanly
      openNewCompanyCommand({ navigate });
      openNewCompanyCommand({ navigate });
      expect(calls[0]).toEqual({ to: "/companies", search: { tab: "active", q: "hospital", new: "1" } });
      expect(receivedEvents).toEqual(["new-company", "new-company"]);

      openNewClientCommand({ navigate, companyId: "comp-7" });
      expect(currentSearch).toEqual({ tab: "active", q: "hospital", new: "1", companyId: "comp-7" });

      openNewProjectCommand({ navigate, companyId: "comp-7", clientId: "cli-9" });
      expect(currentSearch).toEqual({
        tab: "active",
        q: "hospital",
        new: "1",
        companyId: "comp-7",
        clientId: "cli-9",
      });

      // clearNewSearchParam strips modal keys while preserving view filters (tab, q)
      clearNewSearchParam({ navigate, pathname: "/projects" });
      expect(currentSearch).toEqual({ tab: "active", q: "hospital" });
      expect(calls[calls.length - 1]?.replace).toBe(true);
      expect(receivedEvents).toEqual(["new-company", "new-company", "new-client", "new-project"]);

      unsubscribe();
    });

    it("preserves ProjectFormDialog draft state across nested (+ Company) and (+ Client) creation", async () => {
      const wsId = "ws-nested-ui";
      const userId = "user-nested-ui";
      const db = createTestLocalDbClient({
        userId,
        initialTables: {
          workspaces: [{ id: wsId, name: "مكتب التصميم", owner_user_id: userId, mode: "freelance" }],
        },
      });

      vi.spyOn(localDevModule, "isLocalDevelopment").mockReturnValue(true);
      vi.spyOn(estimationClient, "from").mockImplementation((table: any) => (db as any).from(table));
      vi.spyOn(estimationClient.auth, "getUser").mockImplementation(() => (db as any).auth.getUser());

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      });
      const onSaved = vi.fn();
      const onOpenChange = vi.fn();

      render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(ProjectFormDialog, {
            open: true,
            onOpenChange,
            workspaceId: wsId,
            onSaved,
          }),
        ),
      );

      // 1. User fills project draft fields first
      const projectNameInput = screen.getByPlaceholderText("مثال: إنشاء مستشفى عام - 50 سرير") as HTMLInputElement;
      const locationInput = screen.getByPlaceholderText("الرياض / جازان") as HTMLInputElement;
      fireEvent.change(projectNameInput, { target: { value: "مشروع برج الفيصلية" } });
      fireEvent.change(locationInput, { target: { value: "الرياض" } });
      expect(projectNameInput.value).toBe("مشروع برج الفيصلية");

      // Save button is disabled until company + client + link are chosen
      const saveProjectBtn = screen.getByRole("button", { name: "حفظ المشروع" }) as HTMLButtonElement;
      expect(saveProjectBtn.disabled).toBe(true);

      // 2. Open nested (+ Company) dialog
      fireEvent.click(screen.getByRole("button", { name: "إضافة شركة جديدة" }));
      const companyNameInput = await screen.findByLabelText("اسم الشركة *");
      fireEvent.change(companyNameInput, { target: { value: "شركة الإنشاءات المتقدمة" } });
      fireEvent.click(screen.getByRole("button", { name: "حفظ الشركة" }));

      // Wait for company dialog to close and company to be selected in ProjectFormDialog
      await waitFor(() => {
        expect(screen.queryByLabelText("اسم الشركة *")).toBeNull();
      });
      await waitFor(() => {
        expect(screen.getByText("شركة الإنشاءات المتقدمة")).toBeInTheDocument();
      });

      // Project draft state MUST still be intact!
      expect(projectNameInput.value).toBe("مشروع برج الفيصلية");
      expect(locationInput.value).toBe("الرياض");

      // 3. Open nested (+ Client) dialog
      const addClientBtn = screen.getByRole("button", { name: "إضافة عميل جديد" }) as HTMLButtonElement;
      expect(addClientBtn.disabled).toBe(false);
      fireEvent.click(addClientBtn);

      const clientNameInput = await screen.findByPlaceholderText("مثال: وزارة الصحة — الديوان العام");
      fireEvent.change(clientNameInput, { target: { value: "أمانة منطقة الرياض" } });
      fireEvent.click(screen.getByRole("button", { name: "حفظ العميل" }));

      await waitFor(() => {
        expect(screen.queryByPlaceholderText("مثال: وزارة الصحة — الديوان العام")).toBeNull();
      });
      await waitFor(() => {
        expect(screen.getByText(/أمانة منطقة الرياض/)).toBeInTheDocument();
      });

      // Project draft state STILL preserved and Save button now enabled
      expect(projectNameInput.value).toBe("مشروع برج الفيصلية");
      expect(locationInput.value).toBe("الرياض");
      expect(saveProjectBtn.disabled).toBe(false);

      // 4. Save project and verify triple link in DB
      fireEvent.click(saveProjectBtn);
      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledTimes(1);
      });

      const tables = db.getTables();
      expect(tables.projects).toHaveLength(1);
      const savedProj = tables.projects![0]!;
      expect(savedProj["name"]).toBe("مشروع برج الفيصلية");
      expect(savedProj["location"]).toBe("الرياض");
      expect(savedProj["company_id"]).toBe(tables.companies![0]!["id"]);
      expect(savedProj["client_id"]).toBe(tables.clients![0]!["id"]);
      expect(savedProj["company_client_link_id"]).toBe(tables.company_client_links![0]!["id"]);
    });
  });

  describe("9. M4 & M5-UI: ContextBar, ThemeProvider (Light Default + Hydration Safe), Palette & Grid Contrast", () => {
    it("shows ContextBar on engineering/pricing routes with Company <- Client <- Project <- REV and hides on overview routes", async () => {
      for (const route of [
        "/boq",
        "/price-analysis",
        "/financial",
        "/boq-revisions",
        "/boq-revision-compare",
        "/tender-assurance",
        "/pricing-intelligence",
        "/resources",
      ]) {
        expect(shouldShowContextBar(route)).toBe(true);
      }
      for (const route of ["/dashboard", "/projects", "/companies", "/clients", "/settings"]) {
        expect(shouldShowContextBar(route)).toBe(false);
      }

      const wsId = "ws-ctx-bar";
      const db = createTestLocalDbClient({
        userId: "u-ctx",
        initialTables: {
          workspaces: [{ id: wsId, name: "ws", owner_user_id: "u-ctx", mode: "freelance" }],
          companies: [{ id: "comp-ctx", workspace_id: wsId, name: "شركة السياق" }],
          clients: [{ id: "cli-ctx", workspace_id: wsId, code: "C-1", name: "وزارة النقل", type: "government", status: "active" }],
          company_client_links: [{ id: "lnk-ctx", workspace_id: wsId, company_id: "comp-ctx", client_id: "cli-ctx" }],
          projects: [
            {
              id: "proj-ctx",
              workspace_id: wsId,
              user_id: "u-ctx",
              company_id: "comp-ctx",
              company_name: "شركة السياق",
              client_id: "cli-ctx",
              client_name: "وزارة النقل",
              company_client_link_id: "lnk-ctx",
              code: "PRJ-101",
              name: "طريق الملك فهد",
            },
          ],
        },
      });
      vi.spyOn(estimationClient, "from").mockImplementation((table: any) => (db as any).from(table));
      setActiveCompanyId("comp-ctx");
      setActiveProjectId("proj-ctx");

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapContextBar = (pathname: string) =>
        React.createElement(
          LanguageProvider,
          null,
          React.createElement(
            QueryClientProvider,
            { client: queryClient },
            React.createElement(ContextBar, { pathname }),
          ),
        );
      const { rerender } = render(wrapContextBar("/boq"));

      await waitFor(() => {
        expect(screen.getByText("شركة السياق")).toBeInTheDocument();
        expect(screen.getByText("وزارة النقل")).toBeInTheDocument();
        expect(screen.getByText("طريق الملك فهد")).toBeInTheDocument();
        expect(screen.getByText("REV.00 (أساسي)")).toBeInTheDocument();
      });

      // Hidden on /dashboard
      rerender(wrapContextBar("/dashboard"));
      expect(screen.queryByLabelText("شريط السياق النشط")).toBeNull();
    });

    it("ThemeProvider defaults to Light Mode for deterministic SSR and restores saved preference after hydration", () => {
      function ThemeProbe() {
        const { theme, toggleTheme, isHydrated } = useTheme();
        return React.createElement(
          "div",
          null,
          React.createElement("span", { "data-testid": "theme-val" }, theme),
          React.createElement("span", { "data-testid": "hydrated-val" }, String(isHydrated)),
          React.createElement("button", { type: "button", onClick: toggleTheme }, "toggle"),
        );
      }

      // SSR render must ALWAYS output "light" and isHydrated="false" even if storage has "dark"
      window.localStorage.setItem(THEME_STORAGE_KEY, "dark");
      const ssrHtml = renderToString(
        React.createElement(ThemeProvider, null, React.createElement(ThemeProbe)),
      );
      expect(ssrHtml).toContain("light");
      expect(ssrHtml).toContain("false");

      // Client mount restores saved "dark" inside useEffect and applies .dark class
      render(
        React.createElement(ThemeProvider, null, React.createElement(ThemeProbe)),
      );
      expect(screen.getByTestId("theme-val").textContent).toBe("dark");
      expect(screen.getByTestId("hydrated-val").textContent).toBe("true");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.style.colorScheme).toBe("dark");

      // Toggle switches to light, removes .dark, and persists in localStorage
      fireEvent.click(screen.getByRole("button", { name: "toggle" }));
      expect(screen.getByTestId("theme-val").textContent).toBe("light");
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");

      // With empty storage, defaults to light
      cleanup();
      window.localStorage.removeItem(THEME_STORAGE_KEY);
      render(
        React.createElement(ThemeProvider, null, React.createElement(ThemeProbe)),
      );
      expect(screen.getByTestId("theme-val").textContent).toBe("light");
      expect(document.documentElement.classList.contains("dark")).toBe(false);
    });

    it("enforces Elgazar Light/Dark WCAG AA CSS tokens, removes legacy teal/gold tokens, and has zero dark-only contrast regressions in dense grids", () => {
      const rootCode = fs.readFileSync(path.resolve(process.cwd(), "src/routes/__root.tsx"), "utf8");
      expect(rootCode).not.toMatch(/<html[^>]*className="dark"/);
      expect(rootCode).toContain("ThemeProvider");

      const cssCode = fs.readFileSync(path.resolve(process.cwd(), "src/styles.css"), "utf8");
      expect(cssCode).toMatch(/:root\s*\{[\s\S]*?--primary:\s*var\(--color-blue-700\)/);
      expect(cssCode).toMatch(/\.dark\s*\{[\s\S]*?--primary:\s*var\(--color-blue-600\)[\s\S]*?--primary-foreground:\s*oklch\(0\.985 0 0\)/);
      expect(cssCode).toMatch(/html\s*\{\s*color-scheme:\s*light;/);

      for (const rel of ["src/routes/auth.tsx", "src/components/taqdiri-brand.tsx"]) {
        const code = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
        expect(code).not.toMatch(/#103B3A|#C8EEE4|#EDBA69/i);
      }

      const denseGrids = [
        "src/components/boq/boq-grid.tsx",
        "src/components/price-analysis/pa-grid.tsx",
        "src/components/price-analysis/pa-workspace-header.tsx",
        "src/routes/_authenticated/boq-revision-compare.tsx",
      ];
      for (const rel of denseGrids) {
        const code = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
        expect(code).not.toMatch(/(?<![:-])bg-slate-900\b/);
        expect(code).not.toMatch(/(?<!dark:|dark:hover:)text-slate-300\b/);
        expect(code).not.toMatch(/(?<!dark:|dark:hover:)text-emerald-400\b/);
        expect(code).not.toMatch(/(?<!dark:|dark:hover:)text-amber-300\b/);
      }
    });
  });
});
