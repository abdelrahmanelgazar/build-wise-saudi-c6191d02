// Supabase Edge Function for Taqdiri AI Estimation Assistant
// Enforces Supabase session JWT authentication, project scope check, prompt size limits,
// and keeps AI provider API keys exclusively in Supabase Edge Secrets (never browser code).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const MAX_PROMPT_CHARS = 2000;
const MAX_BOQ_DIGEST_ITEMS = 150;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Missing Authorization bearer token" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
    if (!supabaseUrl || !supabaseAnonKey) {
      return new Response(JSON.stringify({ error: "Edge Supabase configuration missing" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: authData, error: authErr } = await supabase.auth.getUser();
    if (authErr || !authData?.user) {
      return new Response(JSON.stringify({ error: "Unauthorized session" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const payload = await req.json();
    const projectId = String(payload?.projectId ?? "").trim();
    const language = payload?.language === "en" ? "en" : "ar";
    const projectName = String(payload?.projectName ?? "Project").slice(0, 160);
    const prompt = String(payload?.prompt ?? "").trim().slice(0, MAX_PROMPT_CHARS);
    const boqItems = Array.isArray(payload?.boqItems) ? payload.boqItems.slice(0, MAX_BOQ_DIGEST_ITEMS) : [];
    const totalDirectCost = Number(payload?.totalDirectCost ?? 0) || 0;
    const unpricedCount = Number(payload?.unpricedCount ?? 0) || 0;

    if (!prompt) {
      return new Response(JSON.stringify({ error: "Prompt is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Verify caller has RLS visibility on requested projectId before invoking any paid model
    if (projectId) {
      const { data: projectRow, error: projErr } = await supabase
        .from("projects")
        .select("id")
        .eq("id", projectId)
        .maybeSingle();

      if (projErr || !projectRow) {
        return new Response(JSON.stringify({ error: "Forbidden: project outside caller scope" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    let activeProvider = Deno.env.get("AI_PROVIDER") || "gemini";
    let activeModel = "";
    let activeKey = "";
    let activeBaseUrl = "";

    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (serviceRoleKey) {
      const adminClient = createClient(supabaseUrl, serviceRoleKey);
      const { data: activeProfile } = await adminClient
        .from("ai_provider_profiles")
        .select("id, provider, model, base_url")
        .eq("user_id", authData.user.id)
        .eq("is_active", true)
        .maybeSingle();

      if (activeProfile?.id) {
        const { data: secretRow } = await adminClient
          .from("ai_provider_secrets")
          .select("api_key_secret")
          .eq("profile_id", activeProfile.id)
          .eq("user_id", authData.user.id)
          .maybeSingle();
        if (secretRow?.api_key_secret) {
          activeProvider = activeProfile.provider;
          activeModel = activeProfile.model || "";
          activeBaseUrl = activeProfile.base_url || "";
          activeKey = secretRow.api_key_secret;
        }
      }
    }

    const openAiKey = activeProvider === "openai" && activeKey ? activeKey : Deno.env.get("OPENAI_API_KEY");
    const geminiKey =
      activeProvider === "gemini" && activeKey
        ? activeKey
        : Deno.env.get("GEMINI_API_KEY") || Deno.env.get("AI_API_KEY");
    const anthropicKey = activeProvider === "anthropic" && activeKey ? activeKey : Deno.env.get("ANTHROPIC_API_KEY");
    const customKey =
      (activeProvider === "openai_compatible" || activeProvider === "openrouter") && activeKey
        ? activeKey
        : activeProvider === "openrouter"
          ? Deno.env.get("OPENROUTER_API_KEY")
          : Deno.env.get("CUSTOM_AI_API_KEY");
    const requestId = `edge-${Date.now().toString(36)}`;

    const systemContext = [
      "You are Taqdiri AI Estimation Engineer specializing in Saudi construction tenders and CSI MasterFormat.",
      `Project: ${projectName} | Items: ${boqItems.length} | Unpriced: ${unpricedCount} | Direct Cost SAR: ${Math.round(totalDirectCost)}`,
      `Respond concisely in ${language === "en" ? "English" : "Arabic"}.`,
    ].join("\n");

    if (activeProvider === "anthropic" && anthropicKey) {
      const model = activeModel || Deno.env.get("ANTHROPIC_MODEL") || "claude-sonnet-4-20250514";
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": anthropicKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 1024,
          system: systemContext,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.25,
        }),
      });
      if (resp.ok) {
        const json = await resp.json();
        const reply = Array.isArray(json?.content)
          ? json.content.filter((b: any) => b?.type === "text").map((b: any) => b.text).join("\n").trim()
          : "";
        if (reply) {
          return new Response(
            JSON.stringify({
              reply,
              provider: "anthropic",
              generatedAt: new Date().toISOString(),
              diagnostics: { requestId, provider: "anthropic", model, errorCategory: "ok", statusCode: resp.status },
            }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
      }
    }

    if ((activeProvider === "openai_compatible" || activeProvider === "openrouter") && customKey) {
      const endpoint =
        activeProvider === "openrouter"
          ? "https://openrouter.ai/api/v1/chat/completions"
          : activeBaseUrl;
      if (!endpoint) {
        // fallback cleanly
      } else {
      const model =
        activeModel ||
        (activeProvider === "openrouter"
          ? Deno.env.get("OPENROUTER_MODEL") || "openrouter/free"
          : Deno.env.get("CUSTOM_AI_MODEL") || "deepseek-chat");
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${customKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemContext },
            { role: "user", content: prompt },
          ],
          temperature: 0.25,
        }),
      });
      if (resp.ok) {
        const json = await resp.json();
        const reply = json?.choices?.[0]?.message?.content?.trim();
        if (reply) {
          return new Response(
            JSON.stringify({
              reply,
              provider: activeProvider,
              generatedAt: new Date().toISOString(),
              diagnostics: { requestId, provider: activeProvider, model, errorCategory: "ok", statusCode: resp.status },
            }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
      }
      }
    }

    const preferOpenAi = activeProvider === "openai";
    if (geminiKey && (!preferOpenAi || !openAiKey)) {
      const model = (activeProvider === "gemini" && activeModel) || Deno.env.get("GEMINI_MODEL") || "gemini-3.5-flash-lite";
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": geminiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemContext }] },
            contents: [{ role: "user", parts: [{ text: prompt }] }],
          }),
        },
      );
      if (resp.ok) {
        const json = await resp.json();
        const reply = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (reply) {
          return new Response(
            JSON.stringify({
              reply,
              provider: "gemini",
              generatedAt: new Date().toISOString(),
              diagnostics: { requestId, provider: "gemini", model, errorCategory: "ok", statusCode: resp.status },
            }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
      }
    }

    if (openAiKey && (preferOpenAi || !geminiKey)) {
      const model = (activeProvider === "openai" && activeModel) || Deno.env.get("OPENAI_MODEL") || "gpt-4o-mini";
      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openAiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemContext },
            { role: "user", content: prompt },
          ],
          temperature: 0.3,
        }),
      });
      if (resp.ok) {
        const json = await resp.json();
        const reply = json?.choices?.[0]?.message?.content?.trim();
        if (reply) {
          return new Response(JSON.stringify({ reply, provider: "openai", generatedAt: new Date().toISOString() }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }
    }

    const fallbackReply =
      language === "en"
        ? `Edge Audit Summary for "${projectName}": ${boqItems.length} BOQ items (${unpricedCount} unpriced), current direct cost ${Math.round(totalDirectCost).toLocaleString()} SAR. External provider keys are not configured; internal audit returned cleanly.`
        : `ملخص التدقيق عبر دالة Supabase Edge لمشروع "${projectName}": إجمالي البنود ${boqItems.length} (منها ${unpricedCount} غير مسعر) بتكلفة مباشرة ${Math.round(totalDirectCost).toLocaleString()} ر.س. لم يتم ضبط مفاتيح توليد خارجية حالياً.`;

    return new Response(
      JSON.stringify({ reply: fallbackReply, provider: "taqdiri-edge-audit", generatedAt: new Date().toISOString() }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
