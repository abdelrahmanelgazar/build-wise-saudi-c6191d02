import { supabase } from "@/integrations/supabase/client";
import { isRevisionFrozen as isBoqRevisionFrozen } from "@/lib/boq-revisions/scope";
import { estimationClient } from "@/lib/estimation-client";
import { isLocalDevelopment } from "@/lib/local-development";
import type { Client, ClientContact, ClientType } from "@/types/client-tender";

export type WorkspaceClient = typeof estimationClient;

export interface ActiveWorkspaceContext {
  workspaceId: string;
  workspaceName: string;
  mode: "freelance" | "enterprise";
  ownerUserId: string | null;
  isOwner: boolean;
  canCreateCompany: boolean;
  scopeMode: "all_companies" | "scoped_companies";
  allowedCompanyIds: string[] | null;
}

export interface CompanyRecord {
  id: string;
  workspace_id: string;
  name: string;
  code: string | null;
  cr_number?: string | null;
  email?: string | null;
  phone?: string | null;
  default_indirect_pct?: number | null;
  default_overhead_pct?: number | null;
  default_profit_pct?: number | null;
  archived_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface CompanyClientLinkRecord {
  id: string;
  workspace_id: string;
  company_id: string;
  client_id: string;
  contact_name?: string | null;
  contact_email?: string | null;
  contact_phone?: string | null;
  archived_at?: string | null;
  created_at?: string;
  client?: Client | null;
}

export interface WorkspaceClientMatch extends Client {
  linkedCompanyIds: string[];
  isLinkedToTargetCompany: boolean;
}

export interface CreateCompanyInput {
  workspaceId?: string;
  name: string;
  code?: string | null;
  crNumber?: string | null;
  email?: string | null;
  phone?: string | null;
  defaultIndirectPct?: number | null;
  defaultOverheadPct?: number | null;
  defaultProfitPct?: number | null;
}

export interface UpdateCompanyInput {
  name?: string;
  code?: string | null;
  crNumber?: string | null;
  email?: string | null;
  phone?: string | null;
  defaultIndirectPct?: number | null;
  defaultOverheadPct?: number | null;
  defaultProfitPct?: number | null;
}

export interface CreateClientAndLinkInput {
  workspaceId?: string;
  companyId: string;
  name: string;
  code?: string;
  type?: ClientType;
  sector?: string | null;
  contacts?: ClientContact[];
  notes?: string | null;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
}

export interface LinkExistingClientInput {
  workspaceId?: string;
  companyId: string;
  clientId: string;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
}

export interface CreateProjectScopedInput {
  name: string;
  companyId: string;
  clientId: string;
  companyClientLinkId: string;
  workspaceId?: string;
  requestId?: string;
  code?: string | null;
  status?: string;
  estimatedValue?: number | null;
  budget?: number | null;
  location?: string | null;
  area?: string | null;
  duration?: string | null;
  contractType?: string | null;
  scopeOfWork?: string | null;
  tenderEntryDate?: string | null;
  lastRfiDate?: string | null;
  lastSubmitDate?: string | null;
  notes?: string | null;
  note?: string | null;
}

export interface LegacyUnlinkedProject {
  id: string;
  name: string;
  code: string | null;
  workspace_id: string | null;
  company_id: string | null;
  company_name: string | null;
  client_id: string | null;
  client_name: string | null;
  company_client_link_id: string | null;
  estimated_value: number | null;
  created_at?: string;
  reason: string;
}

export interface OrphanLegacyClient {
  id: string;
  name: string;
  code: string;
  workspace_id: string | null;
  type: ClientType;
  sector?: string | null;
  reason: string;
}

export type ResourcePriceTierName =
  | "approved_project_revision"
  | "project_rate"
  | "company_custom"
  | "workspace_base"
  | "needs_pricing";

export interface ResourcePriceResolution {
  unitPrice: number | null;
  tier: ResourcePriceTierName;
  sourceLabelAr: string;
  sourceLabelEn: string;
  matchKey: string;
  sourceRecordId: string | null;
  warning?: string;
}

export interface ResolveResourcePriceTierParams {
  resource: {
    id?: string | null;
    resource_code?: string | null;
    code?: string | null;
    name_ar?: string | null;
    specification?: string | null;
    unit?: string | null;
    pricing_unit?: string | null;
    unit_price?: number | null;
  };
  projectId?: string | null;
  companyId?: string | null;
  workspaceId?: string | null;
  projectBoqRevisionState?: string | null;
  frozenRevisionUnitPrice?: number | null;
  paItems?: Array<Record<string, any>>;
  resources?: Array<Record<string, any>>;
  supplierQuotes?: Array<Record<string, any>>;
  supplierQuoteItems?: Array<Record<string, any>>;
  asOfDate?: string;
}

const projectCreateReceipts = new Map<
  string,
  { signature: string; project: Record<string, any> }
>();

export function clearProjectCreateReceiptsForTest(): void {
  projectCreateReceipts.clear();
}

function normalizeTextKey(raw: string | null | undefined): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F]/g, "")
    .replace(/\s+/g, " ");
}

function createAbortError(message = "Aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function assertNotAborted(
  signal?: AbortSignal,
  requestToken?: number,
  getLatestToken?: () => number,
): void {
  if (signal?.aborted) {
    throw createAbortError("تم إلغاء الطلب لتبديل الشركة.");
  }
  if (requestToken !== undefined && getLatestToken && requestToken !== getLatestToken()) {
    throw createAbortError("تم تجاهل استجابة طلب قديم بعد تبديل الشركة.");
  }
}

export function isRevisionFrozen(state: string | null | undefined): boolean {
  if (!state) return false;
  return isBoqRevisionFrozen(state as Parameters<typeof isBoqRevisionFrozen>[0]);
}

/**
 * Resolves the active workspace context dynamically:
 * - Cloud mode: calls `get_or_bootstrap_my_workspace` RPC (or falls back to `workspaces` /
 *   `workspace_memberships` tables in mocked test clients). NEVER uses a hardcoded UUID in cloud paths.
 * - Local dev mode: resolves or bootstraps the local workspace in `workspaces`.
 */
