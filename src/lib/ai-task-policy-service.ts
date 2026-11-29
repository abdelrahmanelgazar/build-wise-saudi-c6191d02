import {
  AI_TASK_CATALOG,
  type AiModelCatalogSnapshot,
  type AiProviderId,
  type AiQualificationResult,
  type AiTaskRoutingPolicyDto,
  type AiTaskType,
} from "./ai-provider-catalog";

interface TaskPoliciesFilePayload {
  version: 1;
  policies: AiTaskRoutingPolicyDto[];
  updatedAt: string;
}

const memPolicyStore: TaskPoliciesFilePayload = {
  version: 1,
  policies: [],
  updatedAt: new Date().toISOString(),
};

function resolvePolicyFilePath(customPath?: string): string {
  return customPath || `${process.cwd()}/data/ai-task-policies.local.json`;
}

async function readPolicyStore(customPath?: string): Promise<TaskPoliciesFilePayload> {
  try {
    const fs = await import("node:fs/promises");
    const raw = await fs.readFile(resolvePolicyFilePath(customPath), "utf8");
    const parsed = JSON.parse(raw) as TaskPoliciesFilePayload;
    if (parsed && Array.isArray(parsed.policies)) {
      return parsed;
    }
  } catch {
    // fallback to memory store when FS unavailable
  }
  return memPolicyStore;
}

async function writePolicyStore(payload: TaskPoliciesFilePayload, customPath?: string): Promise<void> {
  memPolicyStore.policies = payload.policies;
  memPolicyStore.updatedAt = payload.updatedAt;
  try {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const target = resolvePolicyFilePath(customPath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify(payload, null, 2), "utf8");
  } catch {
    // ignore read-only FS runtimes
  }
}

export function buildDefaultTaskPolicies(): AiTaskRoutingPolicyDto[] {
  const now = new Date().toISOString();
  return AI_TASK_CATALOG.map((task) => ({
    id: `default-policy-${task.id}`,
    taskType: task.id,
    versionNo: 1,
    status: "active",
    allowedProviders:
      task.id === "pricing_apply" ? ["gemini"] : ["gemini", "openrouter", "openai", "anthropic"],
    primaryProvider: "gemini",
    primaryModelId: task.usesDeterministicEngine ? "taqdiri-estimation-calc" : "gemini-2.5-flash",
    fallbackProvider: task.id === "general_chat" ? "openrouter" : null,
    fallbackModelId: task.id === "general_chat" ? "openrouter/free" : null,
    freeOnlyMode: false,
    allowDataSharingWithProvider: task.id !== "pricing_apply",
    anonymizeParties: true,
    budgetCapSar: null,
    promptVersion: "v1.0",
    schemaVersion: "boq-match-v1",
    lastQualificationResult: null,
    previousActivePolicyId: null,
    updatedAt: now,
  }));
}

export async function getTaskRoutingPoliciesServerStore(opts?: {
  policyFilePath?: string | undefined;
}): Promise<{
  activeByTask: Record<AiTaskType, AiTaskRoutingPolicyDto>;
  draftByTask: Partial<Record<AiTaskType, AiTaskRoutingPolicyDto>>;
  history: AiTaskRoutingPolicyDto[];
}> {
  const store = await readPolicyStore(opts?.policyFilePath);
  const defaults = buildDefaultTaskPolicies();
  const activeByTask = {} as Record<AiTaskType, AiTaskRoutingPolicyDto>;
  const draftByTask: Partial<Record<AiTaskType, AiTaskRoutingPolicyDto>> = {};

  for (const def of defaults) {
    const active = store.policies
      .filter((p) => p.taskType === def.taskType && p.status === "active")
      .sort((a, b) => b.versionNo - a.versionNo)[0];
    activeByTask[def.taskType] = active ?? def;

    const latestDraft = store.policies
      .filter((p) => p.taskType === def.taskType && (p.status === "draft" || p.status === "qualified"))
      .sort((a, b) => b.versionNo - a.versionNo)[0];
    if (latestDraft) {
      draftByTask[def.taskType] = latestDraft;
    }
  }

  return {
    activeByTask,
    draftByTask,
    history: store.policies.slice().sort((a, b) => b.versionNo - a.versionNo),
  };
}

