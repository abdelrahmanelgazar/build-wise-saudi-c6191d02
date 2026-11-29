import {
  AI_PROVIDER_CATALOG,
  AI_PROVIDER_MAP,
  isSupportedAiProvider,
  maskApiKeyHint,
  validateProviderBaseUrl,
  type AiProviderId,
  type AiProviderSettingsSnapshot,
  type SanitizedAiProviderProfile,
} from "./ai-provider-catalog";

interface StoredSecretProfileRecord {
  provider: AiProviderId;
  displayLabel: string;
  model: string;
  customModels?: string[] | null;
  baseUrl: string | null;
  isActive: boolean;
  apiKey?: string | null;
  keyHint?: string | null;
  lastStatus?: string | null;
  updatedAt: string;
}

interface LocalVaultFilePayload {
  version: 1;
  activeProvider: AiProviderId;
  profiles: Partial<Record<AiProviderId, StoredSecretProfileRecord>>;
  updatedAt: string;
}

export interface RuntimeAiExecutionConfig {
  provider: AiProviderId;
  model: string;
  apiKey: string | null;
  baseUrl: string | null;
  source: "saved_profile" | "env" | "none";
}

function resolveVaultFilePath(customPath?: string): string {
  if (customPath) return customPath;
  return `${process.cwd()}/data/ai-provider-secrets.local.json`;
}

