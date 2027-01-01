/**
 * Unit conversions, exact: a value in a unit is (value + offset) * factor in the kind's base unit. Sources, read 2026-12-31:
 *
 *  - SI: the prefixes, as NIST lists them (physics.nist.gov/cuu/Units/prefixes.html).
 *  - 811: NIST SP 811, appendix B.8, factors in boldface (exact); the minute, hour and day are among them.
 *  - HB44: NIST Handbook 44, 2027, appendix C (underlined and "exactly" values): 1 lb = 453.592 37 g, 1 gal = 231 in^3,
 *    the U.S. pint, quart, cup and fluid ounce, the short and long ton, 1 acre = 43 560 ft^2, 160 British fl oz a gallon.
 *  - IEC: the binary prefixes of IEC 60027-2, as NIST lists them (physics.nist.gov/cuu/Units/binary.html).
 *  - stone = 14 lb (the British imperial unit; Handbook 44 does not list it).
 *  - year = the Julian year of 365.25 days (footnote 18 of SP 811 uses it). There is no month: it has no fixed length.
 */
import { fold } from "../fold.ts";
import { evaluate } from "./math.ts";
import { add, decimal, divide, multiply, subtract, write } from "./number.ts";
import type { Num, Written } from "./number.ts";

type Kind = "length" | "mass" | "temperature" | "volume" | "area" | "speed" | "time" | "data";

export type Unit = {
  readonly kind: Kind;
  /** How the answer names it. */
  readonly symbol: string;
  /** factor = top / bottom, both decimal. */
  readonly top: string;
  readonly bottom: string;
  readonly offset: string;
  /** Matched as written: letters whose case means something (MB and Mb). */
  readonly cased: readonly string[];
  /** Matched in any case. */
  readonly words: readonly string[];
};

type Extra = { readonly bottom?: string; readonly offset?: string; readonly cased?: string };

const list = (text: string): string[] => (text === "" ? [] : text.split("|"));

function unit(kind: Kind, symbol: string, top: string, words: string, extra: Extra = {}): Unit {
  return { kind, symbol, top, bottom: extra.bottom ?? "1", offset: extra.offset ?? "0", cased: list(extra.cased ?? ""), words: list(words) };
}

/** Area units from a length: "m2", "m^2", "m²", "sq m", "square meter". */
function square(symbol: string, top: string, short: string, long: string): Unit {
  const forms = [`${short}2`, `${short}^2`, `${short}²`, `sq ${short}`, ...long.split("|").flatMap((word) => [`square ${word}`, `sq ${word}`])];

  return unit("area", symbol, top, forms.join("|"));
}

const DATA_PREFIXES: readonly (readonly [string, string, string])[] = [
  ["k", "kilo", "1000"],
  ["M", "mega", "1000000"],
  ["G", "giga", "1000000000"],
  ["T", "tera", "1000000000000"],
  ["P", "peta", "1000000000000000"],
];

const BINARY_PREFIXES: readonly (readonly [string, string, string])[] = [
  ["Ki", "kibi", "1024"],
  ["Mi", "mebi", "1048576"],
  ["Gi", "gibi", "1073741824"],
  ["Ti", "tebi", "1099511627776"],
  ["Pi", "pebi", "1125899906842624"],
];

/** Bits are the base. All lower case ("kb", "mb") means bytes, which is what people who type it mean; "Kb" and "Mb" are bits. */
function dataUnits(): Unit[] {
  const decimalUnits = DATA_PREFIXES.flatMap(([letter, word, size]) => {
    const upper = letter === "k" ? "K" : letter;

    return [
      unit("data", `${letter}B`, String(8n * BigInt(size)), `${word}byte|${word}bytes|${fold(letter)}b`, { cased: `${letter}B|${upper}B` }),
      unit("data", `${letter}bit`, size, `${word}bit|${word}bits|${fold(letter)}bit`, { cased: `${upper}b` }),
    ];
  });

  const binaryUnits = BINARY_PREFIXES.flatMap(([letters, word, size]) => [
    unit("data", `${letters}B`, String(8n * BigInt(size)), `${word}byte|${word}bytes|${fold(letters)}b`, { cased: `${letters}B` }),
    unit("data", `${letters}bit`, size, `${word}bit|${word}bits|${fold(letters)}bit`, { cased: `${letters}b` }),
  ]);

  return [unit("data", "bit", "1", "bit|bits", { cased: "b" }), unit("data", "B", "8", "byte|bytes", { cased: "B" }), ...decimalUnits, ...binaryUnits];
}