export async function saveDraftTaskPolicyServerStore(opts: {
  taskType: AiTaskType;
  allowedProviders: AiProviderId[];
  primaryProvider: AiProviderId;
  primaryModelId: string;
  fallbackProvider?: AiProviderId | null | undefined;
  fallbackModelId?: string | null | undefined;
  freeOnlyMode?: boolean | undefined;
  allowDataSharingWithProvider?: boolean | undefined;
  anonymizeParties?: boolean | undefined;
  budgetCapSar?: number | null | undefined;
  policyFilePath?: string | undefined;
}): Promise<AiTaskRoutingPolicyDto> {
  if (opts.taskType === "pricing_apply") {
    throw new Error("مهمة التسعير والتطبيق مقيدة بمحرّك الحسابات الحتمي في تقديري ولا تُسند إلى نموذج لغة.");
  }

  const store = await readPolicyStore(opts.policyFilePath);
  const maxVersion = store.policies
    .filter((p) => p.taskType === opts.taskType)
    .reduce((max, p) => Math.max(max, p.versionNo), 1);
  const prevActive = store.policies.find((p) => p.taskType === opts.taskType && p.status === "active");
  const now = new Date().toISOString();

  const draft: AiTaskRoutingPolicyDto = {
    id: `pol-${opts.taskType}-v${maxVersion + 1}-${Date.now().toString(36)}`,
    taskType: opts.taskType,
    versionNo: maxVersion + 1,
    status: "draft",
    allowedProviders:
      opts.allowedProviders.length > 0 ? Array.from(new Set(opts.allowedProviders)) : [opts.primaryProvider],
    primaryProvider: opts.primaryProvider,
    primaryModelId: opts.primaryModelId.trim(),
    fallbackProvider: opts.fallbackProvider ?? null,
    fallbackModelId: opts.fallbackModelId?.trim() || null,
    freeOnlyMode: Boolean(opts.freeOnlyMode),
    allowDataSharingWithProvider: opts.allowDataSharingWithProvider !== false,
    anonymizeParties: opts.anonymizeParties !== false,
    budgetCapSar: typeof opts.budgetCapSar === "number" && opts.budgetCapSar > 0 ? opts.budgetCapSar : null,
    promptVersion: "v1.0",
    schemaVersion: "boq-match-v1",
    lastQualificationResult: null,
    previousActivePolicyId: prevActive?.id ?? null,
    updatedAt: now,
  };

  store.policies = [
    ...store.policies.filter((p) => !(p.taskType === opts.taskType && (p.status === "draft" || p.status === "qualified"))),
    draft,
  ];
  store.updatedAt = now;
  await writePolicyStore(store, opts.policyFilePath);
  return draft;
}

export function evaluateTaskModelEligibility(params: {
  taskType: AiTaskType;
  provider: AiProviderId;
  modelId: string;
  freeOnlyMode: boolean;
  allowDataSharingWithProvider: boolean;
  catalogSnapshot?: AiModelCatalogSnapshot | null | undefined;
}): { eligible: boolean; reason: string | null } {
  if (params.taskType === "pricing_apply") {
    return { eligible: true, reason: null };
  }
  if (params.taskType === "quote_ocr_translation" && !params.allowDataSharingWithProvider) {
    return {
      eligible: false,
      reason: "مهمة ترجمة/مراجعة العروض تتطلب تفعيل الموافقة على مشاركة بيانات العرض مع المزوّد المحدد.",
    };
  }
  const entry = params.catalogSnapshot?.models.find((m) => m.modelId === params.modelId);
  if (entry && !entry.isAvailable) {
    return {
      eligible: false,
      reason: entry.deprecatedReason || "النموذج غائب عن آخر جلب ناجح للكتالوج — غير متاح للاختبارات الجديدة.",
    };
  }
  if (params.freeOnlyMode && params.provider === "openrouter") {
    if (!entry) {
      if (params.modelId !== "openrouter/free") {
        return {
          eligible: false,
          reason: "وضع «مجاني فقط» يتطلب تحديث كتالوج OpenRouter والتحقق من صفرية تكلفة الإدخال والإخراج والوسائط.",
        };
      }
    } else if (!entry.pricing.isFreeVerified || entry.pricing.hasExtraMediaOrToolFees) {
      return {
        eligible: false,
        reason: entry.pricing.freeBasis || "النموذج غير مؤكد المجانية في وضع «مجاني فقط» — تم تعليق التشغيل الآلي.",
      };
    }
  }
  if (params.taskType === "boq_matching" && entry && !entry.capabilities.structuredJson) {
    return {
      eligible: false,
      reason: "مهمة مطابقة BOQ تتطلب نموذجاً مؤهلاً للإخراج المنظم JSON Schema.",
    };
  }
  return { eligible: true, reason: null };
}

export async function recordQualificationResultServerStore(opts: {
  policyId?: string | undefined;
  taskType: AiTaskType;
  result: AiQualificationResult;
  policyFilePath?: string | undefined;
}): Promise<AiTaskRoutingPolicyDto> {
  const store = await readPolicyStore(opts.policyFilePath);
  const now = new Date().toISOString();
  let target = store.policies.find(
    (p) => (opts.policyId ? p.id === opts.policyId : p.taskType === opts.taskType && (p.status === "draft" || p.status === "qualified")),
  );

  if (!target) {
    target = {
      id: `pol-${opts.taskType}-v2-${Date.now().toString(36)}`,
      taskType: opts.taskType,
      versionNo: 2,
      status: "draft",
      allowedProviders: [opts.result.provider],
      primaryProvider: opts.result.provider,
      primaryModelId: opts.result.modelId,
      fallbackProvider: null,
      fallbackModelId: null,
      freeOnlyMode: false,
      allowDataSharingWithProvider: true,
      anonymizeParties: true,
      budgetCapSar: null,
      promptVersion: "v1.0",
      schemaVersion: "boq-match-v1",
      lastQualificationResult: opts.result,
      previousActivePolicyId: store.policies.find((p) => p.taskType === opts.taskType && p.status === "active")?.id ?? null,
      updatedAt: now,
    };
    store.policies.push(target);
  }

  target.lastQualificationResult = opts.result;
  target.status = opts.result.qualified ? "qualified" : "draft";
  target.updatedAt = now;
  store.updatedAt = now;
  await writePolicyStore(store, opts.policyFilePath);
  return target;
}

