// Supabase Auth Hook: Custom Access Token
// Rejects token issuance/refresh for suspended or unapproved identities.
import { createClient } from "jsr:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  try {
    const payload = await req.json();
    const userId = String(payload?.user_id ?? "");
    const claims = payload?.claims ?? {};

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const { data: identity } = await admin
      .schema("private")
      .from("approved_identities")
      .select("id, status, disabled_at")
      .eq("auth_user_id", userId)
      .maybeSingle();

    if (!identity || identity.disabled_at || !["active", "invited"].includes(identity.status)) {
      return new Response(
        JSON.stringify({ error: { http_code: 403, message: "Account is not approved or has been suspended." } }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }

    claims.app_metadata = {
      ...(claims.app_metadata ?? {}),
      taqdiri_access_status: identity.status,
      taqdiri_identity_id: identity.id,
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
