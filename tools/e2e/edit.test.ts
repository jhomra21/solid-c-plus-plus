/**
 * End-to-end test of the edit model (Phase 3 M7, plans/phase-3-design.md, 4.5): the real scx::edit::EditState, driven one operation at a
 * time by scx-edit-cli, natively and built for WebAssembly.
 *
 * Ways it can fail, written before the code (D-18). Rows 1 to 14 and 10b are the design's. The rules are in
 * tools/tear/models/edit.tear.ts; how those can prove nothing is in tools/tear/README.md.
 *
 * The design's list:
 *
 *  1. A command leaves text or selection different from the reference model. [rule:edit-matches-model]
 *  2. Undo or redo loses or invents text. [rule:undo-redo-roundtrip]
 *  3. Typing does not join one undo step, or joins across a paste, a caret move, a blur or another kind of edit; or an echo of the app
 *     between two letters splits the step. [undo-grouping]
 *  4. The history passes 128 steps or 1 MiB, or drops the newest step. [history-bounds]
 *  5. The text becomes invalid UTF-8 or passes a limit. [rule:text-always-valid]
 *  6. `max_length` counts bytes or scalars. [max-length-utf16]
 *  7. The preedit enters the text. [rule:composition-never-in-text]
 *  8. A commit is not one undo step together with the selection it replaced, or a cancel leaves the deleted selection deleted with no
 *     undo step. [composition-undo]
 *  9. A value echo moves the caret or clears undo. [rule:value-echo-is-noop]
 * 10. A stale value is applied. [rule:stale-value-ignored]
 * 10b. The app's second write is ignored because its first one raised `seq`. [rule:app-write-lands]
 * 11. The caret after a transform is wrong: a change before it, after it, around it, or of everything. [caret-through-diff]
 * 12. Backspace after a combining mark, on an emoji family, a flag or a line break takes too much or too little. [backspace-units]
 * 13. A single-line field keeps a newline; NUL or another control survives; CR LF becomes two breaks. [insert-cleaning]
 * 14. A command on empty text or at an end reads outside it. [edge-commands]
 *
 * Text and limits:
 *
 * 15. A cut at a limit splits a cluster or a surrogate pair; or an insert of which nothing fits still deletes the selection.
 *     [cut-at-cluster]
 * 16. A limit lowered below the present text cuts the text behind the app's back, lets it grow, or refuses a deletion.
 *     [limits-lowered]
 * 17. Invalid UTF-8 gets into the text, or the U+FFFD that replaces a byte is longer than it and passes the limit. [invalid-utf8]
 * 18. An edit joins the text on its two sides into one cluster and the caret stays inside it. [caret-after-join]
 * 19. A read-only field takes an edit, or refuses to move the caret or the app's value. [read-only]
 *
 * Undo:
 *
 * 20. One step larger than the whole budget is dropped, or keeps older steps alive beside it. [history-large-step]
 * 21. Undo after the app replaced the text brings back what the app refused, or writes at offsets of the old text.
 *     [value-clears-history]
 *
 * Input methods:
 *
 * 22. The offsets of a preedit are past its end, inside a character or reversed; clauses overlap or are empty. [ime-wild-offsets]
 * 23. `replace_before` or `replace_after` is larger than the text or ends inside a character, or the selection is deleted as well.
 *     [ime-replacement]
 * 24. A commit with no preedit before it does not replace the selection, or an empty commit or preedit deletes it.
 *     [ime-commit-without-preedit]
 * 25. A field at its limit cuts the preedit while it is composed, or its commit passes the limit. [composition-at-limit]
 * 26. A preedit without end grows the memory; or it is cut and its string still holds the memory of all that was sent. [preedit-bounded]
 * 27. A caret move, a typed letter, `set_selection`, undo, a value or `read_only` during a composition loses the preedit, leaves it at a
 *     place that has moved, or keeps it. [composition-interrupted]
 *
 * The value protocol:
 *
 * 28. One of the 13 cases of 4.5.4 that the edit model decides goes another way. [value-protocol]
 * 29. `seq` wraps around and every later value is stale. [seq-wraps]
 * 30. `Change` or `seq` says that something changed when nothing did, or the reverse, so an `input` event is lost or sent twice.
 *     [change-flags]
 *
 * Movement and commands:
 *
 * 31. The Navigator gives a caret past the end or inside a cluster, and it is taken. [navigator-wild]
 * 32. Up and Down forget their column over a short line, or keep it after another movement. [goal-column]
 * 33. In right-to-left text, Left goes right, by letter, by word or out of a selection. [right-to-left]
 * 34. Deleting by word, to the line's start or end or to the paragraph's end takes the wrong range, or does not take the break at the
 *     end. [delete-ranges]
 * 35. Transpose splits a cluster, crosses a line break or works at the start of the text. [transpose]
 * 36. A key has the wrong command, or one that it should leave to the app: Up in a single-line field, a letter with Alt. [key-bindings]
 * 37. Two rows of the table are for one key, so the order of the rows decides. [bindings-unique]
 *
 * All of it:
 *
 * 38. A letter in a text of 1 MiB copies or reads all of it. [key-cost]
 * 39. Native and WebAssembly give different results. [hosts-agree]
 * 40. The test program takes an operation it does not know, or a wrong member, and a test passes that tested nothing. [host-refuses]
 *
 * Found in review, each with a case that failed before its fix:
 *
 * 41. A call finishes the composition before it reads its input, and the input is a view of the field's own text: freed or changed memory.
 *     [input-views]
 * 42. A value that is the text once it is cleaned is cut by a limit that came later, and so is no echo. [echo-before-limits]
 * 43. The affinity of a caret that does not move is lost: Down from the end of a wrapped line starts on the next one, and a value that
 *     changes other text moves the caret to the next line. [affinity-kept]
 * 44. Backspace right after typing takes the variation selector and leaves its base, for any selector but the two of emoji. [backspace-units]
 * 45. A label of the tear model counts an insert that came to nothing by cleaning as one that a limit cut, so the cut is never reached and
 *     the share says it is. [cuts-are-cuts]
 *
 * That no file of the library includes the tree, the platform layer or the GPU is the lint rule `restrict-layer-includes`.
 */
import { afterAll, describe, expect, test } from "bun:test";

import { NamedKey } from "../../schema/generated/keys.ts";
import { bytesOf, cleaned, clusterCuts, labelsOf, next, opened, wordStops } from "../tear/gen/edit-checks.ts";
import { BREAKS, HEBREW_QUOTE, LETTERS, MARKS, SPACES, SYMBOLS } from "../tear/gen/edit-texts.ts";
import { EditProgram, startProgram, TARGET } from "./edit-cli.ts";

import type { Clause, Limits, Operation, Own, Seen } from "./edit-cli.ts";

const program = new EditProgram(TARGET);

afterAll(async () => {
  expect(await program.close()).toBe(0);
});

const MAX_BYTES = 1 << 20;
const MAX_STEPS = 128;
const ACUTE = "\u0301";
const DIAERESIS = "\u0308";
const FAMILY = "👩‍👩‍👧";

const type = (text: string): Operation => ({ op: "insert", text });
const typed = (text: string): Operation[] => [...text].map(type);
const paste = (text: string, times = 1): Operation => ({ op: "insert", text, times, pasted: true });
const run = (command: string): Operation => ({ op: "run", command });
const runs = (command: string, times: number): Operation[] => Array.from({ length: times }, () => run(command));
const select = (anchor: number, focus = anchor): Operation => ({ op: "select", anchor, focus });
const value = (text: string, seq = 0): Operation => ({ op: "value", text, seq });
const preedit = (text: string, more: Partial<Extract<Operation, { op: "ime" }>> = {}): Operation => ({ op: "ime", kind: "preedit", text, start: bytesOf(text), end: bytesOf(text), ...more });
const commit = (text: string, more: Partial<Extract<Operation, { op: "ime" }>> = {}): Operation => ({ op: "ime", kind: "commit", text, ...more });
const cancelIme: Operation = { op: "ime", kind: "cancel" };
const focusOn: Operation = { op: "focus", on: true };
const blur: Operation = { op: "focus", on: false };

