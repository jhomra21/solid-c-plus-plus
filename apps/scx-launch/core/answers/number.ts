/**
 * Numbers of the answers: exact fractions for as long as the operations allow, so that the 12 digits shown are right
 * (0.1+0.2-0.3 is 0), and doubles after a root, a logarithm, a trigonometric function, pi or e, and past the two limits below.
 */

export type Num = { readonly exact: true; readonly n: bigint; readonly d: bigint } | { readonly exact: false; readonly x: number };

/** A value with more bits above or below the line goes on as a double. It bounds the time of one exact operation. */
const MAX_BITS = 1024;

/**
 * The bits that one question may have reduced exactly. Reducing a fraction costs about its bits, and 1,000 characters hold
 * hundreds of operations: without this a long sum of large fractions takes many frames. A typed sum uses a few hundred.
 */
const EXACT_WORK = 16_384;

let work = 0;

/** A new question gets the whole allowance. */
export function newQuestion(): void {
  work = 0;
}

const bits = (value: bigint): number => (value < 0n ? -value : value).toString(2).length;

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b;

  while (y !== 0n) [x, y] = [y, x % y];

  return x;
}

export function double(x: number): Num | null {
  return Number.isFinite(x) ? { exact: false, x } : null;
}

/** n/d as a double, for sizes that doubles cannot hold one by one. */
function ratio(n: bigint, d: bigint): number {
  const top = Math.max(0, bits(n) - 1000);
  const bottom = Math.max(0, bits(d) - 1000);

  return (Number(n >> BigInt(top)) / Number(d >> BigInt(bottom))) * 2 ** (top - bottom);
}

/** The smallest double that still holds 53 bits; below it the 12 digits shown would be wrong. */
const SMALLEST_NORMAL = 2 ** -1022;

/** The double of a value past a limit. One too small for a double is no answer, not 0. */
function approximate(x: number, zero: boolean): Num | null {
  return Math.abs(x) < SMALLEST_NORMAL && !zero ? null : double(x);
}

export function fraction(n: bigint, d: bigint): Num | null {
  if (d === 0n) return null;
  const size = bits(n) + bits(d);

  work += size;

  // A product of two values within the limit has at most twice its bits; only a long number as typed has more.
  if (work > EXACT_WORK || size > 4 * MAX_BITS) return approximate(ratio(n, d), n === 0n);
  const divisor = d === 1n ? 1n : gcd(n, d < 0n ? -d : d);
  const sign = d < 0n ? -1n : 1n;
  const top = (sign * n) / divisor;
  const bottom = (sign * d) / divisor;

  return bits(top) > MAX_BITS || bits(bottom) > MAX_BITS ? approximate(ratio(top, bottom), top === 0n) : { exact: true, n: top, d: bottom };
}

/** "1234.5" or "1,234.5". */
export function decimal(text: string): Num | null {
  const [whole = "", part = ""] = text.replaceAll(",", "").split(".");

  return fraction(BigInt(`${whole === "" ? "0" : whole}${part}`), 10n ** BigInt(part.length));
}

export function toDouble(value: Num): number {
  return value.exact ? ratio(value.n, value.d) : value.x;
}

/** A sum of doubles that cancels to less than their rounding error is 0, so sqrt(2)^2-2 shows 0. */
function doubleSum(a: number, b: number): Num | null {
  const sum = a + b;

  return double(Math.abs(sum) < 1e-14 * Math.max(Math.abs(a), Math.abs(b)) ? 0 : sum);
}

export function add(a: Num, b: Num): Num | null {
  return a.exact && b.exact ? fraction(a.n * b.d + b.n * a.d, a.d * b.d) : doubleSum(toDouble(a), toDouble(b));
}

export function negate(a: Num): Num {
  return a.exact ? { exact: true, n: -a.n, d: a.d } : { exact: false, x: -a.x };
}

export function subtract(a: Num, b: Num): Num | null {
  return add(a, negate(b));
}

export function multiply(a: Num, b: Num): Num | null {
  return a.exact && b.exact ? fraction(a.n * b.n, a.d * b.d) : double(toDouble(a) * toDouble(b));
}

export function divide(a: Num, b: Num): Num | null {
  if (a.exact && b.exact) return fraction(a.n * b.d, a.d * b.n);

  return double(toDouble(a) / toDouble(b));
}

