# أداة المقارنة المحلية (Taqdiri Compare Pro CLI) — Git / SVN / Perforce

توفر أداة [taqdiri-compare-cli.mjs](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/scripts/taqdiri-compare-cli.mjs) مقارنة محلية بالكامل (قراءة فقط ودون رفع أي ملفات أو تشغيل ماكرو VBA) لصيغ:
- **Excel / CSV:** `.xlsx`, `.xlsm`, `.xls`, `.csv`
- **النصوص و XML:** `.xml`, `.txt` (وأي ملف نصي)

## الاستخدام
```bash
<<<<<<< HEAD
node scripts/taqdiri-compare-cli.mjs <fileA> <fileB> [--sheet <name>] [--key <col> ...] [--format text|json|csv] [--out <path>]
```

إذا كان رقم البند يتكرر بين الأبواب، استخدم اسم الباب ورقم البند معًا كمفتاح مركب.

```bash
node scripts/taqdiri-compare-cli.mjs old.xlsx addendum.xlsx --key Section --key "Item Code"
```

اكتب أسماء الأعمدة كما تظهر في رأس كل ملف. تزيل الأداة المسافات من طرفي قيم المفاتيح وتتجاهل حالة الأحرف عند المطابقة. يجب أن تكون كل أجزاء المفتاح معبأة وأن تكون تركيبتها فريدة داخل كل ملف. عند مخالفة ذلك أو غياب عمود المفتاح، تعرض الأداة تفاصيل الخطأ وتخرج بالرمز `2` قبل إصدار تقرير. تشغيل الأداة بدون `--key` يقارن الصفوف حسب ترتيبها.

=======
node scripts/taqdiri-compare-cli.mjs <fileA> <fileB> [--sheet <name>] [--key <col>] [--format text|json|csv] [--out <path>]
```

>>>>>>> f409bc6cbb623d9eadf17c50cd6eff84535608ab
## رموز الخروج (Exit Codes)
| الكود | المعنى |
|---:|---|
| `0` | الملفان متطابقان |
| `1` | تم العثور على فروق |
<<<<<<< HEAD
| `2` | خطأ في المعاملات أو القراءة أو مفتاح المطابقة |
=======
| `2` | خطأ في المعاملات أو القراءة |
>>>>>>> f409bc6cbb623d9eadf17c50cd6eff84535608ab

## التكامل مع Git (`git difftool`)
```bash
git config --local difftool.taqdiri.cmd 'node scripts/taqdiri-compare-cli.mjs "$LOCAL" "$REMOTE"'
git difftool --tool=taqdiri -- path/to/boq.xlsx
```

## التكامل مع SVN
```bash
svn diff --diff-cmd="node" -x "scripts/taqdiri-compare-cli.mjs" path/to/boq.xlsx
```

## التكامل مع Perforce (`p4`)
```bash
P4DIFF="node scripts/taqdiri-compare-cli.mjs" p4 diff path/to/boq.xlsx
```
