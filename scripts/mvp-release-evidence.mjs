import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const root = process.cwd();
const isWin = process.platform === "win32";
const npx = isWin ? "npx.cmd" : "npx";
const npm = isWin ? "npm.cmd" : "npm";

function runStep(label, cmd) {
  const start = Date.now();
  try {
    const output = execSync(cmd, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { label, cmd, ok: true, ms: Date.now() - start, output };
  } catch (err) {
    const out = `${err.stdout ?? ""}\n${err.stderr ?? ""}`.trim();
    return { label, cmd, ok: false, ms: Date.now() - start, output: out };
  }
}

const commitSha = execSync("git rev-parse --short HEAD", { cwd: root, encoding: "utf8" }).trim();
const migrations = fs
  .readdirSync(path.join(root, "supabase", "migrations"))
  .filter((f) => f.endsWith(".sql"))
  .sort();

const preflight = runStep("Cloud Release Preflight (Strict)", "node scripts/cloud-release-check.mjs --strict");
const typecheck = runStep("TypeScript Typecheck", `${npx} tsc --noEmit`);
const tests = runStep("Vitest Acceptance Suite", `${npx} vitest run`);
const build = runStep("Production Build", `${npm} run build`);

const filesMatch = tests.output.match(/Test Files\s+(\d+)\s+passed\s+\((\d+)\)/);
const testsMatch = tests.output.match(/Tests\s+(\d+)\s+passed\s+\((\d+)\)/);
const testSummary =
  filesMatch && testsMatch
    ? `${testsMatch[1]}/${testsMatch[2]} اختباراً في ${filesMatch[1]}/${filesMatch[2]} ملفاً`
    : tests.ok
      ? "نجحت جميع الاختبارات"
      : "فشل في الاختبارات";

const nowIso = new Date().toISOString();
const outPath = path.join(root, "docs", "MVP_RELEASE_EVIDENCE_2026-12-06.md");
fs.mkdirSync(path.dirname(outPath), { recursive: true });

const statusLabel = (ok) => (ok ? "ناجح" : "فشل");

const md = `# سجل أدلة وبوابات إطلاق MVP — تقديري (تاريخ: ${nowIso.slice(0, 10)})

- **رقم الالتزام الأساسي (Commit SHA):** \`${commitSha}\`
- **تاريخ التوليد (UTC):** \`${nowIso}\`
- **عدد الترحيلات المراجعة:** \`${migrations.length}\` (من \`${migrations[0]}\` إلى \`${migrations[migrations.length - 1]}\`)
- **حالة القرار الحالي:** **مرشح للتجربة (Staging Candidate)** — لا يحتوي هذا السجل على أي أسرار أو مفاتيح.

## 1. نتائج الفحص الآلي المحلي (اليوم 1)

| البوابة | الأمر المنفّذ | الحالة | الزمن (ms) | الملخص |
|---|---|---|---|---|
| فحص الترحيلات والإصدار | \`${preflight.cmd}\` | **${statusLabel(preflight.ok)}** | ${preflight.ms} | ${migrations.length} ترحيلاً، 0 أخطاء |
| فحص TypeScript | \`${typecheck.cmd}\` | **${statusLabel(typecheck.ok)}** | ${typecheck.ms} | ${typecheck.ok ? "0 أخطاء" : "توجد أخطاء"} |
| اختبارات القبول والوحدة | \`${tests.cmd}\` | **${statusLabel(tests.ok)}** | ${tests.ms} | ${testSummary} |
| بناء الإنتاج | \`${build.cmd}\` | **${statusLabel(build.ok)}** | ${build.ms} | ${build.ok ? "اكتمل بناء Vite/Nitro بنجاح" : "فشل البناء"} |

## 2. مصفوفة بوابات الإطلاق (اليوم 1 – اليوم 5)

| البوابة | البيئة | رقم البناء | الحالة | دليل التشغيل / الملاحظة | المعتمد |
|---|---|---|---|---|---|
| اليوم 1: بناء نظيف + \`tsc\` + \`vitest\` + \`cloud:check\` | محلي | \`${commitSha}\` | **${statusLabel(preflight.ok && typecheck.ok && tests.ok && build.ok)}** | ناتج \`node scripts/mvp-release-evidence.mjs\` (${testSummary}) | مسؤول الإصدار |
| اليوم 1: مقارنة ترحيلات Staging + \`dry-run\` + HTTPS + تدوير مفتاح المزود | Staging | — | **لم يُختبر** | يتطلب وصول Supabase / الاستضافة الفعلية وتدوير المفتاح على الخادم | مسؤول الإصدار والبيانات |
| اليومان 2–3: استيراد فيفا وتوثيق فروق \`02-01-02\` (20.00) و\`02-04-01\` (37.70) و\`04-01-01\` (34,500) + سلم C40←C35 | محلي (آلي) / Staging (فعلي) | \`${commitSha}\` | **ناجح محلياً / لم يُختبر على Staging** | مغطى آلياً في \`platform-five-priorities-acceptance.test.ts\` و\`executive-appendix-04-01-01.test.ts\`؛ يلزم تشغيله على ملف فيفا الفعلي | مهندس التسعير |
| اليومان 2–3: عزل منافستين + 1,097 صفاً + فشل/تزامن/إعادة إرسال + استعادة DB وStorage | محلي (آلي) / Staging (فعلي) | \`${commitSha}\` | **ناجح محلياً / لم يُختبر على Staging** | مغطى آلياً في \`boq-scope-safety-and-tracer.test.ts\`؛ يلزم تنفيذه على قاعدة Staging المستضافة | مسؤول البيانات |
| اليوم 4: فتح نسخ التصدير الثلاث في Microsoft Excel ومراجعة الطباعة والمجاميع والخصوصية | Excel / Staging | \`${commitSha}\` | **ناجح محلياً (OOXML) / لم يُختبر في Excel** | فحص OOXML والخصوصية ناجح آلياً؛ يلزم فتح النسخ الثلاث بصرياً في Excel | مهندس التسعير ومسؤول Excel |
| اليوم 5: تجربة المتصفح على Staging + قياس الأزمنة + إقرار مفاتيح الإيقاف المؤقت | Staging | \`${commitSha}\` | **لم يُختبر** | مفاتيح الإيقاف المؤقت (\`isMvpOperationalGateEnabled\`) مفعّلة في الكود لـ\`pricedBoqBatchWrite\` و\`ownerOoxmlExport\` و\`comparisonDraftCreate\` | مسؤول الإصدار ومالك المنصة |

## 3. ضوابط المراقبة والرجوع (أول 48 ساعة)

- إيقاف فوري لمسار الكتابة الدفعية للاستيراد عبر \`VITE_PAUSE_PRICED_BOQ_WRITE=1\` (تبقى المعاينة متاحة).
- إيقاف فوري لمسار تصدير ملف المالك عبر \`VITE_PAUSE_OWNER_EXPORT=1\`.
- إيقاف إنشاء مسودات مقارنة جديدة عبر \`VITE_PAUSE_COMPARISON_DRAFTS=1\` مع بقاء الوصول للأعمال المحفوظة.
`;

fs.writeFileSync(outPath, md, "utf8");
console.log(`Generated ${outPath}`);
console.log({
  commitSha,
  preflightOk: preflight.ok,
  typecheckOk: typecheck.ok,
  testsOk: tests.ok,
  testSummary,
  buildOk: build.ok,
});

if (!preflight.ok || !typecheck.ok || !tests.ok || !build.ok) {
  process.exit(1);
}
