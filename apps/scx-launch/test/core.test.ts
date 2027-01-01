/** The table rules of the failure list (apps/scx-launch/README.md): each test's title is the name in brackets there. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { answer } from "../core/answers/answer.ts";
import { UNITS, unitNamed } from "../core/answers/units.ts";
import { instantOf, zoneNamed } from "../core/answers/zones.ts";
import { prepare, rank } from "../core/match.ts";
import { emptyUsage, learnedChoice, MAX_APPS, MAX_PAIRS, openScores, parseUsage, recordOpen, serializeUsage } from "../core/usage.ts";
import { planted } from "./plants.ts";

const NOW = { instant: Date.UTC(2027, 0, 15, 23), offset: 0 };

const shown = (text: string): string | null => answer(text, NOW)?.shown ?? null;

const apps = (...names: readonly string[]) => prepare(names.map((name) => ({ id: name, name, alternates: [] })));

test("[learned-needs-two]", () => {
  const index = apps("Terminal", "Text Editor");
  let usage = emptyUsage();
  const first = (): string | undefined => rank(index, "te", usage, 0)[0]?.app.name;

  const open = (id: string): void => {
    usage = recordOpen(usage, "te", id, 0);
  };

  open("Text Editor");
  expect(learnedChoice(usage, "te"), "one opening teaches nothing").toBeUndefined();
  open("Text Editor");
  expect(first()).toBe("Text Editor");
  open("Terminal");
  expect(learnedChoice(usage, "TE "), "one other opening changes nothing").toBe("Text Editor");
  open("Terminal");
  expect(first()).toBe("Terminal");
});

test("[unit-values]", () => {
  const published: readonly (readonly [string, string])[] = [
    ["1 in to cm", "2.54 cm"],
    ["1 mi to m", "1,609.344 m"],
    ["1 nmi to m", "1,852 m"],
    ["1 lb to g", "453.59237 g"],
    ["1 oz to g", "28.349523125 g"],
    ["1 stone to lb", "14 lb"],
    ["1 ton to lb", "2,000 lb"],
    ["1 long ton to lb", "2,240 lb"],
    ["100 c to f", "212 °F"],
    ["-40 f to c", "-40 °C"],
    ["0 c to k", "273.15 K"],
    ["1 gal to l", "3.785411784 L"],
    ["1 uk gal to l", "4.54609 L"],
    ["1 gal to fl oz", "128 fl oz"],
    ["1 uk gal to uk fl oz", "160 uk fl oz"],
    ["1 cup to tbsp", "16 tbsp"],
    ["1 tbsp to tsp", "3 tsp"],
    ["1 acre to sq ft", "43,560 ft²"],
    ["1 ha to m2", "10,000 m²"],
    ["36 km/h to m/s", "10 m/s"],
    ["1 kn to km/h", "1.852 km/h"],
    ["1 day to s", "86,400 s"],
    ["1 year to days", "365.25 days"],
    ["1 byte to bit", "8 bit"],
    ["1 GiB to MB", "1,073.741824 MB"],
  ];

  expect(published.map(([question]) => shown(question))).toEqual(published.map(([, value]) => value));
});

test("[unit-names]", () => {
  const wrong: string[] = [];

  for (const unit of UNITS) {
    for (const name of unit.cased) if (unitNamed(name) !== unit) wrong.push(`${name} is not ${unit.symbol}`);

    // A word may also be a cased name of another unit: "Mb" is megabits though "mb" is megabytes.
    for (const name of unit.words) if (unitNamed(name) !== unit) wrong.push(`${name} is not ${unit.symbol}`);
  }

  expect(wrong).toEqual([]);
  expect(shown("5 in in cm")).toBe("12.7 cm");
  expect(shown("5 in to cm")).toBe("12.7 cm");
  expect(["10 Mb to MB", "10 MB to Mb", "8 mb to Mbit", "8 kb to kbit", "8 Kb to KB", "8 gb to Gbit"].map(shown)).toEqual([
    "1.25 MB",
    "80 Mbit",
    "64 Mbit",
    "64 kbit",
    "1 kB",
    "64 Gbit",
  ]);
  expect(shown("5 km to kg"), "kinds differ").toBeNull();
});

test("[answer-not-app]", () => {
  const names = ["1Password", "7-Zip", "360", "pi", "e", "3D Builder", "7 Days to Die", "Paint 3D", "Final Cut Pro", "Time Machine", "TV", "2048", "1,234", "-5", "(5)", "in", "Log in to Steam", "Zoom", "5 in", "to do"];

  expect(names.filter((name) => answer(name, NOW) !== null)).toEqual([]);
});

const nested = (levels: number): string => `${"(".repeat(levels)}1+1${")".repeat(levels)}`;

test("[answer-limits]", () => {
  expect(shown(nested(64))).toBe("2");
  expect(shown(nested(65))).toBeNull();
  expect(shown(`${"-".repeat(997)}1+1`)).toBeNull();
  expect(shown(`1${"+1".repeat(499)}`), "999 characters").toBe("500");
  expect(shown(`1${"+1".repeat(500)}`), "1001 characters").toBeNull();
  expect(shown("2^1023/2^1022")).toBe("2");
  // None of these may take the time or memory their value would need; the test's own timeout is the bound.
  expect(["9^9^9", "2^4096", "10^100000000", "(9^999)^999", `9${"^9".repeat(400)}`].map(shown)).toEqual([null, null, null, null, null]);
});

test("[exact-limit]", () => {
  // Taking 1 away from a product close to 1 leaves something only while the product is exact: 3^646 has 1,024 bits and
  // 3^647 has more.
  expect(shown("(1+3^-400)*(1+3^-246)-1"), "the largest exact value").not.toBe("0");
  expect(shown("(1+3^-400)*(1+3^-247)-1"), "one past it").toBe("0");
  // Past the limit the answer goes on in doubles.
  expect(shown("1.005^360")).toBe("6.02257521226");
  expect(shown("ln(3^-640)"), "the double of a small exact value is not 0").toBe("-703.111864748");
  expect(["3^-660", "2^-2000", "0.5^5000"].map(shown), "too small for a double is no answer").toEqual([null, null, null]);
});

test("[exact-work]", () => {
  const after = (terms: number): string | null => shown(`0${"+2^-900-2^-900".repeat(terms)}+(2^900+1)-2^900`);

  expect(after(1), "within the allowance").toBe("1");
  expect(after(10), "past it, in doubles").toBe("0");
  // The next question has the whole allowance again.
  expect(after(1)).toBe("1");
});

test("[math-no-answer]", () => {
  const questions = ["1/0", "0^-1", "1/(2-2)", "sqrt(-1)", "ln(0)", "log(-1)", "tan(pi/2)", "e^10000", "2^0.5^-20", "(-8)^0.5"];

  expect(questions.map(shown)).toEqual(questions.map(() => null));
});

test("[answer-copy]", () => {
  const cases: readonly (readonly [string, string, string])[] = [
    ["1000*1000", "1,000,000", "1000000"],
    ["-1234.5*2", "-2,469", "-2469"],
    ["1,000+1", "1,001", "1001"],
    ["5 km to m", "5,000 m", "5000"],
    ["200+10%", "220", "220"],
    ["time in utc", "23:00 in UTC", "23:00"],
  ];

  expect(cases.map(([question]) => [answer(question, NOW)?.shown, answer(question, NOW)?.copy])).toEqual(cases.map(([, value, copy]) => [value, copy]));
});

test("[fold-decomposed]", () => {
  const pairs: readonly (readonly [string, string])[] = [
    ["\u00c9diteur", "E\u0301diteur"],
    ["\u0419\u043e\u0433\u0430", "\u0418\u0306\u043e\u0433\u0430"],
    ["Vi\u1ec7t", "Vie\u0323\u0302t"],
    ["\u0386\u03bb\u03c6\u03b1", "\u0391\u0301\u03bb\u03c6\u03b1"],
    ["\ud55c\uae00", "\u1112\u1161\u11ab\u1100\u1173\u11af"],
  ];

  for (const [composed, decomposed] of pairs) {
    expect(rank(apps(decomposed), composed, emptyUsage(), 0)[0]?.level, `composed text, ${composed}`).toBe(1);
    expect(rank(apps(composed), decomposed, emptyUsage(), 0)[0]?.level, `decomposed text, ${composed}`).toBe(1);
  }
});

/** String functions that our V8 answers for ASCII only, or not at all (design E6). */
const MISSING = /\.(?:normalize|toLowerCase|toUpperCase|localeCompare|toLocale\w*)\(|\\[pP]\{|\bIntl\./u;

test("[no-missing-functions]", () => {
  const core = resolve(import.meta.dir, "..", "core");
  const files = [...new Bun.Glob("**/*.ts").scanSync(core)];

  const found = files.filter((file) => {
    const path = resolve(core, file);

    return MISSING.test(planted(path, readFileSync(path, "utf8")));
  });

  expect(files.length).toBeGreaterThan(8);
  expect(found).toEqual([]);
});

const STORED = serializeUsage(recordOpen(recordOpen(emptyUsage(), "a\tb\\", "id\n\r1", 5), "a\tb\\", "id\n\r1", 9));

test("[usage-damaged]", () => {
  const round = parseUsage(STORED);

  expect(round.ok && serializeUsage(round.state)).toBe(STORED);
  expect(round.ok && learnedChoice(round.state, "a\tb\\")).toBe("id\n\r1");
  const header = "scx-launch-usage 1\n";

  const damaged = [
    "",
    "{}",
    "scx-launch-usage 2\n",
    header.trimEnd(),
    `${header}x\t1\n`,
    `${header}a\tid\t1\n`,
    `${header}a\tid\t1\t0\t0\n`,
    `${header}a\tid\tNaN\t0\n`,
    `${header}a\tid\tInfinity\t0\n`,
    `${header}a\tid\t-1\t0\n`,
    `${header}a\tid\t1e10\t0\n`,
    `${header}a\tid\t1\t\n`,
    `${header}a\tid\\x\t1\t0\n`,
    `${header}a\tid\t1\t0\na\tid\t1\t0\n`,
    `${header}\n`,
  ];

  expect(damaged.filter((text) => parseUsage(text).ok)).toEqual([]);

  // A file cut anywhere gives an error, or, at the end of a line, the records before the cut.
  for (let length = 0; length < STORED.length; length += 1) {
    const cut = STORED.slice(0, length);

    expect(parseUsage(cut).ok, `cut at ${length}`).toBe(cut.endsWith("\n"));
  }
});

test("[usage-caps]", () => {
  let usage = emptyUsage();

  for (let index = 0; index < MAX_PAIRS + 100; index += 1) usage = recordOpen(usage, `text ${index}`, `app ${index}`, index);
  expect([usage.apps.length, usage.pairs.length, usage.texts.length]).toEqual([MAX_APPS, MAX_PAIRS, MAX_PAIRS]);
  usage = recordOpen(recordOpen(usage, "new", "fresh", 10_000), "new", "fresh", 10_001);
  expect(learnedChoice(usage, "new"), "a full table still learns").toBe("fresh");
  expect([usage.apps.length, usage.pairs.length]).toEqual([MAX_APPS, MAX_PAIRS]);
  expect(recordOpen(emptyUsage(), "x".repeat(65), "a", 0).pairs).toEqual([]);
});

test("[usage-clock-back]", () => {
  const day = 86_400_000;
  const usage = recordOpen(emptyUsage(), "a", "app", 100 * day);

  expect(openScores(usage, 10 * day).get("app")).toBe(1);
  expect(recordOpen(usage, "a", "app", 10 * day).apps[0]?.score).toBe(2);
  expect(openScores(usage, 110 * day).get("app")).toBe(0.5);
});

test("[zone-gap-and-overlap]", () => {
  const at = (zone: string, month: number, day: number, hour: number, minute: number): string => {
    const instant = instantOf(zone, Date.UTC(2027, month - 1, day, hour, minute) / 1000);

    return instant === null ? "none" : new Date(instant * 1000).toISOString().slice(11, 16);
  };

  // New York: 2:00 does not exist on 14 March 2027, and 1:30 happens twice on 7 November.
  expect(at("America/New_York", 3, 14, 2, 30)).toBe("07:30");
  expect(at("America/New_York", 3, 14, 3, 30)).toBe("07:30");
  expect(at("America/New_York", 11, 7, 1, 30)).toBe("05:30");
  expect(at("Europe/London", 3, 28, 1, 30)).toBe("01:30");
  expect(at("Europe/London", 10, 31, 1, 30)).toBe("00:30");
  expect(at("Australia/Lord_Howe", 10, 3, 2, 15)).toBe("15:45");
});

test("[zone-day]", () => {
  const at = (hour: number, offset: number, text: string): string | undefined => answer(text, { instant: Date.UTC(2027, 0, 15, hour), offset })?.shown;

  expect(at(23, 0, "time in tokyo")).toBe("08:00 tomorrow in Tokyo");
  expect(at(2, 0, "time in honolulu")).toBe("16:00 yesterday in Honolulu");
  expect(at(12, 0, "time in auckland")).toBe("01:00 tomorrow in Auckland");
  expect(at(2, 0, "1am auckland to honolulu")).toContain("02:00 yesterday in Honolulu");
});

test("[zone-names]", () => {
  const meant: readonly (readonly [string, string])[] = [
    ["utc", "Etc/UTC"],
    ["gmt", "Etc/UTC"],
    ["est", "America/New_York"],
    ["cst", "America/Chicago"],
    ["mst", "America/Denver"],
    ["pst", "America/Los_Angeles"],
    ["hst", "Pacific/Honolulu"],
    ["bst", "Europe/London"],
    ["cet", "Europe/Paris"],
    ["eet", "Europe/Athens"],
    ["wet", "Europe/Lisbon"],
    ["ist", "Asia/Kolkata"],
    ["ast", "America/Halifax"],
    ["gst", "Asia/Dubai"],
    ["ny", "America/New_York"],
    ["San  Francisco", "America/Los_Angeles"],
    ["new york", "America/New_York"],
    // The zone and its old name end in the same city and are the same clock.
    ["Buenos Aires", "America/Buenos_Aires"],
    ["europe/london", "Europe/London"],
    ["Bombay", "none"],
  ];

  expect(meant.map(([name]) => zoneNamed(name) ?? "none")).toEqual(meant.map(([, id]) => id));
  expect(shown("3pm pst in london"), "the answer names the city").toContain("(15:00 in Los Angeles)");
});
