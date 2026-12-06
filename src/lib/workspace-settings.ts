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
  | "comparisonDraftCreate";

const GATE_ENV_KEYS: Record<MvpOperationalGateKey, string> = {
  pricedBoqBatchWrite: "VITE_PAUSE_PRICED_BOQ_WRITE",
  ownerOoxmlExport: "VITE_PAUSE_OWNER_EXPORT",
  comparisonDraftCreate: "VITE_PAUSE_COMPARISON_DRAFTS",
};

/**
 * Operational kill-switches (MVP Release Plan — Monitoring & Rollback):
 * Lets an operator immediately pause affected write/export/draft-creation paths
 * while keeping preview and read-only access intact.
 */
export function isMvpOperationalGateEnabled(gate: MvpOperationalGateKey): boolean {
  const envKey = GATE_ENV_KEYS[gate];
  const envVal = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env?.[envKey];
  if (envVal === "1" || envVal === "true") return false;
  const saved = readWorkspaceSetting(`mvp_gate_pause:${gate}`);
  if (saved === "1" || saved === "true") return false;
  return true;
}

export async function setMvpOperationalGatePaused(gate: MvpOperationalGateKey, paused: boolean): Promise<void> {
  await writeWorkspaceSetting(`mvp_gate_pause:${gate}`, paused ? "1" : "0");
}
