import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { AppShell } from "@/components/layout/app-shell";
import { isLocalDevelopment } from "@/lib/local-development";
import { loadLocalSettings } from "@/lib/local-estimation-store";
import { clearActiveWorkspaceContext } from "@/lib/active-project";
import type { MyAccessStatusResult } from "@/lib/invite-auth-core";
import {
  resolveActiveWorkspaceContext,
  type ActiveWorkspaceContext,
} from "@/lib/workspace-company-service";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    if (isLocalDevelopment()) {
      await loadLocalSettings();
      return;
    }
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      throw redirect({ to: "/auth" });
    }

    // Live server-side membership & revocation check (fail-closed)
    const { data: statusData, error: statusErr } = await supabase.rpc(
      "get_my_access_status" as never,
    );
    const status = statusData as MyAccessStatusResult | null;
    if (statusErr || !status?.allowed) {
      clearActiveWorkspaceContext();
      await supabase.auth.signOut();
      throw redirect({ to: "/auth" });
    }

    // Active approved independent engineers (even with companies.length === 0) are allowed;
    // ensure their personal/active workspace context is resolved/bootstrapped.
    let workspaceContext: ActiveWorkspaceContext | null = null;
    try {
      workspaceContext = await resolveActiveWorkspaceContext();
    } catch {
      workspaceContext = null;
    }

    return { user: data.user, accessStatus: status, workspaceContext };
  },
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
});
