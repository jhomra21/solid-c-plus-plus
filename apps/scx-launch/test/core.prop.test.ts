/** The property rules of the failure list (apps/scx-launch/README.md, rows 24, 25, 27, 28 and 29), over generated input. */
import { gen, property } from "@anomaly/tear/pbt";
import type { Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { expect } from "bun:test";

import { answer } from "../core/answers/answer.ts";
import { UNITS } from "../core/answers/units.ts";
import type { Unit } from "../core/answers/units.ts";
import { offsetAt, zoneNamed } from "../core/answers/zones.ts";
import { prepare, rank } from "../core/match.ts";
import type { App, Match } from "../core/match.ts";
import { fold } from "../core/fold.ts";
import { emptyUsage, recordOpen } from "../core/usage.ts";
import type { UsageState } from "../core/usage.ts";
import { pinned } from "../../../tools/zones/pinned.ts";
import { readTzif, sourceChanges, unzip } from "../../../tools/zones/tzif.ts";
import type { ZoneChanges } from "../../../tools/zones/tzif.ts";

// The nightly run takes 1,000 cases a rule and its own seed (PBT_PROFILE, PBT_SEED), far more than bun test's 5 s.
const OPTIONS = { seed: 1n, timeout: Bun.env["PBT_PROFILE"] === "nightly" ? 3_600_000 : 60_000 };

const NOW = { instant: Date.UTC(2027, 6, 1, 12) , offset: 120 };

// A few pieces, so that names collide, share starts and differ in one letter.
const PIECES = ["a", "b", "c", "A", "B", "é", "e\u0301", "Б", "б", "ß", " ", " ", "-", ".", "'", "1", "2"];

const words = (maxLength: number) => gen.array(gen.constantFrom(...PIECES), { maxLength }).map((pieces) => pieces.join(""));

const appSpec = gen.record({ name: words(8), alternates: gen.array(words(6), { maxLength: 2 }), order: gen.int({ min: 0, max: 100 }) });

const appList = gen.array(appSpec, { minLength: 1, maxLength: 8 });

const appsOf = (specs: readonly { readonly name: string; readonly alternates: readonly string[] }[]): App[] =>
  specs.map((spec, index) => ({ id: `app${index}`, name: spec.name, alternates: spec.alternates }));

function usageOf(opens: readonly { readonly text: string; readonly app: number }[]): UsageState {
  return opens.reduce((state, open, index) => recordOpen(state, open.text, `app${open.app}`, index * 1000), emptyUsage());
}

const opens = gen.array(gen.record({ text: words(2), app: gen.int({ min: 0, max: 7 }) }), { maxLength: 6 });

const shown = (matches: readonly Match[]): string[] => matches.map((match) => `${match.app.id}:${match.level}`);

propTest(
  "rank-is-stable",
  OPTIONS,
  property(appList, words(3), opens, (specs, typed, history, cx) => {
    const apps = appsOf(specs);
    const order = new Map(apps.map((app, index) => [app.id, specs[index]?.order ?? 0]));
    const shuffled = apps.toReversed().toSorted((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const usage = usageOf(history);

    cx.collect(new Set(apps.map((app) => app.name)).size < apps.length ? "two apps with one name" : "names differ");
    expect(shown(rank(prepare(shuffled), typed, usage, 10_000)), "same-order").toEqual(shown(rank(prepare(apps), typed, usage, 10_000)));
  }).cover("two apps with one name", 5),
);

propTest(
  "longer-matches-fewer",
  OPTIONS,
  property(appList, words(4), gen.int({ min: 0, max: 7 }), gen.int({ min: 0, max: 8 }), (specs, random, next, at, cx) => {
    const index = prepare(appsOf(specs));
    // Half the time the texts are cut from a name, so that they are found somewhere inside it.
    const inside = Array.from(specs[at % specs.length]?.name ?? "").slice(at);
    const cut = at % 2 === 1 && inside.length > 1;
    const typed = cut ? inside.slice(0, 1 + (next % (inside.length - 1))).join("") : random;
    const letter = cut ? (inside[Array.from(typed).length] ?? "") : next < PIECES.length ? (PIECES[next] ?? "") : "a";
    const shorter = rank(index, typed, emptyUsage(), 0);
    const longer = rank(index, typed + letter, emptyUsage(), 0);
    const inOrderToo = Array.from(fold(typed).trim()).length >= 3;
    const counted = (matches: readonly Match[]): string[] => matches.flatMap((match) => (inOrderToo || match.level <= 5 ? [match.app.id] : []));
    const before = new Set(counted(shorter));

    cx.collect(inOrderToo ? "three letters or more" : "shorter");
    expect(counted(longer).filter((id) => !before.has(id)), "no-new-app").toEqual([]);
  }).cover("three letters or more", 10),
);

// --- Maths against exact fractions of our own: nothing here is shared with core/answers/number.ts. ---

type Tree =
  | { readonly kind: "number"; readonly text: string }
  | { readonly kind: "negate"; readonly of: Tree }
  | { readonly kind: "binary"; readonly operator: "+" | "-" | "*" | "/"; readonly left: Tree; readonly right: Tree }
  | { readonly kind: "power"; readonly base: Tree; readonly exponent: Tree };

type Fraction = { readonly top: bigint; readonly bottom: bigint };

const NUMBERS = ["0", "1", "2", "3", "7", "10", "12", "100", "0.1", "0.2", "0.5", "2.5", "3.25", "999999", "1000000.5"];

const leaf = gen.constantFrom(...NUMBERS).map((text): Tree => ({ kind: "number", text }));

function treeOf(depth: number): Gen<Tree> {
  if (depth === 0) return leaf;
  const child = treeOf(depth - 1);
  const small = gen.constantFrom("0", "1", "2", "3").map((text): Tree => ({ kind: "number", text }));
  const exponent = gen.oneOf(small, small.map((of): Tree => ({ kind: "negate", of })));

  return gen.oneOf(
    leaf,
    child.map((of): Tree => ({ kind: "negate", of })),
    gen.tuple(gen.constantFrom("+", "-", "*", "/"), child, child).map(([operator, left, right]): Tree => ({ kind: "binary", operator, left, right })),
    gen.tuple(child, exponent).map(([base, power]): Tree => ({ kind: "power", base, exponent: power })),
  );
}

const binary = gen
  .tuple(gen.constantFrom("+", "-", "*", "/"), treeOf(3), treeOf(3))
  .map(([operator, left, right]): Tree => ({ kind: "binary", operator, left, right }));

/** How tightly a node binds: a child that binds less than its place needs gets parentheses. */
function binding(tree: Tree): number {
  if (tree.kind === "number") return 5;

  if (tree.kind === "power") return 4;

  if (tree.kind === "negate") return 3;

  return tree.operator === "+" || tree.operator === "-" ? 1 : 2;
}

function print(tree: Tree, needed: number): string {
  let text: string;

  if (tree.kind === "number") text = tree.text;
  else if (tree.kind === "negate") text = `-${print(tree.of, 3)}`;
  else if (tree.kind === "power") text = `${print(tree.base, 5)}^${print(tree.exponent, 3)}`;
  else text = `${print(tree.left, binding(tree))} ${tree.operator} ${print(tree.right, binding(tree) + 1)}`;

  return binding(tree) < needed ? `(${text})` : text;
}

class Undefined extends Error {}

function raised(base: Fraction, exponent: bigint): Fraction {
  if (exponent >= 0n) return { top: base.top ** exponent, bottom: base.bottom ** exponent };

  if (base.top === 0n) throw new Undefined();

  return { top: base.bottom ** -exponent, bottom: base.top ** -exponent };
}

function combined(operator: "+" | "-" | "*" | "/", a: Fraction, b: Fraction): Fraction {
  if (operator === "*") return { top: a.top * b.top, bottom: a.bottom * b.bottom };

  if (operator === "/") {
    if (b.top === 0n) throw new Undefined();

    return { top: a.top * b.bottom, bottom: a.bottom * b.top };
  }

  const other = operator === "+" ? b.top : -b.top;

  return { top: a.top * b.bottom + other * a.bottom, bottom: a.bottom * b.bottom };
}

/** The value of a tree; `bitsSeen` collects the size of every value on the way. */
function valueOf(tree: Tree, bitsSeen: number[]): Fraction {
  const value = partsOf(tree, bitsSeen);

  bitsSeen.push(magnitude(value.top).toString(2).length + magnitude(value.bottom).toString(2).length);

  return value;
}

function partsOf(tree: Tree, bitsSeen: number[]): Fraction {
  if (tree.kind === "number") {
    const [whole = "", part = ""] = tree.text.split(".");

    return { top: BigInt(whole + part), bottom: 10n ** BigInt(part.length) };
  }

  if (tree.kind === "negate") {
    const inner = valueOf(tree.of, bitsSeen);

    return { top: -inner.top, bottom: inner.bottom };
  }

  if (tree.kind === "power") return raised(valueOf(tree.base, bitsSeen), valueOf(tree.exponent, bitsSeen).top);

  return combined(tree.operator, valueOf(tree.left, bitsSeen), valueOf(tree.right, bitsSeen));
}

const magnitude = (value: bigint): bigint => (value < 0n ? -value : value);

/** "-1.5e-9" as a fraction. */
function decimalFraction(text: string): Fraction {
  const [mantissa = "", exponent = "0"] = text.split("e");
  const [whole = "", part = ""] = mantissa.split(".");
  const shift = Number(exponent) - part.length;

  return { top: BigInt(whole + part) * 10n ** BigInt(Math.max(0, shift)), bottom: 10n ** BigInt(Math.max(0, -shift)) };
}

/** Whether `text` is `exact` to 12 significant digits: no more than half a unit of the 12th digit away, with no more digits. */
function isTwelveDigits(text: string, exact: Fraction): boolean {
  const sign = exact.bottom < 0n ? -1n : 1n;
  const top = sign * exact.top;
  const bottom = sign * exact.bottom;

  if (top === 0n) return text === "0";
  const size = magnitude(top);
  let exponent = size.toString().length - bottom.toString().length;
  const scaled = (power: number): boolean => (power >= 0 ? size >= bottom * 10n ** BigInt(power) : size * 10n ** BigInt(-power) >= bottom);

  if (!scaled(exponent)) exponent -= 1;
  const given = decimalFraction(text);
  const difference = magnitude(given.top * bottom - top * given.bottom);
  // difference / (given.bottom * bottom) <= 10^(exponent - 11) / 2
  const power = exponent - 11;

  const close =
    power >= 0 ? 2n * difference <= 10n ** BigInt(power) * given.bottom * bottom : 2n * difference * 10n ** BigInt(-power) <= given.bottom * bottom;

  const digits = (text.split("e")[0] ?? "").replaceAll(/[-.]/gu, "").replace(/^0+/u, "").replace(/0+$/u, "");

  return close && digits.length <= 12;
}

/** The exact value, or null where there is none (a division by zero). */
function referenceOf(tree: Tree, bitsSeen: number[]): Fraction | null {
  try {
    return valueOf(tree, bitsSeen);
  } catch (error) {
    if (error instanceof Undefined) return null;
    throw error;
  }
}

function checkMath(text: string, exact: Fraction | null): void {
  const result = answer(text, NOW);

  if (exact === null) {
    expect(result, `no-answer for ${text}`).toBeNull();

    return;
  }

  expect(result?.kind, `answered ${text}`).toBe("math");
  expect(isTwelveDigits(result?.copy ?? "", exact), `${text} = ${result?.copy}`).toBe(true);
  expect(result?.shown.replaceAll(",", ""), "shown-is-copied").toBe(result?.copy);
}

propTest(
  "math-equals-reference",
  { ...OPTIONS, maxRuns: 500 },
  property(binary, (tree, cx) => {
    const bitsSeen: number[] = [];
    const exact = referenceOf(tree, bitsSeen);

    // The launcher is exact up to 1,024 bits a value and 16,384 a question, and in doubles past that ([exact-limit],
    // [exact-work]). The reference reduces nothing, so its sizes are never below the launcher's.
    cx.assume(bitsSeen.every((size) => size <= 1024) && bitsSeen.reduce((sum, size) => sum + size, 0) <= 8000);
    cx.collect(exact === null ? "no value" : "a value");
    checkMath(print(tree, 0), exact);
  }).cover("a value", 50),
);

// --- Units ---

const KINDS = [...new Set(UNITS.map((unit) => unit.kind))];

const plainNumber = (text: string): string => {
  const { top, bottom } = decimalFraction(text);
  const places = bottom.toString().length - 1;
  const digits = magnitude(top).toString().padStart(places + 1, "0");
  const whole = digits.slice(0, digits.length - places);

  return `${top < 0n ? "-" : ""}${whole}${places === 0 ? "" : `.${digits.slice(digits.length - places)}`}`;
};

const namesOf = (unit: Unit): readonly string[] => [...unit.cased, ...unit.words];

const pick = <T>(items: readonly T[], index: number): T => {
  const item = items[index % items.length];

  if (item === undefined) throw new Error("nothing to pick from");

  return item;
};

/** There and back, with one of the names of each unit. */
function checkRoundtrip(from: Unit, to: Unit, name: number, amount: string): void {
  const fromName = pick(namesOf(from), name);
  const toName = to.symbol === from.symbol ? fromName : pick(namesOf(to), name);
  const there = answer(`${amount} ${fromName} to ${toName}`, NOW);

  expect(there?.kind, `${amount} ${fromName} to ${toName}`).toBe("units");
  const back = answer(`${plainNumber(there?.copy ?? "")} ${toName} to ${fromName}`, NOW);
  const returned = Number(back?.copy ?? Number.NaN);
  // 12 digits each way; a temperature also adds an offset of up to 460 that the digits have to hold.
  const room = 1e-9 * (Math.abs(Number(amount)) + (from.kind === "temperature" ? 1000 : 0));

  expect(Math.abs(returned - Number(amount)), `${amount} ${fromName} -> ${there?.copy} ${toName} -> ${back?.copy}`).toBeLessThanOrEqual(room);
}

propTest(
  "units-roundtrip",
  { ...OPTIONS, maxRuns: 500 },
  property(
    gen.constantFrom(...KINDS),
    gen.int({ min: 0, max: 99 }),
    gen.int({ min: 0, max: 99 }),
    gen.int({ min: 0, max: 99 }),
    gen.int({ min: -100_000, max: 100_000 }),
    gen.int({ min: 0, max: 3 }),
    (kind, first, second, name, units, places, cx) => {
      const choices = UNITS.filter((unit) => unit.kind === kind);

      cx.collect(kind === "temperature" ? "temperature" : "other");
      checkRoundtrip(pick(choices, first), pick(choices, second), name, (units / 10 ** places).toFixed(places));
    },
  ).cover("temperature", 5),
);

// --- Time zones ---

type ZoneFile = { readonly names: readonly string[]; readonly zones: ReadonlyMap<string, ZoneChanges> };

/** A pinned tzdata release, read by the generator's reader, which shares nothing with core/answers/zones.ts. */
async function release(pin: string): Promise<ZoneFile> {
  const files = unzip(await pinned(pin));
  const names = (files.get("tzdata/zones")?.().toString("utf8") ?? "").split("\n").filter((name) => name !== "");

  const zones = new Map(
    names.map((name) => {
      const file = files.get(`tzdata/zoneinfo/${name}`);

      if (file === undefined) throw new Error(`${pin} has no file for ${name}`);

      return [name, sourceChanges(readTzif(file()), 2027, 2037)] as const;
    }),
  );

  return { names, zones };
}

const source = await release("tzdata");

// Bun's Intl has its own database (2026a in Bun 1.4.4 on Windows; on macOS it may be the system's). A difference from it is
// accepted only when it is a difference between releases: the table equals the pinned source, and Intl equals an older pinned
// one. No zone changed twice from 2025b to 2026f in the years checked, so any release between them is one or the other.
const older = [await release("tzdata_2026a"), await release("tzdata_2025c")];

const offsetIn = (zone: ZoneChanges | undefined, instant: number): number | undefined =>
  zone === undefined ? undefined : (zone.changes.findLast((change) => change.at <= instant)?.offset ?? zone.initial);

const formats = new Map<string, Intl.DateTimeFormat | null>();

function formatOf(name: string): Intl.DateTimeFormat | null {
  let format = formats.get(name);

  if (format !== undefined) return format;

  try {
    format = new Intl.DateTimeFormat("en-US", { timeZone: name, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    format = null;
  }

  formats.set(name, format);

  return format;
}

function intlOffset(format: Intl.DateTimeFormat, instant: number): number {
  const parts = new Map(format.formatToParts(instant * 1000).map((part) => [part.type, Number(part.value)]));
  const read = (type: Intl.DateTimeFormatPartTypes): number => parts.get(type) ?? Number.NaN;

  return Date.UTC(read("year"), read("month") - 1, read("day"), read("hour"), read("minute"), read("second")) / 1000 - instant;
}

const FIRST = Date.UTC(2027, 0, 1) / 1000;

const LAST = Date.UTC(2037, 0, 1) / 1000;

const clock = (wall: number): string => new Date(wall * 1000).toISOString().slice(11, 16);

/** What is wrong with one zone at one instant, or null. */
function offsetFault(name: string, instant: number): string | null {
  const got = offsetAt(name, instant);
  const format = formatOf(name);
  const pinnedOffset = offsetIn(source.zones.get(name), instant);
  const intl = format === null ? undefined : intlOffset(format, instant);
  const when = `${name} at ${new Date(instant * 1000).toISOString()}: ${got}`;

  if (intl === got) return null;

  if (got !== pinnedOffset) return `${when}, the source has ${pinnedOffset} and Intl ${intl}`;

  if (intl !== undefined && !older.some((each) => offsetIn(each.zones.get(name), instant) === intl)) return `${when}, Intl has ${intl}, which no pinned release has`;

  return null;
}

/** The offset, and then the answer itself for the names that mean their own zone ("EST" means New York). */
function zoneFault(name: string, instant: number): string | null {
  const fault = offsetFault(name, instant);

  if (fault !== null || zoneNamed(name) !== name) return fault;
  const wall = instant + (offsetAt(name, instant) ?? 0);
  const said = answer(`time in ${name}`, { instant: instant * 1000, offset: 0 })?.copy;

  return said === clock(wall) ? null : `time in ${name} at ${instant}: ${said}, not ${clock(wall)}`;
}

/** The instant drawn for all zones, and one at a change day of this zone. */
function instantsOf(name: string, anywhere: number, pick: number, delta: number): number[] {
  const changes = source.zones.get(name)?.changes ?? [];
  const change = changes[pick % Math.max(1, changes.length)];
  const instants = change === undefined ? [anywhere] : [anywhere, change.at + delta];

  return instants.filter((instant) => instant >= FIRST && instant < LAST);
}

propTest(
  "zones-equal-reference",
  OPTIONS,
  property(gen.int({ min: FIRST, max: LAST - 1 }), gen.int({ min: 0, max: 1000 }), gen.constantFrom(-3600, -1, 0, 1, 3600), (anywhere, pick, delta) => {
    const faults = source.names.flatMap((name) => instantsOf(name, anywhere, pick, delta).flatMap((instant) => zoneFault(name, instant) ?? []));

    expect(faults.slice(0, 5), "hours-agree").toEqual([]);
  }),
);