/** The state after each operation on a new field, without that of the opening. */
async function session(limits: Limits & { readonly seq?: number }, operations: readonly Operation[]): Promise<Seen[]> {
  return (await program.run([{ op: "open", ...limits }, ...operations])).slice(1);
}

async function last(limits: Limits & { readonly seq?: number }, operations: readonly Operation[]): Promise<Seen> {
  const seen = (await session(limits, operations)).at(-1);

  if (seen === undefined) throw new Error("no operations");

  return seen;
}

/** The text with "|" at the caret, or "[" and "]" around the selection. */
function shown(seen: Seen): string {
  const bytes = Buffer.from(seen.text);
  const [start, end] = [Math.min(seen.anchor, seen.focus), Math.max(seen.anchor, seen.focus)];
  const part = (from: number, to?: number): string => bytes.subarray(from, to).toString();

  return start === end ? `${part(0, start)}|${part(start)}` : `${part(0, start)}[${part(start, end)}]${part(end)}`;
}

/** A field with the text and caret or selection that `marked` shows, and with no undo step. */
function at(marked: string): Operation[] {
  const text = marked.replaceAll(/[[\]|]/gu, "");
  const start = bytesOf(marked.split(/[[|]/u)[0] ?? "");
  const end = marked.includes("[") ? bytesOf((marked.split("]")[0] ?? "").replace("[", "")) : start;

  return [value(text), focusOn, select(start, end)];
}

async function after(marked: string, operations: readonly Operation[], limits: Limits = { multiline: true }): Promise<string> {
  return shown(await last(limits, [...at(marked), ...operations]));
}

/** Numbers that are the same in every run. */
function numbers(seed: number): (below: number) => number {
  let state = seed;

  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;

    return Math.floor((state / 2 ** 32) * below);
  };
}

const PIECES = [...LETTERS, ...LETTERS, ...MARKS, ...SPACES, ...SYMBOLS, ...BREAKS];

const textOf = (random: (below: number) => number, pieces: readonly string[], length: number): string => Array.from({ length }, () => pieces[random(pieces.length)] ?? "").join("");

describe("undo", () => {
  test("[undo-grouping] what is between two words decides whether they are one step", async () => {
    const table: readonly (readonly [string, readonly Operation[], number])[] = [
      ["nothing", [], 1],
      ["an echo of the app", [value("ab", 2)], 1],
      ["a stale value", [value("a", 1)], 1],
      ["a break and a tab", [run("insert_newline"), run("insert_tab")], 1],
      ["a click where the caret is", [select(2)], 1],
      ["a paste", [paste("-")], 3],
      ["a caret move", [run("move_left")], 2],
      ["a caret move there and back", [run("move_left"), run("move_right")], 2],
      ["a blur", [blur, focusOn], 2],
      ["a deletion", [run("delete_backward")], 3],
      ["a commit", [commit("-")], 3],
      ["a composition that was cancelled", [preedit("-"), cancelIme], 2],
      ["an undo and a redo", [run("undo"), run("redo")], 2],
    ];

    for (const [what, between, steps] of table) {
      expect((await last({ multiline: true }, [...typed("ab"), ...between, ...typed("cd")])).steps, what).toBe(steps);
    }

    const deletions: readonly (readonly [readonly string[], number])[] = [
      [["delete_backward", "delete_backward"], 1],
      [["delete_forward", "delete_forward"], 1],
      [["delete_word_backward", "delete_word_backward"], 1],
      [["delete_backward", "delete_forward"], 2],
      [["delete_backward", "delete_word_backward"], 2],
      [["transpose", "transpose"], 2],
    ];

    for (const [commands, steps] of deletions) {
      const seen = await session({}, [...at("one two| three four"), ...commands.map(run), run("undo")]);

      expect([commands, seen.at(-2)?.steps]).toEqual([commands, steps]);

      if (steps === 1) expect(shown(seen.at(-1) ?? never())).toBe("one two| three four");
    }
  });

  test("[history-bounds] 128 steps and one MiB, and the newest ones stay", async () => {
    const many = await session({}, [...Array.from({ length: 200 }, () => paste("ab")), ...runs("undo", 200), ...runs("redo", 200)]);

    expect(Math.max(...many.map(({ steps }) => steps))).toBe(MAX_STEPS);
    expect(many[199]?.history).toBe(2 * MAX_STEPS);
    expect(many[399]?.text).toBe("ab".repeat(200 - MAX_STEPS));
    expect(many[599]?.text).toBe("ab".repeat(200));

    // Each step is 200,000 bytes: five of them fit.
    const large = await session({}, Array.from({ length: 8 }, () => [paste("x", 200_000), run("select_all"), paste("")]).flat());

    for (const { steps, history } of large) expect(history <= MAX_BYTES || steps === 1).toBe(true);
    expect(large.at(-1)?.steps).toBe(5);

    // Typing that joins one step is counted too, and pushes the old ones out.
    const joined = await session({}, [paste("y", 600_000), run("select_all"), paste(""), { op: "insert", text: "z", times: 400_000 }, { op: "insert", text: "z", times: 400_000 }]);

    expect(joined.slice(-2).map(({ steps, history }) => [steps, history])).toEqual([[2, 1_000_000], [1, 800_000]]);
  });

  test("[history-large-step] a step larger than the budget is kept, alone", async () => {
    const seen = await session({}, [type("a"), paste("x", 700_000), run("select_all"), paste("y", 700_000), run("undo"), run("undo"), run("redo")]);

    expect(seen.map(({ steps }) => steps)).toEqual([1, 2, 2, 1, 1, 1, 1]);
    expect(seen[3]?.history).toBe(1_400_001);
    expect(seen.slice(3).map(({ text }) => `${text.length}${text[1]}`)).toEqual(["700000y", "700001x", "700001x", "700000y"]);
  });

  test("[value-clears-history] undo does not bring back what the app refused", async () => {
    const seen = await session({}, [...typed("abc1"), run("undo"), run("redo"), value("abc", 6), run("undo"), run("redo")]);

    expect(seen.slice(-3).map(({ text, steps }) => [text, steps])).toEqual([["abc", 0], ["abc", 0], ["abc", 0]]);
    // The undone step is gone as well.
    expect((await last({}, [...typed("ab"), run("undo"), value("x", 3), run("redo")])).text).toBe("x");
  });

  test("[composition-undo] a commit and the selection it replaced are one step, and a cancelled one gives the selection back by undo", async () => {
    const committed = await session({}, [...at("one [two] three"), preedit("に"), preedit("日"), commit("日本"), run("undo"), run("redo")]);

    expect(committed.slice(3).map(shown)).toEqual(["one | three", "one | three", "one 日本| three", "one [two] three", "one 日本| three"]);
    expect(committed.slice(3).map(({ steps }) => steps)).toEqual([1, 1, 1, 1, 1]);

    const cancelled = await session({}, [...at("one [two] three"), preedit("に"), cancelIme, run("undo")]);

    expect(cancelled.slice(3).map(shown)).toEqual(["one | three", "one | three", "one [two] three"]);
    // Two commits are two steps, and typing before and after them others.
    expect((await last({}, [type("a"), commit("b"), commit("c"), type("d")])).steps).toBe(4);
  });
});

function never(): never {
  throw new Error("no state");
}

