/**
 * Taqdiri Unified Formula Engine (FORMULA_EDITOR_AR V1.1)
 * - Pure recursive-descent AST parser & lazy evaluator (ZERO eval / new Function).
 * - Exact decimal rounding via decimal-math.ts (ROUNDUP away from zero for negatives).
 * - Supports Arabic-Indic digits (٠-٩), Arabic decimal (٫), and locale semicolon (;).
 * - Supports 19 Batch-1 Excel functions, cell references (A1/$A$1/R1.field/A1:A3),
 *   named parameters, waste_pct percent modes (§3.1), and circular-ref detection.
 */

import {
  decimalRoundHalfAway,
  toScaledDecimal,
  fromScaledDecimal,
} from "./decimal-math";

export const FORMULA_ENGINE_VERSION = 1;
export const MAX_FORMULA_LENGTH = 2000;
export const MAX_FORMULA_DEPTH = 32;
export const MAX_RANGE_CELLS = 5000;

export type FormulaFieldKey =
  | "quantity"
  | "waste_pct"
  | "reuse_cycles"
  | "unit_price"
  | "productivity";

export type PercentInterpretationMode = "points" | "excel_decimal";

export interface FormulaRefMetadata {
  token: string;
  rowId?: string;
  field: FormulaFieldKey;
  absCol: boolean;
  absRow: boolean;
}

export interface CellFormulaMetadata {
  source: string;
  refs: FormulaRefMetadata[];
  percentMode?: PercentInterpretationMode;
  engineVersion: number;
}

export type RowFormulaMap = Partial<Record<FormulaFieldKey, CellFormulaMetadata>>;

export type FormulaFunctionCategory =
  | "popular"
  | "math"
  | "rounding"
  | "logical"
<<<<<<< HEAD
  | "statistical"
  | "lookup";
=======
<<<<<<< HEAD
  | "statistical"
  | "lookup";
=======
  | "statistical";
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2

export interface FormulaFunctionDef {
  name: string;
  category: FormulaFunctionCategory;
  signature: string;
  descriptionAr: string;
  descriptionEn: string;
  example: string;
  minArgs: number;
  maxArgs: number | null;
  status: "supported";
}

export const FIELD_COLUMN_MAP: Record<string, FormulaFieldKey> = {
  A: "quantity",
  B: "waste_pct",
  C: "reuse_cycles",
  D: "unit_price",
  E: "productivity",
};

export const COLUMN_BY_FIELD: Record<FormulaFieldKey, string> = {
  quantity: "A",
  waste_pct: "B",
  reuse_cycles: "C",
  unit_price: "D",
  productivity: "E",
};

