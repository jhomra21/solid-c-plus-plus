import { gen } from "@anomaly/tear/pbt";

import { BIDI_CONTROLS, DIGITS, EMOJI, HARD_BREAKS, LETTERS, MARKS, PUNCTUATION, SPACES } from "./text-spec.ts";

import type { Gen } from "@anomaly/tear/pbt";
import type { LineSpec, Script, TextCase, TextStyle } from "./text-spec.ts";

/** Texts are lists of pieces, so a failure shrinks to the few pieces it needs. The first choice of each list is the simplest. */

const oneOf = (characters: string): Gen<string> => gen.constantFrom<string>(...characters);
const word = (script: Script, minLength: number, maxLength: number): Gen<string> => gen.stringOf(oneOf(LETTERS[script]), { minLength, maxLength });

const LETTER = gen.oneOf(oneOf(LETTERS.latin), oneOf(LETTERS.hebrew), oneOf(LETTERS.arabic));

const PIECE: Gen<string> = gen.frequency([
  [14, word("latin", 1, 7)],
  [20, gen.constant(" ")],
  [8, word("hebrew", 1, 6)],
  [8, word("arabic", 1, 6)],
  [4, word("cjk", 1, 5)],
  [3, word("other", 1, 4)],
  [7, gen.stringOf(oneOf(DIGITS), { minLength: 1, maxLength: 4 })],
  [8, oneOf(PUNCTUATION)],
  [4, gen.stringOf(oneOf(SPACES), { minLength: 1, maxLength: 3 })],
  [20, gen.constantFrom<string>(...BIDI_CONTROLS.map(([, point]) => String.fromCodePoint(point)))],
  [9, gen.constantFrom<string>(...HARD_BREAKS.map(([, text]) => text))],
  [7, gen.tuple(LETTER, gen.stringOf(oneOf(MARKS), { minLength: 1, maxLength: 3 })).map(([base, marks]) => base + marks)],
  [7, gen.constantFrom<string>(...EMOJI)],
  [2, word("latin", 20, 40)],
  [1, word("hebrew", 20, 40)],
  [1, word("arabic", 20, 40)],
]);

const WHITE_SPACE: Gen<string> = gen.stringOf(gen.oneOf(oneOf(SPACES), gen.constantFrom<string>(...HARD_BREAKS.map(([, text]) => text))), { minLength: 1, maxLength: 6 });

export const textGen: Gen<string> = gen.frequency([
  [4, gen.array(PIECE, { minLength: 1, maxLength: 5 }).map((pieces) => pieces.join(""))],
  [14, gen.array(PIECE, { minLength: 10, maxLength: 24 }).map((pieces) => pieces.join(""))],
  [1, WHITE_SPACE],
  [1, gen.constant("")],
]);

export const styleGen: Gen<TextStyle> = gen.record({
  size_units: gen.constantFrom<number>(1024, 640, 853, 1601),
  weight: gen.constantFrom<number>(400, 401, 402),
  direction: gen.constantFrom<TextStyle["direction"]>("auto", "auto", "ltr", "rtl"),
});

/** Widths of a few clusters and of a few words, and the ends. */
export const widthGen: Gen<number | null> = gen.frequency([
  [3, gen.int({ min: 1, max: 60 })],
  [8, gen.int({ min: 40, max: 400 })],
  [2, gen.constant(0)],
  [1, gen.constant(4000)],
  [2, gen.constant(null)],
]);

export const specGen: Gen<LineSpec> = gen.record({
  width: widthGen,
  wrap: gen.constantFrom<LineSpec["wrap"]>("wrap", "wrap", "wrap", "none"),
  align: gen.constantFrom<LineSpec["align"]>("start", "end", "left", "right", "center"),
  overflow: gen.constantFrom<LineSpec["overflow"]>("clip", "clip", "ellipsis"),
  max_lines: gen.constantFrom<number>(0, 0, 1, 2, 3),
  line_height: gen.constantFrom<number>(0, 0, 20, 7),
});

export const textCaseGen: Gen<TextCase> = gen.record({ text: textGen, style: styleGen, spec: specGen });