export async function resolveActiveWorkspaceContext(options?: {
  client?: WorkspaceClient;
}): Promise<ActiveWorkspaceContext> {
  const db = options?.client ?? estimationClient;

  if (isLocalDevelopment()) {
    const { data: userData } = await db.auth.getUser();
    const localUserId = userData?.user?.id;
    if (!localUserId) {
      throw new Error("AUTH_REQUIRED: تعذر تحديد المستخدم المحلي.");
    }

    const { data: existingWs } = await (db as any).from("workspaces").select("*");
    const rows = ((existingWs as Array<Record<string, any>> | null) ?? []);
    const matched = rows.find((w) => w["owner_user_id"] === localUserId) ?? rows[0];
    if (matched) {
      return {
        workspaceId: String(matched["id"]),
        workspaceName: String(matched["name"] ?? "مساحة العمل الشخصية"),
        mode: matched["mode"] === "enterprise" ? "enterprise" : "freelance",
        ownerUserId: matched["owner_user_id"] ? String(matched["owner_user_id"]) : localUserId,
        isOwner: true,
        canCreateCompany: true,
        scopeMode: "all_companies",
        allowedCompanyIds: null,
      };
    }

    const { data: created, error: insErr } = await (db as any)
      .from("workspaces")
      .insert({
        id: localUserId,
        name: "مساحة العمل الشخصية",
        owner_user_id: localUserId,
        mode: "freelance",
      })
      .select("*")
      .single();
    if (insErr) {
      throw new Error(insErr.message || "تعذر تهيئة مساحة العمل المحلية.");
    }
    return {
      workspaceId: String((created as any)?.id ?? localUserId),
      workspaceName: String((created as any)?.name ?? "مساحة العمل الشخصية"),
      mode: "freelance",
      ownerUserId: localUserId,
      isOwner: true,
      canCreateCompany: true,
      scopeMode: "all_companies",
      allowedCompanyIds: null,
    };
  }

  // Cloud path: invoke server RPC first (never hardcoded workspace UUID)
  const rpcTarget = options?.client && typeof (options.client as any).rpc === "function"
    ? (options.client as any)
    : !options?.client
      ? (supabase as any)
      : null;

  if (rpcTarget && typeof rpcTarget.rpc === "function") {
    const { data, error } = await rpcTarget.rpc("get_or_bootstrap_my_workspace");
    if (!error && data && typeof data === "object" && (data as any).workspace_id) {
      const d = data as Record<string, any>;
      return {
        workspaceId: String(d["workspace_id"]),
        workspaceName: String(d["workspace_name"] ?? "مساحة العمل"),
        mode: d["mode"] === "enterprise" ? "enterprise" : "freelance",
        ownerUserId: d["owner_user_id"] ? String(d["owner_user_id"]) : null,
        isOwner: Boolean(d["is_owner"]),
        canCreateCompany: Boolean(d["can_create_company"]),
        scopeMode: d["scope_mode"] === "scoped_companies" ? "scoped_companies" : "all_companies",
        allowedCompanyIds: Array.isArray(d["allowed_company_ids"])
          ? d["allowed_company_ids"].map(String)
          : null,
      };
    }
    if (error && !options?.client) {
      throw new Error(error.message || "WORKSPACE_CONTEXT_UNAVAILABLE: تعذر تحديد مساحة العمل النشطة.");
    }
  }

  // Mocked test-client fallback using workspaces + workspace_memberships tables (still dynamic, zero hardcoded UUID)
  const { data: userData } = await db.auth.getUser();
  const userId = userData?.user?.id;
  if (!userId) {
    throw new Error("AUTH_REQUIRED: يجب تسجيل الدخول لتحديد مساحة العمل النشطة.");
  }

  const [{ data: wsRows }, { data: memRows }] = await Promise.all([
    (db as any).from("workspaces").select("*"),
    (db as any).from("workspace_memberships").select("*").eq("user_id", userId),
  ]);

  const workspaces = (wsRows as Array<Record<string, any>> | null) ?? [];
  const memberships = (memRows as Array<Record<string, any>> | null) ?? [];

  const owned = workspaces.find((w) => w["owner_user_id"] === userId);
  if (owned) {
    return {
      workspaceId: String(owned["id"]),
      workspaceName: String(owned["name"] ?? "مساحة العمل"),
      mode: owned["mode"] === "enterprise" ? "enterprise" : "freelance",
      ownerUserId: userId,
      isOwner: true,
      canCreateCompany: true,
      scopeMode: "all_companies",
      allowedCompanyIds: null,
    };
  }

  const firstMem = memberships[0];
  if (firstMem) {
    const ws = workspaces.find((w) => w["id"] === firstMem["workspace_id"]);
    const role = String(firstMem["role"] ?? "pricing_engineer");
    return {
      workspaceId: String(firstMem["workspace_id"]),
      workspaceName: String(ws?.["name"] ?? "مساحة العمل"),
      mode: ws?.["mode"] === "enterprise" ? "enterprise" : "freelance",
      ownerUserId: ws?.["owner_user_id"] ? String(ws["owner_user_id"]) : null,
      isOwner: false,
      canCreateCompany: ["data_admin", "approver", "pricing_engineer"].includes(role),
      scopeMode: "all_companies",
      allowedCompanyIds: null,
    };
  }

  throw new Error("WORKSPACE_CONTEXT_UNAVAILABLE: لا توجد مساحة عمل فعّالة لهذا الحساب.");
}

export async function listAuthorizedCompanies(options?: {
  workspaceId?: string;
  includeArchived?: boolean;
  allowedCompanyIds?: string[] | null;
  client?: WorkspaceClient;
}): Promise<CompanyRecord[]> {
  const db = options?.client ?? estimationClient;
  let query = db.from("companies").select("*").order("name", { ascending: true });
  if (options?.workspaceId) {
    query = query.eq("workspace_id", options.workspaceId);
  }
  const { data, error } = await query;
  if (error) throw error;

  let rows = ((data as unknown) as CompanyRecord[] | null) ?? [];
  if (!options?.includeArchived) {
    rows = rows.filter((c) => !c.archived_at);
  }
  if (options?.allowedCompanyIds) {
    const allowed = new Set(options.allowedCompanyIds);
    rows = rows.filter((c) => allowed.has(c.id));
  }
  return rows;
}