describe("text and limits", () => {
  test("[max-length-utf16] max_utf16 counts UTF-16 units, as HTML does", async () => {
    const table: readonly (readonly [string, number, string])[] = [
      ["éééé", 4, "éééé"],
      ["ééééé", 4, "éééé"],
      ["日本語日本", 3, "日本語"],
      ["\u{1D4B3}\u{1D4B3}\u{1D4B3}", 4, "\u{1D4B3}\u{1D4B3}"],
      ["\u{1D4B3}\u{1D4B3}\u{1D4B3}", 5, "\u{1D4B3}\u{1D4B3}"],
      ["abc", 0, "abc"],
    ];

    for (const [text, max_utf16, left] of table) {
      for (const origin of [type, paste]) expect((await last({ max_utf16 }, [origin(text)])).text).toBe(left);
    }

    // The selection makes room, and nothing is taken out of the middle.
    expect(await after("ab[cd]e", [paste("éßö")], { max_utf16: 5 })).toBe("abéß|e");
    expect((await last({ max_utf16: 5 }, [value("éßöüäx")])).utf16).toBe(5);
  });

  test("[cut-at-cluster] a cut is between clusters, and an insert of which nothing fits leaves the selection", async () => {
    expect((await last({ max_utf16: 5 }, [paste(`ab${FAMILY}`)])).text).toBe("ab");
    expect((await last({ max_utf16: 3 }, [paste(`ae${ACUTE}${DIAERESIS}`)])).text).toBe("a");
    expect((await last({ max_bytes: 4 }, [paste("a日本")])).text).toBe("a日");
    expect((await last({}, [paste("x", MAX_BYTES - 1), paste("é"), paste("yz")])).bytes).toBe(MAX_BYTES);

    for (const operation of [type(FAMILY), paste(FAMILY), commit(FAMILY)]) {
      const seen = await last({ max_utf16: 3 }, [...at("a[b]c"), operation]);

      expect([shown(seen), seen.seq, seen.changed]).toEqual(["a[b]c", 0, [false, false, false]]);
    }
  });

  test("[limits-lowered] a text over a new limit stays, cannot grow and can be made shorter", async () => {
    const seen = await session({}, [...typed("abcdef"), { op: "limits", max_utf16: 3 }, type("g"), run("undo"), run("delete_backward"), type("g"), ...runs("delete_backward", 3), type("g"), type("h")]);

    expect(seen.slice(5).map(({ text }) => text)).toEqual(["abcdef", "abcdef", "abcdef", "abcdef", "abcde", "abcde", "abcd", "abc", "ab", "abg", "abg"]);
    // A limit that got wider keeps the history.
    expect((await last({ max_utf16: 3 }, [type("abc"), { op: "limits" }, run("undo")])).text).toBe("");
    // A field that becomes single-line has one line.
    expect(shown(await last({ multiline: true }, [...at("a\nb|"), { op: "limits" }]))).toBe("a b|");
    expect((await last({ max_bytes: 2 ** 32 - 1 }, [paste("x", MAX_BYTES + 5)])).bytes).toBe(MAX_BYTES);
  });

  test("[invalid-utf8] bytes that are not UTF-8 become U+FFFD as browsers decode them, and count with its length", async () => {
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const random = numbers(7);
    const edges = ["ff", "c0af", "e08080", "eda080", "f0808080", "f4908080", "e282", "f09f98", "61e28261", "c3", "80", "efbbbf61", "f09f9880"];
    // Lead and continuation bytes more often than chance would give them.
    const drawn = Array.from({ length: 300 }, () => Array.from({ length: 1 + random(9) }, () => [random(256), 0x80 + random(64), 0xc0 + random(56)][random(3)] ?? 0));
    const cases = [...edges, ...drawn.map((bytes) => Buffer.from(bytes).toString("hex"))];

    for (const multiline of [true, false]) {
      const inserts = await program.run(cases.flatMap((hex): Operation[] => [{ op: "open", multiline }, { op: "insert", hex, pasted: true }]));

      cases.forEach((hex, index) => expect([hex, inserts[2 * index + 1]?.text]).toEqual([hex, cleaned(decoder.decode(Buffer.from(hex, "hex")), multiline)]));
    }

    expect((await last({ max_bytes: 4 }, [{ op: "insert", hex: "ffff" }])).text).toBe("\uFFFD");
    expect((await last({}, [{ op: "value", hex: "61ff" }])).text).toBe("a\uFFFD");
    expect((await last({}, [{ op: "ime", kind: "preedit", hex: "ff" }])).composition?.text).toBe("\uFFFD");
  });

  test("[insert-cleaning] controls go, and every form of line break is one break or one space", async () => {
    const raw = "a\u0000b\u0007\u007Fc\td\r\ne\rf\ng\u0085h\u2028i\u2029j\r\n\r\nk\n\rl";

    for (const operation of [type(raw), paste(raw), commit(raw), value(raw)]) {
      expect((await last({ multiline: true }, [operation])).text).toBe("abc\td\ne\nf\ng\nh\ni\nj\n\nk\n\nl");
      expect((await last({}, [operation])).text).toBe("abc\td e f g h i j  k  l");
    }

    // Text of which nothing is left is no cut.
    for (const operation of [type("\u0000"), paste("\u0007"), type("")]) expect(await after("a[b]c", [operation])).toBe("a[b]c");
    expect(await after("a[b]c", [paste("")])).toBe("a|c");
  });

  test("[caret-after-join] the caret is never inside a cluster that an edit made", async () => {
    // A mark after a line break is a cluster of its own.
    expect(await after(`e[\n]${ACUTE}a`, [paste("")])).toBe(`e${ACUTE}|a`);
    expect(await after(`|${ACUTE}a`, [type("e")])).toBe(`e${ACUTE}|a`);
    expect(await after("🇪[x]🇸a", [run("delete_forward")])).toBe("🇪🇸|a");
    // A value that puts a mark after the caret.
    expect(await after("e|a", [value(`e${ACUTE}a`)])).toBe(`e${ACUTE}|a`);
    // Undo finds its place again.
    expect(await after(`e[\n]${ACUTE}a`, [paste(""), run("undo")])).toBe(`e[\n]${ACUTE}a`);
  });

  test("[read-only] a read-only field moves its caret and takes the app's value, and no edit", async () => {
    const limits: Limits = { read_only: true, multiline: true };
    const edits = [type("x"), paste("x"), paste(""), preedit("x"), commit("x"), ...["delete_backward", "delete_forward", "delete_word_backward", "delete_to_line_start", "insert_newline", "insert_tab", "transpose", "undo", "redo"].map(run)];

    for (const operation of edits) {
      const seen = await last(limits, [...at("a[b]c"), operation]);

      expect([operation, shown(seen), seen.composition, seen.seq, seen.changed]).toEqual([operation, "a[b]c", null, 0, [false, false, false]]);
    }

    expect(await after("a[b]c", [run("move_right"), run("select_right")], limits)).toBe("ab[c]");
    expect(await after("ab|c", [value("abcd")], limits)).toBe("ab|cd");
    // The undo steps are there again when the field is.
    expect((await last({}, [type("ab"), { op: "limits", read_only: true }, run("undo"), { op: "limits" }, run("undo")])).text).toBe("");
  });
});