export const FORMULA_FUNCTIONS_REGISTRY: FormulaFunctionDef[] = [
  { name: "SUM", category: "popular", signature: "SUM(num1, [num2], ...)", descriptionAr: "جمع الأرقام أو النطاقات", descriptionEn: "Sum numbers or cell ranges", example: "=SUM(A1:A3)", minArgs: 1, maxArgs: null, status: "supported" },
  { name: "AVERAGE", category: "statistical", signature: "AVERAGE(num1, [num2], ...)", descriptionAr: "حساب المتوسط الحسابي", descriptionEn: "Arithmetic mean of values", example: "=AVERAGE(10,20,30)", minArgs: 1, maxArgs: null, status: "supported" },
  { name: "MIN", category: "statistical", signature: "MIN(num1, [num2], ...)", descriptionAr: "إرجاع أصغر قيمة", descriptionEn: "Smallest value in arguments", example: "=MIN(10,20,5)", minArgs: 1, maxArgs: null, status: "supported" },
  { name: "MAX", category: "statistical", signature: "MAX(num1, [num2], ...)", descriptionAr: "إرجاع أكبر قيمة", descriptionEn: "Largest value in arguments", example: "=MAX(10,20,5)", minArgs: 1, maxArgs: null, status: "supported" },
  { name: "COUNT", category: "statistical", signature: "COUNT(val1, [val2], ...)", descriptionAr: "عد القيم الرقمية الصالحة", descriptionEn: "Count numeric values", example: "=COUNT(A1:A3)", minArgs: 1, maxArgs: null, status: "supported" },
  { name: "ROUND", category: "rounding", signature: "ROUND(number, num_digits)", descriptionAr: "تقريب الرقم إلى عدد المنازل العشرية المحددة", descriptionEn: "Round to specified decimal places", example: "=ROUND(10.567,2)", minArgs: 1, maxArgs: 2, status: "supported" },
  { name: "ROUNDUP", category: "popular", signature: "ROUNDUP(number, num_digits)", descriptionAr: "تقريب الرقم بعيداً عن الصفر لأعلى", descriptionEn: "Round away from zero (up)", example: "=ROUNDUP(100/12,0)", minArgs: 1, maxArgs: 2, status: "supported" },
  { name: "ROUNDDOWN", category: "rounding", signature: "ROUNDDOWN(number, num_digits)", descriptionAr: "تقريب الرقم باتجاه الصفر لأسفل", descriptionEn: "Round toward zero (down)", example: "=ROUNDDOWN(10.99,1)", minArgs: 1, maxArgs: 2, status: "supported" },
  { name: "ABS", category: "math", signature: "ABS(number)", descriptionAr: "القيمة المطلقة للرقم", descriptionEn: "Absolute value", example: "=ABS(-15)", minArgs: 1, maxArgs: 1, status: "supported" },
  { name: "SQRT", category: "math", signature: "SQRT(number)", descriptionAr: "الجذر التربيعي الموجب", descriptionEn: "Square root", example: "=SQRT(16)", minArgs: 1, maxArgs: 1, status: "supported" },
  { name: "POWER", category: "math", signature: "POWER(number, power)", descriptionAr: "رفع رقم إلى أس معين", descriptionEn: "Raise number to a power", example: "=POWER(2,3)", minArgs: 2, maxArgs: 2, status: "supported" },
  { name: "MOD", category: "math", signature: "MOD(number, divisor)", descriptionAr: "باقي القسمة", descriptionEn: "Remainder after division", example: "=MOD(10,3)", minArgs: 2, maxArgs: 2, status: "supported" },
  { name: "CEILING", category: "rounding", signature: "CEILING(number, significance)", descriptionAr: "تقريب لأعلى إلى أقرب مضاعف", descriptionEn: "Round up to nearest multiple", example: "=CEILING(14,5)", minArgs: 2, maxArgs: 2, status: "supported" },
  { name: "FLOOR", category: "rounding", signature: "FLOOR(number, significance)", descriptionAr: "تقريب لأسفل إلى أقرب مضاعف", descriptionEn: "Round down to nearest multiple", example: "=FLOOR(14,5)", minArgs: 2, maxArgs: 2, status: "supported" },
  { name: "IF", category: "popular", signature: "IF(condition, value_if_true, value_if_false)", descriptionAr: "شرط منطقي مع تقييم الفرع المختار فقط", descriptionEn: "Lazy conditional branch", example: "=IF(1=1,10,1/0)", minArgs: 2, maxArgs: 3, status: "supported" },
  { name: "IFERROR", category: "popular", signature: "IFERROR(value, value_if_error)", descriptionAr: "إرجاع بديل عند خطأ حسابي فقط", descriptionEn: "Fallback on arithmetic error only", example: "=IFERROR(1/0,7)", minArgs: 2, maxArgs: 2, status: "supported" },
  { name: "AND", category: "logical", signature: "AND(cond1, [cond2], ...)", descriptionAr: "صحيح إذا تحققت جميع الشروط", descriptionEn: "True if all conditions hold", example: "=AND(1=1,2>1)", minArgs: 1, maxArgs: null, status: "supported" },
  { name: "OR", category: "logical", signature: "OR(cond1, [cond2], ...)", descriptionAr: "صحيح إذا تحقق أي شرط", descriptionEn: "True if any condition holds", example: "=OR(1=2,2>1)", minArgs: 1, maxArgs: null, status: "supported" },
  { name: "NOT", category: "logical", signature: "NOT(condition)", descriptionAr: "عكس القيمة المنطقية", descriptionEn: "Logical negation", example: "=NOT(0)", minArgs: 1, maxArgs: 1, status: "supported" },
<<<<<<< HEAD
=======
<<<<<<< HEAD
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
  // Batch 2 — Conditional aggregation & lookup functions (Stage 8)
  { name: "SUMIF", category: "statistical", signature: "SUMIF(range, criteria, [sum_range])", descriptionAr: "جمع القيم التي تحقق شرطاً محدداً", descriptionEn: "Sum cells matching a single criteria", example: "=SUMIF(A1:A3,\">1\",D1:D3)", minArgs: 2, maxArgs: 3, status: "supported" },
  { name: "SUMIFS", category: "statistical", signature: "SUMIFS(sum_range, criteria_range1, criteria1, ...)", descriptionAr: "جمع القيم التي تحقق عدة شروط معاً", descriptionEn: "Sum cells matching multiple criteria", example: "=SUMIFS(D1:D3,A1:A3,\">0\")", minArgs: 3, maxArgs: null, status: "supported" },
  { name: "COUNTIF", category: "statistical", signature: "COUNTIF(range, criteria)", descriptionAr: "عد الخلايا التي تحقق شرطاً محدداً", descriptionEn: "Count cells matching a single criteria", example: "=COUNTIF(A1:A3,\">=2\")", minArgs: 2, maxArgs: 2, status: "supported" },
  { name: "COUNTIFS", category: "statistical", signature: "COUNTIFS(criteria_range1, criteria1, ...)", descriptionAr: "عد الخلايا التي تحقق عدة شروط معاً", descriptionEn: "Count cells matching multiple criteria", example: "=COUNTIFS(A1:A3,\">0\")", minArgs: 2, maxArgs: null, status: "supported" },
  { name: "AVERAGEIF", category: "statistical", signature: "AVERAGEIF(range, criteria, [avg_range])", descriptionAr: "متوسط القيم التي تحقق شرطاً محدداً", descriptionEn: "Average cells matching a criteria", example: "=AVERAGEIF(A1:A3,\">1\",D1:D3)", minArgs: 2, maxArgs: 3, status: "supported" },
  { name: "SUMPRODUCT", category: "math", signature: "SUMPRODUCT(range1, range2, ...)", descriptionAr: "مجموع حاصل ضرب النطاقات المتناظرة", descriptionEn: "Sum of element-wise products", example: "=SUMPRODUCT(A1:A3,D1:D3)", minArgs: 1, maxArgs: null, status: "supported" },
  { name: "INDEX", category: "lookup", signature: "INDEX(range, row_num)", descriptionAr: "إرجاع القيمة عند موضع محدد داخل النطاق", descriptionEn: "Return value at position in range", example: "=INDEX(D1:D3,2)", minArgs: 2, maxArgs: 2, status: "supported" },
  { name: "MATCH", category: "lookup", signature: "MATCH(lookup_value, range, [match_type])", descriptionAr: "إرجاع موقع قيمة داخل نطاق (1-based)", descriptionEn: "Return 1-based position of match in range", example: "=MATCH(20,D1:D3,0)", minArgs: 2, maxArgs: 3, status: "supported" },
  { name: "VLOOKUP", category: "lookup", signature: "VLOOKUP(lookup_value, table_range, col_index)", descriptionAr: "البحث الرأسي وإرجاع قيمة من عمود مجاور", descriptionEn: "Vertical lookup in range columns", example: "=VLOOKUP(1,A1:D3,2)", minArgs: 3, maxArgs: 4, status: "supported" },
  { name: "XLOOKUP", category: "lookup", signature: "XLOOKUP(lookup_value, lookup_array, return_array, [if_not_found])", descriptionAr: "بحث مرن مع قيمة بديلة عند عدم التطابق", descriptionEn: "Flexible lookup with fallback value", example: "=XLOOKUP(2,A1:A3,D1:D3,0)", minArgs: 3, maxArgs: 4, status: "supported" },
  { name: "ITEM", category: "lookup", signature: "ITEM(item_code_or_id, field)", descriptionAr: "مرجع آمن إلى حقل داخل بند آخر (مع عزل الصلاحيات)", descriptionEn: "Permission-scoped cross-item field reference", example: "=ITEM(\"A101\",\"unit_price\")", minArgs: 2, maxArgs: 2, status: "supported" },
<<<<<<< HEAD
=======
=======
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
];