export async function createCompany(
  input: CreateCompanyInput,
  options?: { client?: WorkspaceClient },
): Promise<CompanyRecord> {
  const db = options?.client ?? estimationClient;
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error("VALIDATION_FAILED: اسم الشركة مطلوب.");
  }

  const workspaceId =
    input.workspaceId ?? (await resolveActiveWorkspaceContext({ client: db })).workspaceId;

  const existing = await listAuthorizedCompanies({ workspaceId, client: db });
  const targetNorm = normalizeTextKey(trimmedName);
  if (existing.some((c) => normalizeTextKey(c.name) === targetNorm)) {
    throw new Error("DUPLICATE_COMPANY: توجد شركة نشطة بنفس الاسم في مساحة العمل.");
  }

  const payload = {
    workspace_id: workspaceId,
    name: trimmedName,
    code: input.code?.trim() || null,
    cr_number: input.crNumber?.trim() || null,
    email: input.email?.trim() || null,
    phone: input.phone?.trim() || null,
    default_indirect_pct: input.defaultIndirectPct ?? null,
    default_overhead_pct: input.defaultOverheadPct ?? null,
    default_profit_pct: input.defaultProfitPct ?? null,
  };

  const { data, error } = await db.from("companies").insert(payload as any).select("*").single();
  if (error || !data) {
    throw error ?? new Error("تعذر إنشاء الشركة.");
  }
  return (data as unknown) as CompanyRecord;
}

export async function updateCompany(
  companyId: string,
  patch: UpdateCompanyInput,
  options?: { client?: WorkspaceClient },
): Promise<CompanyRecord> {
  const db = options?.client ?? estimationClient;
  const updates: Record<string, any> = {
    updated_at: new Date().toISOString(),
  };

  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new Error("VALIDATION_FAILED: اسم الشركة لا يمكن أن يكون فارغاً.");
    updates["name"] = trimmed;
  }
  if (patch.code !== undefined) updates["code"] = patch.code?.trim() || null;
  if (patch.crNumber !== undefined) updates["cr_number"] = patch.crNumber?.trim() || null;
  if (patch.email !== undefined) updates["email"] = patch.email?.trim() || null;
  if (patch.phone !== undefined) updates["phone"] = patch.phone?.trim() || null;
  if (patch.defaultIndirectPct !== undefined) updates["default_indirect_pct"] = patch.defaultIndirectPct;
  if (patch.defaultOverheadPct !== undefined) updates["default_overhead_pct"] = patch.defaultOverheadPct;
  if (patch.defaultProfitPct !== undefined) updates["default_profit_pct"] = patch.defaultProfitPct;

  const { data, error } = await db
    .from("companies")
    .update(updates as any)
    .eq("id", companyId)
    .select("*")
    .single();
  if (error || !data) throw error ?? new Error("تعذر تحديث بيانات الشركة.");

  if (updates["name"]) {
    await db
      .from("projects")
      .update({ company_name: updates["name"] } as any)
      .eq("company_id", companyId);
  }

  return (data as unknown) as CompanyRecord;
}

export async function archiveCompany(
  companyId: string,
  options?: { client?: WorkspaceClient },
): Promise<{ archivedAt: string }> {
  const db = options?.client ?? estimationClient;

  if (!isLocalDevelopment() && !options?.client) {
    const { data, error } = await (supabase as any).rpc("archive_company_atomic", {
      p_company_id: companyId,
    });
    if (error) throw new Error(error.message || "تعذر أرشفة الشركة.");
    const archivedAt = String(
      (data as any)?.company?.archived_at ??
        (data as any)?.archived_at ??
        new Date().toISOString(),
    );
    return { archivedAt };
  }

  const archivedAt = new Date().toISOString();
  const { error } = await db
    .from("companies")
    .update({ archived_at: archivedAt, updated_at: archivedAt } as any)
    .eq("id", companyId);
  if (error) throw error;
  return { archivedAt };
}

export async function listCompanyClientLinks(
  companyId: string,
  options?: {
    includeArchived?: boolean;
    signal?: AbortSignal;
    requestToken?: number;
    getLatestToken?: () => number;
    client?: WorkspaceClient;
  },
): Promise<CompanyClientLinkRecord[]> {
  assertNotAborted(options?.signal, options?.requestToken, options?.getLatestToken);
  const db = options?.client ?? estimationClient;

  const { data: linksData, error: linksErr } = await db
    .from("company_client_links")
    .select("*")
    .eq("company_id", companyId);
  if (linksErr) throw linksErr;

  assertNotAborted(options?.signal, options?.requestToken, options?.getLatestToken);

  let links = ((linksData as unknown) as CompanyClientLinkRecord[] | null) ?? [];
  if (!options?.includeArchived) {
    links = links.filter((l) => !l.archived_at);
  }
  if (links.length === 0) return [];

  const clientIds = Array.from(new Set(links.map((l) => l.client_id)));
  const clientsQuery = db.from("clients").select("*");
  const { data: clientsData, error: clientsErr } =
    typeof (clientsQuery as any).in === "function"
      ? await (clientsQuery as any).in("id", clientIds)
      : await clientsQuery;
  if (clientsErr) throw clientsErr;

  assertNotAborted(options?.signal, options?.requestToken, options?.getLatestToken);

  const clientMap = new Map<string, Client>();
  for (const c of ((clientsData as unknown) as Array<Client & { archived_at?: string | null }> | null) ?? []) {
    if (!options?.includeArchived && (c.status === "archived" || c.archived_at)) continue;
    if (clientIds.includes(c.id)) {
      clientMap.set(c.id, c);
    }
  }

  return links
    .filter((l) => clientMap.has(l.client_id) || options?.includeArchived)
    .map((l) => ({
      ...l,
      client: clientMap.get(l.client_id) ?? null,
    }))
    .sort((a, b) => (a.client?.name ?? "").localeCompare(b.client?.name ?? ""));
}

