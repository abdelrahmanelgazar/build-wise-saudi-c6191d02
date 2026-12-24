// Supabase Auth Hook: Before User Created
// Blocks creation of any user not pre-approved in private.approved_identities.
// Deploy via Supabase CLI & enable under Authentication -> Hooks -> Before User Created.
import { createClient } from "jsr:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  try {
    const payload = await req.json();
    const rawEmail = String(payload?.user?.email ?? "").trim().toLowerCase();
    if (!rawEmail) {
      return new Response(
        JSON.stringify({ error: { http_code: 403, message: "Email is required." } }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const { data: identity } = await admin
      .schema("private")
      .from("approved_identities")
      .select("id, status, disabled_at")
      .eq("email_key", rawEmail)
      .maybeSingle();

    if (!identity || identity.disabled_at || !["invited", "active"].includes(identity.status)) {
      return new Response(
        JSON.stringify({ error: { http_code: 403, message: "Registration is restricted to approved invitations." } }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch {
    // Fail closed
    return new Response(
      JSON.stringify({ error: { http_code: 503, message: "Access verification unavailable." } }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }
});