export const UNITS: readonly Unit[] = [
  // Length, in metres. inch, foot, yard, mile, nautical mile: 811.
  unit("length", "nm", "0.000000001", "nm|nanometer|nanometers|nanometre|nanometres"),
  unit("length", "µm", "0.000001", "µm|um|micrometer|micrometers|micrometre|micrometres|micron|microns"),
  unit("length", "mm", "0.001", "mm|millimeter|millimeters|millimetre|millimetres"),
  unit("length", "cm", "0.01", "cm|centimeter|centimeters|centimetre|centimetres"),
  unit("length", "m", "1", "m|meter|meters|metre|metres"),
  unit("length", "km", "1000", "km|kilometer|kilometers|kilometre|kilometres"),
  unit("length", "in", "0.0254", "in|inch|inches"),
  unit("length", "ft", "0.3048", "ft|foot|feet"),
  unit("length", "yd", "0.9144", "yd|yard|yards"),
  unit("length", "mi", "1609.344", "mi|mile|miles"),
  unit("length", "nmi", "1852", "nmi|nautical mile|nautical miles"),
  // Mass, in kilograms. lb and the tons: HB44.
  unit("mass", "mg", "0.000001", "mg|milligram|milligrams"),
  unit("mass", "g", "0.001", "g|gram|grams"),
  unit("mass", "kg", "1", "kg|kilo|kilos|kilogram|kilograms"),
  unit("mass", "t", "1000", "t|tonne|tonnes|metric ton|metric tons"),
  unit("mass", "oz", "0.028349523125", "oz|ounce|ounces"),
  unit("mass", "lb", "0.45359237", "lb|lbs|pound|pounds"),
  unit("mass", "st", "6.35029318", "st|stone|stones"),
  unit("mass", "short ton", "907.18474", "ton|tons|short ton|short tons|us ton|us tons"),
  unit("mass", "long ton", "1016.0469088", "long ton|long tons|uk ton|uk tons"),
  // Temperature, in kelvin: HB44 and 811.
  unit("temperature", "K", "1", "k|kelvin"),
  unit("temperature", "°C", "1", "c|°c|celsius|centigrade", { offset: "273.15" }),
  unit("temperature", "°F", "1", "f|°f|fahrenheit", { bottom: "1.8", offset: "459.67" }),
  // Volume, in litres. The U.S. measures follow from 231 in^3; the imperial gallon is 4.546 09 L (811).
  unit("volume", "mL", "0.001", "ml|milliliter|milliliters|millilitre|millilitres"),
  unit("volume", "L", "1", "l|liter|liters|litre|litres"),
  unit("volume", "m³", "1000", "m3|m^3|m³|cubic meter|cubic meters|cubic metre|cubic metres"),
  unit("volume", "tsp", "0.00492892159375", "tsp|teaspoon|teaspoons"),
  unit("volume", "tbsp", "0.01478676478125", "tbsp|tablespoon|tablespoons"),
  unit("volume", "fl oz", "0.0295735295625", "fl oz|floz|fluid ounce|fluid ounces"),
  unit("volume", "cup", "0.2365882365", "cup|cups"),
  unit("volume", "pt", "0.473176473", "pt|pint|pints"),
  unit("volume", "qt", "0.946352946", "qt|quart|quarts"),
  unit("volume", "gal", "3.785411784", "gal|gallon|gallons|us gal|us gallon|us gallons"),
  unit("volume", "uk fl oz", "0.0284130625", "uk fl oz|uk fluid ounce|uk fluid ounces|imperial fl oz"),
  unit("volume", "uk pt", "0.56826125", "uk pt|uk pint|uk pints|imperial pint|imperial pints"),
  unit("volume", "uk qt", "1.1365225", "uk qt|uk quart|uk quarts|imperial quart|imperial quarts"),
  unit("volume", "uk gal", "4.54609", "uk gal|uk gallon|uk gallons|imperial gallon|imperial gallons"),
  // Area, in square metres: the squares of the lengths; hectare from 811, acre from HB44 with the international foot.
  square("mm²", "0.000001", "mm", "millimeter|millimeters|millimetre|millimetres"),
  square("cm²", "0.0001", "cm", "centimeter|centimeters|centimetre|centimetres"),
  square("m²", "1", "m", "meter|meters|metre|metres"),
  square("km²", "1000000", "km", "kilometer|kilometers|kilometre|kilometres"),
  square("in²", "0.00064516", "in", "inch|inches"),
  square("ft²", "0.09290304", "ft", "foot|feet"),
  square("yd²", "0.83612736", "yd", "yard|yards"),
  square("mi²", "2589988.110336", "mi", "mile|miles"),
  unit("area", "ha", "10000", "ha|hectare|hectares"),
  unit("area", "acre", "4046.8564224", "acre|acres|ac"),
  // Speed, in metres a second.
  unit("speed", "m/s", "1", "m/s|meters per second|metres per second"),
  unit("speed", "km/h", "1", "km/h|kmh|kph|kilometers per hour|kilometres per hour", { bottom: "3.6" }),
  unit("speed", "mph", "0.44704", "mph|mi/h|miles per hour"),
  unit("speed", "kn", "1852", "kn|kt|knot|knots", { bottom: "3600" }),
  unit("speed", "ft/s", "0.3048", "ft/s|fps|feet per second"),
  // Time, in seconds.
  unit("time", "ns", "0.000000001", "ns|nanosecond|nanoseconds"),
  unit("time", "µs", "0.000001", "µs|us|microsecond|microseconds"),
  unit("time", "ms", "0.001", "ms|millisecond|milliseconds"),
  unit("time", "s", "1", "s|sec|secs|second|seconds"),
  unit("time", "min", "60", "min|mins|minute|minutes"),
  unit("time", "h", "3600", "h|hr|hrs|hour|hours"),
  unit("time", "days", "86400", "d|day|days"),
  unit("time", "weeks", "604800", "wk|week|weeks"),
  unit("time", "years", "31557600", "yr|year|years"),
  ...dataUnits(),
];