export async function findDuplicateClientsInWorkspace(
  name: string,
  options?: {
    workspaceId?: string;
    excludeCompanyId?: string;
    excludeClientId?: string;
    client?: WorkspaceClient;
  },
): Promise<WorkspaceClientMatch[]> {
  const targetNorm = normalizeTextKey(name);
  if (!targetNorm) return [];

  const db = options?.client ?? estimationClient;
  let clientsQuery = db.from("clients").select("*");
  if (options?.workspaceId) {
    clientsQuery = clientsQuery.eq("workspace_id", options.workspaceId);
  }

  let linksQuery = db.from("company_client_links").select("client_id, company_id, archived_at");
  if (options?.workspaceId) {
    linksQuery = linksQuery.eq("workspace_id", options.workspaceId);
  }

  const [{ data: clientsData }, { data: linksData }] = await Promise.all([clientsQuery, linksQuery]);

  const linksByClient = new Map<string, Set<string>>();
  for (const l of ((linksData as Array<Record<string, any>> | null) ?? [])) {
    if (l["archived_at"]) continue;
    const cid = String(l["client_id"]);
    if (!linksByClient.has(cid)) linksByClient.set(cid, new Set());
    linksByClient.get(cid)!.add(String(l["company_id"]));
  }

  const matches: WorkspaceClientMatch[] = [];
  for (const c of ((clientsData as Array<Client & { archived_at?: string | null }> | null) ?? [])) {
    if (c.status === "archived" || c.archived_at) continue;
    if (options?.excludeClientId && c.id === options.excludeClientId) continue;
    if (normalizeTextKey(c.name) !== targetNorm) continue;
    const linkedIds = Array.from(linksByClient.get(c.id) ?? []);
    matches.push({
      ...c,
      linkedCompanyIds: linkedIds,
      isLinkedToTargetCompany: Boolean(
        options?.excludeCompanyId && linkedIds.includes(options.excludeCompanyId),
      ),
    });
  }

  return matches;
}

export async function createClientAndLink(
  input: CreateClientAndLinkInput,
  options?: { client?: WorkspaceClient },
): Promise<{ client: Client; link: CompanyClientLinkRecord }> {
  const db = options?.client ?? estimationClient;
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error("VALIDATION_FAILED: اسم العميل مطلوب.");
  }
  if (!input.companyId) {
    throw new Error("VALIDATION_FAILED: يجب اختيار الشركة المرتبط بها العميل.");
  }

  const { data: compData, error: compErr } = await db
    .from("companies")
    .select("*")
    .eq("id", input.companyId)
    .maybeSingle();
  if (compErr) throw compErr;
  const company = (compData as unknown) as CompanyRecord | null;
  if (!company) {
    throw new Error("NOT_FOUND: الشركة المحددة غير موجودة.");
  }
  if (company.archived_at) {
    throw new Error("ARCHIVED_COMPANY: لا يمكن ربط عميل جديد بشركة مؤرشفة.");
  }

  const workspaceId = input.workspaceId ?? company.workspace_id;
  if (company.workspace_id !== workspaceId) {
    throw new Error("CROSS_WORKSPACE_MISMATCH: الشركة لا تنتمي إلى مساحة العمل المحددة.");
  }

  const code =
    input.code?.trim() || `CLI-${Math.floor(100 + Math.random() * 900)}`;

  if (!isLocalDevelopment() && !options?.client) {
    const { data, error } = await (supabase as any).rpc("create_client_with_company_link_atomic", {
      p_workspace_id: workspaceId,
      p_company_id: input.companyId,
      p_code: code,
      p_name: trimmedName,
      p_type: input.type ?? "government",
      p_sector: input.sector?.trim() || null,
      p_contacts: (input.contacts ?? []) as any,
      p_notes: input.notes?.trim() || null,
      p_contact_name: input.contactName?.trim() || null,
      p_contact_email: input.contactEmail?.trim() || null,
      p_contact_phone: input.contactPhone?.trim() || null,
    });
    if (error) throw new Error(error.message || "تعذر إنشاء العميل وربطه بالشركة.");
    const resObj = (data as any) ?? {};
    const client = resObj.client as Client;
    const link = { ...(resObj.link as CompanyClientLinkRecord), client };
    return { client, link };
  }

  const clientId = crypto.randomUUID();
  const { data: createdClient, error: cErr } = await db
    .from("clients")
    .insert({
      id: clientId,
      workspace_id: workspaceId,
      code,
      name: trimmedName,
      type: input.type ?? "government",
      sector: input.sector?.trim() || null,
      status: "active",
      contacts: (input.contacts ?? []) as any,
      notes: input.notes?.trim() || null,
    } as any)
    .select("*")
    .single();
  if (cErr || !createdClient) throw cErr ?? new Error("تعذر حفظ سجل العميل.");

  const { data: createdLink, error: lErr } = await db
    .from("company_client_links")
    .insert({
      workspace_id: workspaceId,
      company_id: input.companyId,
      client_id: (createdClient as any).id,
      contact_name: input.contactName?.trim() || null,
      contact_email: input.contactEmail?.trim() || null,
      contact_phone: input.contactPhone?.trim() || null,
    } as any)
    .select("*")
    .single();
  if (lErr || !createdLink) {
    await db.from("clients").delete().eq("id", (createdClient as any).id);
    throw lErr ?? new Error("تعذر إنشاء علاقة الربط بين الشركة والعميل.");
  }

  const client = (createdClient as unknown) as Client;
  const link: CompanyClientLinkRecord = {
    ...((createdLink as unknown) as CompanyClientLinkRecord),
    client,
  };
  return { client, link };
}