export function searchFormulaFunctions(query: string, category?: FormulaFunctionCategory | "all"): FormulaFunctionDef[] {
  const q = query.trim().toLowerCase();
  return FORMULA_FUNCTIONS_REGISTRY.filter((fn) => {
    if (category && category !== "all" && fn.category !== category) return false;
    if (!q) return true;
    return (
      fn.name.toLowerCase().includes(q) ||
      fn.descriptionAr.toLowerCase().includes(q) ||
      fn.descriptionEn.toLowerCase().includes(q) ||
      fn.signature.toLowerCase().includes(q)
    );
  });
}

/** Normalizes Arabic-Indic digits (٠-٩), Arabic decimal (٫), and semicolon argument separator outside strings. */
export function normalizeFormulaLocale(raw: string): string {
  const arabicDigits = "٠١٢٣٤٥٦٧٨٩";
  let out = "";
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString) {
      out += ch;
      continue;
    }
    const digitIdx = arabicDigits.indexOf(ch);
    if (digitIdx >= 0) {
      out += String(digitIdx);
    } else if (ch === "٫") {
      out += ".";
    } else if (ch === ";" || ch === "؛") {
      out += ",";
    } else if (ch === "،") {
      out += ",";
    } else if (ch === "٪") {
      out += "%";
    } else {
      out += ch;
    }
  }
  return out;
}

type Token =
  | { kind: "num"; value: number }
<<<<<<< HEAD
  | { kind: "str"; value: string }
=======
<<<<<<< HEAD
  | { kind: "str"; value: string }
=======
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
  | { kind: "id"; value: string }
  | { kind: "op"; value: string }
  | { kind: "paren"; value: "(" | ")" }
  | { kind: "comma" }
  | { kind: "colon" }
  | { kind: "percent" };

function tokenize(rawInput: string): Token[] {
  const trimmed = normalizeFormulaLocale(rawInput.trim());
  const body = trimmed.startsWith("=") ? trimmed.slice(1).trim() : trimmed;
  if (body.length > MAX_FORMULA_LENGTH) {
    throw new Error(`MAX_LENGTH_EXCEEDED: تجاوز طول المعادلة الحد الأقصى (${MAX_FORMULA_LENGTH} حرفاً).`);
  }

  const tokens: Token[] = [];
  let i = 0;
  while (i < body.length) {
    const ch = body[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ kind: "paren", value: ch });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma" });
      i++;
      continue;
    }
    if (ch === ":") {
      tokens.push({ kind: "colon" });
      i++;
      continue;
    }
<<<<<<< HEAD
=======
<<<<<<< HEAD
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
    if (ch === '"') {
      let j = i + 1;
      let str = "";
      while (j < body.length && body[j] !== '"') {
        str += body[j]!;
        j++;
      }
      if (j >= body.length) throw new Error("INVALID_FORMULA: نص مقتبس غير مغلق.");
      tokens.push({ kind: "str", value: str });
      i = j + 1;
      continue;
    }
<<<<<<< HEAD
=======
=======
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
    if (ch === "%") {
      tokens.push({ kind: "percent" });
      i++;
      continue;
    }
    const two = body.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>" || two === "!=" || two === "==") {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if (["+", "-", "*", "/", "^", "<", ">", "="].includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < body.length && /[0-9.]/.test(body[j]!)) j++;
      const num = Number(body.slice(i, j));
      if (!Number.isFinite(num)) throw new Error(`INVALID_NUMBER: رقم غير صالح (${body.slice(i, j)}).`);
      tokens.push({ kind: "num", value: num });
      i = j;
      continue;
    }
    if (/[a-zA-Z_$\u0600-\u06FF]/.test(ch)) {
      let j = i;
      while (j < body.length && /[a-zA-Z0-9_$.\u0600-\u06FF]/.test(body[j]!)) j++;
      tokens.push({ kind: "id", value: body.slice(i, j) });
      i = j;
      continue;
    }
    throw new Error(`UNSUPPORTED_TOKEN: رمز غير مدعوم (${ch}).`);
  }
  return tokens;
}

type AstNode =
  | { kind: "num"; value: number }
<<<<<<< HEAD
  | { kind: "str"; value: string }
=======
<<<<<<< HEAD
  | { kind: "str"; value: string }
=======
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
  | { kind: "id"; name: string }
  | { kind: "range"; start: string; end: string }
  | { kind: "group"; expr: AstNode }
  | { kind: "percent"; expr: AstNode }
  | { kind: "unary"; op: "+" | "-"; expr: AstNode }
  | { kind: "binary"; op: string; left: AstNode; right: AstNode }
  | { kind: "call"; name: string; args: AstNode[] };