const index = (pick: (each: Unit) => readonly string[]): ReadonlyMap<string, Unit> =>
  new Map(UNITS.flatMap((each) => pick(each).map((name) => [name, each] as const)));

const CASED = index((each) => each.cased);

const WORDS = index((each) => each.words.map(fold));

/** No unit has a longer name, so nothing longer is looked up. */
const LONGEST_NAME = Math.max(...UNITS.flatMap((each) => [...each.cased, ...each.words].map((name) => name.length)));

export function unitNamed(name: string): Unit | undefined {
  const spaced = name.trim().replaceAll(/\s+/gu, " ");

  if (spaced.length > LONGEST_NAME) return undefined;

  return CASED.get(spaced) ?? WORDS.get(fold(spaced));
}

type Factor = { readonly factor: Num; readonly offset: Num };

function factorOf(of: Unit): Factor | null {
  const top = decimal(of.top);
  const bottom = decimal(of.bottom);
  const offset = decimal(of.offset);
  const factor = top === null || bottom === null ? null : divide(top, bottom);

  return factor === null || offset === null ? null : { factor, offset };
}

function converted(amount: Num, from: Unit, to: Unit): Num | null {
  const source = factorOf(from);
  const target = factorOf(to);

  if (source === null || target === null) return null;
  const shifted = add(amount, source.offset);
  const base = shifted === null ? null : multiply(shifted, source.factor);
  const value = base === null ? null : divide(base, target.factor);

  return value === null ? null : subtract(value, target.offset);
}

/** The amount and the unit at the start: "5 fl oz" is 5 of "fl oz", so the longest unit that ends the text wins. */
function quantity(text: string): { readonly amount: Num; readonly unit: Unit } | null {
  for (let at = Math.max(1, text.length - LONGEST_NAME - 1); at < text.length; at += 1) {
    const boundary = /[\s\d).]/u.test(text[at - 1] ?? "");
    const found = boundary ? unitNamed(text.slice(at)) : undefined;

    if (found === undefined) continue;
    const amount = evaluate(text.slice(0, at));

    if (amount !== null) return { amount: amount.value, unit: found };
  }

  return null;
}

/** The greedy first part makes the last "to", "as" or "in" the separator, so that "5 in in cm" reads as inches. */
const QUESTION = /^(.*\S)\s+(?:to|as|in)\s+(\S.*)$/iu;

export function units(text: string): Written | null {
  // One space for any run of them: the pattern and the names then cost what the words do.
  const [, left = "", right = ""] = QUESTION.exec(text.trim().replaceAll(/\s+/gu, " ")) ?? [];
  const target = unitNamed(right);

  if (target === undefined) return null;
  const source = quantity(left);

  if (source === null || source.unit.kind !== target.kind) return null;
  const value = converted(source.amount, source.unit, target);

  if (value === null) return null;
  const written = write(value);

  return { shown: `${written.shown} ${target.symbol}`, copy: written.copy };
}
