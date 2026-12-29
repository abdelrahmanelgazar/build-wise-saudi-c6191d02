import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

export const MAX_EMAIL_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_IDEMPOTENCY_RECEIPTS = 500;
export const MAX_MOCK_OUTBOX_ENTRIES = 200;

export interface SendComparisonEmailInput {
  recipient: string;
  subject: string;
  bodySummary: string;
  attachmentName: string;
  attachmentMimeType: string;
  attachmentBase64: string;
  operationId: string;
  providerMode?: "mock" | "configured";
}

export interface SendComparisonEmailResult {
  ok: boolean;
  status: "sent_mock" | "sent" | "disabled" | "failed";
  provider: string;
  messageId?: string;
  deduplicated?: boolean;
  error?: string;
}

export interface MockEmailRecord {
  messageId: string;
  operationId: string;
  recipient: string;
  subject: string;
  bodySummary: string;
  attachmentName: string;
  attachmentMimeType: string;
  attachmentBytes: number;
  sentAt: string;
}

export interface CompareEmailProvider {
  readonly name: string;
  send(payload: {
    recipient: string;
    subject: string;
    bodySummary: string;
    attachmentName: string;
    attachmentMimeType: string;
    attachmentBase64: string;
    attachmentBytes: number;
    operationId: string;
  }): Promise<{ messageId: string }>;
}

const EmailInputSchema = z.object({
  recipient: z.string().trim().min(3).max(320),
  subject: z.string().trim().min(1).max(240),
  bodySummary: z.string().max(20_000),
  attachmentName: z.string().trim().min(1).max(255),
  attachmentMimeType: z.string().trim().min(1).max(160),
  attachmentBase64: z.string(),
  operationId: z.string().trim().min(1).max(160),
  providerMode: z.enum(["mock", "configured"]).optional(),
});

const EMAIL_REGEX = /^[^\s@<>()[\]\\,;:\r\n]+@[^\s@<>()[\]\\,;:\r\n]+\.[^\s@<>()[\]\\,;:\r\n]{2,}$/;

const ALLOWED_ATTACHMENT_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/csv",
  "text/html",
  "application/json",
  "application/pdf",
  "text/plain",
]);

function estimateBase64ByteLength(base64: string): number {
  const clean = base64.replace(/\s+/g, "");
  if (clean.length === 0) return 0;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    throw new Error("محتوى المرفق Base64 غير صالح.");
  }
  let padding = 0;
  if (clean.endsWith("==")) padding = 2;
  else if (clean.endsWith("=")) padding = 1;
  return (clean.length * 3) / 4 - padding;
}