function parseAst(tokens: Token[]): AstNode {
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseComparison = (depth: number): AstNode => {
    if (depth > MAX_FORMULA_DEPTH) throw new Error("MAX_DEPTH_EXCEEDED: تجاوز عمق التداخل المسموح.");
    let left = parseAdditive(depth + 1);
    while (peek()?.kind === "op" && ["<", "<=", ">", ">=", "=", "==", "<>", "!="].includes((peek() as any).value)) {
      const op = (consume() as { kind: "op"; value: string }).value;
      const right = parseAdditive(depth + 1);
      left = { kind: "binary", op, left, right };
    }
    return left;
  };

  const parseAdditive = (depth: number): AstNode => {
    let left = parseMultiplicative(depth + 1);
    while (peek()?.kind === "op" && ((peek() as any).value === "+" || (peek() as any).value === "-")) {
      const op = (consume() as { kind: "op"; value: string }).value;
      const right = parseMultiplicative(depth + 1);
      left = { kind: "binary", op, left, right };
    }
    return left;
  };

  const parseMultiplicative = (depth: number): AstNode => {
    let left = parsePower(depth + 1);
    while (peek()?.kind === "op" && ((peek() as any).value === "*" || (peek() as any).value === "/")) {
      const op = (consume() as { kind: "op"; value: string }).value;
      const right = parsePower(depth + 1);
      left = { kind: "binary", op, left, right };
    }
    return left;
  };

  const parsePower = (depth: number): AstNode => {
    const base = parseUnary(depth + 1);
    if (peek()?.kind === "op" && (peek() as any).value === "^") {
      consume();
      const exp = parsePower(depth + 1); // right-associative
      return { kind: "binary", op: "^", left: base, right: exp };
    }
    return base;
  };

  const parseUnary = (depth: number): AstNode => {
    const t = peek();
    if (t?.kind === "op" && (t.value === "-" || t.value === "+")) {
      consume();
      return { kind: "unary", op: t.value, expr: parseUnary(depth + 1) };
    }
    return parsePostfix(depth + 1);
  };

  const parsePostfix = (depth: number): AstNode => {
    let node = parsePrimary(depth + 1);
    while (peek()?.kind === "percent") {
      consume();
      node = { kind: "percent", expr: node };
    }
    return node;
  };

  const parsePrimary = (depth: number): AstNode => {
    if (depth > MAX_FORMULA_DEPTH) throw new Error("MAX_DEPTH_EXCEEDED: تجاوز عمق التداخل المسموح.");
    const tok = peek();
    if (!tok) throw new Error("INVALID_FORMULA: معادلة غير مكتملة.");
    if (tok.kind === "num") {
      consume();
      return { kind: "num", value: tok.value };
    }
<<<<<<< HEAD
=======
<<<<<<< HEAD
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
    if (tok.kind === "str") {
      consume();
      return { kind: "str", value: tok.value };
    }
<<<<<<< HEAD
=======
=======
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
    if (tok.kind === "paren" && tok.value === "(") {
      consume();
      const expr = parseComparison(depth + 1);
      const close = consume();
      if (!close || close.kind !== "paren" || close.value !== ")") {
        throw new Error("INVALID_FORMULA: قوس غير مغلق.");
      }
      return { kind: "group", expr };
    }
    if (tok.kind === "id") {
      consume();
      // Function call
      if (peek()?.kind === "paren" && (peek() as any).value === "(") {
        consume();
        const args: AstNode[] = [];
        if (!(peek()?.kind === "paren" && (peek() as any).value === ")")) {
          args.push(parseComparison(depth + 1));
          while (peek()?.kind === "comma") {
            consume();
            args.push(parseComparison(depth + 1));
          }
        }
        const close = consume();
        if (!close || close.kind !== "paren" || close.value !== ")") {
          throw new Error(`INVALID_FORMULA: قوس الدالة (${tok.value}) غير مغلق.`);
        }
        return { kind: "call", name: tok.value.toUpperCase(), args };
      }
      // Range e.g. A1:A3
      if (peek()?.kind === "colon") {
        consume();
        const endTok = consume();
        if (!endTok || endTok.kind !== "id") {
          throw new Error("INVALID_RANGE: نهاية النطاق غير صالحة.");
        }
        return { kind: "range", start: tok.value, end: endTok.value };
      }
      return { kind: "id", name: tok.value };
    }
    throw new Error("INVALID_FORMULA: صيغة غير متوقعة.");
  };

  const ast = parseComparison(0);
  if (pos < tokens.length) throw new Error("INVALID_FORMULA: رموز زائدة بعد نهاية التعبير.");
  return ast;
}

function isOutermostPercentNode(node: AstNode): boolean {
  let cur: AstNode = node;
  while (cur.kind === "group") cur = cur.expr;
  return cur.kind === "percent";
}

function exactRoundUp(value: number, digits = 0): number {
  const scaled = toScaledDecimal(value);
  if (scaled === 0n) return 0;
  const shift = 28 - digits;
  if (shift <= 0) return value;
  const unit = 10n ** BigInt(shift);
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const q = abs / unit;
  const rem = abs % unit;
  // Tolerance for IEEE-754 representation noise (1e-12 relative to unit)
  const tol = unit > 10n ** 12n ? unit / 10n ** 12n : 0n;
  const roundedUnits = rem > tol ? q + 1n : q;
  const resScaled = (neg ? -roundedUnits : roundedUnits) * unit;
  return fromScaledDecimal(resScaled);
}

function exactRoundDown(value: number, digits = 0): number {
  const scaled = toScaledDecimal(value);
  if (scaled === 0n) return 0;
  const shift = 28 - digits;
  if (shift <= 0) return value;
  const unit = 10n ** BigInt(shift);
  const q = scaled / unit;
  return fromScaledDecimal(q * unit);
}

function exactRound(value: number, digits = 0): number {
  return decimalRoundHalfAway(toScaledDecimal(value), digits);
}

const CELL_REF_RE = /^(\$?)([A-E])(\$?)(\d+)$/i;
const FIELD_REF_RE = /^R(\d+)\.(quantity|waste_pct|reuse_cycles|unit_price|productivity)$/i;

export interface FormulaEvalContext {
  params?: Record<string, number> | undefined;
  resolveCell?: ((ref: string, targetField?: FormulaFieldKey) => number) | undefined;
<<<<<<< HEAD
  resolveCrossItem?: ((itemKey: string, field: string) => number) | undefined;
=======
<<<<<<< HEAD
  resolveCrossItem?: ((itemKey: string, field: string) => number) | undefined;
=======
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
  targetField?: FormulaFieldKey | undefined;
  percentMode?: PercentInterpretationMode | undefined;
  visited?: Set<string> | undefined;
}

export interface FormulaEvalResult {
  ok: boolean;
  value: number | null;
  displayValue: number | null;
  errorCode?: string;
  errorMessage?: string;
  isFormula: boolean;
  percentMode?: PercentInterpretationMode;
  refs: FormulaRefMetadata[];
}

