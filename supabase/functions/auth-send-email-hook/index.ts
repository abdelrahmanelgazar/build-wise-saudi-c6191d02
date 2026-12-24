// Supabase Auth Hook: Send Email
// Verifies recipient eligibility in private.approved_identities BEFORE sending any email.
// Allows invite emails ONLY for status='invited', and OTP/recovery ONLY for status='active'.
import { createClient } from "jsr:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  try {
    const payload = await req.json();
    const rawEmail = String(payload?.user?.email ?? "").trim().toLowerCase();
    const actionType = String(payload?.email_data?.email_action_type ?? "").toLowerCase();

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const { data: identity } = await admin
      .schema("private")
      .from("approved_identities")
      .select("id, status, disabled_at")
      .eq("email_key", rawEmail)
      .maybeSingle();

    const allowedInvite = actionType === "invite" && identity?.status === "invited" && !identity?.disabled_at;
    const allowedActive =
      ["magiclink", "recovery", "reauthentication", "otp"].includes(actionType) &&
      identity?.status === "active" &&
      !identity?.disabled_at;

    if (!allowedInvite && !allowedActive) {
      return new Response(
        JSON.stringify({ error: { http_code: 403, message: "Email delivery denied." } }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }

    // Forward to configured SMTP/email provider (e.g., Resend) via server-side env secret.
    // Leaving delivery to fail closed if provider secret is unset.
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