async function computeSimplePayloadDigest(input: {
  recipient: string;
  subject: string;
  attachmentName: string;
  attachmentMimeType: string;
  attachmentBase64: string;
  bodySummary: string;
}): Promise<string> {
  const canonical = JSON.stringify([
    input.recipient.trim().toLowerCase(),
    input.subject.trim(),
    input.attachmentName.trim(),
    input.attachmentMimeType.trim(),
    input.bodySummary,
    input.attachmentBase64,
  ]);
  const bytes = new TextEncoder().encode(canonical);
  if (globalThis.crypto?.subtle) {
    const hashBuf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(bytes).digest("hex");
}

export class MockEmailProvider implements CompareEmailProvider {
  readonly name = "mock-email-provider";
  private readonly outbox: MockEmailRecord[] = [];
  private seq = 0;
  private failRemaining = 0;
  private failureMessage = "Simulated transient email transport failure";

  setSimulatedFailure(failNextCount: number, errorMessage?: string): void {
    this.failRemaining = Math.max(0, failNextCount);
    if (errorMessage) this.failureMessage = errorMessage;
  }

  getOutbox(): MockEmailRecord[] {
    return [...this.outbox];
  }

  clearOutbox(): void {
    this.outbox.length = 0;
    this.seq = 0;
    this.failRemaining = 0;
  }

  async send(payload: {
    recipient: string;
    subject: string;
    bodySummary: string;
    attachmentName: string;
    attachmentMimeType: string;
    attachmentBase64: string;
    attachmentBytes: number;
    operationId: string;
  }): Promise<{ messageId: string }> {
    if (this.failRemaining > 0) {
      this.failRemaining -= 1;
      throw new Error(this.failureMessage);
    }
    this.seq += 1;
    const messageId = `mock-msg-${this.seq}-${Date.now().toString(36)}`;
    while (this.outbox.length >= MAX_MOCK_OUTBOX_ENTRIES) {
      this.outbox.shift();
    }
    this.outbox.push({
      messageId,
      operationId: payload.operationId,
      recipient: payload.recipient,
      subject: payload.subject,
      bodySummary: payload.bodySummary,
      attachmentName: payload.attachmentName,
      attachmentMimeType: payload.attachmentMimeType,
      attachmentBytes: payload.attachmentBytes,
      sentAt: new Date().toISOString(),
    });
    return { messageId };
  }
}

export const defaultMockEmailProvider = new MockEmailProvider();

const idempotencyReceipts = new Map<
  string,
  { digest: string; result: SendComparisonEmailResult }
>();

function storeIdempotencyReceipt(
  key: string,
  entry: { digest: string; result: SendComparisonEmailResult },
): void {
  if (idempotencyReceipts.has(key)) {
    idempotencyReceipts.delete(key);
  }
  while (idempotencyReceipts.size >= MAX_IDEMPOTENCY_RECEIPTS) {
    const oldestKey = idempotencyReceipts.keys().next().value;
    if (oldestKey === undefined) break;
    idempotencyReceipts.delete(oldestKey);
  }
  idempotencyReceipts.set(key, entry);
}

export function resetCompareEmailTestState(): void {
  defaultMockEmailProvider.clearOutbox();
  idempotencyReceipts.clear();
}

function hasLiveEmailProviderConfigured(): boolean {
  // Server-only check; never prefixed with VITE_*
  return Boolean(
    process.env["COMPARE_EMAIL_PROVIDER_API_KEY"]?.trim() ||
      process.env["RESEND_API_KEY"]?.trim() ||
      process.env["SMTP_HOST"]?.trim(),
  );
}

async function verifyServerAuthIfRequired(): Promise<{ userId: string | null }> {
  let bearerToken = "";
  try {
    const { getRequestHeader } = await import("@tanstack/react-start/server");
    const authHeader = getRequestHeader("authorization");
    bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  } catch {
    bearerToken = "";
  }

  const isProd = process.env["NODE_ENV"] === "production";
  if (!isProd && !bearerToken) {
    return { userId: null };
  }
  if (!bearerToken) {
    throw new Error("Unauthorized (401): يلزم تسجيل الدخول لإرسال تقارير المقارنة.");
  }

  const supabaseUrl = process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"];
  const supabaseKey =
    process.env["SUPABASE_PUBLISHABLE_KEY"] || process.env["VITE_SUPABASE_PUBLISHABLE_KEY"];
  if (!supabaseUrl || !supabaseKey) {
    throw new Error("Unauthorized (401): إعدادات التحقق من الجلسة غير مكتملة على الخادم.");
  }

  const { createClient } = await import("@supabase/supabase-js");
  const scopedSupabase = createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: `Bearer ${bearerToken}` } },
  });
  const { data: userRes, error: userErr } = await scopedSupabase.auth.getUser(bearerToken);
  if (userErr || !userRes?.user) {
    throw new Error("Unauthorized (401): جلسة المستخدم غير صالحة أو منتهية.");
  }
  return { userId: userRes.user.id };
}