function expandRangeRefs(start: string, end: string): string[] {
  const m1 = start.match(CELL_REF_RE);
  const m2 = end.match(CELL_REF_RE);
  if (!m1 || !m2) throw new Error(`INVALID_RANGE: نطاق غير صالح (${start}:${end}).`);
  const c1 = m1[2]!.toUpperCase().charCodeAt(0);
  const r1 = parseInt(m1[4]!, 10);
  const c2 = m2[2]!.toUpperCase().charCodeAt(0);
  const r2 = parseInt(m2[4]!, 10);
  const colMin = Math.min(c1, c2);
  const colMax = Math.max(c1, c2);
  const rowMin = Math.min(r1, r2);
  const rowMax = Math.max(r1, r2);
  const count = (colMax - colMin + 1) * (rowMax - rowMin + 1);
  if (count > MAX_RANGE_CELLS) {
    throw new Error(`MAX_RANGE_EXCEEDED: حجم النطاق يتجاوز الحد (${MAX_RANGE_CELLS}).`);
  }
  const refs: string[] = [];
  for (let c = colMin; c <= colMax; c++) {
    for (let r = rowMin; r <= rowMax; r++) {
      refs.push(`${String.fromCharCode(c)}${r}`);
    }
  }
  return refs;
}

export function extractFormulaReferences(expression: string): FormulaRefMetadata[] {
  const raw = expression.trim();
  if (!raw.startsWith("=")) return [];
  const tokens = tokenize(raw);
  const refs: FormulaRefMetadata[] = [];
  for (const tok of tokens) {
    if (tok.kind !== "id") continue;
    const cm = tok.value.match(CELL_REF_RE);
    if (cm) {
      const col = cm[2]!.toUpperCase();
      const field = FIELD_COLUMN_MAP[col];
      if (field) {
        refs.push({
          token: tok.value,
          field,
          absCol: Boolean(cm[1]),
          absRow: Boolean(cm[3]),
        });
      }
      continue;
    }
    const fm = tok.value.match(FIELD_REF_RE);
    if (fm) {
      refs.push({
        token: tok.value,
        field: fm[2]!.toLowerCase() as FormulaFieldKey,
        absCol: false,
        absRow: false,
      });
    }
  }
  return refs;
}

/**
 * Evaluates a numeric input or Excel-style formula safely without eval / new Function.
 */
