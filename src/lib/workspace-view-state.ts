/**
 * Shared Workspace View-State Persistence (Line 282-294 of plan).
 * Stores per-(user/project/page) UI state in `sessionStorage` with an in-memory fallback
 * so returning from BOQ <-> Price Analysis <-> Projects restores sheet, collapsed groups,
 * selected item/row, filters, and scroll position without touching calculation inputs.
 */

const memViewStore = new Map<string, string>();
const KEY_PREFIX = "taqdiri:view_state:v1:";

export interface BoqViewState {
  activeSheet?: string;
  collapsedGroupIds?: string[];
  selectedItemId?: string | null;
  search?: string;
  filterStatus?: string;
  scrollTop?: number;
  scrollLeft?: number;
}

export interface PriceAnalysisViewState {
  selectedItemId?: string | null;
  activeTab?: "resources" | "basis" | "review";
  collapsedGroups?: string[];
  displayScope?: "unit" | "total";
  selectedResourceId?: string | null;
  scrollTopByTab?: Partial<Record<"resources" | "basis" | "review", number>>;
}

function buildKey(scope: { userId?: string | null; projectId?: string | null; page: string; itemId?: string | null }): string {
  return `${KEY_PREFIX}${scope.userId ?? "anon"}:${scope.projectId ?? "none"}:${scope.page}${
    scope.itemId ? `:${scope.itemId}` : ""
  }`;
}

export function readWorkspaceViewState<T>(scope: {
  userId?: string | null;
  projectId?: string | null;
  page: string;
  itemId?: string | null;
}): T | null {
  const key = buildKey(scope);
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(key);
      if (raw) return JSON.parse(raw) as T;
    }
  } catch {
    // fallback to memory
  }
  const mem = memViewStore.get(key);
  return mem ? (JSON.parse(mem) as T) : null;
}

export function writeWorkspaceViewState<T>(
  scope: { userId?: string | null; projectId?: string | null; page: string; itemId?: string | null },
  state: T,
): void {
  const key = buildKey(scope);
  const serialized = JSON.stringify(state);
  memViewStore.set(key, serialized);
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.setItem(key, serialized);
    }
  } catch {
    // ignore quota errors
  }
}

export function clearAllWorkspaceViewStates(): void {
  memViewStore.clear();
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      const toRemove: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const k = window.sessionStorage.key(i);
        if (k && k.startsWith(KEY_PREFIX)) toRemove.push(k);
      }
      toRemove.forEach((k) => window.sessionStorage.removeItem(k));
    }
  } catch {
    // ignore storage errors
  }
}
