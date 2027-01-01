/**
 * Arithmetic as typed, by a parser of our own (never eval).
 *
 *   sum     = product (("+" | "-") product)*
 *   product = signed (("*" | "/") signed)*
 *   signed  = ("-" | "+") signed | factor ("^" signed)?      so -2^2 is -4 and 2^3^2 is 512
 *   factor  = primary ("%" (("of" | "off") signed)?)?
 *   primary = number | "pi" | "e" | name "(" sum ")" | "(" sum ")"
 *
 * As on a pocket calculator, a percentage alone on the right of + or - is of the left side: 200+10% is 220.
 */
import { add, decimal, divide, double, fraction, multiply, negate, newQuestion, power, subtract, toDouble, write } from "./number.ts";
import type { Num, Written } from "./number.ts";

const MAX_DEPTH = 64;

const TOKEN = /\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+|[a-z]+|[-+*/^()%×÷−])/uy;

const SYMBOLS: ReadonlyMap<string, string> = new Map([
  ["×", "*"],
  ["÷", "/"],
  ["−", "-"],
]);

class NoAnswer extends Error {}

function need(value: Num | null): Num {
  if (value === null) throw new NoAnswer();

  return value;
}

function tokensOf(text: string): string[] {
  const tokens: string[] = [];
  const pattern = new RegExp(TOKEN);
  const source = text.trimEnd();

  while (pattern.lastIndex < source.length) {
    const token = pattern.exec(source)?.[1];

    if (token === undefined) throw new NoAnswer();
    tokens.push(SYMBOLS.get(token) ?? token);
  }

  return tokens;
}

function squareRoot(n: bigint): bigint {
  if (n < 2n) return n;
  let root = 1n << BigInt(Math.ceil(n.toString(2).length / 2));

  for (let next = (root + n / root) >> 1n; next < root; next = (root + n / root) >> 1n) root = next;

  return root;
}

function sqrt(value: Num): Num | null {
  if (toDouble(value) < 0) return null;

  if (value.exact) {
    const n = squareRoot(value.n);
    const d = squareRoot(value.d);

    if (n * n === value.n && d * d === value.d) return fraction(n, d);
  }

  return double(Math.sqrt(toDouble(value)));
}

const floorOf = (n: bigint, d: bigint): bigint => n / d - (n % d < 0n ? 1n : 0n);

/** Half goes away from zero. */
function roundOf(n: bigint, d: bigint): bigint {
  const size = (2n * (n < 0n ? -n : n) + d) / (2n * d);

  return n < 0n ? -size : size;
}

type Fn = (value: Num) => Num | null;

const whole = (exact: (n: bigint, d: bigint) => bigint, inexact: (x: number) => number): Fn => (value) =>
  value.exact ? fraction(exact(value.n, value.d), 1n) : double(inexact(value.x));

/** sin(pi) in doubles is 1.2e-16 and tan(pi/2) is 1.6e16: both are rounding, not the answer. */
const trig = (inexact: (x: number) => number): Fn => (value) => {
  const result = inexact(toDouble(value));

  if (Math.abs(result) > 1e12) return null;

  return double(Math.abs(result) < 1e-12 ? 0 : result);
};

const positive = (inexact: (x: number) => number): Fn => (value) => (toDouble(value) > 0 ? double(inexact(toDouble(value))) : null);

const FUNCTIONS: ReadonlyMap<string, Fn> = new Map([
  ["sqrt", sqrt],
  ["abs", (value: Num) => (toDouble(value) < 0 ? negate(value) : value)],
  ["round", whole(roundOf, (x) => Math.sign(x) * Math.round(Math.abs(x)))],
  ["floor", whole(floorOf, Math.floor)],
  ["ceil", whole((n, d) => -floorOf(-n, d), Math.ceil)],
  ["sin", trig(Math.sin)],
  ["cos", trig(Math.cos)],
  ["tan", trig(Math.tan)],
  ["log", positive(Math.log10)],
  ["ln", positive(Math.log)],
]);