export function evaluateUnifiedFormula(
  rawInput: string,
  ctx: FormulaEvalContext = {},
): FormulaEvalResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: true, value: null, displayValue: null, isFormula: false, refs: [] };
  }

  const isFormula = trimmed.startsWith("=");
  const normalized = normalizeFormulaLocale(trimmed);

  // Direct numeric input (no leading '=')
  if (!isFormula) {
    const direct = Number(normalized);
    if (!Number.isFinite(direct)) {
      return {
        ok: false,
        value: null,
        displayValue: null,
        errorCode: "INVALID_NUMBER",
        errorMessage: "أدخل رقماً صحيحاً أو معادلة تبدأ بـ =",
        isFormula: false,
        refs: [],
      };
    }
    return {
      ok: true,
      value: direct,
      displayValue: direct,
      isFormula: false,
      ...(ctx.targetField === "waste_pct" ? { percentMode: ctx.percentMode ?? "points" } : {}),
      refs: [],
    };
  }

  try {
    const tokens = tokenize(trimmed);
    const ast = parseAst(tokens);
    const refs = extractFormulaReferences(trimmed);

    const resolveId = (name: string): number => {
      if (ctx.visited?.has(name)) {
        throw new Error(`CIRCULAR_DEPENDENCY: مرجع دائري عند (${name}).`);
      }
      // 1. Named parameter match
      if (ctx.params && Object.prototype.hasOwnProperty.call(ctx.params, name)) {
        const v = ctx.params[name]!;
        if (!Number.isFinite(v)) throw new Error(`MISSING_PARAMETER: قيمة غير صالحة (${name}).`);
        return v;
      }
      // 2. Cell / field reference
      if (ctx.resolveCell && (CELL_REF_RE.test(name) || FIELD_REF_RE.test(name))) {
        return ctx.resolveCell(name, ctx.targetField);
      }
      throw new Error(`MISSING_REFERENCE: المعامل أو المرجع (${name}) غير معرف.`);
    };

    const evalArgValues = (args: AstNode[]): number[] => {
      const vals: number[] = [];
      for (const a of args) {
        if (a.kind === "range") {
          for (const ref of expandRangeRefs(a.start, a.end)) {
            vals.push(resolveId(ref));
          }
        } else {
          vals.push(evalNode(a));
        }
      }
      return vals;
    };

<<<<<<< HEAD
=======
<<<<<<< HEAD
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
    const matchCriteria = (val: number, rawCriteria: string | number): boolean => {
      if (typeof rawCriteria === "number") return Math.abs(val - rawCriteria) < 1e-12;
      const c = String(rawCriteria).trim();
      const opMatch = c.match(/^(<=|>=|<>|!=|==|=|<|>)\s*(.+)$/);
      if (opMatch) {
        const op = opMatch[1]!;
        const target = Number(normalizeFormulaLocale(opMatch[2]!));
        if (!Number.isFinite(target)) return false;
        if (op === "<") return val < target;
        if (op === "<=") return val <= target;
        if (op === ">") return val > target;
        if (op === ">=") return val >= target;
        if (op === "=" || op === "==") return Math.abs(val - target) < 1e-12;
        if (op === "<>" || op === "!=") return Math.abs(val - target) >= 1e-12;
      }
      const num = Number(normalizeFormulaLocale(c));
      return Number.isFinite(num) && Math.abs(val - num) < 1e-12;
    };

    const evalRangeVals = (node: AstNode): number[] => {
      if (node.kind === "range") {
        return expandRangeRefs(node.start, node.end).map((ref) => resolveId(ref));
      }
      return [evalNode(node)];
    };

    const evalCriteriaArg = (node: AstNode): string | number => {
      if (node.kind === "str") return node.value;
      return evalNode(node);
    };

    const evalRangeMatrix = (node: AstNode): { cols: number; rows: number; values: number[][] } => {
      if (node.kind !== "range") {
        return { cols: 1, rows: 1, values: [[evalNode(node)]] };
      }
      const m1 = node.start.match(CELL_REF_RE);
      const m2 = node.end.match(CELL_REF_RE);
      if (!m1 || !m2) throw new Error(`INVALID_RANGE: نطاق غير صالح (${node.start}:${node.end}).`);
      const c1 = m1[2]!.toUpperCase().charCodeAt(0);
      const r1 = parseInt(m1[4]!, 10);
      const c2 = m2[2]!.toUpperCase().charCodeAt(0);
      const r2 = parseInt(m2[4]!, 10);
      const colMin = Math.min(c1, c2);
      const colMax = Math.max(c1, c2);
      const rowMin = Math.min(r1, r2);
      const rowMax = Math.max(r1, r2);
      const values: number[][] = [];
      for (let r = rowMin; r <= rowMax; r++) {
        const rowVals: number[] = [];
        for (let c = colMin; c <= colMax; c++) {
          rowVals.push(resolveId(`${String.fromCharCode(c)}${r}`));
        }
        values.push(rowVals);
      }
      return { cols: colMax - colMin + 1, rows: rowMax - rowMin + 1, values };
    };

    const evalNode = (node: AstNode): number => {
      if (node.kind === "num") return node.value;
      if (node.kind === "str") throw new Error("NON_NUMERIC_RESULT: النتيجة النهائية يجب أن تكون رقمية.");
<<<<<<< HEAD
=======
=======
    const evalNode = (node: AstNode): number => {
      if (node.kind === "num") return node.value;
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
      if (node.kind === "group") return evalNode(node.expr);
      if (node.kind === "percent") return evalNode(node.expr) / 100;
      if (node.kind === "unary") return node.op === "-" ? -evalNode(node.expr) : evalNode(node.expr);
      if (node.kind === "id") return resolveId(node.name);
      if (node.kind === "range") throw new Error("INVALID_FORMULA: لا يمكن استخدام النطاق خارج دالة تجميع.");
      if (node.kind === "binary") {
        const l = evalNode(node.left);
        const r = evalNode(node.right);
        switch (node.op) {
          case "+": return l + r;
          case "-": return l - r;
          case "*": return l * r;
          case "/":
            if (Math.abs(r) < 1e-15) throw new Error("DIVISION_BY_ZERO: القسمة على صفر غير مسموحة.");
            return l / r;
          case "^": return Math.pow(l, r);
          case "<": return l < r ? 1 : 0;
          case "<=": return l <= r ? 1 : 0;
          case ">": return l > r ? 1 : 0;
          case ">=": return l >= r ? 1 : 0;
          case "=":
          case "==": return Math.abs(l - r) < 1e-12 ? 1 : 0;
          case "<>":
          case "!=": return Math.abs(l - r) >= 1e-12 ? 1 : 0;
          default: throw new Error(`UNSUPPORTED_OPERATOR: معامل غير مدعوم (${node.op}).`);
        }
      }
      // Function call (with lazy short-circuit for IF and IFERROR!)
      const fnName = node.name.toUpperCase();
      if (fnName === "IF") {
        if (node.args.length < 2 || node.args.length > 3) {
          throw new Error("INVALID_ARGS: دالة IF تتطلب 2 أو 3 وسائط.");
        }
        const cond = evalNode(node.args[0]!);
        return cond !== 0 ? evalNode(node.args[1]!) : node.args[2] ? evalNode(node.args[2]) : 0;
      }
      if (fnName === "IFERROR") {
        if (node.args.length !== 2) {
          throw new Error("INVALID_ARGS: دالة IFERROR تتطلب وسيطين.");
        }
        try {
          return evalNode(node.args[0]!);
        } catch (err: any) {
          const msg = String(err?.message ?? "");
          // Never hide circular dependencies, permission violations, or depth limits
          if (
            msg.includes("CIRCULAR_DEPENDENCY") ||
            msg.includes("MAX_DEPTH_EXCEEDED") ||
            msg.includes("PERMISSION_DENIED")
          ) {
            throw err;
          }
          return evalNode(node.args[1]!);
        }
      }

<<<<<<< HEAD
=======
<<<<<<< HEAD
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
      // Batch-2: conditional aggregations, lookups, and permission-scoped cross-item refs
      if (fnName === "SUMIF") {
        if (node.args.length < 2 || node.args.length > 3) {
          throw new Error("INVALID_ARGS: دالة SUMIF تتطلب 2 أو 3 وسائط.");
        }
        const rangeVals = evalRangeVals(node.args[0]!);
        const criteria = evalCriteriaArg(node.args[1]!);
        const sumVals = node.args[2] ? evalRangeVals(node.args[2]) : rangeVals;
        let total = 0;
        for (let i = 0; i < rangeVals.length; i++) {
          if (matchCriteria(rangeVals[i]!, criteria)) total += sumVals[i] ?? 0;
        }
        return total;
      }
      if (fnName === "SUMIFS") {
        if (node.args.length < 3 || node.args.length % 2 === 0) {
          throw new Error("INVALID_ARGS: دالة SUMIFS تتطلب نطاق جمع وأزواج (نطاق، شرط).");
        }
        const sumVals = evalRangeVals(node.args[0]!);
        const pairs: Array<{ vals: number[]; crit: string | number }> = [];
        for (let i = 1; i < node.args.length; i += 2) {
          pairs.push({ vals: evalRangeVals(node.args[i]!), crit: evalCriteriaArg(node.args[i + 1]!) });
        }
        let total = 0;
        for (let i = 0; i < sumVals.length; i++) {
          if (pairs.every((p) => matchCriteria(p.vals[i] ?? 0, p.crit))) total += sumVals[i] ?? 0;
        }
        return total;
      }
      if (fnName === "COUNTIF") {
        if (node.args.length !== 2) throw new Error("INVALID_ARGS: دالة COUNTIF تتطلب وسيطين.");
        const rangeVals = evalRangeVals(node.args[0]!);
        const criteria = evalCriteriaArg(node.args[1]!);
        return rangeVals.filter((v) => matchCriteria(v, criteria)).length;
      }
      if (fnName === "COUNTIFS") {
        if (node.args.length < 2 || node.args.length % 2 !== 0) {
          throw new Error("INVALID_ARGS: دالة COUNTIFS تتطلب أزواج (نطاق، شرط).");
        }
        const pairs: Array<{ vals: number[]; crit: string | number }> = [];
        for (let i = 0; i < node.args.length; i += 2) {
          pairs.push({ vals: evalRangeVals(node.args[i]!), crit: evalCriteriaArg(node.args[i + 1]!) });
        }
        const len = pairs[0]?.vals.length ?? 0;
        let count = 0;
        for (let i = 0; i < len; i++) {
          if (pairs.every((p) => matchCriteria(p.vals[i] ?? 0, p.crit))) count++;
        }
        return count;
      }
      if (fnName === "AVERAGEIF") {
        if (node.args.length < 2 || node.args.length > 3) {
          throw new Error("INVALID_ARGS: دالة AVERAGEIF تتطلب 2 أو 3 وسائط.");
        }
        const rangeVals = evalRangeVals(node.args[0]!);
        const criteria = evalCriteriaArg(node.args[1]!);
        const avgVals = node.args[2] ? evalRangeVals(node.args[2]) : rangeVals;
        let total = 0;
        let count = 0;
        for (let i = 0; i < rangeVals.length; i++) {
          if (matchCriteria(rangeVals[i]!, criteria)) {
            total += avgVals[i] ?? 0;
            count++;
          }
        }
        if (count === 0) throw new Error("DIVISION_BY_ZERO: لا توجد قيم مطابقة للشرط في AVERAGEIF.");
        return total / count;
      }
      if (fnName === "SUMPRODUCT") {
        if (node.args.length < 1) throw new Error("INVALID_ARGS: دالة SUMPRODUCT تتطلب نطاقاً واحداً على الأقل.");
        const arrays = node.args.map((a) => evalRangeVals(a));
        const len = arrays[0]?.length ?? 0;
        if (arrays.some((a) => a.length !== len)) {
          throw new Error("INVALID_ARGS: يجب تساوي أطوال النطاقات في SUMPRODUCT.");
        }
        let total = 0;
        for (let i = 0; i < len; i++) {
          let prod = 1;
          for (const arr of arrays) prod *= arr[i] ?? 0;
          total += prod;
        }
        return total;
      }
      if (fnName === "INDEX") {
        if (node.args.length !== 2) throw new Error("INVALID_ARGS: دالة INDEX تتطلب وسيطين.");
        const vals = evalRangeVals(node.args[0]!);
        const idx = Math.round(evalNode(node.args[1]!));
        if (idx < 1 || idx > vals.length) throw new Error("OUT_OF_BOUNDS: المؤشر خارج حدود النطاق في INDEX.");
        return vals[idx - 1]!;
      }
      if (fnName === "MATCH") {
        if (node.args.length < 2 || node.args.length > 3) {
          throw new Error("INVALID_ARGS: دالة MATCH تتطلب 2 أو 3 وسائط.");
        }
        const lookup = evalNode(node.args[0]!);
        const vals = evalRangeVals(node.args[1]!);
        const matchType = node.args[2] ? Math.round(evalNode(node.args[2])) : 0;
        if (matchType === 0) {
          const found = vals.findIndex((v) => Math.abs(v - lookup) < 1e-12);
          if (found < 0) throw new Error("NOT_FOUND: القيمة غير موجودة في MATCH.");
          return found + 1;
        }
        let best = -1;
        for (let i = 0; i < vals.length; i++) {
          if (matchType > 0 && vals[i]! <= lookup) best = i;
          if (matchType < 0 && vals[i]! >= lookup) best = i;
        }
        if (best < 0) throw new Error("NOT_FOUND: لا توجد قيمة مطابقة في MATCH.");
        return best + 1;
      }
      if (fnName === "VLOOKUP") {
        if (node.args.length < 3 || node.args.length > 4) {
          throw new Error("INVALID_ARGS: دالة VLOOKUP تتطلب 3 أو 4 وسائط.");
        }
        const lookup = evalNode(node.args[0]!);
        const matrix = evalRangeMatrix(node.args[1]!);
        const colIdx = Math.round(evalNode(node.args[2]!));
        if (colIdx < 1 || colIdx > matrix.cols) {
          throw new Error("OUT_OF_BOUNDS: رقم العمود خارج نطاق الجدول في VLOOKUP.");
        }
        const row = matrix.values.find((r) => Math.abs((r[0] ?? NaN) - lookup) < 1e-12);
        if (!row) throw new Error("NOT_FOUND: القيمة غير موجودة في VLOOKUP.");
        return row[colIdx - 1]!;
      }
      if (fnName === "XLOOKUP") {
        if (node.args.length < 3 || node.args.length > 4) {
          throw new Error("INVALID_ARGS: دالة XLOOKUP تتطلب 3 أو 4 وسائط.");
        }
        const lookup = evalNode(node.args[0]!);
        const lookupVals = evalRangeVals(node.args[1]!);
        const returnVals = evalRangeVals(node.args[2]!);
        const found = lookupVals.findIndex((v) => Math.abs(v - lookup) < 1e-12);
        if (found >= 0) return returnVals[found] ?? 0;
        if (node.args[3]) return evalNode(node.args[3]);
        throw new Error("NOT_FOUND: القيمة غير موجودة في XLOOKUP.");
      }
      if (fnName === "ITEM") {
        if (node.args.length !== 2) throw new Error("INVALID_ARGS: دالة ITEM تتطلب رمز البند واسم الحقل.");
        const itemKey = node.args[0]!.kind === "str" ? node.args[0]!.value : String(evalNode(node.args[0]!));
        const fieldKey = node.args[1]!.kind === "str" ? node.args[1]!.value : "";
        const refTag = `ITEM:${itemKey}.${fieldKey}`;
        if (ctx.visited?.has(refTag)) {
          throw new Error(`CIRCULAR_DEPENDENCY: مرجع دائري عبر البنود عند (${refTag}).`);
        }
        if (!ctx.resolveCrossItem) {
          throw new Error("PERMISSION_DENIED: المراجع عبر البنود غير مفعّلة في هذا السياق.");
        }
        return ctx.resolveCrossItem(itemKey, fieldKey);
      }

<<<<<<< HEAD
=======
=======
>>>>>>> 6ce74dffd10b79043d5edd438f74a9ae38bb1581
>>>>>>> 3e53a37c19e81e36aca67d3662ac664e6a37f0c2
      const vals = evalArgValues(node.args);
      switch (fnName) {
        case "SUM": return vals.reduce((a, b) => a + b, 0);
        case "AVERAGE":
          if (vals.length === 0) throw new Error("DIVISION_BY_ZERO: لا توجد قيم لحساب المتوسط.");
          return vals.reduce((a, b) => a + b, 0) / vals.length;
        case "MIN": return Math.min(...vals);
        case "MAX": return Math.max(...vals);
        case "COUNT": return vals.filter((v) => Number.isFinite(v)).length;
        case "ROUND": return exactRound(vals[0] ?? 0, Math.round(vals[1] ?? 0));
        case "ROUNDUP": return exactRoundUp(vals[0] ?? 0, Math.round(vals[1] ?? 0));
        case "ROUNDDOWN": return exactRoundDown(vals[0] ?? 0, Math.round(vals[1] ?? 0));
        case "ABS": return Math.abs(vals[0] ?? 0);
        case "SQRT": {
          const v = vals[0] ?? 0;
          if (v < 0) throw new Error("INVALID_ARGS: الجذر التربيعي لعدد سالب غير معرف.");
          return Math.sqrt(v);
        }
        case "POWER": return Math.pow(vals[0] ?? 0, vals[1] ?? 0);
        case "MOD": {
          const d = vals[1] ?? 0;
          if (Math.abs(d) < 1e-15) throw new Error("DIVISION_BY_ZERO: المقسوم عليه صفر في MOD.");
          return (vals[0] ?? 0) % d;
        }
        case "CEILING": {
          const sig = vals[1] ?? 0;
          if (Math.abs(sig) < 1e-15) return 0;
          return Math.ceil((vals[0] ?? 0) / sig) * sig;
        }
        case "FLOOR": {
          const sig = vals[1] ?? 0;
          if (Math.abs(sig) < 1e-15) throw new Error("DIVISION_BY_ZERO: المضاعف صفر في FLOOR.");
          return Math.floor((vals[0] ?? 0) / sig) * sig;
        }
        case "AND": return vals.every((v) => v !== 0) ? 1 : 0;
        case "OR": return vals.some((v) => v !== 0) ? 1 : 0;
        case "NOT": return (vals[0] ?? 0) === 0 ? 1 : 0;
        default:
          throw new Error(`UNSUPPORTED_FUNCTION: الدالة (${fnName}) غير مدعومة.`);
      }
    };

    let result = evalNode(ast);
    if (!Number.isFinite(result)) {
      throw new Error("NON_NUMERIC_RESULT: ناتج المعادلة غير رقمي أو خارج الحدود.");
    }

    // Apply §3.1 waste_pct interpretation rule exactly once at field assignment
    const percentMode: PercentInterpretationMode | undefined =
      ctx.targetField === "waste_pct" ? ctx.percentMode ?? "points" : undefined;

    if (ctx.targetField === "waste_pct") {
      if (percentMode === "excel_decimal") {
        result = result * 100;
      } else if (isOutermostPercentNode(ast)) {
        result = result * 100;
      }
      if (result < 0) {
        throw new Error("INVALID_WASTE: نسبة الهالك السالبة غير مسموحة.");
      }
    }

    // Clean tiny floating-point noise (e.g. 0.1 + 0.2 -> 0.3)
    const cleaned = Math.abs(result) < 1e-12 ? 0 : Number(result.toPrecision(12));

    return {
      ok: true,
      value: cleaned,
      displayValue: cleaned,
      isFormula: true,
      ...(percentMode ? { percentMode } : {}),
      refs,
    };
  } catch (err: any) {
    const msg = String(err?.message ?? "INVALID_FORMULA: خطأ غير معروف.");
    const code = msg.includes(":") ? msg.split(":")[0]!.trim() : "INVALID_FORMULA";
    return {
      ok: false,
      value: null,
      displayValue: null,
      errorCode: code,
      errorMessage: msg,
      isFormula: true,
      refs: [],
    };
  }
}