/** 0, 1 and -1 to any power, which no size limit has to stop. */
function unitPower(n: bigint, exponent: bigint): Num | null {
  if (exponent === 0n) return fraction(1n, 1n);

  if (n === 0n) return exponent < 0n ? null : fraction(0n, 1n);

  return fraction(n === -1n && exponent % 2n === 0n ? 1n : n, 1n);
}

function integerPower(n: bigint, d: bigint, exponent: bigint): Num | null {
  const size = exponent < 0n ? -exponent : exponent;

  if (d === 1n && (n === 0n || n === 1n || n === -1n)) return unitPower(n, exponent);

  // Computing it exactly first would cost what the limit is there to save.
  if (BigInt(Math.max(bits(n), bits(d)) - 1) * size > BigInt(MAX_BITS)) return approximate(ratio(n, d) ** Number(exponent), n === 0n);

  return exponent < 0n ? fraction(d ** size, n ** size) : fraction(n ** size, d ** size);
}

export function power(base: Num, exponent: Num): Num | null {
  if (base.exact && exponent.exact && exponent.d === 1n) return integerPower(base.n, base.d, exponent.n);

  return double(toDouble(base) ** toDouble(exponent));
}

const DIGITS = 12;

/** A value rounded to 12 significant digits: digits (no trailing zeros) times ten to the power of exponent - digits.length + 1. */
type Rounded = { readonly negative: boolean; readonly digits: string; readonly exponent: number; readonly whole: boolean };

const trimZeros = (digits: string): string => digits.replace(/0+$/u, "") || "0";

function roundExact(n: bigint, d: bigint): Rounded {
  if (n === 0n) return { negative: false, digits: "0", exponent: 0, whole: true };
  const top = n < 0n ? -n : n;
  let exponent = top.toString().length - d.toString().length;
  const atLeast = (power10: number): boolean => (power10 >= 0 ? top >= d * 10n ** BigInt(power10) : top * 10n ** BigInt(-power10) >= d);

  if (!atLeast(exponent)) exponent -= 1;
  const shift = DIGITS - 1 - exponent;
  const scaledTop = shift >= 0 ? top * 10n ** BigInt(shift) : top;
  const scaledBottom = shift >= 0 ? d : d * 10n ** BigInt(-shift);
  let rounded = (2n * scaledTop + scaledBottom) / (2n * scaledBottom);

  if (rounded === 10n ** BigInt(DIGITS)) {
    rounded /= 10n;
    exponent += 1;
  }

  const digits = trimZeros(rounded.toString());
  const whole = d === 1n && exponent < 21 && top === BigInt(digits) * 10n ** BigInt(Math.max(0, exponent - digits.length + 1));

  return { negative: n < 0n, digits, exponent, whole };
}

function roundDouble(x: number): Rounded {
  const [mantissa = "0", exponent = "0"] = Math.abs(x).toExponential(DIGITS - 1).split("e");

  return { negative: x < 0, digits: trimZeros(mantissa.replace(".", "")), exponent: Number(exponent), whole: false };
}

function plain({ digits, exponent }: Rounded): string {
  if (exponent < 0) return `0.${"0".repeat(-exponent - 1)}${digits}`;
  const whole = digits.slice(0, exponent + 1).padEnd(exponent + 1, "0");
  const rest = digits.slice(exponent + 1);

  return rest === "" ? whole : `${whole}.${rest}`;
}

function scientific({ digits, exponent }: Rounded): string {
  const rest = digits.slice(1);

  return `${digits.slice(0, 1)}${rest === "" ? "" : `.${rest}`}e${exponent < 0 ? "" : "+"}${exponent}`;
}

const group = (text: string): string => {
  const [whole = "", part] = text.split(".");
  const grouped = whole.replaceAll(/\B(?=(\d{3})+$)/gu, ",");

  return part === undefined ? grouped : `${grouped}.${part}`;
};

/** What is shown, with thousands separators, and what is copied, without. */
export type Written = { readonly shown: string; readonly copy: string };

export function write(value: Num): Written {
  const rounded = value.exact ? roundExact(value.n, value.d) : roundDouble(value.x);
  const sign = rounded.negative && rounded.digits !== "0" ? "-" : "";
  const readable = rounded.exponent >= -7 && (rounded.exponent < DIGITS || rounded.whole);

  if (!readable) {
    const text = `${sign}${scientific(rounded)}`;

    return { shown: text, copy: text };
  }

  const text = plain(rounded);

  return { shown: `${sign}${group(text)}`, copy: `${sign}${text}` };
}