const CONSTANTS: ReadonlyMap<string, number> = new Map([
  ["pi", Math.PI],
  ["e", Math.E],
]);

const HUNDRED: Num = { exact: true, n: 100n, d: 1n };

const ONE: Num = { exact: true, n: 1n, d: 1n };

/** A value, and whether it is a percentage with nothing around it. */
type Term = { readonly value: Num; readonly percent: boolean };

const term = (value: Num): Term => ({ value, percent: false });

class Parser {
  private at = 0;
  private depth = 0;
  operations = 0;

  constructor(private readonly tokens: readonly string[]) {}

  done(): boolean {
    return this.at === this.tokens.length;
  }

  private take(...wanted: readonly string[]): string | undefined {
    const token = this.tokens[this.at];

    if (token === undefined || !wanted.includes(token)) return undefined;
    this.at += 1;

    return token;
  }

  private nested<T>(body: () => T): T {
    this.depth += 1;

    if (this.depth > MAX_DEPTH) throw new NoAnswer();
    const result = body();

    this.depth -= 1;

    return result;
  }

  sum(): Num {
    let left = this.product().value;

    for (let sign = this.take("+", "-"); sign !== undefined; sign = this.take("+", "-")) {
      this.operations += 1;
      const right = this.product();
      const by = right.percent ? need(multiply(left, right.value)) : right.value;

      left = need(sign === "+" ? add(left, by) : subtract(left, by));
    }

    return left;
  }

  private product(): Term {
    let left = this.signed();

    for (let sign = this.take("*", "/"); sign !== undefined; sign = this.take("*", "/")) {
      this.operations += 1;
      const right = this.signed().value;

      left = term(need(sign === "*" ? multiply(left.value, right) : divide(left.value, right)));
    }

    return left;
  }

  private signed(): Term {
    const sign = this.take("-", "+");

    if (sign !== undefined) {
      const inner = this.nested(() => this.signed());

      return sign === "-" ? { value: negate(inner.value), percent: inner.percent } : inner;
    }

    const base = this.factor();

    if (this.take("^") === undefined) return base;
    this.operations += 1;

    return term(need(power(base.value, this.nested(() => this.signed()).value)));
  }

  private factor(): Term {
    const value = this.primary();

    if (this.take("%") === undefined) return term(value);
    this.operations += 1;
    const share = need(divide(value, HUNDRED));
    const word = this.take("of", "off");

    if (word === undefined) return { value: share, percent: true };
    const part = word === "of" ? share : need(subtract(ONE, share));

    return term(need(multiply(part, this.nested(() => this.signed()).value)));
  }

  private group(): Num {
    const value = this.nested(() => this.sum());

    if (this.take(")") === undefined) throw new NoAnswer();

    return value;
  }

  private primary(): Num {
    const token = this.tokens[this.at] ?? "";

    this.at += 1;

    if (token === "(") return this.group();

    if (/^[\d.]/u.test(token)) return need(decimal(token));
    const constant = CONSTANTS.get(token);

    if (constant !== undefined) return need(double(constant));
    const fn = FUNCTIONS.get(token);

    if (fn === undefined || this.take("(") === undefined) throw new NoAnswer();
    this.operations += 1;

    return need(fn(this.group()));
  }
}

/** The value of an expression and how many operations it has, or null when it is not one. */
export function evaluate(text: string): { readonly value: Num; readonly operations: number } | null {
  newQuestion();

  try {
    const parser = new Parser(tokensOf(text));
    const value = parser.sum();

    return parser.done() ? { value, operations: parser.operations } : null;
  } catch (error) {
    if (error instanceof NoAnswer) return null;
    throw error;
  }
}

/** A bare number is not a question, so an operator, a percentage or a function has to be there. */
export function math(text: string): Written | null {
  const result = evaluate(text);

  return result === null || result.operations === 0 ? null : write(result.value);
}