export async function linkExistingClientToCompany(
  input: LinkExistingClientInput,
  options?: { client?: WorkspaceClient },
): Promise<CompanyClientLinkRecord> {
  const db = options?.client ?? estimationClient;
  const [{ data: compData, error: compErr }, { data: cliData, error: cliErr }] = await Promise.all([
    db.from("companies").select("*").eq("id", input.companyId).maybeSingle(),
    db.from("clients").select("*").eq("id", input.clientId).maybeSingle(),
  ]);
  if (compErr) throw compErr;
  if (cliErr) throw cliErr;

  const company = (compData as unknown) as CompanyRecord | null;
  const clientRow = (cliData as unknown) as (Client & { workspace_id?: string | null; archived_at?: string | null }) | null;
  if (!company) throw new Error("NOT_FOUND: الشركة غير موجودة.");
  if (company.archived_at) throw new Error("ARCHIVED_COMPANY: لا يمكن الربط بشركة مؤرشفة.");
  if (!clientRow) throw new Error("NOT_FOUND: العميل غير موجود.");
  if (clientRow.status === "archived" || clientRow.archived_at) {
    throw new Error("ARCHIVED_CLIENT: لا يمكن ربط عميل مؤرشف.");
  }

  const workspaceId = input.workspaceId ?? company.workspace_id;
  if (company.workspace_id !== workspaceId) {
    throw new Error("CROSS_WORKSPACE_MISMATCH: الشركة خارج مساحة العمل المحددة.");
  }

  if (clientRow.workspace_id == null) {
    const { error: claimErr } = await db
      .from("clients")
      .update({ workspace_id: workspaceId } as any)
      .eq("id", clientRow.id);
    if (claimErr) throw claimErr;
    clientRow.workspace_id = workspaceId;
  } else if (clientRow.workspace_id !== workspaceId) {
    throw new Error("CROSS_WORKSPACE_MISMATCH: لا يمكن ربط عميل من مساحة عمل مختلفة.");
  }

  const { data: existingLinks } = await db
    .from("company_client_links")
    .select("*")
    .eq("company_id", input.companyId);

  const existing = (((existingLinks as unknown) as CompanyClientLinkRecord[] | null) ?? []).find(
    (l) => l.client_id === input.clientId,
  );

  if (existing) {
    const { data: updated, error: updErr } = await db
      .from("company_client_links")
      .update({
        archived_at: null,
        contact_name:
          input.contactName !== undefined ? (input.contactName?.trim() || null) : existing.contact_name ?? null,
        contact_email:
          input.contactEmail !== undefined ? (input.contactEmail?.trim() || null) : existing.contact_email ?? null,
        contact_phone:
          input.contactPhone !== undefined ? (input.contactPhone?.trim() || null) : existing.contact_phone ?? null,
      } as any)
      .eq("id", existing.id)
      .select("*")
      .single();
    if (updErr || !updated) throw updErr ?? new Error("تعذر تحديث ربط العميل بالشركة.");
    return { ...((updated as unknown) as CompanyClientLinkRecord), client: clientRow };
  }

  const { data: inserted, error: insErr } = await db
    .from("company_client_links")
    .insert({
      workspace_id: workspaceId,
      company_id: input.companyId,
      client_id: input.clientId,
      contact_name: input.contactName?.trim() || null,
      contact_email: input.contactEmail?.trim() || null,
      contact_phone: input.contactPhone?.trim() || null,
    } as any)
    .select("*")
    .single();
  if (insErr || !inserted) throw insErr ?? new Error("تعذر ربط العميل بالشركة.");

  return { ...((inserted as unknown) as CompanyClientLinkRecord), client: clientRow };
}

export async function createProjectScoped(
  input: CreateProjectScopedInput,
  options?: { client?: WorkspaceClient },
): Promise<Record<string, any>> {
  const db = options?.client ?? estimationClient;
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error("VALIDATION_FAILED: اسم المشروع مطلوب.");
  }
  if (!input.companyId || !input.clientId || !input.companyClientLinkId) {
    throw new Error(
      "VALIDATION_FAILED: يجب تحديد الشركة والعميل وعلاقة الربط قبل حفظ المشروع.",
    );
  }

  const requestSignature = JSON.stringify({
    name: trimmedName,
    companyId: input.companyId,
    clientId: input.clientId,
    companyClientLinkId: input.companyClientLinkId,
  });

  if (input.requestId) {
    const existingReceipt = projectCreateReceipts.get(input.requestId);
    if (existingReceipt) {
      if (existingReceipt.signature !== requestSignature) {
        throw new Error("IDEMPOTENCY_CONFLICT: مفتاح الطلب مستخدم لبيانات مشروع مختلفة.");
      }
      return existingReceipt.project;
    }
  }

  const [{ data: compData, error: compErr }, { data: cliData, error: cliErr }, { data: linkData, error: linkErr }] =
    await Promise.all([
      db.from("companies").select("*").eq("id", input.companyId).maybeSingle(),
      db.from("clients").select("*").eq("id", input.clientId).maybeSingle(),
      db.from("company_client_links").select("*").eq("id", input.companyClientLinkId).maybeSingle(),
    ]);
  if (compErr) throw compErr;
  if (cliErr) throw cliErr;
  if (linkErr) throw linkErr;

  const company = (compData as unknown) as CompanyRecord | null;
  const clientRow = (cliData as unknown) as (Client & { workspace_id?: string | null; archived_at?: string | null }) | null;
  const link = (linkData as unknown) as CompanyClientLinkRecord | null;

  if (!company || company.archived_at) {
    throw new Error("CROSS_COMPANY_LINK_MISMATCH: الشركة غير موجودة أو مؤرشفة.");
  }
  if (!clientRow || clientRow.status === "archived" || clientRow.archived_at) {
    throw new Error("CROSS_COMPANY_LINK_MISMATCH: العميل غير موجود أو مؤرشف.");
  }
  if (!link || link.archived_at) {
    throw new Error("CROSS_COMPANY_LINK_MISMATCH: علاقة الربط بين الشركة والعميل غير موجودة أو مؤرشفة.");
  }
  if (link.company_id !== input.companyId || link.client_id !== input.clientId) {
    throw new Error(
      "CROSS_COMPANY_LINK_MISMATCH: علاقة الربط المحددة لا تتطابق مع الشركة والعميل المختارين.",
    );
  }
  if (link.workspace_id !== company.workspace_id) {
    throw new Error("CROSS_COMPANY_LINK_MISMATCH: عدم تطابق مساحة العمل بين الشركة والرابط.");
  }
  if (input.workspaceId && link.workspace_id !== input.workspaceId) {
    throw new Error("CROSS_COMPANY_LINK_MISMATCH: الرابط لا ينتمي لمساحة العمل النشطة.");
  }
  if (clientRow.workspace_id != null && clientRow.workspace_id !== link.workspace_id) {
    throw new Error("CROSS_COMPANY_LINK_MISMATCH: العميل لا ينتمي إلى نفس مساحة عمل الشركة.");
  }

  const { data: userData } = await db.auth.getUser();
  const userId = userData?.user?.id;
  if (!userId) {
    throw new Error("AUTH_REQUIRED: يجب تسجيل الدخول قبل إنشاء مشروع.");
  }

  const payload = {
    workspace_id: link.workspace_id,
    user_id: userId,
    name: trimmedName,
    code: input.code?.trim() || null,
    company_id: company.id,
    company_name: company.name,
    client_id: clientRow.id,
    client_name: clientRow.name,
    company_client_link_id: link.id,
    status: input.status ?? "studying",
    estimated_value: input.estimatedValue ?? null,
    budget: input.budget ?? null,
    location: input.location?.trim() || null,
    area: input.area?.trim() || null,
    duration: input.duration?.trim() || null,
    contract_type: input.contractType?.trim() || null,
    scope_of_work: input.scopeOfWork?.trim() || null,
    tender_entry_date: input.tenderEntryDate || null,
    last_rfi_date: input.lastRfiDate || null,
    last_submit_date: input.lastSubmitDate || null,
    notes: input.notes?.trim() || null,
    note: input.note?.trim() || null,
  };

  const { data: created, error: insErr } = await db
    .from("projects")
    .insert(payload as any)
    .select("*")
    .single();
  if (insErr || !created) throw insErr ?? new Error("تعذر إنشاء المشروع.");

  const projectRecord = (created as unknown) as Record<string, any>;
  if (input.requestId) {
    projectCreateReceipts.set(input.requestId, {
      signature: requestSignature,
      project: projectRecord,
    });
  }
  return projectRecord;
}

