import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  executeLocalQuery,
  type LocalFilter,
  type LocalQueryRequest,
  type Row,
  type Table,
} from "../../scripts/local-estimation-query";
import { clearActiveWorkspaceContext } from "@/lib/active-project";
import { estimationClient } from "@/lib/estimation-client";
import * as localDevModule from "@/lib/local-development";
import { ProjectFormDialog } from "@/components/workspace/project-form-dialog";
import {
  clearProjectCreateReceiptsForTest,
  createCompany,
  type WorkspaceClient,
} from "@/lib/workspace-company-service";
import * as workspaceService from "@/lib/workspace-company-service";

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

function createTestDb(options?: {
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

describe("Challenger Gate 2 Regression Tests — Nested Dialog Company Context", () => {
  beforeEach(() => {
    ensureWindowLocalStorage();
    clearActiveWorkspaceContext();
    clearProjectCreateReceiptsForTest();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    clearActiveWorkspaceContext();
  });

  it("displays newly created Company B in ProjectFormDialog after nested Project -> + Client -> + Company when workspaceId prop is omitted (projects.index.tsx usage)", async () => {
    const wsId = "ws-nested-bug";
    const userId = "user-nested-bug";
    const db = createTestDb({
      userId,
      initialTables: {
        workspaces: [{ id: wsId, name: "مساحة المهندس", owner_user_id: userId, mode: "freelance" }],
      },
    });
    const compA = await createCompany({ workspaceId: wsId, name: "شركة أ الأولى" }, { client: db });

    vi.spyOn(localDevModule, "isLocalDevelopment").mockReturnValue(true);
    vi.spyOn(estimationClient, "from").mockImplementation((t: any) => (db as any).from(t));
    vi.spyOn(estimationClient.auth, "getUser").mockImplementation(() => (db as any).auth.getUser());
    // Matches get_or_bootstrap_my_workspace() in 000033 returning allowed_company_ids at fetch time
    vi.spyOn(workspaceService, "resolveActiveWorkspaceContext").mockImplementation(async () => {
      const comps = await workspaceService.listAuthorizedCompanies({ workspaceId: wsId, client: db });
      return {
        workspaceId: wsId,
        workspaceName: "مساحة المهندس",
        mode: "freelance",
        ownerUserId: userId,
        isOwner: true,
        canCreateCompany: true,
        scopeMode: "all_companies",
        allowedCompanyIds: comps.map((c) => c.id),
      };
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const onSaved = vi.fn();

    // Production callers (src/routes/_authenticated/projects.index.tsx) omit workspaceId prop
    render(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(ProjectFormDialog, {
          open: true,
          onOpenChange: vi.fn(),
          defaultCompanyId: compA.id,
          onSaved,
        }),
      ),
    );

    await waitFor(() => {
      expect(screen.getByText("شركة أ الأولى")).toBeInTheDocument();
    });

    // Fill project draft before opening nested dialogs
    const nameInput = screen.getByPlaceholderText("مثال: إنشاء مستشفى عام - 50 سرير") as HTMLInputElement;
    const locationInput = screen.getByPlaceholderText("الرياض / جازان") as HTMLInputElement;
    const estValueInput = screen.getAllByPlaceholderText("0")[0] as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "مشروع برج النخيل" } });
    fireEvent.change(locationInput, { target: { value: "جدة" } });
    fireEvent.change(estValueInput, { target: { value: "4500000" } });

    // 1. Open + Client
    fireEvent.click(screen.getByRole("button", { name: "إضافة عميل جديد" }));
    await screen.findByPlaceholderText("مثال: وزارة الصحة — الديوان العام");

    // 2. Inside + Client, open + Company and create Company B
    const addCompanyBtns = screen.getAllByRole("button", { name: "إضافة شركة جديدة" });
    fireEvent.click(addCompanyBtns[addCompanyBtns.length - 1]!);
    const compNameInput = await screen.findByLabelText("اسم الشركة *");
    fireEvent.change(compNameInput, { target: { value: "شركة ب الجديدة" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ الشركة" }));

    await waitFor(() => {
      expect(screen.queryByLabelText("اسم الشركة *")).toBeNull();
    });

    // 3. Create Client B inside NewClientDialog (now bound to Company B)
    const clientNameInput = screen.getByPlaceholderText("مثال: وزارة الصحة — الديوان العام");
    fireEvent.change(clientNameInput, { target: { value: "عميل شركة ب" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ العميل" }));

    await waitFor(() => {
      expect(screen.queryByPlaceholderText("مثال: وزارة الصحة — الديوان العام")).toBeNull();
    });

    // Draft fields preserved
    expect(nameInput.value).toBe("مشروع برج النخيل");
    expect(locationInput.value).toBe("جدة");
    expect(estValueInput.value).toBe("4500000");

    // Company B must be displayed as selected in ProjectFormDialog (not reverted to placeholder "اختر الشركة *…")
    await waitFor(() => {
      expect(screen.getByText("شركة ب الجديدة")).toBeInTheDocument();
      expect(screen.getByText(/عميل شركة ب/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "حفظ المشروع" }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
  });
});