describe("commands", () => {
  const ALL = [
    ...["left", "right", "word_left", "word_right", "up", "down", "line_start", "line_end", "paragraph_start", "paragraph_end", "doc_start", "doc_end"].flatMap((name) => [`move_${name}`, `select_${name}`]),
    ...["backward", "forward", "word_backward", "word_forward", "to_line_start", "to_line_end", "to_paragraph_end"].map((name) => `delete_${name}`),
    "select_all", "insert_newline", "insert_line_break", "insert_tab", "transpose", "copy", "cut", "paste", "undo", "redo", "cancel",
  ];

  test("[edge-commands] every command on empty text and at both ends", async () => {
    expect(ALL).toHaveLength(42);

    for (const limits of [{}, { multiline: true }]) {
      for (const command of ALL) {
        const empty = await last(limits, [run(command)]);

        expect([command, empty.text.trim()]).toEqual([command, ""]);

        for (const marked of [`|${FAMILY}`, `${FAMILY}|`, "|\n", "\n|", `[${FAMILY}]`]) {
          // The state is held against the reference, so that a wrong answer is seen and not only a crash.
          const operations: Operation[] = [{ op: "open", ...limits }, ...at(marked), run(command), run(command)];
          const model = operations.reduce((state, operation) => next(state, operation), opened({}));
          const seen = (await program.run(operations)).at(-1);

          expect([command, marked, seen?.text, seen?.focus]).toEqual([command, marked, model.text, bytesOf(model.text.slice(0, model.focus))]);
        }
      }
    }
  });

  test("[backspace-units] a cluster, or the mark that was just typed", async () => {
    const back = run("delete_backward");
    const word = `e${ACUTE}${DIAERESIS}`;

    // Not typed just now: the whole cluster.
    for (const cluster of [word, FAMILY, "🇪🇸", "👍🏽", "1️⃣", "한", "किं"]) expect(await after(`a${cluster}|`, [back])).toBe("a|");
    expect(await after("a\n|", [back])).toBe("a|");
    // Typed just now: the last code point, once.
    expect((await session({}, [...typed(word), back, back])).slice(-2).map(({ text }) => text)).toEqual([`e${ACUTE}`, ""]);
    expect((await last({}, [...typed("किं"), back])).text).toBe("कि");
    expect((await last({}, [...typed("ע\u05B8"), back])).text).toBe("ע");

    // So does what a variation selector chose, whichever of them it is.
    for (const chosen of ["\u2229\uFE00", "\u1820\u180B", "\u1820\u180F", "\u845B\u{E0100}", "\u845B\u{E01EF}"]) expect((await last({}, [type(`a${chosen}`), back])).text).toBe("a");

    // Symbols go whole, also typed.
    for (const symbol of [FAMILY, "🇪🇸", "👍🏽", "1️⃣", "❤️"]) expect((await last({}, [type(`a${symbol}`), back])).text).toBe("a");

    // Anything in between makes it old.
    for (const between of [[run("move_left"), run("move_right")], [blur, focusOn], [preedit("x"), cancelIme]]) {
      expect((await last({}, [...typed(`a${word}`), ...between, back])).text).toBe("a");
    }

    // Delete takes a cluster, always.
    expect(await after(`|${word}a`, [run("delete_forward")])).toBe("|a");
  });

  test("[delete-ranges] to a word, a line's ends and the paragraph's end, and the break at the edge", async () => {
    const table: readonly (readonly [string, string, string])[] = [
      ["one two| three", "delete_word_backward", "one | three"],
      ["one two | three", "delete_word_backward", "one | three"],
      ["one |two three", "delete_word_forward", "one |three"],
      ["one| two", "delete_word_forward", "one|two"],
      // A word ends inside the Spanish flag.
      [`🇸${DIAERESIS}|🇪🇸x`, "delete_word_forward", `🇸${DIAERESIS}|x`],
      [`🇸${DIAERESIS}🇪🇸|x`, "delete_word_backward", `🇸${DIAERESIS}|x`],
      ["one\ntwo thr|ee\nfour", "delete_to_line_start", "one\n|ee\nfour"],
      ["one\n|two", "delete_to_line_start", "one|two"],
      ["|one", "delete_to_line_start", "|one"],
      ["one\ntw|o three\nfour", "delete_to_line_end", "one\ntw|\nfour"],
      ["one|\ntwo", "delete_to_line_end", "one|two"],
      ["on|e two\nthree", "delete_to_paragraph_end", "on|\nthree"],
      ["one|\n\ntwo", "delete_to_paragraph_end", "one|\ntwo"],
      ["one|", "delete_to_paragraph_end", "one|"],
      ["o[ne t]wo", "delete_to_paragraph_end", "o|wo"],
      ["o[ne t]wo", "delete_word_backward", "o|wo"],
    ];

    for (const [from, command, to] of table) expect([from, command, await after(from, [run(command)])]).toEqual([from, command, to]);

    // Lines of four clusters: "one " | "two " | "six". A wrap has no break to take.
    const wrapped = (marked: string, command: string) => after(marked, [{ op: "view", columns: 4 }, run(command)]);

    expect(await wrapped("one tw|o six", "delete_to_line_start")).toBe("one |o six");
    expect(await wrapped("one |two six", "delete_to_line_start")).toBe("one |two six");
    expect(await wrapped("one t|wo six", "delete_to_line_end")).toBe("one t|six");
    expect(await wrapped("one t|wo six", "delete_to_paragraph_end")).toBe("one t|");
  });

  test("[transpose] swaps two clusters of one line", async () => {
    const table: readonly (readonly [string, string])[] = [
      ["ab|cd", "acb|d"],
      ["abcd|", "abdc|"],
      ["ab|\ncd", "ba|\ncd"],
      ["|ab", "|ab"],
      ["a|", "a|"],
      ["ab\n|cd", "ab\n|cd"],
      ["ab\nc|", "ab\nc|"],
      ["a[b]c", "a[b]c"],
      [`e${ACUTE}|${FAMILY}x`, `${FAMILY}e${ACUTE}|x`],
    ];

    for (const [from, to] of table) expect([from, await after(from, [run("transpose")])]).toEqual([from, to]);
    expect(await after("ab|cd", [run("transpose"), run("undo")])).toBe("ab|cd");
  });

  test("[goal-column] Up and Down keep their column over a short line, until another movement", async () => {
    const text = "abcdef|\nx\nghijkl";

    expect(await after(text, runs("move_down", 1))).toBe("abcdef\nx|\nghijkl");
    expect(await after(text, runs("move_down", 2))).toBe("abcdef\nx\nghijkl|");
    expect(await after("abcd|ef\nx\nghijkl", runs("move_down", 2))).toBe("abcdef\nx\nghij|kl");
    expect(await after("abcd|ef\nx\nghijkl", [run("move_down"), run("move_left"), run("move_down")])).toBe("abcdef\nx\n|ghijkl");

    for (const between of [[run("move_line_end")], [select(8)], [type("y")]]) {
      expect(await after("abcd|ef\nx\nghijkl", [run("move_down"), ...between, run("move_down")])).toMatch(/gh?\|/u);
    }

    // No line there: the end of the text. And out of a selection, from its near edge.
    expect(await after("ab|c", [run("move_down")])).toBe("abc|");
    expect(await after("ab|c", [run("move_up")])).toBe("|abc");
    expect(await after("abc\nd[ef\ngh]i\njkl", [run("move_up")])).toBe("a|bc\ndef\nghi\njkl");
    expect(await after("abc\nd[ef\ngh]i\njkl", [run("move_down")])).toBe("abc\ndef\nghi\njk|l");
    // The end of a line that wraps is not the start of the next one.
    expect(await after("|abcdefgh", [{ op: "view", columns: 3 }, run("move_line_end"), run("move_down")])).toBe("abcdef|gh");
    expect(await after("|abcdefgh", [{ op: "view", columns: 3 }, run("move_line_end"), run("move_line_start")])).toBe("|abcdefgh");
    // In a single-line field the keys are the app's.
    expect(await after("a[b]c", [run("move_up"), run("select_down")], {})).toBe("a[b]c");
  });

  test("[affinity-kept] a caret that stays where it is stays on its line", async () => {
    const selecting = (anchor: number, focus: number, upstream: boolean): Operation => ({ op: "select", anchor, focus, upstream });
    const wrapped = (text: string, operations: readonly Operation[]) => last({ multiline: true }, [{ op: "view", columns: 3 }, value(text), focusOn, ...operations]);

    // Lines: "abc", "de", "XYZ". Byte 3 is the end of the first one and the start of the second.
    const table: readonly (readonly [Operation, string, number, boolean])[] = [
      [selecting(1, 3, true), "move_down", 5, false],
      [selecting(1, 3, false), "move_down", 6, false],
      // The edge is the anchor, and only the focus has an affinity.
      [selecting(3, 1, true), "move_down", 6, false],
      [selecting(1, 3, true), "move_right", 3, true],
      [selecting(1, 3, false), "move_right", 3, false],
      [selecting(5, 3, true), "move_left", 3, true],
      [selecting(3, 1, true), "move_right", 3, false],
    ];

    for (const [chosen, command, focus, upstream] of table) {
      const seen = await wrapped("abcde\nXYZ", [chosen, run(command)]);

      expect([chosen, command, seen.anchor, seen.focus, seen.upstream]).toEqual([chosen, command, focus, focus, upstream]);
    }

    // A value: the affinity is that of the two letters at the caret.
    const values: readonly (readonly [string, number, boolean])[] = [
      ["abcdefX", 3, true],
      ["Xabcdef", 4, true],
      ["abXcdef", 4, true],
      ["abcdXef", 3, true],
      ["abcXdef", 4, false],
      ["abXdef", 3, false],
      ["abcXef", 3, false],
      ["", 0, false],
    ];

    for (const [written, focus, upstream] of values) {
      const seen = await wrapped("abcdef", [selecting(3, 3, true), value(written)]);

      expect([written, seen.focus, seen.upstream]).toEqual([written, focus, upstream]);
    }
  });

  test("[right-to-left] Left is forward in a right-to-left paragraph", async () => {
    const rtl: Operation = { op: "view", rtl: true };

    const table: readonly (readonly [string, string, string])[] = [
      ["של|ום עולם", "move_left", "שלו|ם עולם"],
      ["של|ום עולם", "move_right", "ש|לום עולם"],
      ["|שלום עולם", "move_word_left", "שלום |עולם"],
      ["שלום עולם|", "move_word_right", "שלום |עולם"],
      ["ש[לו]ם", "move_left", "שלו|ם"],
      ["ש[לו]ם", "move_right", "ש|לום"],
      ["ש[לו]ם", "select_left", "ש[לום]"],
    ];

    for (const [from, command, to] of table) expect([from, command, await after(from, [rtl, run(command)])]).toEqual([from, command, to]);
    expect(await after("a[bc]d", [run("move_left")])).toBe("a|bcd");
    expect(await after("a[bc]d", [run("move_right")])).toBe("abc|d");
    // Deletions follow the text and not the screen.
    expect(await after("שלום |עולם", [rtl, run("delete_word_backward")])).toBe("|עולם");
  });

  test("[navigator-wild] a caret that the layout makes up is mended", async () => {
    const text = `a${FAMILY}b`;
    const wild = (command: string, offset: number, upstream = false): Operation => ({ op: "run", command, wild: offset, upstream });

    for (const [offset, place] of [[4_294_967_295, `${text}|`], [3, `a|${FAMILY}b`], [18, `a|${FAMILY}b`], [19, `a${FAMILY}|b`]] as const) {
      for (const command of ["move_left", "move_right", "move_up", "move_down", "move_line_start", "move_line_end"]) {
        expect([command, offset, await after(`|${text}`, [wild(command, offset)])]).toEqual([command, offset, place]);
      }
    }

    expect(await after(`a${FAMILY}|b`, [wild("delete_to_line_start", 5)])).toBe("a|b");
    expect(await after("ab|c", [wild("delete_to_line_start", 3)])).toBe("ab|c");
    expect(await after("ab|c", [wild("delete_to_line_end", 0)])).toBe("ab|c");
    // A mended place is not the end of a line.
    expect((await last({}, [...at(`|${text}`), wild("move_right", 3, true)])).upstream).toBe(false);
  });
});