export async function activateQualifiedTaskPolicyServerStore(opts: {
  policyId: string;
  policyFilePath?: string | undefined;
}): Promise<AiTaskRoutingPolicyDto> {
  const store = await readPolicyStore(opts.policyFilePath);
  const draft = store.policies.find((p) => p.id === opts.policyId);
  if (!draft) {
    throw new Error("لم يتم العثور على مسودة السياسة المطلوب تفعيلها.");
  }
  if (draft.status !== "qualified" && draft.status !== "active") {
    throw new Error("يلزم اجتياز اختبار التأهيل بنجاح قبل تفعيل السياسة.");
  }

  const now = new Date().toISOString();
  const prevActive = store.policies.find(
    (p) => p.taskType === draft.taskType && p.status === "active" && p.id !== draft.id,
  );
  if (prevActive) {
    prevActive.status = "superseded";
    prevActive.updatedAt = now;
    draft.previousActivePolicyId = prevActive.id;
  }
  draft.status = "active";
  draft.updatedAt = now;
  store.updatedAt = now;
  await writePolicyStore(store, opts.policyFilePath);
  return draft;
}

export async function rollbackTaskPolicyServerStore(opts: {
  taskType: AiTaskType;
  policyFilePath?: string | undefined;
}): Promise<AiTaskRoutingPolicyDto> {
  const store = await readPolicyStore(opts.policyFilePath);
  const currentActive = store.policies.find((p) => p.taskType === opts.taskType && p.status === "active");
  const prevId = currentActive?.previousActivePolicyId;
  const previous = prevId
    ? store.policies.find((p) => p.id === prevId)
    : store.policies
        .filter((p) => p.taskType === opts.taskType && p.status === "superseded")
        .sort((a, b) => b.versionNo - a.versionNo)[0];

  if (!previous) {
    throw new Error("لا يوجد إصدار سابق محفوظ لاستعادته لهذه المهمة.");
  }

  const now = new Date().toISOString();
  if (currentActive) {
    currentActive.status = "superseded";
    currentActive.updatedAt = now;
  }
  previous.status = "active";
  previous.updatedAt = now;
  store.updatedAt = now;
  await writePolicyStore(store, opts.policyFilePath);
  return previous;
}

/**
 * Enforces privacy, confidentiality & budget boundaries before allowing automatic failover.
 */
export function resolveFallbackAllowed(
  policy: Pick<AiTaskRoutingPolicyDto, "allowedProviders" | "allowDataSharingWithProvider" | "fallbackProvider" | "fallbackModelId" | "budgetCapSar">,
  estimatedSpendSar = 0,
): { allowed: boolean; reason: string | null } {
  if (!policy.fallbackProvider || !policy.fallbackModelId) {
    return { allowed: false, reason: "لا يوجد نموذج احتياطي معرف في سياسة المهمة." };
  }
  if (!policy.allowDataSharingWithProvider) {
    return { allowed: false, reason: "مشاركة البيانات مع المزوّدين الخارجيين معطّلة — يُحظر الانتقال التلقائي." };
  }
  if (!policy.allowedProviders.includes(policy.fallbackProvider)) {
    return {
      allowed: false,
      reason: `المزوّد الاحتياطي (${policy.fallbackProvider}) خارج قائمة المزودين المصرّح لهم لسرية المشروع.`,
    };
  }
  if (policy.budgetCapSar !== null && estimatedSpendSar > policy.budgetCapSar) {
    return { allowed: false, reason: "تجاوز سقف الميزانية المحدد للمهمة." };
  }
  return { allowed: true, reason: null };
}

export function anonymizeTechnicalText(params: {
  text: string;
  clientName?: string | null | undefined;
  supplierName?: string | null | undefined;
  anonymizeParties?: boolean | undefined;
}): string {
  let out = String(params.text ?? "");
  if (params.anonymizeParties === false) return out;
  for (const [party, token] of [
    [params.clientName, "[المالك]"],
    [params.supplierName, "[المورد]"],
  ] as const) {
    const clean = String(party ?? "").trim();
    if (clean.length >= 3) {
      const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(escaped, "gi"), token);
    }
  }
  return out;
}
