/**
 * Rules over generated texts, styles and line specs (plans/phase-3-design.md, 5.2). What can go wrong with the rules is the table "Phase
 * 3 M1: generated texts" of tools/tear/README.md, written before this file's code; the oracles are in ../gen/text-checks.ts. Every rule
 * runs on the native host when it is built, which has the planted bugs, and else on WebAssembly; the last one runs on both.
 */
import { collect, gen, property, registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { outlinesOf } from "../../e2e/text-lab.ts";
import { breaksHold, caretsOnEdges, clustersOf, FILE_CASES, firstOf, lineFits, linesCover, orderHolds, visibleClusters } from "../gen/text-checks.ts";
import { specGen, styleGen, textCaseGen, textGen } from "../gen/text-gen.ts";
import { BIDI_CONTROLS, HARD_BREAKS, PLAIN_SPEC, PLAIN_STYLE, shown, textLabels } from "../gen/text-spec.ts";
import { fnv1a } from "../hosts/observe.ts";
import { answerOf, answers, laid, laidCase, onHost, TEXT_HOSTS } from "../hosts/text.ts";
import { assertShares, SEED, tallyOf, TIMEOUT_MS } from "./support.ts";

import type { Gen, Property } from "@anomaly/tear/pbt";
import type { Operation } from "../../e2e/text-lab.ts";
import type { OrderCase, Problem } from "../gen/text-checks.ts";
import type { LineSpec, TextCase, TextStyle } from "../gen/text-spec.ts";
import type { Answer } from "../hosts/text.ts";
import type { Shares, Tally } from "./support.ts";

/** A case costs a process, and most of a text is gone after the first few hundred tries to make it smaller. */
registerProfile("text", { maxRuns: 100, maxShrinkTrials: 400, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

const OPTIONS = { seed: SEED, timeout: TIMEOUT_MS, profile: "text" } as const;

/** Floors under the lowest share of seeds 1 to 6. */
const DRAWN: Shares = [
  ["text:latin", 40], ["text:hebrew", 30], ["text:arabic", 30], ["text:cjk", 12], ["text:other-script", 10], ["text:digits", 22], ["text:marks", 20], ["text:emoji-sequence", 20],
  ["text:long-word", 16], ["text:white-space-only", 1], ["text:empty", 1], ["text:two-directions", 30],
  ...BIDI_CONTROLS.map(([name]) => [`bidi:${name}`, 3] as const),
  ...HARD_BREAKS.map(([name]) => [`break:${name}`, 2] as const),
  ["direction:auto", 25], ["direction:ltr", 10], ["direction:rtl", 10],
  ["width:0", 3], ["width:some", 40], ["width:past-the-text", 1], ["width:none", 5], ["wrap:wrap", 50], ["wrap:none", 10],
  ["align:start", 8], ["align:end", 6], ["align:left", 8], ["align:right", 6], ["align:center", 6], ["ellipsis", 14], ["cap", 25], ["line-height", 25],
];

const TEXTS = tallyOf(DRAWN);

const LINES = tallyOf([
  ["several-lines", 25], ["word-broken-inside", 4], ["line-with-two-directions", 12], ["space-that-hangs", 30], ["truncated", 15], ["line-wider-than-the-box", 4],
]);

function count(tally: Tally, labels: readonly string[]): void {
  tally.cases += 1;

  for (const label of labels) {
    collect(label);
    tally.hits.set(label, (tally.hits.get(label) ?? 0) + 1);
  }
}

/** The rule's name first (tools/tear/run.ts reads it), then what differs, then the case with nothing in it that a terminal cannot show. */
const failed = (rule: string, given: TextCase, what: string): Error => new Error(`${rule}: ${what}\n${shown(given)}`);

/** A rule over cases that hold a text, its style and its spec. An error of the host fails too, without the rule's name: it must not prove a plant. */
function rule<T>(name: string, cases: Gen<T>, given: (each: T) => TextCase, check: (each: T) => Promise<Problem>): Property<[T], Promise<void>> {
  return property(cases, async (each: T) => {
    const text = given(each);

    count(TEXTS, textLabels(text));

    const problem = await check(each).catch((thrown: Error) => {
      throw new Error(`the host failed: ${thrown.message}\n${shown(text)}`);
    });

    if (problem !== undefined) throw failed(name, text, problem);
  });
}

const itself = (each: TextCase): TextCase => each;

async function one(operation: Operation): Promise<Answer> {
  return answerOf((await onHost([operation]))[0]);
}

propTest("wrap-fits", OPTIONS, rule("wrap-fits", textCaseGen, itself, async (each) => {
  const made = await one({ op: "layout", ...laidCase(each) });

  return firstOf(made.lines, (line) => lineFits(each.text, each.spec, line));
}));

/** What came out of a layout, for the shares. */
function lineLabels({ text, spec }: TextCase, made: Answer): readonly string[] {
  const clusters = new Map(clustersOf(text));
  const letters = /^\p{L}\p{M}*$/u;
  const bytes = Buffer.from(text);
  const clusterAt = (start: number): string => bytes.subarray(start, clusters.get(start) ?? start).toString("utf8");
  const before = (at: number): string => clusterAt([...clusters].find(([, end]) => end === at)?.[0] ?? 0);

  const tests: readonly (readonly [string, boolean])[] = [
    ["several-lines", made.lines.length > 1],
    ["word-broken-inside", made.lines.slice(1).some((line) => letters.test(before(line.start)) && /^[a-z\u05D0-\u05EA]/iu.test(clusterAt(line.start)))],
    ["line-with-two-directions", made.lines.some((line) => line.runs > 1 && /[a-z]/iu.test(bytes.subarray(line.start, line.end).toString("utf8")) && /[\u05D0-\u064A]/u.test(bytes.subarray(line.start, line.end).toString("utf8")))],
    ["space-that-hangs", made.lines.some((line) => visibleClusters(text, line).at(-1)?.[1] !== line.end)],
    ["truncated", made.truncated],
    ["line-wider-than-the-box", spec.width !== null && spec.wrap === "wrap" && made.lines.some((line) => line.width > (spec.width ?? 0))],
  ];

  return tests.flatMap(([label, holds]) => (holds ? [label] : []));
}

propTest("wrap-covers", OPTIONS, rule("wrap-covers", textCaseGen, itself, async (each) => {
  const made = await one({ op: "carets", ...laidCase(each), points: [], ranges: [] });

  count(LINES, lineLabels(each, made));

  return linesCover(each.text, made);
}));

propTest("mandatory-breaks-hold", OPTIONS, rule("mandatory-breaks-hold", textCaseGen, itself, async (each) => breaksHold(each.text, (await one({ op: "layout", detail: "lines", ...laidCase(each) })).lines)));

/** An ellipsis is not in the text, so the lines of this rule have none. */
const orderCases: Gen<OrderCase> = gen.frequency([
  [3, textCaseGen.map(({ spec, ...rest }): OrderCase => ({ given: { ...rest, spec: { ...spec, overflow: "clip" } }, order: undefined }))],
  [1, gen.constantFrom<OrderCase>(...FILE_CASES)],
]);

propTest("bidi-levels-match-reference", OPTIONS, rule("bidi-levels-match-reference", orderCases, ({ given }) => given, async (each) => {
  const clusters = clustersOf(each.given.text);
  const made = await one({ op: "carets", ...laidCase(each.given), detail: "lines", points: [], ranges: clusters });

  return firstOf(made.lines, (line) => orderHolds(each, line, clusters, made.selections));
}));

/** What was asked for before the last layout, as changes to it. */
type Earlier = { readonly text?: string; readonly style?: TextStyle; readonly spec?: LineSpec };

type Relayout = { readonly last: TextCase; readonly earlier: readonly Earlier[] };

const earlierGen = ({ style, spec }: TextCase): Gen<Earlier> =>
  gen.oneOf<Gen<Earlier>[]>([
    specGen.map(({ width }): Earlier => ({ spec: { ...spec, width } })),
    specGen.map(({ align }): Earlier => ({ spec: { ...spec, align } })),
    specGen.map((other): Earlier => ({ spec: other })),
    styleGen.map(({ size_units }): Earlier => ({ style: { ...style, size_units } })),
    styleGen.map((other): Earlier => ({ style: other })),
    gen.tuple(textGen, specGen).map(([text, other]): Earlier => ({ text, spec: other })),
  ]);

const relayouts: Gen<Relayout> = textCaseGen.flatMap((last) => gen.array(earlierGen(last), { minLength: 1, maxLength: 4 }).map((earlier): Relayout => ({ last, earlier })));

/** Everything of a layout but what depends on the calls before it: the place of its glyphs in the atlas, and the allocations. */
function comparable(layout: Answer, carets: Answer): string {
  const { lines, size, ink, truncated } = layout;

  return JSON.stringify({ size, ink, truncated, lines: lines.map((line) => ({ ...line, glyphs: undefined })), outlines: outlinesOf(layout), stops: carets.stops, upstream: carets.upstream, downstream: carets.downstream });
}

/** The first place two strings differ, with what is around it. */
function difference(name: string, a: string, b: string): Problem {
  if (a === b) return undefined;
  const at = [...a].findIndex((character, index) => character !== b[index]);
  const around = (whole: string): string => whole.slice(Math.max(0, at - 60), at + 60);

  return `${name}: ${around(a)} against ${around(b)}`;
}

type Outcome = { readonly misses: number; readonly found: string };

/** A layout as text, and how many paragraphs it shaped. `results` are the counters before it, the layout, the counters after it, and its carets. */
function outcomeOf(results: readonly Answer[]): Outcome {
  const [before, layout, after, carets] = results;

  if (before === undefined || layout === undefined || after === undefined || carets === undefined) throw new Error("a result is missing");

  return { misses: after.misses - before.misses, found: comparable(layout, carets) };
}

function sameAsFresh(cached: Outcome, fresh: Outcome): Problem {
  if (cached.misses !== 0) return "the layout from the cache shaped its text again";

  if (fresh.misses === 0) return "the fresh layout shaped nothing, so it came from the cache";

  return difference("from the cache and fresh", cached.found, fresh.found);
}

propTest("relayout-equals-fresh", OPTIONS, rule("relayout-equals-fresh", relayouts, ({ last }) => last, async ({ last, earlier }) => {
  const final: readonly Operation[] = [{ op: "stats" }, { op: "layout", name: "text", ...laidCase(last) }, { op: "stats" }, { op: "carets", name: "text", ...laidCase(last), points: [], ranges: [] }];
  const other = (each: Earlier): Operation => ({ op: "layout", name: "text", ...laid(each.text ?? last.text, each.style ?? last.style, each.spec ?? last.spec) });
  const warm: readonly Operation[] = [{ op: "layout", ...laid(last.text, last.style, PLAIN_SPEC) }, ...earlier.flatMap((each): Operation[] => [{ op: "frame", value: 1 }, other(each)])];
  const all = await answers([...warm, ...final, { op: "reset" }, ...final]);

  return sameAsFresh(outcomeOf(all.slice(warm.length, warm.length + final.length)), outcomeOf(all.slice(warm.length + final.length + 1)));
}));

const WIDTHS = gen.array(gen.int({ min: 1, max: 500 }), { minLength: 1, maxLength: 6 });

type Widening = { readonly given: TextCase; readonly widths: readonly (number | null)[] };

const widenings: Gen<Widening> = gen.tuple(textCaseGen, WIDTHS).map(([each, widths]): Widening => ({
  given: { ...each, spec: { ...each.spec, wrap: "wrap", max_lines: 0 } },
  widths: [0, ...widths.toSorted((a, b) => a - b), null],
}));

/** At width 0 each line is one cluster that no line can split, and with no width each paragraph is one line. */
function endsHold({ given }: Widening, narrow: Answer, wide: Answer): Problem {
  const split = firstOf(narrow.lines, (line) => lineFits(given.text, { ...given.spec, width: 0 }, line));
  const paragraphs = [...given.text.matchAll(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/gu)].length + 1;

  if (split !== undefined) return `at width 0, ${split}`;

  return wide.lineCount === paragraphs ? undefined : `${paragraphs} paragraphs give ${wide.lineCount} lines with no width`;
}

propTest("width-monotone", OPTIONS, rule("width-monotone", widenings, ({ given }) => given, async (each) => {
  const { text, style, spec } = each.given;
  const made = await answers(each.widths.map((width) => ({ op: "layout", ...laid(text, style, { ...spec, width }) })));
  const [narrow, wide] = [made[0], made.at(-1)];

  const more = firstOf(made.slice(1), (wider, index) => {
    const before = made[index]?.lineCount ?? 0;

    return wider.lineCount <= before ? undefined : `width ${each.widths[index + 1]} gives ${wider.lineCount} lines, and ${each.widths[index]} gives ${before}`;
  });

  return more ?? (narrow === undefined || wide === undefined ? "a result is missing" : endsHold(each, narrow, wide));
}));

type Measures = { readonly given: TextCase; readonly specs: readonly LineSpec[] };

const measures: Gen<Measures> = gen.tuple(textCaseGen, gen.array(specGen, { minLength: 1, maxLength: 5 })).map(([given, specs]) => ({ given, specs: [given.spec, ...specs] }));

propTest("measure-is-pure", OPTIONS, rule("measure-is-pure", measures, ({ given }) => given, async ({ given: { text, style }, specs }) => {
  const asked = specs.map((spec): Operation => ({ op: "measure", ...laid(text, style, spec) }));
  const alone = asked.flatMap((each): Operation[] => [{ op: "reset" }, each]);
  const drawn = asked.map((each): Operation => ({ ...each, op: "layout", detail: "size" }));
  const sizes = (await answers([...asked, ...asked.toReversed(), ...drawn, ...alone])).filter((each) => "size" in each).map(({ size }) => size.join(" x "));
  const at = (start: number): readonly string[] => sizes.slice(start * specs.length, (start + 1) * specs.length);
  const [first, second, laidOut, fresh] = [at(0), at(1).toReversed(), at(2), at(3)];

  return firstOf(specs, (spec, index) => {
    const found = [first[index], second[index], laidOut[index], fresh[index]];

    return new Set(found).size === 1 ? undefined : `${JSON.stringify(spec)} measures ${found[0]}, later ${found[1]}, laid out ${found[2]} and alone ${found[3]}`;
  });
}));

const POINTS = gen.array(gen.tuple(gen.int({ min: -20, max: 500 }), gen.int({ min: -20, max: 200 })), { minLength: 4, maxLength: 12 });

type Pointed = { readonly given: TextCase; readonly points: readonly (readonly [number, number])[] };

const pointed: Gen<Pointed> = gen.tuple(textCaseGen, POINTS).map(([given, points]): Pointed => ({ given, points }));

propTest("caret-on-boundary", OPTIONS, rule("caret-on-boundary", pointed, ({ given }) => given, async ({ given, points }) => caretsOnEdges(given.text, await one({ op: "carets", ...laidCase(given), points, ranges: [] }))));

/** All that a host says of a case, glyph places in the atlas too. */
async function said(cases: readonly TextCase[], host: (typeof TEXT_HOSTS)[number]): Promise<readonly string[]> {
  const lines = await onHost(cases.flatMap((each): Operation[] => [{ op: "reset" }, { op: "layout", ...laidCase(each) }, { op: "carets", ...laidCase(each), points: [], ranges: [] }]), host);

  return cases.map((_, index) => {
    const { allocations: __, ...layout } = answerOf(lines[(index * 3) + 1]);

    return JSON.stringify(layout) + (lines[(index * 3) + 2] ?? "");
  });
}

propTest("layout-identical-across-hosts", OPTIONS, rule("layout-identical-across-hosts", textCaseGen, itself, async (each) => {
  const [first, ...others] = await Promise.all(TEXT_HOSTS.map(async (host) => (await said([each], host))[0] ?? ""));

  return firstOf(others, (other, index) => difference(`${TEXT_HOSTS[0]} and ${TEXT_HOSTS[index + 1]}`, first ?? "", other));
}));

/** Cases the generator drew once, with the hash of what a host says of each, so hosts that never run together are compared too. */
const CORPUS = join("tools", "tear", "fixtures", "text-hashes.json");

type Corpus = { readonly cases: readonly { readonly hash: string; readonly case: TextCase }[] };

describe("the text corpus", () => {
  test("[text-corpus-hashes] every host gives the recorded layouts", async () => {
    expect(existsSync(CORPUS)).toBe(true);
    // The jobs of Windows and macOS build both hosts, and the one of ubuntu has WebAssembly alone.
    const wanted = Bun.env["CI"] !== undefined && process.platform !== "linux" ? 2 : 1;

    expect(TEXT_HOSTS.length).toBeGreaterThanOrEqual(wanted);

    for (const host of TEXT_HOSTS) {
      // SAFETY: the file is this test's own.
      const corpus = JSON.parse(readFileSync(CORPUS, "utf8")) as Corpus;
      const hashes = (await said(corpus.cases.map((each) => each.case), host)).map(fnv1a);

      if (Bun.env["SCX_UPDATE_TEXT_HASH"] === "1" && host === "native") {
        writeFileSync(CORPUS, `${JSON.stringify({ cases: corpus.cases.map((each, index) => ({ hash: hashes[index], case: each.case })) }, null, 1)}\n`);
      } else {
        expect(corpus.cases.flatMap((each, index) => (hashes[index] === each.hash ? [] : [`${host} differs:\n${shown(each.case)}`]))).toEqual([]);
      }

      console.log(`text corpus: ${corpus.cases.length} layouts on ${host}, ${process.platform}`);
    }
  }, TIMEOUT_MS);
});

afterAll(() => {
  console.log(`text rules ran on ${TEXT_HOSTS.join(" and ")}, ${PLAIN_STYLE.size_units} units`);
  assertShares("text rules", TEXTS);
  assertShares("text lines", LINES);
});
