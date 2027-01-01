/**
 * The Unicode Bidirectional Algorithm (UAX #9, revision of Unicode 18.0.0), written from its text, rule by rule and with no care for
 * speed. It is what the engine's levels and visual order are compared with, so it shares no code and no data table with SheenBidi.
 * `[bidi-reference-proven]` in tools/e2e/text-conformance.test.ts holds it to every case of BidiTest.txt and BidiCharacterTest.txt.
 *
 * It takes one paragraph. A level of undefined is a character that X9 removes.
 */

/** The values of Bidi_Class. */
export const BIDI_CLASSES = [
  "L", "R", "AL", "EN", "ES", "ET", "AN", "CS", "NSM", "BN", "B", "S", "WS", "ON", "LRE", "LRO", "RLE", "RLO", "PDF", "LRI", "RLI", "FSI", "PDI",
] as const;

export type BidiClass = (typeof BIDI_CLASSES)[number];

export type Bracket = { readonly other: number; readonly opens: boolean };

export type Character = { readonly point: number; readonly type: BidiClass; readonly bracket?: Bracket | undefined };

export type Direction = "ltr" | "rtl" | "auto";

export type Levels = { readonly base: number; readonly levels: readonly (number | undefined)[] };

const MAX_DEPTH = 125;
const MAX_BRACKETS = 63;

type Strong = "L" | "R";

const INITIATORS: ReadonlySet<BidiClass> = new Set(["LRI", "RLI", "FSI"]);

const EMBEDDINGS: ReadonlySet<BidiClass> = new Set(["LRE", "LRO", "RLE", "RLO"]);

/** What X9 removes. */
const REMOVED: ReadonlySet<BidiClass> = new Set([...EMBEDDINGS, "PDF", "BN"]);

/** What L1 resets besides tabs and paragraph separators. */
const HANGS: ReadonlySet<BidiClass> = new Set(["WS", ...INITIATORS, "PDI"]);

/** NI of the N rules. */
const NEUTRAL: ReadonlySet<BidiClass> = new Set(["B", "S", "WS", "ON", ...INITIATORS, "PDI"]);

const directionOf = (level: number): Strong => (level % 2 === 0 ? "L" : "R");

function at<Item>(items: readonly Item[], index: number): Item {
  const item = items[index];

  if (item === undefined) throw new Error(`no item ${index} of ${items.length}`);

  return item;
}

/** BD9: the matching PDI of each isolate initiator, and the other way around. */
function matchIsolates(text: readonly Character[]): ReadonlyMap<number, number> {
  const matches = new Map<number, number>();
  const open: number[] = [];

  for (const [index, { type }] of text.entries()) {
    if (INITIATORS.has(type)) open.push(index);

    if (type !== "PDI") continue;
    const initiator = open.pop();

    if (initiator === undefined) continue;
    matches.set(initiator, index);
    matches.set(index, initiator);
  }

  return matches;
}

/** P2 and P3, over a part of the text: the level its first strong character asks for. */
function firstStrong(text: readonly Character[], matches: ReadonlyMap<number, number>, from: number, to: number): number {
  for (let index = from; index < to; index += 1) {
    const { type } = at(text, index);

    if (type === "L") return 0;

    if (type === "R" || type === "AL") return 1;

    if (INITIATORS.has(type)) index = matches.get(index) ?? to;
  }

  return 0;
}

type Status = { readonly level: number; readonly override: Strong | undefined; readonly isolate: boolean };

/** X1 to X8: the explicit levels, and the classes after overrides. */
class Explicit {
  readonly levels: number[] = [];
  readonly types: BidiClass[] = [];
  private stack: Status[];
  private overflowIsolates = 0;
  private overflowEmbeddings = 0;
  private validIsolates = 0;

  constructor(private readonly text: readonly Character[], private readonly matches: ReadonlyMap<number, number>, private readonly base: number) {
    this.stack = [{ level: base, override: undefined, isolate: false }];

    for (const [index, { type }] of text.entries()) this.take(index, type);
  }

  private get last(): Status {
    return at(this.stack, this.stack.length - 1);
  }

