import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, FileText, ShieldCheck } from "lucide-react";

export const Route = createFileRoute("/rfq/$token")({
  head: () => ({
    meta: [
      { title: "بوابة المورد لتقديم عرض السعر — تقديري" },
      { name: "description", content: "رابط آمن ومحدد الصلاحية لتقديم عرض سعر المورد مباشرةً." },
    ],
  }),
  component: ExternalSupplierRfqPortalPage,
});

interface RfqPortalPayload {
  rfq_id: string;
  title: string;
  due_date: string | null;
  supplier_name: string;
  submitted_at: string | null;
  items: Array<{ key?: string; supplierName?: string; unitPriceSar?: number; label?: string; unit?: string }>;
}

function ExternalSupplierRfqPortalPage() {
  const { token } = Route.useParams();
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rfq, setRfq] = useState<RfqPortalPayload | null>(null);
  const [unitPrices, setUnitPrices] = useState<Record<string, string>>({});
  const [transportCost, setTransportCost] = useState("0");
  const [deliveryDays, setDeliveryDays] = useState("7");
  const [paymentTerms, setPaymentTerms] = useState("30 يوماً من التوريد");
  const [validityDays, setValidityDays] = useState("30");
  const [submitting, setSubmitting] = useState(false);
  const [submittedDone, setSubmittedDone] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        setLoading(true);
        setErrorMsg(null);
        const { data, error } = await supabase.rpc("get_rfq_by_supplier_token", {
          p_token_hash: token,
        });
        if (error) throw new Error(error.message);
        if (!cancelled && data) {
          setRfq(data as unknown as RfqPortalPayload);
        }
      } catch (err: any) {
        if (!cancelled) setErrorMsg(err?.message || "رابط عرض السعر غير صالح أو منتهي الصلاحية.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function handleSubmit() {
    if (!rfq) return;
    try {
      setSubmitting(true);
      const numericPrices: Record<string, number> = {};
      for (const [k, v] of Object.entries(unitPrices)) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) numericPrices[k] = n;
      }
      const { error } = await supabase.rpc("submit_rfq_quote_by_token", {
        p_token_hash: token,
        p_unit_prices_json: numericPrices,
        p_transport_cost_sar: Number(transportCost) || 0,
        p_delivery_days: Number(deliveryDays) || 7,
        p_payment_terms: paymentTerms.trim() || null,
        p_validity_days: Number(validityDays) || 30,
      });
      if (error) throw new Error(error.message);
      setSubmittedDone(true);
      toast.success("تم إرسال عرض السعر بنجاح.");
    } catch (err: any) {
      toast.error(err?.message || "تعذر إرسال عرض السعر");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div dir="rtl" className="min-h-screen bg-background text-foreground p-6 flex items-center justify-center">
      <Card className="w-full max-w-2xl">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-lg flex items-center gap-2">
              <FileText className="h-5 w-5 text-primary" />
              بوابة المورد لتقديم عرض السعر
            </CardTitle>
            <Badge variant="outline" className="gap-1">
              <ShieldCheck className="h-3.5 w-3.5" /> معزول ومؤمّن
            </Badge>
          </div>
          <CardDescription className="text-xs">
            هذا الرابط خاص بمورد واحد فقط ولا يظهر عروض المنافسين أو بيانات المالك المحمية.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          {loading ? (
            <div className="py-8 text-center text-muted-foreground">جاري التحقق من الرابط وتحميل البنود...</div>
          ) : errorMsg ? (
            <div className="rounded border border-destructive/40 bg-destructive/10 p-4 text-destructive font-medium">
              {errorMsg}
            </div>
          ) : submittedDone || rfq?.submitted_at ? (
            <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-6 text-center space-y-2">
              <CheckCircle2 className="h-8 w-8 mx-auto text-emerald-500" />
              <div className="font-bold text-sm">تم استلام عرض السعر بنجاح</div>
              <div className="text-muted-foreground">المورد: {rfq?.supplier_name}</div>
            </div>
          ) : rfq ? (
            <>
              <div className="rounded border p-3 bg-muted/30 flex flex-wrap justify-between gap-2">
                <div><strong>الطلب:</strong> {rfq.title}</div>
                <div><strong>المورد:</strong> {rfq.supplier_name}</div>
              </div>

              <div className="space-y-2">
                <Label className="font-bold">تسعير البنود المطلوبة (ريال/وحدة)</Label>
                {(rfq.items ?? []).length === 0 ? (
                  <Input
                    type="number"
                    placeholder="سعر الوحدة الإجمالي"
                    value={unitPrices["default"] ?? ""}
                    onChange={(e) => setUnitPrices((p) => ({ ...p, default: e.target.value }))}
                  />
                ) : (
                  (rfq.items ?? []).map((it, idx) => {
                    const key = it.key || `item-${idx}`;
                    return (
                      <div key={key} className="grid grid-cols-3 gap-2 items-center rounded border p-2">
                        <span className="col-span-2 font-medium">{it.label || it.supplierName || `بند رقم ${idx + 1}`}</span>
                        <Input
                          type="number"
                          placeholder="سعر الوحدة"
                          value={unitPrices[key] ?? ""}
                          onChange={(e) => setUnitPrices((p) => ({ ...p, [key]: e.target.value }))}
                          className="h-8 text-xs"
                        />
                      </div>
                    );
                  })
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div><Label>تكلفة النقل (ريال)</Label><Input type="number" value={transportCost} onChange={(e) => setTransportCost(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>مدة التوريد (أيام)</Label><Input type="number" value={deliveryDays} onChange={(e) => setDeliveryDays(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>شروط الدفع</Label><Input value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>صلاحية العرض (أيام)</Label><Input type="number" value={validityDays} onChange={(e) => setValidityDays(e.target.value)} className="h-8 mt-1" /></div>
              </div>

              <Button className="w-full" disabled={submitting} onClick={handleSubmit}>
                {submitting ? "جاري الإرسال..." : "إرسال عرض السعر الرسمي"}
              </Button>
            </>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