describe("input methods", () => {
  test("[ime-wild-offsets] the caret of a preedit is mended, and one bad clause drops them all", async () => {
    const shownBy = async (start: number, end: number, clauses: readonly Clause[]) => (await last({}, [preedit("日本", { start, end, clauses })])).composition;

    expect(await shownBy(3, 6, [])).toEqual({ text: "日本", at: 0, start: 3, end: 6, clauses: [] });
    expect(await shownBy(6, 3, [])).toMatchObject({ start: 3, end: 6 });
    expect(await shownBy(4, 5, [])).toMatchObject({ start: 3, end: 3 });
    expect(await shownBy(99, 4_294_967_295, [])).toMatchObject({ start: 6, end: 6 });

    const good: readonly Clause[] = [[0, 3, 0], [3, 6, 1]];

    expect((await shownBy(0, 0, good))?.clauses).toEqual(good);

    for (const bad of [[0, 0, 0], [3, 0, 0], [0, 4, 0], [1, 3, 0], [3, 9, 0], [0, 4_294_967_295, 0]]) {
      expect((await shownBy(0, 0, [bad]))?.clauses).toEqual([]);
      expect((await shownBy(0, 0, [[0, 3, 1], bad]))?.clauses).toEqual([]);
    }

    // Cleaning moves what is after it, so offsets of the text that was sent say nothing.
    expect((await last({}, [preedit("a\u0000b", { start: 1, end: 1, clauses: [[0, 1, 1]] })])).composition).toEqual({ text: "ab", at: 0, start: 2, end: 2, clauses: [] });
  });

  test("[ime-replacement] a range around the caret is replaced instead of the selection", async () => {
    expect(await after("one tow| x", [commit("two", { before: 3 })])).toBe("one two| x");
    expect(await after("one t|ow x", [commit("two", { before: 1, after: 2 })])).toBe("one two| x");
    expect(await after("[ab]cd", [commit("X", { after: 1 })])).toBe("abX|d");
    expect(await after("ab|cd", [commit("X", { before: 99, after: 4_294_967_295 })])).toBe("X|");
    expect(await after("日本|語", [commit("X", { before: 1, after: 1 })])).toBe("日X|");
    expect(await after("ab|cd", [commit("", { before: 1 })])).toBe("a|cd");

    // As one step, and so is a preedit that takes the range before its commit.
    const seen = await session({}, [...at("one tow| x"), preedit("tw", { before: 3 }), commit("two"), run("undo")]);

    expect(seen.slice(3).map(shown)).toEqual(["one | x", "one two| x", "one tow| x"]);
  });

  test("[ime-commit-without-preedit] a commit alone replaces the selection, and an empty one does nothing", async () => {
    expect(await after("a[b]c", [commit("日本")])).toBe("a日本|c");

    for (const operation of [commit(""), preedit(""), cancelIme, commit("\u0000")]) {
      const seen = await last({}, [...at("a[b]c"), operation]);

      expect([shown(seen), seen.seq, seen.steps, seen.composition, seen.changed]).toEqual(["a[b]c", 0, 0, null, [false, false, false]]);
    }

    // An empty one ends a composition.
    for (const operation of [commit(""), preedit("")]) {
      const seen = await last({}, [...at("a|c"), preedit("x"), operation]);

      expect([shown(seen), seen.composition, seen.changed]).toEqual(["a|c", null, [false, false, true]]);
    }
  });

  test("[composition-at-limit] a full field shows the preedit whole, and the commit is cut", async () => {
    const seen = await session({ max_utf16: 4 }, [...typed("abc"), preedit("日本語"), commit("日本語"), preedit("日本"), commit("日本")]);

    expect(seen.slice(3).map(({ text, composition }) => [text, composition?.text])).toEqual([["abc", "日本語"], ["abc日", undefined], ["abc日", "日本"], ["abc日", undefined]]);
  });

  test("[preedit-bounded] a preedit keeps at most 64 KiB", async () => {
    const seen = await session({}, [preedit("x日", { times: 40_000 }), { op: "finish" }]);
    const kept = bytesOf(seen[0]?.composition?.text ?? "");

    expect([kept, seen[0]?.composition?.start]).toEqual([65_536, 65_536]);
    expect(seen[1]?.bytes).toBe(kept);

    // What it holds, and not how long it is: 4 MB of which 64 KiB stay, and 64 KB of which cleaning leaves 1000 bytes.
    for (const [text, times, length] of [["x日", 1_000_000, 65_536], [`x${"\u0000".repeat(63)}`, 1000, 1000]] as const) {
      expect(bytesOf((await last({}, [preedit(text, { times })])).composition?.text ?? "")).toBe(length);
      // A string rounds up by a few bytes.
      expect(await program.preeditMemory()).toBeLessThan(length + 64);
    }
  });

  test("[composition-interrupted] what the field does itself finishes the preedit, and what takes text away cancels it", async () => {
    const finishes: readonly (readonly [Operation, string])[] = [
      [{ op: "finish" }, "abXY|cd"],
      [blur, "abXY|cd"],
      [type("z"), "abXYz|cd"],
      [paste("z"), "abXYz|cd"],
      [run("move_left"), "abX|Ycd"],
      [run("move_doc_start"), "|abXYcd"],
      [run("delete_backward"), "abX|cd"],
      [run("select_all"), "[abXYcd]"],
      [select(1), "a|bXYcd"],
      [select(2), "ab|XYcd"],
      [select(3), "abXYc|d"],
      [select(1, 99), "a[bXYcd]"],
    ];

    const cancels: readonly (readonly [Operation, string])[] = [
      [{ op: "cancel" }, "ab|cd"],
      [run("cancel"), "ab|cd"],
      [run("undo"), "ab|cd"],
      [run("redo"), "ab|cd"],
      [value("abcde"), "ab|cde"],
      [{ op: "limits", read_only: true }, "ab|cd"],
    ];

    for (const [operation, shownAfter] of [...finishes, ...cancels]) {
      const seen = await last({}, [...at("ab|cd"), preedit("XY"), operation]);

      // The third flag tells the engine to let the input method go.
      expect([operation, shown(seen), seen.composition, seen.changed[2]]).toEqual([operation, shownAfter, null, true]);
    }

    // These are not its business.
    for (const operation of [run("copy"), run("move_up"), run("insert_newline"), value("abcd"), focusOn, { op: "limits", max_utf16: 9 } as const]) {
      const seen = await last({}, [...at("ab|cd"), preedit("XY"), operation]);

      expect([operation, seen.composition?.text, seen.changed]).toEqual([operation, "XY", [false, false, false]]);
    }
  });
});