async function readLocalVaultFile(customPath?: string): Promise<LocalVaultFilePayload | null> {
  try {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const target = customPath ? customPath : path.resolve(process.cwd(), "data", "ai-provider-secrets.local.json");
    const raw = await fs.readFile(target, "utf8");
    const parsed = JSON.parse(raw) as LocalVaultFilePayload;
    if (!parsed || typeof parsed !== "object" || !parsed.profiles) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeLocalVaultFile(payload: LocalVaultFilePayload, customPath?: string): Promise<boolean> {
  try {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const target = customPath ? customPath : path.resolve(process.cwd(), "data", "ai-provider-secrets.local.json");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify(payload, null, 2), { encoding: "utf8" });
    return true;
  } catch (err) {
    console.error("[writeLocalVaultFile] failed:", err);
    return false;
  }
}

function readEnvKeyForProvider(provider: AiProviderId): { apiKey: string | null; model: string; baseUrl: string | null } {
  const catalog = AI_PROVIDER_MAP[provider];
  if (provider === "gemini") {
    return {
      apiKey: process.env["GEMINI_API_KEY"]?.trim() || process.env["AI_API_KEY"]?.trim() || null,
      model: process.env["GEMINI_MODEL"]?.trim() || catalog.defaultModel,
      baseUrl: null,
    };
  }
  if (provider === "openrouter") {
    return {
      apiKey: process.env["OPENROUTER_API_KEY"]?.trim() || null,
      model: process.env["OPENROUTER_MODEL"]?.trim() || catalog.defaultModel,
      baseUrl: "https://openrouter.ai/api/v1/chat/completions",
    };
  }
  if (provider === "openai") {
    return {
      apiKey: process.env["OPENAI_API_KEY"]?.trim() || null,
      model: process.env["OPENAI_MODEL"]?.trim() || catalog.defaultModel,
      baseUrl: "https://api.openai.com/v1/chat/completions",
    };
  }
  if (provider === "anthropic") {
    return {
      apiKey: process.env["ANTHROPIC_API_KEY"]?.trim() || null,
      model: process.env["ANTHROPIC_MODEL"]?.trim() || catalog.defaultModel,
      baseUrl: null,
    };
  }
  return {
    apiKey: process.env["CUSTOM_AI_API_KEY"]?.trim() || null,
    model: process.env["CUSTOM_AI_MODEL"]?.trim() || catalog.defaultModel,
    baseUrl: process.env["CUSTOM_AI_BASE_URL"]?.trim() || catalog.defaultBaseUrl || null,
  };
}

function defaultActiveProviderFromEnv(): AiProviderId {
  const configured = process.env["AI_PROVIDER"]?.trim();
  if (isSupportedAiProvider(configured)) return configured;
  if (readEnvKeyForProvider("gemini").apiKey) return "gemini";
  if (readEnvKeyForProvider("openrouter").apiKey) return "openrouter";
  if (readEnvKeyForProvider("openai").apiKey) return "openai";
  if (readEnvKeyForProvider("anthropic").apiKey) return "anthropic";
  return "gemini";
}

function sanitizeStoredProfiles(
  vault: LocalVaultFilePayload | null,
  storageMode: AiProviderSettingsSnapshot["storageMode"],
): AiProviderSettingsSnapshot {
  const activeProvider: AiProviderId =
    vault && isSupportedAiProvider(vault.activeProvider)
      ? vault.activeProvider
      : defaultActiveProviderFromEnv();

  const profiles: SanitizedAiProviderProfile[] = AI_PROVIDER_CATALOG.map((catalog) => {
    const saved = vault?.profiles?.[catalog.id];
    const envCfg = readEnvKeyForProvider(catalog.id);
    const hasSavedKey = Boolean(saved?.apiKey && saved.apiKey.trim());
    const hasEnvKey = Boolean(envCfg.apiKey);

    return {
      provider: catalog.id,
      displayLabel: saved?.displayLabel || catalog.nameAr,
      model: saved?.model || envCfg.model || catalog.defaultModel,
      suggestedModels:
        Array.isArray(saved?.customModels) && saved.customModels.length > 0
          ? saved.customModels
          : catalog.suggestedModels,
      baseUrl: saved?.baseUrl ?? envCfg.baseUrl ?? catalog.defaultBaseUrl ?? null,
      isActive: activeProvider === catalog.id,
      hasApiKey: hasSavedKey || hasEnvKey,
      keyHint: hasSavedKey
        ? saved?.keyHint || maskApiKeyHint(saved?.apiKey)
        : hasEnvKey
          ? maskApiKeyHint(envCfg.apiKey)
          : null,
      source: hasSavedKey ? "saved_profile" : hasEnvKey ? "env" : "none",
      lastStatus: saved?.lastStatus ?? null,
      updatedAt: saved?.updatedAt ?? null,
    };
  });

  return {
    activeProvider,
    profiles,
    storageMode,
    updatedAt: vault?.updatedAt ?? new Date().toISOString(),
  };
}

async function resolveSupabaseServiceContext(bearerToken?: string) {
  const supabaseUrl = process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"];
  const serviceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  const publishableKey =
    process.env["SUPABASE_PUBLISHABLE_KEY"] || process.env["VITE_SUPABASE_PUBLISHABLE_KEY"];
  if (!supabaseUrl || !bearerToken || (!serviceRoleKey && !publishableKey)) {
    return null;
  }
  const { createClient } = await import("@supabase/supabase-js");
  const authClient = createClient(supabaseUrl, publishableKey || serviceRoleKey!, {
    global: { headers: { Authorization: `Bearer ${bearerToken}` } },
  });
  const { data: userRes, error: userErr } = await authClient.auth.getUser(bearerToken);
  if (userErr || !userRes?.user) return null;

  const adminClient = serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : null;
  return { userId: userRes.user.id, authClient, adminClient };
}

export async function getAiProviderSettingsSnapshotServerStore(opts?: {
  bearerToken?: string | undefined;
  vaultFilePath?: string | undefined;
}): Promise<AiProviderSettingsSnapshot> {
  const localVault = await readLocalVaultFile(opts?.vaultFilePath);
  const sb = await resolveSupabaseServiceContext(opts?.bearerToken);
  if (sb) {
    const { data: rows } = await sb.authClient
      .from("ai_provider_profiles")
      .select("provider, display_label, model, base_url, is_active, has_api_key, key_hint, last_status, updated_at")
      .eq("user_id", sb.userId);

    if (Array.isArray(rows) && rows.length > 0) {
      const profilesMap: Partial<Record<AiProviderId, StoredSecretProfileRecord>> = {
        ...(localVault?.profiles ?? {}),
      };
      let active: AiProviderId =
        localVault && isSupportedAiProvider(localVault.activeProvider)
          ? localVault.activeProvider
          : defaultActiveProviderFromEnv();
      let latest = localVault?.updatedAt ?? new Date().toISOString();

      for (const r of rows) {
        if (!isSupportedAiProvider(r.provider)) continue;
        if (r.is_active) active = r.provider;
        if (r.updated_at && r.updated_at > latest) latest = r.updated_at;
        const localSaved = localVault?.profiles?.[r.provider];
        profilesMap[r.provider] = {
          provider: r.provider,
          displayLabel: r.display_label || AI_PROVIDER_MAP[r.provider].nameAr,
          model: r.model || localSaved?.model || AI_PROVIDER_MAP[r.provider].defaultModel,
          customModels: localSaved?.customModels ?? null,
          baseUrl: r.base_url ?? localSaved?.baseUrl ?? null,
          isActive: Boolean(r.is_active),
          apiKey: r.has_api_key ? "stored-in-db" : localSaved?.apiKey ?? null,
          keyHint: r.key_hint ?? localSaved?.keyHint ?? null,
          lastStatus: r.last_status ?? null,
          updatedAt: r.updated_at ?? latest,
        };
      }

      return sanitizeStoredProfiles(
        { version: 1, activeProvider: active, profiles: profilesMap, updatedAt: latest },
        "supabase_vault",
      );
    }
  }

  return sanitizeStoredProfiles(localVault, localVault ? "server_vault" : "env_only");
}

export async function upsertAiProviderSettingsServerStore(opts: {
  provider: AiProviderId;
  model?: string | undefined;
  displayLabel?: string | undefined;
  baseUrl?: string | null | undefined;
  apiKey?: string | null | undefined;
  activate?: boolean | undefined;
  bearerToken?: string | undefined;
  vaultFilePath?: string | undefined;
}): Promise<AiProviderSettingsSnapshot> {
  if (!isSupportedAiProvider(opts.provider)) {
    throw new Error(`مزوّد غير مدعوم: ${String(opts.provider)}`);
  }
  const catalog = AI_PROVIDER_MAP[opts.provider];
  const cleanModel = String(opts.model ?? "").trim() || catalog.defaultModel;
  const cleanLabel = String(opts.displayLabel ?? "").trim() || catalog.nameAr;
  const validatedBaseUrl = validateProviderBaseUrl(opts.provider, opts.baseUrl);
  const cleanKey = String(opts.apiKey ?? "").trim();
  const keyHint = cleanKey ? maskApiKeyHint(cleanKey) : null;
  const activate = opts.activate !== false;
  const now = new Date().toISOString();

  // Save into Supabase authenticated vault if a verified bearer session exists
  const sb = await resolveSupabaseServiceContext(opts.bearerToken);
  if (sb) {
    const { error } = await sb.authClient.rpc("upsert_user_ai_provider_config", {
      p_provider: opts.provider,
      p_model: cleanModel,
      p_display_label: cleanLabel,
      p_base_url: validatedBaseUrl,
      p_api_key: cleanKey || null,
      p_key_hint: keyHint,
      p_activate: activate,
    });
    if (error) {
      throw new Error(`تعذر حفظ إعدادات المزوّد على الخادم السحابي: ${error.message}`);
    }
  }

  // Persist into server-only local vault when Node FS is writable (local dev / self-hosted Node)
  const existing = (await readLocalVaultFile(opts.vaultFilePath)) ?? {
    version: 1 as const,
    activeProvider: opts.provider,
    profiles: {},
    updatedAt: now,
  };

  if (activate) {
    for (const k of Object.keys(existing.profiles) as AiProviderId[]) {
      const p = existing.profiles[k];
      if (p) p.isActive = k === opts.provider;
    }
    existing.activeProvider = opts.provider;
  }

  const prev = existing.profiles[opts.provider];
  const finalApiKey = cleanKey || prev?.apiKey || null;
  existing.profiles[opts.provider] = {
    provider: opts.provider,
    displayLabel: cleanLabel,
    model: cleanModel,
    customModels: prev?.customModels ?? null,
    baseUrl: validatedBaseUrl,
    isActive: activate ? true : Boolean(prev?.isActive),
    apiKey: finalApiKey,
    keyHint: finalApiKey ? (cleanKey ? keyHint : prev?.keyHint || maskApiKeyHint(finalApiKey)) : null,
    lastStatus: prev?.lastStatus ?? null,
    updatedAt: now,
  };
  existing.updatedAt = now;

  await writeLocalVaultFile(existing, opts.vaultFilePath);

  if (sb && !existing.profiles[opts.provider]?.apiKey) {
    return getAiProviderSettingsSnapshotServerStore({ bearerToken: opts.bearerToken, vaultFilePath: opts.vaultFilePath });
  }
  return sanitizeStoredProfiles(existing, sb ? "supabase_vault" : "server_vault");
}

export async function switchActiveAiProviderServerStore(opts: {
  provider: AiProviderId;
  model?: string | undefined;
  bearerToken?: string | undefined;
  vaultFilePath?: string | undefined;
}): Promise<AiProviderSettingsSnapshot> {
  return upsertAiProviderSettingsServerStore({
    provider: opts.provider,
    model: opts.model,
    activate: true,
    bearerToken: opts.bearerToken,
    vaultFilePath: opts.vaultFilePath,
  });
}

export async function deleteAiProviderKeyServerStore(opts: {
  provider: AiProviderId;
  bearerToken?: string | undefined;
  vaultFilePath?: string | undefined;
}): Promise<AiProviderSettingsSnapshot> {
  if (!isSupportedAiProvider(opts.provider)) {
    throw new Error(`مزوّد غير مدعوم: ${String(opts.provider)}`);
  }

  const sb = await resolveSupabaseServiceContext(opts.bearerToken);
  if (sb) {
    await sb.authClient.rpc("revoke_user_ai_provider_key", {
      p_provider: opts.provider,
    });
  }

  const existing = await readLocalVaultFile(opts.vaultFilePath);
  if (existing && existing.profiles[opts.provider]) {
    existing.profiles[opts.provider] = {
      ...existing.profiles[opts.provider]!,
      apiKey: null,
      keyHint: null,
      updatedAt: new Date().toISOString(),
    };
    existing.updatedAt = new Date().toISOString();
    await writeLocalVaultFile(existing, opts.vaultFilePath);
  }

  return getAiProviderSettingsSnapshotServerStore({
    bearerToken: opts.bearerToken,
    vaultFilePath: opts.vaultFilePath,
  });
}

export async function saveCustomProviderModelsServerStore(opts: {
  provider: AiProviderId;
  models: string[];
  resetToDefault?: boolean | undefined;
  bearerToken?: string | undefined;
  vaultFilePath?: string | undefined;
}): Promise<AiProviderSettingsSnapshot> {
  if (!isSupportedAiProvider(opts.provider)) {
    throw new Error(`مزوّد غير مدعوم: ${String(opts.provider)}`);
  }
  const catalog = AI_PROVIDER_MAP[opts.provider];
  const now = new Date().toISOString();
  const cleaned = opts.resetToDefault
    ? null
    : Array.from(
        new Set(
          (opts.models ?? [])
            .map((m) => String(m ?? "").trim())
            .filter(Boolean),
        ),
      ).slice(0, 24);

  const existing = (await readLocalVaultFile(opts.vaultFilePath)) ?? {
    version: 1 as const,
    activeProvider: opts.provider,
    profiles: {},
    updatedAt: now,
  };
  const prev = existing.profiles[opts.provider];
  existing.profiles[opts.provider] = {
    provider: opts.provider,
    displayLabel: prev?.displayLabel || catalog.nameAr,
    model: cleaned && cleaned.length > 0 && (!prev?.model || !cleaned.includes(prev.model))
      ? cleaned[0]!
      : prev?.model || catalog.defaultModel,
    customModels: cleaned && cleaned.length > 0 ? cleaned : null,
    baseUrl: prev?.baseUrl ?? catalog.defaultBaseUrl ?? null,
    isActive: prev?.isActive ?? existing.activeProvider === opts.provider,
    apiKey: prev?.apiKey ?? null,
    keyHint: prev?.keyHint ?? null,
    lastStatus: prev?.lastStatus ?? null,
    updatedAt: now,
  };
  existing.updatedAt = now;
  const wrote = await writeLocalVaultFile(existing, opts.vaultFilePath);
  if (!wrote) {
    throw new Error("تعذر حفظ قائمة النماذج في مخزن الخادم المحلي.");
  }

  return getAiProviderSettingsSnapshotServerStore({
    bearerToken: opts.bearerToken,
    vaultFilePath: opts.vaultFilePath,
  });
}

export async function resolveRuntimeAiExecutionConfig(opts?: {
  preferredProvider?: AiProviderId | undefined;
  bearerToken?: string | undefined;
  vaultFilePath?: string | undefined;
}): Promise<RuntimeAiExecutionConfig> {
  let vault = await readLocalVaultFile(opts?.vaultFilePath);

  // If authenticated via Supabase + service role is configured (e.g., Cloudflare/Edge without local FS), fetch secret server-side
  if (!vault && opts?.bearerToken) {
    const sb = await resolveSupabaseServiceContext(opts.bearerToken);
    if (sb?.adminClient) {
      const { data: profiles } = await sb.adminClient
        .from("ai_provider_profiles")
        .select("id, provider, display_label, model, base_url, is_active, key_hint, updated_at")
        .eq("user_id", sb.userId);
      const { data: secrets } = await sb.adminClient
        .from("ai_provider_secrets")
        .select("profile_id, api_key_secret")
        .eq("user_id", sb.userId);
      const secretByProfileId = new Map((secrets ?? []).map((s: any) => [s.profile_id, s.api_key_secret]));
      if (Array.isArray(profiles) && profiles.length > 0) {
        const profilesMap: Partial<Record<AiProviderId, StoredSecretProfileRecord>> = {};
        let active: AiProviderId = defaultActiveProviderFromEnv();
        for (const p of profiles) {
          if (!isSupportedAiProvider(p.provider)) continue;
          if (p.is_active) active = p.provider;
          profilesMap[p.provider] = {
            provider: p.provider,
            displayLabel: p.display_label || AI_PROVIDER_MAP[p.provider].nameAr,
            model: p.model || AI_PROVIDER_MAP[p.provider].defaultModel,
            baseUrl: p.base_url ?? null,
            isActive: Boolean(p.is_active),
            apiKey: secretByProfileId.get(p.id) ?? null,
            keyHint: p.key_hint ?? null,
            updatedAt: p.updated_at ?? new Date().toISOString(),
          };
        }
        vault = {
          version: 1,
          activeProvider: active,
          profiles: profilesMap,
          updatedAt: new Date().toISOString(),
        };
      }
    }
  }

  const targetProvider: AiProviderId =
    opts?.preferredProvider && isSupportedAiProvider(opts.preferredProvider)
      ? opts.preferredProvider
      : vault && isSupportedAiProvider(vault.activeProvider)
        ? vault.activeProvider
        : defaultActiveProviderFromEnv();

  const saved = vault?.profiles?.[targetProvider];
  const envCfg = readEnvKeyForProvider(targetProvider);

  if (saved?.apiKey && saved.apiKey.trim()) {
    return {
      provider: targetProvider,
      model: saved.model || envCfg.model || AI_PROVIDER_MAP[targetProvider].defaultModel,
      apiKey: saved.apiKey.trim(),
      baseUrl: saved.baseUrl ?? envCfg.baseUrl ?? AI_PROVIDER_MAP[targetProvider].defaultBaseUrl ?? null,
      source: "saved_profile",
    };
  }

  if (envCfg.apiKey) {
    return {
      provider: targetProvider,
      model: saved?.model || envCfg.model,
      apiKey: envCfg.apiKey,
      baseUrl: saved?.baseUrl ?? envCfg.baseUrl,
      source: "env",
    };
  }

  return {
    provider: targetProvider,
    model: saved?.model || envCfg.model || AI_PROVIDER_MAP[targetProvider].defaultModel,
    apiKey: null,
    baseUrl: saved?.baseUrl ?? envCfg.baseUrl ?? AI_PROVIDER_MAP[targetProvider].defaultBaseUrl ?? null,
    source: "none",
  };
}
