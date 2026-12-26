export type WorkspaceNavigateFn = (opts: {
  to: string;
  search?: Record<string, unknown> | ((prev: Record<string, unknown>) => Record<string, unknown>);
  replace?: boolean;
}) => Promise<unknown> | void;

export type GuardNavigationFn = (actionLabel: string, proceed: () => void) => void;

export const WORKSPACE_COMMAND_EVENT = "taqdiri:workspace-command";

export type WorkspaceCommandPayload =
  | { type: "new-company" }
  | { type: "new-client"; companyId?: string | null }
  | { type: "new-project"; companyId?: string | null; clientId?: string | null };

const DEFAULT_CLEAR_KEYS = [
  "new",
  "newCompany",
  "edit",
  "editCompany",
  "companyId",
  "clientId",
  "needsLinking",
];

function dispatchWorkspaceCommand(detail: WorkspaceCommandPayload): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    window.dispatchEvent(new CustomEvent<WorkspaceCommandPayload>(WORKSPACE_COMMAND_EVENT, { detail }));
  } catch {
    // Ignore CustomEvent issues in constrained test environments
  }
}

export function subscribeWorkspaceCommand(
  handler: (detail: WorkspaceCommandPayload) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (ev: Event) => {
    const custom = ev as CustomEvent<WorkspaceCommandPayload>;
    if (custom?.detail) {
      handler(custom.detail);
    }
  };
  window.addEventListener(WORKSPACE_COMMAND_EVENT, listener);
  return () => {
    window.removeEventListener(WORKSPACE_COMMAND_EVENT, listener);
  };
}

function runWithGuard(
  actionLabel: string,
  guardNavigation: GuardNavigationFn | undefined,
  proceed: () => void,
): void {
  if (guardNavigation) {
    guardNavigation(actionLabel, proceed);
  } else {
    proceed();
  }
}

export function openNewCompanyCommand(opts: {
  navigate: WorkspaceNavigateFn;
  guardNavigation?: GuardNavigationFn;
  actionLabel?: string;
}): void {
  runWithGuard(opts.actionLabel ?? "إضافة شركة جديدة", opts.guardNavigation, () => {
    void opts.navigate({
      to: "/companies",
      search: (prev) => {
        const next: Record<string, unknown> = { ...(prev ?? {}) };
        delete next["edit"];
        delete next["editCompany"];
        delete next["newCompany"];
        next["new"] = "1";
        return next;
      },
    });
    dispatchWorkspaceCommand({ type: "new-company" });
  });
}

export function openNewClientCommand(opts: {
  navigate: WorkspaceNavigateFn;
  companyId?: string | null;
  guardNavigation?: GuardNavigationFn;
  actionLabel?: string;
}): void {
  runWithGuard(opts.actionLabel ?? "إضافة عميل جديد", opts.guardNavigation, () => {
    void opts.navigate({
      to: "/clients",
      search: (prev) => {
        const next: Record<string, unknown> = { ...(prev ?? {}) };
        delete next["newCompany"];
        delete next["editCompany"];
        delete next["edit"];
        delete next["clientId"];
        next["new"] = "1";
        if (opts.companyId) {
          next["companyId"] = opts.companyId;
        } else {
          delete next["companyId"];
        }
        return next;
      },
    });
    dispatchWorkspaceCommand({
      type: "new-client",
      companyId: opts.companyId ?? null,
    });
  });
}

export function openNewProjectCommand(opts: {
  navigate: WorkspaceNavigateFn;
  companyId?: string | null;
  clientId?: string | null;
  guardNavigation?: GuardNavigationFn;
  actionLabel?: string;
}): void {
  runWithGuard(opts.actionLabel ?? "إضافة مشروع جديد", opts.guardNavigation, () => {
    void opts.navigate({
      to: "/projects",
      search: (prev) => {
        const next: Record<string, unknown> = { ...(prev ?? {}) };
        delete next["edit"];
        delete next["newCompany"];
        delete next["needsLinking"];
        next["new"] = "1";
        if (opts.companyId) {
          next["companyId"] = opts.companyId;
        } else {
          delete next["companyId"];
        }
        if (opts.clientId) {
          next["clientId"] = opts.clientId;
        } else {
          delete next["clientId"];
        }
        return next;
      },
    });
    dispatchWorkspaceCommand({
      type: "new-project",
      companyId: opts.companyId ?? null,
      clientId: opts.clientId ?? null,
    });
  });
}

export function clearNewSearchParam(opts: {
  navigate: WorkspaceNavigateFn;
  pathname: string;
  keys?: string[];
}): void {
  const keysToClear = opts.keys ?? DEFAULT_CLEAR_KEYS;
  void opts.navigate({
    to: opts.pathname,
    search: (prev) => {
      const next: Record<string, unknown> = { ...(prev ?? {}) };
      for (const k of keysToClear) {
        delete next[k];
      }
      return next;
    },
    replace: true,
  });
}
