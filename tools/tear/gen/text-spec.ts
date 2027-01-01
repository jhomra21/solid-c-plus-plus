/** A generated text with its style and line spec (tools/tear/README.md, "Phase 3 M1: generated texts"), and the labels its shares count. */

export type TextStyle = {
  /** 26.6 units: 1024 is 16 px. */
  readonly size_units: number;
  /** The face nearest to it comes first in the chain (../hosts/text.ts). */
  readonly weight: number;
  readonly direction: "auto" | "ltr" | "rtl";
};

export type LineSpec = {
  /** Null is no width. */
  readonly width: number | null;
  readonly wrap: "wrap" | "none";
  readonly align: "start" | "end" | "left" | "right" | "center";
  readonly overflow: "clip" | "ellipsis";
  /** 0 is no cap. */
  readonly max_lines: number;
  /** 0 is the face's own height. */
  readonly line_height: number;
};

export type TextCase = { readonly text: string; readonly style: TextStyle; readonly spec: LineSpec };

export const PLAIN_STYLE: TextStyle = { size_units: 1024, weight: 400, direction: "auto" };
export const PLAIN_SPEC: LineSpec = { width: null, wrap: "wrap", align: "start", overflow: "clip", max_lines: 0, line_height: 0 };

const named = (names: string, first: number): (readonly [string, number])[] => names.split(" ").map((name, index) => [name, first + index]);

/** Every control of UAX #9. */
export const BIDI_CONTROLS: readonly (readonly [string, number])[] = [...named("LRM RLM", 0x200E), ["ALM", 0x61C], ...named("LRE RLE PDF LRO RLO", 0x202A), ...named("LRI RLI FSI PDI", 0x2066)];

/** Every hard break. */
export const HARD_BREAKS: readonly (readonly [string, string])[] = [
  ["LF", "\n"], ["CRLF", "\r\n"], ["CR", "\r"], ["VT", "\v"], ["FF", "\f"], ["NEL", "\u0085"], ["LS", "\u2028"], ["PS", "\u2029"],
];

/** Characters older than the oldest Unicode version of the engine's libraries and of Bun's segmenter, so no oracle knows one the engine does not. */
export const LETTERS = {
  latin: "abcdefgijlmnoprstuvwyAVTWfi",
  hebrew: "\u05D0\u05D1\u05D2\u05D3\u05D4\u05D5\u05DC\u05DE\u05DD\u05E9\u05EA",
  arabic: "\u0627\u0628\u062A\u062C\u062F\u0631\u0633\u0644\u0645\u0646\u0647\u064A",
  cjk: "\u65E5\u672C\u8A9E\u3042\u30AB\u30C3\u30FC\u3001\u3002\uAC00\uD55C",
  other: "\u0E01\u0E32\u0E19\u0915\u0937\u03B1\u0436\u0561",
} as const;

export type Script = keyof typeof LETTERS;

export const DIGITS = "0123456789\u0663\u0664\u06F5";
export const PUNCTUATION = "()[]<>-/.,:;!?%$+\u201C\u201D\u2026\u2014\u00AD\u200B\u2060\u00A0\u200D";
export const SPACES = " \t\u3000\u2003";
export const MARKS = "\u0301\u0325\u0308\u05B0\u05BC\u0651\u064E";

export const EMOJI: readonly string[] = [
  "\u{1F600}", "\u{1F44D}\u{1F3FD}", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", "\u{1F1EB}\u{1F1F7}", "\u{1F1EB}\u{1F1F7}\u{1F1E9}", "\u2708\uFE0F", "1\uFE0F\u20E3", "\u{1F3F4}\u{E0067}\u{E0062}\u{E007F}", "\u{1F3F4}",
];

const LONG_WORD = /[^\s\u0085\u200B\u3000-\u30FF\uAC00-\uD7AF\u65E5\u672C\u8A9E-]{20}/u;

const TEXT_TESTS: readonly (readonly [string, RegExp])[] = [
  ["latin", /[a-z]/iu],
  ["hebrew", /[\u05D0-\u05EA]/u],
  ["arabic", /[\u0627-\u064A]/u],
  ["cjk", /[\u3001-\u30FF\u65E5\u672C\u8A9E\uAC00-\uD7AF]/u],
  ["other-script", /[\u0E01\u0915\u0937\u03B1\u0436\u0561]/u],
  ["digits", /[0-9\u0660-\u06F9]/u],
  ["marks", /[\u0300-\u036F\u05B0-\u05BC\u064B-\u0652]/u],
  ["emoji-sequence", /\uFE0F|\u{1F468}\u200D|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u{E007F}/u],
  ["long-word", LONG_WORD],
  ["white-space-only", /^\s+$/u],
  ["empty", /^$/u],
  ["two-directions", /(?=[^]*[a-z])[^]*[\u05D0-\u064A]/iu],
];

/** The labels of a text, and of the style and the spec it is laid out with. */
export function textLabels({ text, style, spec }: TextCase): readonly string[] {
  return [
    ...TEXT_TESTS.flatMap(([name, test]) => (test.test(text) ? [`text:${name}`] : [])),
    ...BIDI_CONTROLS.flatMap(([name, point]) => (text.includes(String.fromCodePoint(point)) ? [`bidi:${name}`] : [])),
    ...HARD_BREAKS.flatMap(([name, text_]) => (text.replaceAll(text_ === "\r\n" ? "" : "\r\n", "").includes(text_) ? [`break:${name}`] : [])),
    `direction:${style.direction}`,
    `width:${widthClass(spec.width)}`,
    `wrap:${spec.wrap}`,
    `align:${spec.align}`,
    ...(spec.overflow === "ellipsis" ? ["ellipsis"] : []),
    ...(spec.max_lines > 0 ? ["cap"] : []),
    ...(spec.line_height > 0 ? ["line-height"] : []),
  ];
}

function widthClass(width: number | null): string {
  if (width === null) return "none";

  if (width === 0) return "0";

  return width >= 2000 ? "past-the-text" : "some";
}

/** Plain ASCII as it is, and everything else as \u{...}. */
export function escaped(text: string): string {
  return [...text].map((each) => (/^[ -~]$/u.test(each) ? each : `\\u{${each.codePointAt(0)?.toString(16).toUpperCase() ?? ""}}`)).join("");
}

export const shown = ({ text, style, spec }: TextCase): string => `text: "${escaped(text)}"\nstyle: ${JSON.stringify(style)}\nspec: ${JSON.stringify(spec)}`;