  private take(index: number, type: BidiClass): void {
    if (EMBEDDINGS.has(type)) {
      this.set(type);
      this.embed(type);
    } else if (INITIATORS.has(type)) {
      // X5a to X5c: the initiator has the level outside it.
      this.set(this.last.override ?? type);
      this.isolate(index, type);
    } else if (type === "PDI") {
      this.endIsolate();
      this.set(this.last.override ?? type);
    } else if (type === "PDF") {
      this.set(type);
      this.endEmbedding();
    } else if (type === "B") {
      // X8: a paragraph separator is at the paragraph's level.
      this.levels.push(this.base);
      this.types.push(type);
    } else {
      // X6, which does not touch BN.
      this.set(type === "BN" ? type : (this.last.override ?? type));
    }
  }

  private set(type: BidiClass): void {
    this.levels.push(this.last.level);
    this.types.push(type);
  }

  private nextLevel(rtl: boolean): number {
    const { level } = this.last;

    if (rtl) return level % 2 === 0 ? level + 1 : level + 2;

    return level % 2 === 0 ? level + 2 : level + 1;
  }

  private embed(type: BidiClass): void {
    const level = this.nextLevel(type === "RLE" || type === "RLO");

    if (level <= MAX_DEPTH && this.overflowIsolates === 0 && this.overflowEmbeddings === 0) {
      const forced = type === "RLO" ? "R" : "L";

      this.stack.push({ level, override: type === "RLO" || type === "LRO" ? forced : undefined, isolate: false });
    } else if (this.overflowIsolates === 0) {
      this.overflowEmbeddings += 1;
    }
  }

  private isolate(index: number, type: BidiClass): void {
    const end = this.matches.get(index) ?? this.text.length;
    const rtl = type === "RLI" || (type === "FSI" && firstStrong(this.text, this.matches, index + 1, end) === 1);
    const level = this.nextLevel(rtl);

    if (level <= MAX_DEPTH && this.overflowIsolates === 0 && this.overflowEmbeddings === 0) {
      this.validIsolates += 1;
      this.stack.push({ level, override: undefined, isolate: true });
    } else {
      this.overflowIsolates += 1;
    }
  }

  /** X6a. */
  private endIsolate(): void {
    if (this.overflowIsolates > 0) {
      this.overflowIsolates -= 1;

      return;
    }

    if (this.validIsolates === 0) return;
    this.overflowEmbeddings = 0;

    while (!this.last.isolate) this.stack.pop();
    this.stack.pop();
    this.validIsolates -= 1;
  }

  /** X7. */
  private endEmbedding(): void {
    if (this.overflowIsolates > 0) return;

    if (this.overflowEmbeddings > 0) {
      this.overflowEmbeddings -= 1;
    } else if (!this.last.isolate && this.stack.length >= 2) {
      this.stack.pop();
    }
  }
}

/** BD13: the indices of each isolating run sequence, without what X9 removes. */
function sequencesOf(text: readonly Character[], levels: readonly number[], matches: ReadonlyMap<number, number>): number[][] {
  const kept = [...text.keys()].filter((index) => !REMOVED.has(at(text, index).type));
  const runs: number[][] = [];

  for (const index of kept) {
    const run = runs.at(-1);

    if (run !== undefined && at(levels, at(run, 0)) === at(levels, index)) run.push(index);
    else runs.push([index]);
  }

  const startingAt = new Map(runs.map((run) => [at(run, 0), run]));
  const continues = (run: readonly number[]): boolean => at(text, at(run, 0)).type === "PDI" && matches.has(at(run, 0));

  return runs.flatMap((first) => {
    if (continues(first)) return [];
    const whole = [...first];

    for (let end = matches.get(at(whole, whole.length - 1)); end !== undefined && INITIATORS.has(at(text, at(whole, whole.length - 1)).type); end = matches.get(at(whole, whole.length - 1))) {
      const next = startingAt.get(end);

      if (next === undefined) break;
      whole.push(...next);
    }

    return [whole];
  });
}

/** One isolating run sequence, and the W, N and I rules over it. */
class Sequence {
  private readonly types: BidiClass[];
  private readonly embedding: Strong;

