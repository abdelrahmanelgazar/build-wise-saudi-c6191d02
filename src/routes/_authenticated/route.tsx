import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { AppShell } from "@/components/layout/app-shell";
import { isLocalDevelopment } from "@/lib/local-development";
import { loadLocalSettings } from "@/lib/local-estimation-store";
import { setActiveProjectId, setActiveRevisionId, setActiveTenderId } from "@/lib/active-project";
import type { MyAccessStatusResult } from "@/lib/invite-auth-core";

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
      setActiveRevisionId(null);
      setActiveTenderId(null);
      setActiveProjectId(null);
      await supabase.auth.signOut();
      throw redirect({ to: "/auth" });
    }

    return { user: data.user, accessStatus: status };
  },
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
});
