import { isLocalDevelopment } from "./local-development";
import { readLocalSetting, writeLocalSetting } from "./local-estimation-store";

const memoryFallbackSettings = new Map<string, string>();

function hasHttpOrigin(): boolean {
  if (typeof process !== "undefined" && Boolean(process.env?.["VITEST"])) return false;
  return typeof globalThis.location?.origin === "string" && globalThis.location.origin.startsWith("http");
}

export function readWorkspaceSetting(key: string) {
  if (!hasHttpOrigin()) return memoryFallbackSettings.get(key) ?? null;
  return isLocalDevelopment() ? readLocalSetting(key) : localStorage.getItem(key);
}

export async function writeWorkspaceSetting(key: string, value: string) {
  if (!hasHttpOrigin()) {
    memoryFallbackSettings.set(key, value);
    return;
  }
  if (isLocalDevelopment()) await writeLocalSetting(key, value);
  else localStorage.setItem(key, value);
}

export type MvpOperationalGateKey =
  | "pricedBoqBatchWrite"
  | "ownerOoxmlExport"
  | "comparisonDraftCreate"
  | "ownerSheetTotalsAndSummary"
  | "templateLibraryWrite"
  | "aiExternalCall";

function readGateEnvPauseFlag(gate: MvpOperationalGateKey): string | undefined {
  if (gate === "pricedBoqBatchWrite") return import.meta.env?.["VITE_PAUSE_PRICED_BOQ_WRITE"];
  if (gate === "ownerOoxmlExport") return import.meta.env?.["VITE_PAUSE_OWNER_EXPORT"];
  if (gate === "ownerSheetTotalsAndSummary") return import.meta.env?.["VITE_PAUSE_SHEET_TOTALS_SUMMARY"];
  if (gate === "templateLibraryWrite") return import.meta.env?.["VITE_PAUSE_TEMPLATE_LIBRARY_WRITE"];
  if (gate === "aiExternalCall") return import.meta.env?.["VITE_PAUSE_AI_EXTERNAL_CALL"];
  return import.meta.env?.["VITE_PAUSE_COMPARISON_DRAFTS"];
}

/**
 * Operational kill-switches (MVP Release Plan — Monitoring & Rollback):
 * Lets an operator immediately pause affected write/export/draft-creation paths
 * while keeping preview and read-only access intact.
 */
export function isMvpOperationalGateEnabled(gate: MvpOperationalGateKey): boolean {
  const envVal = readGateEnvPauseFlag(gate);
  if (envVal === "1" || envVal === "true") return false;
  const saved = readWorkspaceSetting(`mvp_gate_pause:${gate}`);
  if (saved === "1" || saved === "true") return false;
  return true;
}

/**
 * Central PostgreSQL-backed operational kill-switch check (P4).
 * Fails closed when authenticated and the central policy cannot be read.
 */
export async function assertMvpOperationalGateEnabledAsync(
  gate: MvpOperationalGateKey,
  opts?: { workspaceId?: string | null; projectId?: string | null },
): Promise<void> {
  if (!isMvpOperationalGateEnabled(gate)) {
    throw new Error(`OPERATIONAL_GATE_PAUSED: المسار (${gate}) متوقف مؤقتاً من إعدادات التشغيل.`);
  }
  try {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data: sessionData } = await supabase.auth.getSession();
    const userId = sessionData?.session?.user?.id;
    if (!userId) return;
    const { data: isPaused, error } = await supabase.rpc("is_operational_gate_paused", {
      p_gate_key: gate,
      p_workspace_id: opts?.workspaceId ?? userId,
      p_project_id: opts?.projectId ?? null,
    });
    if (error) {
      throw new Error("OPERATIONAL_GATE_UNAVAILABLE: تعذر قراءة سياسة الإيقاف المركزي — تم إيقاف العملية الحساسة احترازياً.");
    }
    if (isPaused === true) {
      throw new Error(`OPERATIONAL_GATE_PAUSED: المسار (${gate}) موقوف مركزياً من قبل الإدارة.`);
    }
  } catch (err: any) {
    const msg = String(err?.message ?? "");
    if (msg.includes("OPERATIONAL_GATE_")) throw err;
    throw new Error("OPERATIONAL_GATE_UNAVAILABLE: تعذر التحقق من سياسة الإيقاف المركزي — تم إيقاف العملية الحساسة احترازياً.");
  }
}

export async function setMvpOperationalGatePaused(gate: MvpOperationalGateKey, paused: boolean): Promise<void> {
  await writeWorkspaceSetting(`mvp_gate_pause:${gate}`, paused ? "1" : "0");
}