export async function listUnlinkedLegacyProjects(options?: {
  workspaceId?: string;
  client?: WorkspaceClient;
}): Promise<LegacyUnlinkedProject[]> {
  const db = options?.client ?? estimationClient;
  let query = db.from("projects").select("*").order("created_at", { ascending: false });
  if (options?.workspaceId) {
    query = query.eq("workspace_id", options.workspaceId);
  }
  const { data, error } = await query;
  if (error) throw error;

  const rows = ((data as unknown) as Array<Record<string, any>> | null) ?? [];
  return rows
    .filter((p) => !p["company_id"] || !p["client_id"] || !p["company_client_link_id"])
    .map((p) => {
      const missingCompany = !p["company_id"];
      const missingClient = !p["client_id"];
      const reason =
        missingCompany && missingClient
          ? "missing_company_and_client"
          : missingCompany
            ? "missing_company"
            : missingClient
              ? "missing_client"
              : "missing_company_client_link";
      return {
        id: String(p["id"]),
        name: String(p["name"] ?? ""),
        code: p["code"] ? String(p["code"]) : null,
        workspace_id: p["workspace_id"] ? String(p["workspace_id"]) : null,
        company_id: p["company_id"] ? String(p["company_id"]) : null,
        company_name: p["company_name"] ? String(p["company_name"]) : null,
        client_id: p["client_id"] ? String(p["client_id"]) : null,
        client_name: p["client_name"] ? String(p["client_name"]) : null,
        company_client_link_id: p["company_client_link_id"] ? String(p["company_client_link_id"]) : null,
        estimated_value: p["estimated_value"] != null ? Number(p["estimated_value"]) : null,
        ...(p["created_at"] ? { created_at: String(p["created_at"]) } : {}),
        reason,
      };
    });
}

export async function listOrphanLegacyClients(options?: {
  client?: WorkspaceClient;
}): Promise<OrphanLegacyClient[]> {
  const db = options?.client ?? estimationClient;
  const { data, error } = await db.from("clients").select("*");
  if (error) throw error;

  const rows = ((data as unknown) as Array<Record<string, any>> | null) ?? [];
  return rows
    .filter((c) => c["workspace_id"] == null && c["status"] !== "archived" && !c["archived_at"])
    .map((c) => ({
      id: String(c["id"]),
      name: String(c["name"] ?? ""),
      code: String(c["code"] ?? ""),
      workspace_id: null,
      type: (c["type"] as ClientType) ?? "government",
      sector: c["sector"] ? String(c["sector"]) : null,
      reason: "orphan_unlinked_client",
    }));
}

