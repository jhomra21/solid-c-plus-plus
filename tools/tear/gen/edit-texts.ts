/**
 * The pieces that the texts of the edit model's tests are made of. On every text made of them `Intl.Segmenter` and the engine find the
 * same clusters and words: `[segmenters-agree]` in tools/e2e/edit.test.ts. What is left out for that reason: Chinese, Japanese, Korean and Thai,
 * whose words ICU finds in a dictionary and the engine by the rules of UAX #29 alone; and "'", for which see HEBREW_QUOTE.
 */
export const LETTERS = ["a", "b", "c", "e", "x", "7", "é", "ß", "\u{1D4B3}", "ש", "ל", "ع", "ن"] as const;

/** A mark alone joins what is before it. */
export const MARKS = ["\u0301", "\u0308", "\u05B8", "\u064E", "\u0323"] as const;

export const SPACES = [" ", " ", " ", "\t", ", ", ".", "’", "_", "-"] as const;

/** Whole emoji and their parts: a skin tone, a joiner, an emoji style and the two halves of a flag. And a sign in the form that a variation selector chose. */
export const SYMBOLS = ["👍", "👍🏽", "👩‍👩‍👧", "❤️", "🇪🇸", "1️⃣", "\u{1F3FD}", "\u200D", "\uFE0F", "🇪", "🇸", "\u2229\uFE00"] as const;

/** One word by UAX #29 (WB6 and WB7), and to `Intl.Segmenter`. libunibreak 8.0.1 breaks it after the quote. No conformance case has it. */
export const HEBREW_QUOTE = "ש'a";

/** Line breaks in every form, and controls that are removed. */
export const BREAKS = ["\n", "\r\n", "\r", "\u0085", "\u2028", "\u2029", "\u0000", "\u0007", "\u007F"] as const;

/**
 * Tear sends each action to the model's process as one line of JSON, and on macOS and Linux reads it with node:readline, which also ends
 * a line at U+2028 and U+2029 (tear 0.4.0). So an action has their names, and `joined` makes the characters.
 */
export const named = (piece: string): string => piece.replaceAll("\u2028", "<LS>").replaceAll("\u2029", "<PS>");

export const joined = (pieces: readonly string[]): string => pieces.join("").replaceAll("<LS>", "\u2028").replaceAll("<PS>", "\u2029");
