// Supabase Auth Hook: Send Email
// Uses service_role-only RPC public.hook_check_approved_identity so the private
// schema never needs to be exposed in PostgREST Data API settings.
import { createClient } from "jsr:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  try {
    const payload = await req.json();
    const rawEmail = String(payload?.user?.email ?? "").trim().toLowerCase();
    const actionType = String(payload?.email_data?.email_action_type ?? "").toLowerCase();

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const { data, error } = await admin.rpc("hook_check_approved_identity", {
      p_email: rawEmail,
      p_user_id: null,
    });

    const allowedInvite =
      !error && data?.found && actionType === "invite" && data.status === "invited" && !data.disabled;
    const allowedActive =
      !error &&
      data?.found &&
      ["magiclink", "recovery", "reauthentication", "otp"].includes(actionType) &&
      data.status === "active" &&
      !data.disabled;

    if (!allowedInvite && !allowedActive) {
      return new Response(
        JSON.stringify({ error: { http_code: 403, message: "Email delivery denied." } }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch {
    return new Response(
      JSON.stringify({ error: { http_code: 503, message: "Email gate unavailable." } }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }
});