describe("the field's own text as input", () => {
  const given = (from: Own): Operation => ({ op: "insert", from });

  test("[input-views] a view of the text, the selection or the preedit is read as it was at the call", async () => {
    const composing = [...at("ab|cd"), preedit("XY")];

    const table: readonly (readonly [string, readonly Operation[], string])[] = [
      ["the text", [...composing, given("text")], "abXYabcd|cd"],
      ["the preedit", [...composing, given("composition")], "abXYXY|cd"],
      ["the selection, which the preedit has deleted", [...at("a[bc]d"), preedit("XY"), given("selected")], "aXY|d"],
      ["the text, with no composition", [...at("ab|cd"), given("text")], "ababcd|cd"],
      ["the selection, with no composition", [...at("a[bc]d"), given("selected")], "abc|d"],
      ["the text as the app's value", [...composing, { op: "value", from: "text" }], "ab|cd"],
      ["the selection as the app's value", [...at("a[bc]d"), { op: "value", from: "selected" }], "bc|"],
      ["the preedit as the app's value", [...composing, { op: "value", from: "composition" }], "XY|"],
    ];

    for (const [what, operations, shownAfter] of table) expect([what, shown(await last({}, operations))]).toEqual([what, shownAfter]);

    // Long enough to be on the heap, and to move when it grows: read late, this is freed memory (asan).
    const [text, more] = ["t".repeat(3000), "p".repeat(3000)];
    const long = (from: Own, pasted: boolean) => last({}, [value(text), focusOn, select(0), preedit(more), { op: "insert", from, pasted }]);

    for (const pasted of [false, true]) {
      expect((await long("text", pasted)).text).toBe(more + text + text);
      expect((await long("composition", pasted)).text).toBe(more + more + text);
    }
  });
});

describe("the app's value", () => {
  test("[echo-before-limits] a value that is the text once it is cleaned is an echo, whatever the limits have become", async () => {
    const seen = await session({}, [value("a\nb"), focusOn, { op: "limits", max_utf16: 2 }, preedit("X"), value("a\nb")]);

    expect(seen.map(({ text }) => text)).toEqual(["a b", "a b", "a b", "a b", "a b"]);
    expect([seen.at(-1)?.composition?.text, seen.at(-1)?.changed]).toEqual(["X", [false, false, false]]);
    // Another value is cut by them still, and one that is the text after the cut changes nothing.
    expect((await last({ max_utf16: 2 }, [value("a\nb"), value("xyz")])).text).toBe("xy");
    expect((await last({ max_utf16: 2 }, [value("ab"), preedit("X"), value("abc")])).composition?.text).toBe("X");
  });

  test("[value-protocol] the cases of 4.5.4", async () => {
    const abc = [focusOn, ...typed("abc"), run("move_left")];

    const table: readonly (readonly [string, readonly Operation[], string])[] = [
      ["1 echo", [...abc, value("abc", 3)], "ab|c"],
      ["1 echo with an old number", [...abc, value("abc", 0)], "ab|c"],
      ["2 stale", [...abc, value("ab", 2)], "ab|c"],
      ["3 transform", [...abc, value("ABC", 3)], "ABC|"],
      ["3 refusal", [...abc, value("ab", 3)], "ab|"],
      ["4 not focused", [...at("a|bc"), blur, value("abcd")], "abcd|"],
      ["4b two writes", [value("load"), value("")], "|"],
      ["4b two writes after typing", [...abc, value("load", 3), value("x", 3)], "x|"],
      ["5 echo while composing", [...abc, preedit("X"), value("abc", 3)], "ab|c"],
      ["6 another value while composing", [...abc, preedit("X"), value("abcd", 3)], "ab|cd"],
      ["9 the last one", [value("one"), value("two")], "two|"],
      ["a number that is ahead", [...abc, value("x", 9)], "x|"],
    ];

    for (const [name, operations, shownAfter] of table) expect([name, shown(await last({}, operations))]).toEqual([name, shownAfter]);
    expect((await last({}, [...abc, preedit("X"), value("abc", 3)])).composition?.text).toBe("X");
    expect((await last({}, [...abc, preedit("X"), value("abcd", 3)])).composition).toBeNull();
    // 10: cut as typed text is.
    expect((await last({ max_utf16: 3 }, [value(`ab${FAMILY}`)])).text).toBe("ab");
    expect((await last({}, [{ op: "value", text: "x", times: MAX_BYTES + 9 }])).bytes).toBe(MAX_BYTES);
    // An app that writes what the field cannot hold does not undo its caret each time.
    expect(await after("ab|c", [value("a\u0000bc")])).toBe("ab|c");
    // 13.
    expect((await last({}, [preedit("X"), { op: "limits", read_only: true }])).composition).toBeNull();
  });

  test("[caret-through-diff] the caret and the selection go through the difference", async () => {
    const table: readonly (readonly [string, string, string])[] = [
      ["abc|def", "Xabcdef", "Xabc|def"],
      ["abc|def", "abcdefX", "abc|defX"],
      ["abc|def", "abcXdef", "abcX|def"],
      ["ab|cdef", "aXYef", "aXY|ef"],
      ["abcdef|", "abc", "abc|"],
      ["abc|def", "xyz", "xyz|"],
      ["abc|def", "", "|"],
      ["|abc", "abcd", "|abcd"],
      ["a[bcd]e", "abXcde", "a[bXcd]e"],
      ["a[bcd]e", "ae", "a|e"],
      ["12|34", "12-34", "12-|34"],
      // At code points: 日 and 旤 share their first bytes, é and ĩ their last one.
      ["日|x", "旤x", "旤|x"],
      ["é|x", "ĩx", "ĩ|x"],
    ];

    for (const [from, to, shownAfter] of table) expect([from, to, await after(from, [value(to)])]).toEqual([from, to, shownAfter]);
  });

  test("[seq-wraps] the count goes from its last number to 0, and values are still told apart", async () => {
    const seen = await session({ seq: 2 ** 32 - 2 }, [...typed("abc"), value("stale", 2 ** 32 - 1), value("new", 1)]);

    expect(seen.map(({ seq, text }) => [seq, text])).toEqual([
      [2 ** 32 - 1, "a"],
      [0, "ab"],
      [1, "abc"],
      [1, "abc"],
      [1, "new"],
    ]);
  });

  test("[change-flags] seq and the flags say what changed", async () => {
    const table: readonly (readonly [string, Operation, readonly [boolean, boolean, boolean], number])[] = [
      ["a|b", type("x"), [true, true, false], 1],
      ["a[b]", type("b"), [false, true, false], 0],
      ["a|b", run("move_left"), [false, true, false], 0],
      ["|ab", run("move_left"), [false, false, false], 0],
      ["|ab", run("delete_backward"), [false, false, false], 0],
      ["|ab", run("delete_forward"), [true, false, false], 1],
      ["a|b", run("undo"), [false, false, false], 0],
      ["a|b", preedit("x"), [false, false, true], 0],
      ["[a]b", preedit("x"), [true, true, true], 1],
      ["a|b", value("abc"), [true, false, false], 0],
      ["aa|", run("transpose"), [false, false, false], 0],
      ["a|b", { op: "limits", max_utf16: 1 }, [false, false, false], 0],
      ["a|b", select(1), [false, false, false], 0],
      ["a|b", { op: "select", anchor: 1, focus: 1, upstream: true }, [false, true, false], 0],
    ];

    for (const [from, operation, changed, seq] of table) {
      const seen = await last({}, [...at(from), operation]);

      expect([from, operation, seen.changed, seen.seq]).toEqual([from, operation, changed, seq]);
    }

    const again = await session({}, [preedit("x"), preedit("x"), preedit("x", { start: 0 }), run("delete_backward")]);

    // The last one commits and deletes: two edits that the app has to hear of, though the text is the same.
    expect(again.map(({ changed, seq }) => [changed, seq])).toEqual([[[false, false, true], 0], [[false, false, false], 0], [[false, false, true], 0], [[true, false, true], 2]]);
    // "ab" typed over "ab" is one step that leaves the text, and so undo is no edit.
    expect((await session({}, [...at("[ab]"), type("a"), type("b"), run("undo")])).slice(3).map(({ seq, changed }) => [seq, changed])).toEqual([[1, [true, true, false]], [2, [true, true, false]], [2, [false, true, false]]]);
  });
});

