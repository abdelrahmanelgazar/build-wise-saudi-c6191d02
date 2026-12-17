import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { computeFinancialCalculators } from "@/lib/enterprise-decision-engine";
import { fmtSAR } from "@/lib/format";
import { ArrowLeft, BarChart3, CheckCircle2, FileSpreadsheet, ShieldCheck, Sliders } from "lucide-react";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "تقديري | TAQDIRI — منصة التسعير الهندسي وإدارة المناقصات" },
      {
        name: "description",
        content:
          "من أول بند إلى قرار الترسية: تحليل الأسعار، حقن ملف المالك الأصلي، تحليل الحساسية، باريتو ABC، والتسعير العكسي للسوق السعودي.",
      },
    ],
  }),
  component: LandingPage,
});

function LandingPage() {
  const [simSteelDelta, setSimSteelDelta] = useState(10);
  const [calcCost, setCalcCost] = useState("900000");
  const [calcSell, setCalcSell] = useState("1000000");

  const simImpact = useMemo(() => {
    const baseBid = 100_000_000;
    const baseCost = 92_000_000;
    const steelCost = 12_000_000;
    const extra = (steelCost * simSteelDelta) / 100;
    const newProfit = baseBid - (baseCost + extra);
    const margin = (newProfit / baseBid) * 100;
    return { extra, newProfit, margin: Number(margin.toFixed(2)) };
  }, [simSteelDelta]);

  const calc = useMemo(
    () =>
      computeFinancialCalculators({
        directAndIndirectCost: Number(calcCost) || 0,
        sellingPrice: Number(calcSell) || 0,
        fixedOverheadSar: 100_000,
      }),
    [calcCost, calcSell],
  );

  return (
    <div dir="rtl" className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border/60 px-6 py-4 flex items-center justify-between max-w-7xl mx-auto">
        <div className="flex items-center gap-2">
          <span className="text-lg font-extrabold text-primary">تقديري | TAQDIRI</span>
          <Badge variant="outline" className="text-[11px]">السوق السعودي</Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild variant="ghost" size="sm">
            <Link to="/auth">تسجيل الدخول</Link>
          </Button>
          <Button asChild size="sm">
            <Link to="/dashboard">
              دخول المنصة <ArrowLeft className="mr-1 h-4 w-4" />
            </Link>
          </Button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-10 space-y-12">
        {/* Hero */}
        <section className="text-center space-y-4 max-w-3xl mx-auto">
          <Badge className="bg-primary/15 text-primary hover:bg-primary/20">من أول بند إلى قرار الترسية</Badge>
          <h1 className="text-3xl md:text-5xl font-black tracking-tight">
            منصة التسعير الهندسي وإدارة المناقصات
          </h1>
          <p className="text-sm md:text-base text-muted-foreground">
            حلّل البنود بدقة الهالك والشدات، احقن الأسعار داخل ملف Excel الأصلي للمالك دون فقدان المعادلات، واتخذ قرار الترسية عبر تحليل الحساسية وباريتو والتسعير العكسي.
          </p>
          <div className="flex flex-wrap justify-center gap-3 pt-2">
            <Button asChild size="lg">
              <Link to="/boq">ابدأ تسعير مقايسة الآن</Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link to="/pricing-intelligence">استعراض مركز ذكاء التسعير</Link>
            </Button>
          </div>
        </section>

        {/* Interactive Sensitivity & Financial Calculator */}
        <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2"><Sliders className="h-4 w-4 text-primary" /> محاكي حساسية الحديد التفاعلي (عطاء 100 مليون)</CardTitle>
              <CardDescription className="text-xs">حرّك نسبة تغير سعر الحديد وشاهد أثرها الفوري على صافي الربح والهامش.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div>
                <Label>تغير سعر الحديد (%): {simSteelDelta > 0 ? `+${simSteelDelta}%` : `${simSteelDelta}%`}</Label>
                <input
                  type="range"
                  min={-20}
                  max={30}
                  value={simSteelDelta}
                  onChange={(e) => setSimSteelDelta(Number(e.target.value))}
                  className="w-full mt-2"
                />
              </div>
              <div className="grid grid-cols-3 gap-2 rounded border p-3 bg-muted/30">
                <div>أثر التكلفة: <strong>{fmtSAR(simImpact.extra)}</strong></div>
                <div>الربح الجديد: <strong className="text-primary">{fmtSAR(simImpact.newProfit)}</strong></div>
                <div>الهامش: <strong>{simImpact.margin}%</strong></div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2"><BarChart3 className="h-4 w-4 text-primary" /> حاسبة Margin مقابل Markup المجانية</CardTitle>
              <CardDescription className="text-xs">اعرف الفرق الدقيق بين هامش الربح ونسبة الإضافة على التكلفة وأقصى خصم آمن.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div><Label>التكلفة الكلية</Label><Input type="number" value={calcCost} onChange={(e) => setCalcCost(e.target.value)} className="h-8 mt-1" /></div>
                <div><Label>سعر البيع</Label><Input type="number" value={calcSell} onChange={(e) => setCalcSell(e.target.value)} className="h-8 mt-1" /></div>
              </div>
              <div className="grid grid-cols-3 gap-2 rounded border p-3 bg-muted/30">
                <div>Margin: <strong>{calc.marginPct}%</strong></div>
                <div>Markup: <strong>{calc.markupPct}%</strong></div>
                <div>أقصى خصم: <strong>{calc.maxSafeDiscountPct}%</strong></div>
              </div>
            </CardContent>
          </Card>
        </section>

        {/* Core Pillars */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Card>
            <CardHeader>
              <FileSpreadsheet className="h-5 w-5 text-primary mb-1" />
              <CardTitle className="text-sm">حقن ملف المالك الأصلي</CardTitle>
              <CardDescription className="text-xs">تصدير 3 نسخ متطابقة مع حفظ التنسيق والصيغ واستكمال إجماليات الأوراق وSUMMARY.</CardDescription>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader>
              <ShieldCheck className="h-5 w-5 text-primary mb-1" />
              <CardTitle className="text-sm">تجميد العطاء وحوكمة الأسعار</CardTitle>
              <CardDescription className="text-xs">فصل التكلفة المباشرة عن التحميلات، بصمة SHA-256، ومنع أي تعديل صامت بعد التقديم.</CardDescription>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader>
              <CheckCircle2 className="h-5 w-5 text-primary mb-1" />
              <CardTitle className="text-sm">قرارات الموردين والشركات</CardTitle>
              <CardDescription className="text-xs">مقارنة RFQ، التدفقات النقدية، تقييم Bid/No-Bid، ومقارنة المقدر بالفعلي.</CardDescription>
            </CardHeader>
          </Card>
        </section>

        {/* Pricing Tiers */}
        <section className="space-y-4">
          <h2 className="text-xl font-bold text-center">باقات الاشتراك</h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
            {[
              { name: "مجانية", price: "0 ريال", desc: "مشروع واحد · حتى 150 بنداً · مشروع تجريبي 60 بنداً" },
              { name: "مهندس تسعير", price: "باقة فردية", desc: "مشاريع متعددة · تحليل الأسعار ومركز ذكاء التسعير" },
              { name: "فريق تسعير", price: "باقة الفرق", desc: "مساحة عمل مشتركة · مسودات وإصدارات ومقارنة RFQ" },
              { name: "شركات (Enterprise)", price: "حسب الطلب", desc: "سلسلة اعتمادات · التدفقات النقدية · تحليل Win/Loss" },
            ].map((tier) => (
              <Card key={tier.name}>
                <CardHeader>
                  <CardTitle className="text-sm">{tier.name}</CardTitle>
                  <div className="text-lg font-bold text-primary">{tier.price}</div>
                  <CardDescription className="text-xs">{tier.desc}</CardDescription>
                </CardHeader>
              </Card>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
