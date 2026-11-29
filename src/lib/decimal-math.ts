/**
 * Exact 28-digit internal Decimal Arithmetic Engine (BigInt scaled at 10^28)
 * Prevents IEEE-754 binary floating-point drift across markups, ROUNDUP, and line amounts.
 */

const SCALE_DIGITS = 28;
const SCALE_BI = 10n ** BigInt(SCALE_DIGITS);

export function toScaledDecimal(value: number | string): bigint {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return 0n;
    // Convert via fixed string with up to 16 significant digits
    return parseDecimalString(value.toPrecision(16));
  }
  return parseDecimalString(value);
}

function parseDecimalString(raw: string): bigint {
  const s = raw.trim();
  if (!s) return 0n;
  const neg = s.startsWith("-");
  const unsigned = neg || s.startsWith("+") ? s.slice(1) : s;

  // Handle scientific notation (e.g. 1.5e-7)
  const [mantissa, expStr] = unsigned.toLowerCase().split("e");
  const exp = expStr ? parseInt(expStr, 10) : 0;
  const [intPart = "0", fracPart = ""] = (mantissa ?? "0").split(".");
  const digits = `${intPart}${fracPart}`.replace(/^0+/, "") || "0";
  const totalShift = SCALE_DIGITS - fracPart.length + (Number.isFinite(exp) ? exp : 0);

  let val = BigInt(digits);
  if (totalShift >= 0) {
    val = val * 10n ** BigInt(totalShift);
  } else {
    const div = 10n ** BigInt(-totalShift);
    val = val / div;
  }
  return neg ? -val : val;
}

export function fromScaledDecimal(scaled: bigint): number {
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const intPart = abs / SCALE_BI;
  const fracPart = (abs % SCALE_BI).toString().padStart(SCALE_DIGITS, "0").slice(0, 15);
  const num = Number(`${neg ? "-" : ""}${intPart.toString()}.${fracPart}`);
  return Number.isFinite(num) ? num : 0;
}

export function decimalAdd(a: number | bigint, b: number | bigint): bigint {
  const ba = typeof a === "bigint" ? a : toScaledDecimal(a);
  const bb = typeof b === "bigint" ? b : toScaledDecimal(b);
  return ba + bb;
}

export function decimalMul(a: number | bigint, b: number | bigint): bigint {
  const ba = typeof a === "bigint" ? a : toScaledDecimal(a);
  const bb = typeof b === "bigint" ? b : toScaledDecimal(b);
  return (ba * bb) / SCALE_BI;
}

export function decimalDiv(a: number | bigint, b: number | bigint): bigint {
  const ba = typeof a === "bigint" ? a : toScaledDecimal(a);
  const bb = typeof b === "bigint" ? b : toScaledDecimal(b);
  if (bb === 0n) return 0n;
  return (ba * SCALE_BI) / bb;
}

/**
 * Standard commercial rounding (Half Away From Zero) to `decimals` places.
 */
export function decimalRoundHalfAway(scaled: bigint, decimals = 2): number {
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const shift = SCALE_DIGITS - decimals;
  if (shift <= 0) return fromScaledDecimal(scaled);
  const unit = 10n ** BigInt(shift);
  const half = unit / 2n;
  const roundedUnits = (abs + half) / unit;
  const resScaled = (neg ? -roundedUnits : roundedUnits) * unit;
  return fromScaledDecimal(resScaled);
}

/**
 * Exact ROUNDUP to next whole integer (with 1e-12 integer tolerance).
 */
export function decimalRoundUpInt(scaled: bigint): number {
  if (scaled <= 0n) return 0;
  const intPart = scaled / SCALE_BI;
  const rem = scaled % SCALE_BI;
  // Tolerance of 10^-16 in 10^28 scale = 10^12
  if (rem <= 10n ** 12n) return Number(intPart);
  return Number(intPart + 1n);
}