describe("keys", () => {
  const SHIFT = 1;
  const CTRL = 2;
  const ALT = 4;
  const META = 8;
  const { arrowLeft: LEFT, arrowRight: RIGHT, arrowUp: UP, arrowDown: DOWN, home: HOME, end: END, backspace: BACKSPACE, delete: DELETE, enter: ENTER, tab: TAB, escape: ESCAPE } = NamedKey;
  const letter = (name: string): number => name.codePointAt(0) ?? 0;

  /** Key, modifiers, command. The moving ones also select, with Shift. */
  const MAC: readonly (readonly [number, number, string])[] = [
    [LEFT, 0, "move_left"],
    [RIGHT, 0, "move_right"],
    [LEFT, ALT, "move_word_left"],
    [RIGHT, ALT, "move_word_right"],
    [LEFT, META, "move_line_start"],
    [RIGHT, META, "move_line_end"],
    [letter("a"), CTRL, "move_paragraph_start"],
    [letter("e"), CTRL, "move_paragraph_end"],
    [UP, META, "move_doc_start"],
    [DOWN, META, "move_doc_end"],
    [BACKSPACE, 0, "delete_backward"],
    [DELETE, 0, "delete_forward"],
    [BACKSPACE, ALT, "delete_word_backward"],
    [DELETE, ALT, "delete_word_forward"],
    [BACKSPACE, META, "delete_to_line_start"],
    [letter("k"), CTRL, "delete_to_paragraph_end"],
    [letter("t"), CTRL, "transpose"],
    [letter("a"), META, "select_all"],
    [letter("c"), META, "copy"],
    [letter("x"), META, "cut"],
    [letter("v"), META, "paste"],
    [letter("z"), META, "undo"],
    [letter("Z"), META | SHIFT, "redo"],
  ];

  const WINDOWS: readonly (readonly [number, number, string])[] = [
    [LEFT, 0, "move_left"],
    [RIGHT, 0, "move_right"],
    [LEFT, CTRL, "move_word_left"],
    [RIGHT, CTRL, "move_word_right"],
    [HOME, 0, "move_line_start"],
    [END, 0, "move_line_end"],
    [HOME, CTRL, "move_doc_start"],
    [END, CTRL, "move_doc_end"],
    [BACKSPACE, 0, "delete_backward"],
    [DELETE, 0, "delete_forward"],
    [BACKSPACE, CTRL, "delete_word_backward"],
    [DELETE, CTRL, "delete_word_forward"],
    [letter("a"), CTRL, "select_all"],
    [letter("c"), CTRL, "copy"],
    [letter("x"), CTRL, "cut"],
    [letter("v"), CTRL, "paste"],
    [letter("z"), CTRL, "undo"],
    [letter("y"), CTRL, "redo"],
    [letter("Z"), CTRL | SHIFT, "redo"],
  ];

  const LISTS = [["mac", MAC], ["windows", WINDOWS]] as const;

  /** In a multi-line field only. */
  const LINES: readonly (readonly [number, number, string])[] = [
    [UP, 0, "move_up"],
    [DOWN, 0, "move_down"],
    [ENTER, 0, "insert_newline"],
  ];

  async function expectBindings(platform: "mac" | "windows", multiline: boolean, list: readonly (readonly [number, number, string])[]): Promise<void> {
    for (const [key, mods, command] of list) {
      expect([platform, key, mods, await program.binding(key, mods, platform, multiline)]).toEqual([platform, key, mods, command]);

      // Shift makes a letter a capital one.
      const shifted = key < 128 ? letter(String.fromCodePoint(key).toUpperCase()) : key;

      if (command.startsWith("move_")) expect(await program.binding(shifted, mods | SHIFT, platform, multiline)).toBe(command.replace("move_", "select_"));
    }
  }

  test("[key-bindings] the table of 4.5.5, and the keys that stay the app's", async () => {
    for (const [platform, list] of LISTS) {
      await expectBindings(platform, false, list);
      await expectBindings(platform, true, [...list, ...LINES]);

      for (const [key, mods] of LINES) expect(await program.binding(key, mods, platform, false)).toBeNull();
      expect(await program.binding(UP, SHIFT, platform, false)).toBeNull();
      expect(await program.binding(ENTER, SHIFT, platform, true)).toBe("insert_line_break");

    }

    // Caps Lock turns the letter and sends no Shift.
    expect(await program.binding(letter("C"), CTRL, "windows", false)).toBe("copy");

    for (const [platform] of LISTS) {
      // Typed letters, AltGr, Tab, Escape and the other system's keys.
      const own = platform === "mac" ? META : CTRL;
      const other = platform === "mac" ? CTRL : META;

      const free: readonly (readonly [number, number])[] = [
        [letter("a"), 0],
        [letter("A"), SHIFT],
        [letter("z"), ALT],
        [letter("c"), own | ALT],
        [letter("c"), other],
        [letter("v"), other],
        [letter("b"), own],
        [TAB, 0],
        [TAB, SHIFT],
        [ESCAPE, 0],
        [0, 0],
        [0xffff_ffff, 0],
      ];

      for (const [key, mods] of free) expect([platform, key, mods, await program.binding(key, mods, platform, true)]).toEqual([platform, key, mods, null]);
    }
  });

  test("[bindings-unique] no key has two rows", async () => {
    // The lists themselves: bindings.cc refuses to compile with two rows for one key, and this is the table of the test.
    for (const [platform, list] of LISTS) {
      const keys = [...list, ...LINES].map(([key, mods]) => `${key}:${mods}`);

      expect([platform, new Set(keys).size]).toEqual([platform, keys.length]);

      // Every key and every set of modifiers: what is bound is in the table, or Shift with a row of it.
      const named = Object.values(NamedKey);
      const bound: string[] = [];

      for (const key of [...Array.from({ length: 26 }, (_, index) => letter("a") + index), ...named]) {
        for (let mods = 0; mods < 16; mods += 1) if ((await program.binding(key, mods, platform, true)) !== null) bound.push(`${key}:${mods}`);
      }

      const lower = [...list, ...LINES].map(([key, mods, command]) => [key === letter("Z") ? letter("z") : key, mods, command] as const);
      const selecting = lower.flatMap(([key, mods, command]) => (command.startsWith("move_") ? [`${key}:${mods | SHIFT}`] : []));
      const wanted = [...lower.map(([key, mods]) => `${key}:${mods}`), ...selecting, `${BACKSPACE}:${SHIFT}`, `${ENTER}:${SHIFT}`];

      expect(bound.toSorted()).toEqual(wanted.toSorted());
    }
  });

  test("[key-cost] a letter in a megabyte reads and copies no more than the string has to", async () => {
    const LETTERS_TYPED = 1000;
    const words = "a few words ";

    await program.run([{ op: "open", quiet: true, max_utf16: MAX_BYTES }, paste(words, 80_000)]);
    const atEnd = await program.keys("a", LETTERS_TYPED);

    // Nothing is after the caret, so nothing moves. The allocations are the steps in which the strings grow.
    expect(atEnd.key_ns * 50).toBeLessThan(atEnd.scan_ns);
    expect(atEnd.allocations).toBeLessThan(50);
    expect([atEnd.steps, atEnd.bytes]).toEqual([2, words.length * 80_000 + LETTERS_TYPED]);

    // The bytes after the caret move once. Nothing else does.
    await program.run([select(0)]);
    const atStart = await program.keys("a", LETTERS_TYPED);

    expect(atStart.key_ns * 4).toBeLessThan(atStart.scan_ns);
    expect(atStart.allocations).toBeLessThan(3 * LETTERS_TYPED);
    console.log(`a letter in ${atEnd.bytes} bytes (${TARGET}): ${atEnd.key_ns} ns at the end, ${atStart.key_ns} ns at the start; reading the text once takes ${atEnd.scan_ns} ns`);
  });
});

