/** What must come out the same in Bun and in our V8 (rows 32 and 33): the tests of both run these. */
import { answer } from "../core/answers/answer.ts";
import { fold } from "../core/fold.ts";
import { prepare, rank } from "../core/match.ts";
import { emptyUsage } from "../core/usage.ts";

export const FOLDED: readonly (readonly [string, string])[] = [
  ["Éditeur", "editeur"],
  ["ÅNGSTRÖM", "angstrom"],
  ["Tiếng Việt", "tieng viet"],
  ["Łódź", "lodz"],
  ["Straße", "strasse"],
  ["İstanbul", "istanbul"],
  ["ΕΛΛΗΝΙΚΆ", "ελληνικα"],
  ["ΟΔΟΣ οδός", "οδοσ οδοσ"],
  ["МУЗЫКА", "музыка"],
  ["ЁЖИК", "ежик"],
];

const NOW = { instant: Date.UTC(2027, 6, 1, 12), offset: 120 };

/** One of every kind of answer: the text, and what is shown. */
export const ANSWERED: readonly (readonly [string, string])[] = [
  ["2+3*4", "14"],
  ["0.1+0.2-0.3", "0"],
  ["1234*1000", "1,234,000"],
  ["sqrt(2)^2-2", "0"],
  ["10 km to mi", "6.21371192237 mi"],
  ["100 c to f", "212 °F"],
  ["1 GiB to MB", "1,073.741824 MB"],
  ["time in tokyo", "21:00 in Tokyo"],
  ["3pm pst in tokyo", "07:00 tomorrow in Tokyo (15:00 in Los Angeles)"],
  ["9:30 berlin to ny", "03:30 in New York (09:30 in Berlin)"],
];

/** Names that a text with no accent and no capital has to find. */
export const FOUND: readonly (readonly [string, string])[] = [
  ["edi", "Éditeur de texte"],
  ["муз", "Музыка"],
  ["καλα", "Καλάθι"],
];

export type Results = { readonly folded: readonly string[]; readonly answered: readonly string[]; readonly found: readonly string[] };

export function results(): Results {
  const index = prepare(FOUND.map(([, name]) => ({ id: name, name, alternates: [] })));

  return {
    folded: FOLDED.map(([text]) => fold(text)),
    answered: ANSWERED.map(([text]) => answer(text, NOW)?.shown ?? "no answer"),
    found: FOUND.map(([typed]) => rank(index, typed, emptyUsage(), 0)[0]?.app.name ?? "not found"),
  };
}

export const EXPECTED: Results = {
  folded: FOLDED.map(([, folded]) => folded),
  answered: ANSWERED.map(([, shown]) => shown),
  found: FOUND.map(([, name]) => name),
};