  constructor(
    private readonly text: readonly Character[],
    private readonly indices: readonly number[],
    types: readonly BidiClass[],
    private readonly level: number,
    private readonly sos: Strong,
    private readonly eos: Strong,
  ) {
    this.types = indices.map((index) => at(types, index));
    this.embedding = directionOf(level);
  }

  /** The level of each of its characters. */
  resolve(): number[] {
    const before = [...this.types];

    this.marks();
    this.numbersAfterArabic();
    this.separatorsAndTerminators();
    this.numbersAfterLatin();
    this.brackets(before);
    this.neutrals();

    return this.types.map((type) => this.implicit(type));
  }

  private replace(change: (type: BidiClass, index: number) => BidiClass): void {
    for (const [index, type] of this.types.entries()) this.types[index] = change(type, index);
  }

  /** W1. */
  private marks(): void {
    this.replace((type, index) => {
      if (type !== "NSM") return type;
      const before = index === 0 ? this.sos : at(this.types, index - 1);

      return INITIATORS.has(before) || before === "PDI" ? "ON" : before;
    });
  }

  private strongBefore(index: number): BidiClass {
    return this.types.slice(0, index).findLast((type) => type === "L" || type === "R" || type === "AL") ?? this.sos;
  }

  /** W2 and W3. */
  private numbersAfterArabic(): void {
    this.replace((type, index) => (type === "EN" && this.strongBefore(index) === "AL" ? "AN" : type));
    this.replace((type) => (type === "AL" ? "R" : type));
  }

  /** W4, W5 and W6. */
  private separatorsAndTerminators(): void {
    this.replace((type, index) => {
      const [before, after] = [this.types[index - 1], this.types[index + 1]];

      if (before !== after || (type !== "ES" && type !== "CS")) return type;

      return before === "EN" || (before === "AN" && type === "CS") ? before : type;
    });
    this.replace((type, index) => {
      if (type !== "ET") return type;

      // The ones before it that touch a number are EN by now.
      return this.types[index - 1] === "EN" || this.types.slice(index).find((other) => other !== "ET") === "EN" ? "EN" : type;
    });
    this.replace((type) => (type === "ES" || type === "ET" || type === "CS" ? "ON" : type));
  }

  /** W7. */
  private numbersAfterLatin(): void {
    this.replace((type, index) => (type === "EN" && this.strongBefore(index) === "L" ? "L" : type));
  }

  /** BD16: the pairs of brackets, in the order of the opening ones. */
  private pairs(): (readonly [number, number])[] {
    const open: { readonly closes: number; readonly index: number }[] = [];
    const found: (readonly [number, number])[] = [];

    for (const [index, place] of this.indices.entries()) {
      const { point, bracket } = at(this.text, place);

      if (bracket === undefined || this.types[index] !== "ON") continue;

      if (bracket.opens) {
        if (open.length === MAX_BRACKETS) break;
        open.push({ closes: canonical(bracket.other), index });

        continue;
      }

      const match = open.findLastIndex(({ closes }) => closes === canonical(point));

      if (match >= 0) found.push([at(open.splice(match), 0).index, index]);
    }

    return found.toSorted(([a], [b]) => a - b);
  }

  /** The direction a type counts as in the N rules: numbers are R. */
  private strong(index: number): Strong | undefined {
    const type = this.types[index];

    if (type === "L") return "L";

    return type === "R" || type === "EN" || type === "AN" ? "R" : undefined;
  }

  /** N0. */
  private brackets(before: readonly BidiClass[]): void {
    for (const [open, close] of this.pairs()) {
      const inside = Array.from({ length: close - open - 1 }, (_, index) => this.strong(open + 1 + index));
      const direction = this.bracketDirection(inside, open);

      if (direction === undefined) continue;

      for (const bracket of [open, close]) {
        this.types[bracket] = direction;

        for (let mark = bracket + 1; before[mark] === "NSM"; mark += 1) this.types[mark] = direction;
      }
    }
  }

  private bracketDirection(inside: readonly (Strong | undefined)[], open: number): Strong | undefined {
    if (inside.includes(this.embedding)) return this.embedding;
    const opposite = this.embedding === "L" ? "R" : "L";

    if (!inside.includes(opposite)) return undefined;
    let context = this.sos;

    for (let index = 0; index < open; index += 1) context = this.strong(index) ?? context;

    return context === opposite ? opposite : this.embedding;
  }