describe("the checks themselves", () => {
  test("[segmenters-agree] the engine and Intl.Segmenter cut the texts of the tear model at the same places", async () => {
    const random = numbers(11);

    const walk = async (text: string, command: string): Promise<number[]> => {
      const places: number[] = [];
      const start = command.endsWith("left") ? [run("move_doc_end")] : [run("move_doc_start")];
      const seen = await session({ multiline: true }, [value(text), ...start, ...runs(command, clusterCuts(text).length)]);

      for (const { focus } of seen.slice(1)) if (places.at(-1) !== focus) places.push(focus);

      return places;
    };

    const inBytes = (text: string, cuts: readonly number[]): number[] => [...new Set(cuts)].map((cut) => bytesOf(text.slice(0, cut)));
    const pieces = PIECES.filter((piece) => !BREAKS.some((each) => each === piece) || piece === "\n");

    for (let count = 0; count < 150; count += 1) {
      const text = textOf(random, pieces, 1 + random(14));
      const clusters = inBytes(text, clusterCuts(text));
      const stops = [0, ...wordStops(text), text.length];
      const cuts = clusterCuts(text);
      // Where a word ends inside a cluster, a step stops at the cluster's far edge.
      const ahead = inBytes(text, stops.map((stop) => cuts.find((cut) => cut >= stop) ?? 0));
      const behind = inBytes(text, stops.map((stop) => cuts.findLast((cut) => cut <= stop) ?? 0));

      expect([text, await walk(text, "move_right")]).toEqual([text, clusters]);
      expect([text, await walk(text, "move_left")]).toEqual([text, clusters.toReversed()]);
      expect([text, await walk(text, "move_word_right")]).toEqual([text, ahead]);
      expect([text, await walk(text, "move_word_left")]).toEqual([text, behind.toReversed()]);
    }

    // The one known difference. When libunibreak mends it this fails, and "'" can be in the texts of the model.
    expect([wordStops(HEBREW_QUOTE), await walk(HEBREW_QUOTE, "move_word_right")]).toEqual([[0], [0, 3, 4]]);
  });

  test("[cuts-are-cuts] the labels of the model count what a limit cut, by the limit, and a second write of the app", () => {
    const labels = (limits: Limits, operations: readonly Operation[]): readonly string[] => {
      const from = operations.slice(0, -1).reduce(next, opened(limits));
      const operation = operations.at(-1) ?? never();

      return labelsOf({ operation, from, to: next(from, operation) }).filter((label) => /cut|full|twice/u.test(label));
    };

    for (const limits of [{}, { max_utf16: 3 }, { max_bytes: 3 }]) {
      for (const operation of [type("\u0000"), paste("\u0007"), commit("\u0000"), type("ab"), value("abc")]) expect([limits, operation, labels(limits, [operation])]).toEqual([limits, operation, []]);
    }

    for (const operation of [type("abcd"), paste("abcd"), commit("abcd"), value("abcd")]) {
      expect(labels({ max_utf16: 3 }, [operation])).toEqual(["edit:cut-by-units"]);
      expect(labels({ max_bytes: 3 }, [operation])).toEqual(["edit:cut-by-bytes"]);
      expect(labels({ max_bytes: 3, max_utf16: 2 }, [operation])).toEqual(["edit:cut-by-units"]);
    }

    expect(labels({ max_utf16: 1, read_only: true }, [type("abcd")])).toEqual([]);
    expect(labels({}, [value("a"), value("b")])).toEqual(["edit:app-wrote-twice"]);
    expect(labels({}, [value("a"), value("a")])).toEqual([]);
    expect(labels({}, [value("a"), type("b"), value("c", 1)])).toEqual([]);
  });

  test("[hosts-agree] one long session gives the same states on every system, natively and on WebAssembly", async () => {
    const random = numbers(23);
    const commands = ["move_left", "move_word_left", "select_right", "select_word_left", "move_down", "select_up", "delete_backward", "delete_word_forward", "delete_to_line_end", "transpose", "undo", "undo", "redo", "insert_newline"];

    const make: readonly (() => Operation)[] = [
      () => type(textOf(random, PIECES, 1 + random(3))),
      () => paste(textOf(random, PIECES, random(8))),
      () => run(commands[random(commands.length)] ?? ""),
      () => run(commands[random(commands.length)] ?? ""),
      () => select(random(40), random(40)),
      () => preedit(textOf(random, LETTERS, 1 + random(3)), { start: random(9), end: random(9), clauses: [[0, 1 + random(3), 1]] }),
      () => commit(textOf(random, PIECES, random(4)), { before: random(3), after: random(3) }),
      () => value(textOf(random, PIECES, random(12)), random(2) * 4_000_000),
    ];

    const operations = Array.from({ length: 600 }, () => (make[random(make.length)] ?? never)());
    const seen = await session({ multiline: true, max_utf16: 60 }, [{ op: "view", columns: 7 }, focusOn, ...operations]);
    const hash = new Bun.CryptoHasher("sha256").update(JSON.stringify(seen)).digest("hex").slice(0, 16);

    expect(new Set(seen.map(({ text }) => text)).size).toBeGreaterThan(100);
    expect(hash).toBe("a71c169e42ce77d7");
  });

  test("[host-refuses] the program ends with an error at anything it does not know", async () => {
    const wrong: readonly (readonly [string, string])[] = [
      ['{"op":"type","text":"a"}', "no operation type"],
      ['{"op":"insert","txt":"a"}', "no member txt"],
      ['{"op":"insert","text":5}', "text has to be a string"],
      ['{"op":"insert","hex":"6"}', "hexadecimal"],
      ['{"op":"insert","from":"undo"}', "from has to be"],
      ['{"op":"insert","hex":"6g"}', "hexadecimal"],
      ['{"op":"run","command":"move"}', "no command move"],
      ['{"op":"select","anchor":-1}', "whole number"],
      ['{"op":"select","anchor":1.5}', "whole number"],
      ['{"op":"select","anchor":4294967296}', "whole number"],
      ['{"op":"ime","kind":"start"}', "kind has to be"],
      ['{"op":"ime","kind":"preedit","clauses":[[0,1]]}', "clauses has to be"],
      ['{"op":"open","multiline":1}', "true or false"],
      ['{"op":"binding","key":1,"platform":"linux"}', "platform has to be"],
      ['{"op":"keys","text":"a","times":0}', "times has to be"],
      ["[]", "no operation"],
      ["{", "not JSON"],
    ];

    const ended = async (child: ReturnType<typeof startProgram>): Promise<readonly [number, string, string]> => {
      const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

      return [code, out, err];
    };

    await Promise.all(
      wrong.map(async ([input, message]) => {
        const child = startProgram(TARGET);

        child.stdin.write(`${input}\n`);
        await child.stdin.end();
        const [code, out, err] = await ended(child);

        expect([input, code, out]).toEqual([input, 2, ""]);
        expect(err).toContain(message);
      }),
    );

    // These end without reading, so writing to them can find the pipe closed.
    for (const args of [[], ["--dump"], ["--drive", "x"]]) expect((await ended(startProgram(TARGET, args)))[0]).toBe(2);
  });
});
