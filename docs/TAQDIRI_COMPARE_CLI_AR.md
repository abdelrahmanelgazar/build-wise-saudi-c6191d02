# أداة المقارنة المحلية (Taqdiri Compare Pro CLI) — Git / SVN / Perforce

توفر أداة [taqdiri-compare-cli.mjs](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/scripts/taqdiri-compare-cli.mjs) مقارنة محلية بالكامل (قراءة فقط ودون رفع أي ملفات أو تشغيل ماكرو VBA) لصيغ:
- **Excel / CSV:** `.xlsx`, `.xlsm`, `.xls`, `.csv`
- **النصوص و XML:** `.xml`, `.txt` (وأي ملف نصي)

## الاستخدام
```bash
node scripts/taqdiri-compare-cli.mjs <fileA> <fileB> [--sheet <name>] [--key <col>] [--format text|json|csv] [--out <path>]
```

## رموز الخروج (Exit Codes)
| الكود | المعنى |
|---:|---|
| `0` | الملفان متطابقان |
| `1` | تم العثور على فروق |
| `2` | خطأ في المعاملات أو القراءة |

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