/**
 * F4 anchor toggle: C2 -> $C$2 -> C$2 -> $C2 -> C2
 */
export function cycleReferenceAnchor(refToken: string): string {
  const m = refToken.match(CELL_REF_RE);
  if (!m) return refToken;
  const absCol = Boolean(m[1]);
  const col = m[2]!.toUpperCase();
  const absRow = Boolean(m[3]);
  const row = m[4]!;
  if (!absCol && !absRow) return `$${col}$${row}`;
  if (absCol && absRow) return `${col}$${row}`;
  if (!absCol && absRow) return `$${col}${row}`;
  return `${col}${row}`;
}

/**
 * Shifts relative row references when copying a formula down/up by `rowDelta`.
 * Respects `$` absolute row anchors (e.g. `=A2*$D$1` shifted by +1 -> `=A3*$D$1`).
 */
export function shiftFormulaRows(expression: string, rowDelta: number): string {
  if (!expression.trim().startsWith("=") || rowDelta === 0) return expression;
  return expression.replace(/(\$?)([A-E])(\$?)(\d+)/gi, (full, absCol, col, absRow, rowStr) => {
    if (absRow === "$") return full;
    const nextRow = Math.max(1, parseInt(rowStr, 10) + rowDelta);
    return `${absCol}${col}${absRow}${nextRow}`;
  });
}

/**
 * Detects circular dependencies across a cell dependency graph (A -> B -> A).
 */
export function detectFormulaCycle(deps: Record<string, string[]>): string[] | null {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const dfs = (node: string): string[] | null => {
    if (visiting.has(node)) {
      const idx = stack.indexOf(node);
      return [...stack.slice(Math.max(0, idx)), node];
    }
    if (visited.has(node)) return null;
    visiting.add(node);
    stack.push(node);
    for (const nxt of deps[node] ?? []) {
      const cycle = dfs(nxt);
      if (cycle) return cycle;
    }
    stack.pop();
    visiting.delete(node);
    visited.add(node);
    return null;
  };

  for (const key of Object.keys(deps)) {
    const cycle = dfs(key);
    if (cycle) return cycle;
  }
  return null;
}