  /** N1 and N2. */
  private neutrals(): void {
    for (let start = 0; start < this.types.length; start += 1) {
      if (!NEUTRAL.has(at(this.types, start))) continue;
      let end = start;

      while (end < this.types.length && NEUTRAL.has(at(this.types, end))) end += 1;
      const before = start === 0 ? this.sos : this.strong(start - 1);
      const after = end === this.types.length ? this.eos : this.strong(end);

      this.types.fill(before !== undefined && before === after ? before : this.embedding, start, end);
      start = end - 1;
    }
  }

  /** I1 and I2. */
  private implicit(type: BidiClass): number {
    if (this.level % 2 === 1) return type === "R" ? this.level : this.level + 1;

    if (type === "R") return this.level + 1;

    return type === "L" ? this.level : this.level + 2;
  }
}

/** U+2329 and U+232A are canonically equivalent to U+3008 and U+3009 (BD14, BD15). */
function canonical(point: number): number {
  if (point === 0x2329) return 0x3008;

  return point === 0x232A ? 0x3009 : point;
}

export function resolveLevels(text: readonly Character[], direction: Direction): Levels {
  const matches = matchIsolates(text);
  const base = direction === "auto" ? firstStrong(text, matches, 0, text.length) : Number(direction === "rtl");
  const explicit = new Explicit(text, matches, base);
  const levels: (number | undefined)[] = text.map(() => undefined);
  const isKept = (index: number): boolean => !REMOVED.has(at(text, index).type);

  for (const sequence of sequencesOf(text, explicit.levels, matches)) {
    const first = at(sequence, 0);
    const last = at(sequence, sequence.length - 1);
    const level = at(explicit.levels, first);
    const before = explicit.levels.findLast((_, index) => index < first && isKept(index)) ?? base;
    // X10: after an initiator with no end comes the end of the paragraph.
    const open = INITIATORS.has(at(text, last).type) && !matches.has(last);
    const after = open ? base : (explicit.levels.find((_, index) => index > last && isKept(index)) ?? base);
    const resolved = new Sequence(text, sequence, explicit.types, level, directionOf(Math.max(level, before)), directionOf(Math.max(level, after))).resolve();

    for (const [index, place] of sequence.entries()) levels[place] = resolved[index];
  }

  return { base, levels };
}

/** L1: the levels of one line, where white space before its end or a tab has the paragraph's. */
function lineLevels(text: readonly Character[], resolved: Levels, start: number, end: number): (number | undefined)[] {
  const levels = resolved.levels.slice(start, end);
  let trailing = true;

  for (let index = levels.length - 1; index >= 0; index -= 1) {
    const { type } = at(text, start + index);

    trailing = type === "S" || type === "B" || (trailing && (HANGS.has(type) || REMOVED.has(type)));

    if (trailing && levels[index] !== undefined) levels[index] = resolved.base;
  }

  return levels;
}

/** Turns every longest stretch around that is at a level or above it. */
function reverseFrom(order: number[], levels: readonly (number | undefined)[], level: number): void {
  for (let from = 0; from < order.length; from += 1) {
    let to = from;

    while (to < order.length && (levels[at(order, to)] ?? 0) >= level) to += 1;
    order.splice(from, to - from, ...order.slice(from, to).toReversed());
    from = to;
  }
}

export type OrderedLine = {
  readonly levels: readonly (number | undefined)[];
  /** The indices of its characters from left to right, without the removed ones. */
  readonly order: readonly number[];
};

/** L1 and L2. */
export function orderLine(text: readonly Character[], resolved: Levels, start: number, end: number): OrderedLine {
  const levels = lineLevels(text, resolved, start, end);
  const order = [...levels.keys()].filter((index) => levels[index] !== undefined);

  for (let level = Math.max(0, ...levels.map((each) => each ?? 0)); level > 0; level -= 1) reverseFrom(order, levels, level);

  return { levels, order: order.map((index) => start + index) };
}