export async function linkLegacyProject(
  params: {
    projectId: string;
    companyId: string;
    clientId: string;
  },
  options?: { client?: WorkspaceClient },
): Promise<{ project: Record<string, any>; link: CompanyClientLinkRecord }> {
  const db = options?.client ?? estimationClient;

  if (!isLocalDevelopment() && !options?.client) {
    const { data, error } = await (supabase as any).rpc("link_legacy_project_atomic", {
      p_project_id: params.projectId,
      p_company_id: params.companyId,
      p_client_id: params.clientId,
    });
    if (error) throw new Error(error.message || "تعذر ربط المشروع القديم بالشركة والعميل.");
    const resObj = (data as any) ?? {};
    return {
      project: resObj.project ?? {},
      link: resObj.link ?? {},
    };
  }

  const [{ data: projData }, { data: compData }, { data: cliData }] = await Promise.all([
    db.from("projects").select("*").eq("id", params.projectId).maybeSingle(),
    db.from("companies").select("*").eq("id", params.companyId).maybeSingle(),
    db.from("clients").select("*").eq("id", params.clientId).maybeSingle(),
  ]);

  const project = (projData as unknown) as Record<string, any> | null;
  const company = (compData as unknown) as CompanyRecord | null;
  const clientRow = (cliData as unknown) as (Client & { workspace_id?: string | null }) | null;

  if (!project) throw new Error("NOT_FOUND: المشروع غير موجود.");
  if (!company || company.archived_at) throw new Error("NOT_FOUND: الشركة غير موجودة أو مؤرشفة.");
  if (!clientRow || clientRow.status === "archived") {
    throw new Error("NOT_FOUND: العميل غير موجود أو مؤرشف.");
  }

  if (project["workspace_id"] != null && project["workspace_id"] !== company.workspace_id) {
    throw new Error("CROSS_WORKSPACE_MISMATCH: المشروع لا ينتمي إلى مساحة عمل الشركة.");
  }

  const link = await linkExistingClientToCompany(
    {
      workspaceId: company.workspace_id,
      companyId: company.id,
      clientId: clientRow.id,
    },
    { client: db },
  );

  const { data: updatedProject, error: updErr } = await db
    .from("projects")
    .update({
      workspace_id: company.workspace_id,
      company_id: company.id,
      company_name: company.name,
      client_id: clientRow.id,
      client_name: clientRow.name,
      company_client_link_id: link.id,
    } as any)
    .eq("id", params.projectId)
    .select("*")
    .single();
  if (updErr || !updatedProject) throw updErr ?? new Error("تعذر تحديث ربط المشروع.");

  try {
    await (db as any)
      .from("legacy_migration_audit")
      .update({ resolved_at: new Date().toISOString() })
      .eq("entity_id", params.projectId);
  } catch {
    // audit table may be absent in minimal unit-test mocks
  }

  return {
    project: (updatedProject as unknown) as Record<string, any>,
    link,
  };
}

/**
 * Deterministic resource matching key used across 3-tier pricing resolution:
 * 1. `resource_code` -> `rc:<norm>`
 * 2. `code` -> `code:<norm>`
 * 3. `name_ar` (or `specification`) + `unit` -> `nu:<norm(name)>|<norm(unit)>`
 */
export function buildResourceMatchKey(resource: {
  resource_code?: string | null;
  code?: string | null;
  name_ar?: string | null;
  specification?: string | null;
  unit?: string | null;
  pricing_unit?: string | null;
}): string {
  const rc = normalizeTextKey(resource.resource_code);
  if (rc) return `rc:${rc}`;
  const code = normalizeTextKey(resource.code);
  if (code) return `code:${code}`;
  const name = normalizeTextKey(resource.name_ar ?? resource.specification);
  const unit = normalizeTextKey(resource.unit ?? resource.pricing_unit);
  return `nu:${name}|${unit}`;
}

function positivePriceOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function isQuoteExpired(quote: Record<string, any>, asOfDate?: string): boolean {
  if (quote["status"] === "expired") return true;
  if (!quote["validity_date"]) return false;
  const expiry = new Date(String(quote["validity_date"]));
  if (Number.isNaN(expiry.getTime())) return false;
  const ref = asOfDate ? new Date(asOfDate) : new Date();
  return expiry.getTime() < ref.setHours(0, 0, 0, 0);
}

/**
 * Resolves the effective resource unit price across the 3-tier hierarchy:
 * 1. Approved project / frozen revision rate (`approved_project_revision` / `project_rate`)
 * 2. Company custom resource or active non-expired company supplier quote (`company_custom`)
 * 3. Workspace base resource (`workspace_base`)
 * 4. Explicit `"needs_pricing"` warning (`unitPrice: null`) when no positive rate exists
 *
 * Rows with `unit_price == null || unit_price <= 0` fall through to lower tiers!
 */