export async function executeSendComparisonEmail(
  rawInput: SendComparisonEmailInput,
  options?: {
    provider?: CompareEmailProvider;
    liveConfigured?: boolean;
    userId?: string | null;
  },
): Promise<SendComparisonEmailResult> {
  const parsed = EmailInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      status: "failed",
      provider: "validation",
      error: "بيانات البريد الإلكتروني غير مكتملة أو غير صالحة.",
    };
  }

  const input = parsed.data;
  if (/[\r\n]/.test(input.recipient) || !EMAIL_REGEX.test(input.recipient)) {
    return {
      ok: false,
      status: "failed",
      provider: "validation",
      error: "عنوان البريد الإلكتروني للمستلم غير صالح.",
    };
  }
  if (/[\r\n]/.test(input.subject)) {
    return {
      ok: false,
      status: "failed",
      provider: "validation",
      error: "عنوان الرسالة يحتوي على أحرف تحكم غير مسموحة.",
    };
  }

  const mimeBase = input.attachmentMimeType.split(";")[0]!.trim().toLowerCase();
  if (!ALLOWED_ATTACHMENT_MIMES.has(mimeBase)) {
    return {
      ok: false,
      status: "failed",
      provider: "validation",
      error: `نوع المرفق غير مدعوم (${mimeBase}).`,
    };
  }

  let attachmentBytes = 0;
  try {
    attachmentBytes = estimateBase64ByteLength(input.attachmentBase64);
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      provider: "validation",
      error: err instanceof Error ? err.message : "محتوى المرفق غير صالح.",
    };
  }

  if (attachmentBytes > MAX_EMAIL_ATTACHMENT_BYTES) {
    return {
      ok: false,
      status: "failed",
      provider: "validation",
      error: `حجم المرفق (${(attachmentBytes / (1024 * 1024)).toFixed(2)} MB) يتجاوز الحد الأقصى المسموح به (10 MB).`,
    };
  }

  const mode = input.providerMode ?? "configured";
  const isProductionMockDisallowed =
    mode === "mock" &&
    process.env["NODE_ENV"] === "production" &&
    !process.env["VITEST"] &&
    !process.env["PLAYWRIGHT_TEST"];
  if (isProductionMockDisallowed) {
    return {
      ok: false,
      status: "disabled",
      provider: "mock-blocked",
      error: "وضع المحاكاة (mock) غير مسموح به في بيئة الإنتاج.",
    };
  }

  const effectiveUserId = options?.userId?.trim() || "anonymous";
  const receiptKey = `${effectiveUserId}:${input.operationId}`;
  const digest = await computeSimplePayloadDigest(input);
  const existing = idempotencyReceipts.get(receiptKey);
  if (existing) {
    if (existing.digest !== digest) {
      return {
        ok: false,
        status: "failed",
        provider: existing.result.provider,
        error: "معرّف العملية (operationId) مستخدم مسبقاً لطلب مختلف.",
      };
    }
    // Refresh LRU order
    storeIdempotencyReceipt(receiptKey, existing);
    return {
      ...existing.result,
      deduplicated: true,
    };
  }

  if (mode === "configured") {
    const liveConfigured = options?.liveConfigured ?? hasLiveEmailProviderConfigured();
    if (!liveConfigured) {
      return {
        ok: false,
        status: "disabled",
        provider: "none",
        error:
          "خدمة الإرسال المباشر غير مفعلة على الخادم حالياً (لا يوجد مزود بريد مهيأ). يمكنك تنزيل التقرير محلياً أو استخدام وضع المحاكاة في الاختبارات.",
      };
    }
    // Safety guardrail: real outbound SMTP/API delivery is disabled in Compare Center runtime
    return {
      ok: false,
      status: "disabled",
      provider: "live-blocked",
      error: "الإرسال الفعلي للبريد الخارجي مقفل ضمن بيئة التحقق لضمان عدم إرسال رسائل حقيقية.",
    };
  }

  const provider = options?.provider ?? defaultMockEmailProvider;
  try {
    const sent = await provider.send({
      recipient: input.recipient,
      subject: input.subject,
      bodySummary: input.bodySummary,
      attachmentName: input.attachmentName.replace(/[\\/\r\n]+/g, "_"),
      attachmentMimeType: mimeBase,
      attachmentBase64: input.attachmentBase64,
      attachmentBytes,
      operationId: input.operationId,
    });
    const successResult: SendComparisonEmailResult = {
      ok: true,
      status: "sent_mock",
      provider: provider.name,
      messageId: sent.messageId,
      deduplicated: false,
    };
    storeIdempotencyReceipt(receiptKey, { digest, result: successResult });
    return successResult;
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      provider: provider.name,
      error: err instanceof Error ? err.message : "تعذر إرسال البريد عبر مزود المحاكاة.",
    };
  }
}

export const sendComparisonEmailServerFn = createServerFn({ method: "POST" })
  .inputValidator((input: SendComparisonEmailInput) => input)
  .handler(async ({ data }): Promise<SendComparisonEmailResult> => {
    const { userId } = await verifyServerAuthIfRequired();
    return executeSendComparisonEmail(data, { userId });
  });
