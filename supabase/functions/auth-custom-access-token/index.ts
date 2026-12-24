// Supabase Auth Hook: Custom Access Token
// Uses service_role-only RPC public.hook_check_approved_identity so the private
// schema never needs to be exposed in PostgREST Data API settings.
import { createClient } from "jsr:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  try {
    const payload = await req.json();
    const userId = String(payload?.user_id ?? "");
    const claims = payload?.claims ?? {};

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const { data, error } = await admin.rpc("hook_check_approved_identity", {
      p_email: null,
      p_user_id: userId,
    });

    if (error || !data?.found || data.disabled || !["active", "invited"].includes(data.status)) {
      return new Response(
        JSON.stringify({ error: { http_code: 403, message: "Account is not approved or has been suspended." } }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }

    claims.app_metadata = {
      ...(claims.app_metadata ?? {}),
      taqdiri_access_status: data.status,
      taqdiri_identity_id: data.id,
    };

    return new Response(JSON.stringify({ claims }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch {
    return new Response(
      JSON.stringify({ error: { http_code: 503, message: "Token hook unavailable." } }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }
});