export function resolveResourcePriceTier(
  params: ResolveResourcePriceTierParams,
): ResourcePriceResolution {
  const matchKey = buildResourceMatchKey(params.resource);
  const resourceNameUnitKey = buildResourceMatchKey({
    name_ar: params.resource.name_ar ?? params.resource.specification ?? null,
    unit: params.resource.unit ?? params.resource.pricing_unit ?? null,
  });
  const hasNonEmptyNameUnit = resourceNameUnitKey !== "nu:|";
  const resourceId = params.resource.id ?? null;
  const frozen = isRevisionFrozen(params.projectBoqRevisionState);

  const matchesCandidate = (
    candidate: Record<string, any>,
    opts?: { allowNameUnitFallbackWhenCoded?: boolean },
  ): boolean => {
    const candKey = buildResourceMatchKey({
      resource_code: candidate["resource_code"] ?? null,
      code: candidate["code"] ?? null,
      name_ar: candidate["name_ar"] ?? candidate["description_ar"] ?? candidate["specification"] ?? null,
      unit: candidate["unit"] ?? candidate["pricing_unit"] ?? candidate["base_unit"] ?? null,
    });
    if (candKey === matchKey) return true;
    if (!hasNonEmptyNameUnit) return false;
    const candidateHasExplicitCode = Boolean(
      normalizeTextKey(candidate["resource_code"]) || normalizeTextKey(candidate["code"]),
    );
    const resourceHasExplicitCode = Boolean(
      normalizeTextKey(params.resource.resource_code) || normalizeTextKey(params.resource.code),
    );
    if (
      !opts?.allowNameUnitFallbackWhenCoded &&
      candidateHasExplicitCode &&
      resourceHasExplicitCode
    ) {
      return false;
    }
    const candNuKey = buildResourceMatchKey({
      name_ar: candidate["name_ar"] ?? candidate["description_ar"] ?? candidate["specification"] ?? null,
      unit: candidate["unit"] ?? candidate["pricing_unit"] ?? candidate["base_unit"] ?? null,
    });
    return candNuKey === resourceNameUnitKey;
  };

  // Tier 1: Frozen revision snapshot or active project rate
  if (frozen) {
    const frozenPrice = positivePriceOrNull(params.frozenRevisionUnitPrice);
    if (frozenPrice !== null) {
      return {
        unitPrice: frozenPrice,
        tier: "approved_project_revision",
        sourceLabelAr: "سعر مراجعة معتمدة (مجمد)",
        sourceLabelEn: "Approved Revision (Frozen)",
        matchKey,
        sourceRecordId: resourceId,
      };
    }
  }

  const projectPaMatch = (params.paItems ?? []).find((pa) => {
    if (params.projectId && pa["project_id"] && pa["project_id"] !== params.projectId) return false;
    const idMatch = Boolean(resourceId && pa["resource_id"] === resourceId);
    return (
      (idMatch || matchesCandidate(pa, { allowNameUnitFallbackWhenCoded: true })) &&
      positivePriceOrNull(pa["unit_price"]) !== null
    );
  });

  if (projectPaMatch) {
    return {
      unitPrice: positivePriceOrNull(projectPaMatch["unit_price"]),
      tier: frozen ? "approved_project_revision" : "project_rate",
      sourceLabelAr: frozen ? "سعر مراجعة معتمدة (مجمد)" : "سعر المشروع",
      sourceLabelEn: frozen ? "Approved Revision (Frozen)" : "Project Rate",
      matchKey,
      sourceRecordId: projectPaMatch["id"] ? String(projectPaMatch["id"]) : null,
    };
  }

  const resources = params.resources ?? [];
  if (params.projectId) {
    const projResMatch = resources.find((r) => {
      if (r["archived_at"]) return false;
      if (r["project_id"] !== params.projectId) return false;
      const idMatch = Boolean(resourceId && r["id"] === resourceId);
      return (idMatch || matchesCandidate(r)) && positivePriceOrNull(r["unit_price"]) !== null;
    });
    if (projResMatch) {
      return {
        unitPrice: positivePriceOrNull(projResMatch["unit_price"]),
        tier: frozen ? "approved_project_revision" : "project_rate",
        sourceLabelAr: frozen ? "سعر مراجعة معتمدة (مجمد)" : "سعر المشروع",
        sourceLabelEn: frozen ? "Approved Revision (Frozen)" : "Project Rate",
        matchKey,
        sourceRecordId: String(projResMatch["id"]),
      };
    }
  }

  if (frozen) {
    const fallbackFrozen = positivePriceOrNull(params.resource.unit_price);
    if (fallbackFrozen !== null) {
      return {
        unitPrice: fallbackFrozen,
        tier: "approved_project_revision",
        sourceLabelAr: "سعر مراجعة معتمدة (مجمد)",
        sourceLabelEn: "Approved Revision (Frozen)",
        matchKey,
        sourceRecordId: resourceId,
      };
    }
    // Frozen revisions MUST NEVER pull live Tier 2 / Tier 3 catalog rates when frozen rate is unset.
    return {
      unitPrice: null,
      tier: "needs_pricing",
      sourceLabelAr: "بحاجة إلى تسعير",
      sourceLabelEn: "Needs Pricing",
      matchKey,
      sourceRecordId: null,
      warning: "بحاجة إلى تسعير — المراجعة المعتمدة مجمدة ولا يوجد سعر معتمد مسجل لها",
    };
  }

  // Tier 2: Company custom resource or active non-expired company supplier quote
  if (params.companyId) {
    const companyResMatch = resources.find((r) => {
      if (r["archived_at"]) return false;
      if (r["company_id"] !== params.companyId || r["project_id"] != null) return false;
      const idMatch = Boolean(resourceId && r["id"] === resourceId);
      return (idMatch || matchesCandidate(r)) && positivePriceOrNull(r["unit_price"]) !== null;
    });
    if (companyResMatch) {
      return {
        unitPrice: positivePriceOrNull(companyResMatch["unit_price"]),
        tier: "company_custom",
        sourceLabelAr: "مخصص للشركة",
        sourceLabelEn: "Company Custom",
        matchKey,
        sourceRecordId: String(companyResMatch["id"]),
      };
    }

    const activeQuoteIds = new Set(
      (params.supplierQuotes ?? [])
        .filter(
          (q) =>
            !q["archived_at"] &&
            q["company_id"] === params.companyId &&
            !isQuoteExpired(q, params.asOfDate),
        )
        .map((q) => String(q["id"])),
    );

    if (activeQuoteIds.size > 0) {
      const quoteItemMatch = (params.supplierQuoteItems ?? []).find((qi) => {
        if (!activeQuoteIds.has(String(qi["quote_id"]))) return false;
        const idMatch = Boolean(resourceId && qi["resource_id"] === resourceId);
        const price =
          positivePriceOrNull(qi["unit_price"]) ??
          positivePriceOrNull(qi["original_unit_price"]);
        return (
          (idMatch || matchesCandidate(qi, { allowNameUnitFallbackWhenCoded: true })) &&
          price !== null
        );
      });
      if (quoteItemMatch) {
        return {
          unitPrice:
            positivePriceOrNull(quoteItemMatch["unit_price"]) ??
            positivePriceOrNull(quoteItemMatch["original_unit_price"]),
          tier: "company_custom",
          sourceLabelAr: "مخصص للشركة (عرض مورد)",
          sourceLabelEn: "Company Custom (Supplier Quote)",
          matchKey,
          sourceRecordId: String(quoteItemMatch["id"]),
        };
      }
    }
  }

  // Tier 3: Workspace base resource (company_id == null && project_id == null)
  if (params.workspaceId) {
    const wsResMatch = resources.find((r) => {
      if (r["archived_at"]) return false;
      if (r["workspace_id"] !== params.workspaceId) return false;
      if (r["company_id"] != null || r["project_id"] != null) return false;
      const idMatch = Boolean(resourceId && r["id"] === resourceId);
      return (idMatch || matchesCandidate(r)) && positivePriceOrNull(r["unit_price"]) !== null;
    });
    if (wsResMatch) {
      return {
        unitPrice: positivePriceOrNull(wsResMatch["unit_price"]),
        tier: "workspace_base",
        sourceLabelAr: "مكتبة المساحة",
        sourceLabelEn: "Workspace Base",
        matchKey,
        sourceRecordId: String(wsResMatch["id"]),
      };
    }
  }

  // Tier 4: Explicit warning
  return {
    unitPrice: null,
    tier: "needs_pricing",
    sourceLabelAr: "بحاجة إلى تسعير",
    sourceLabelEn: "Needs Pricing",
    matchKey,
    sourceRecordId: null,
    warning: "بحاجة إلى تسعير — لا يوجد سعر في المشروع أو الشركة أو المكتبة الأساسية",
  };
}
