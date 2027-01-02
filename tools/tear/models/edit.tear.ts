/**
 * Model test: [edit] a text field, one operation at a time (D-63; Phase 3 M7). The failure list is the section "Phase 3 M7" of
 * tools/tear/README.md, written before this file's code. What it proves is the list of rules at the top of gen/edit-checks.ts: random
 * commands, typed and pasted text, selections, input method events, app writes, focus and limits on the real edit model, natively and on
 * WebAssembly, against a reference written from the design's rules.
 */

import "../hosts/describe-loaded.ts";
import "../hosts/root.ts";
import { g, generated, test } from "@anomaly/tear/mbt";

import { BREAKS, LETTERS, MARKS, SPACES, SYMBOLS, joined, named } from "../gen/edit-texts.ts";
import { judge, labelsOf, next, opened } from "../gen/edit-checks.ts";
import { EDIT_HOSTS, EDIT_SIDES } from "../hosts/edit-host.ts";
import { describeNote } from "../hosts/describe-note.ts";

import type { Limits, Operation, Own } from "../../e2e/edit-cli.ts";
import type { Model } from "../gen/edit-checks.ts";

const STEPS = 40;

/** The least share of the runs that reaches each, in percent: half of the lowest of seeds 1 to 6 (tools/tear/README.md). */
const COVER = {
  "edit:app-wrote": 30,
  "edit:app-wrote-focused": 26,
  "edit:app-wrote-twice": 6,
  "edit:code-point-backspace": 16,
  "edit:composition-cancelled": 10,
  "edit:composition-committed": 19,
  "edit:composition-interrupted": 39,
  "edit:composition-over-selection": 7,
  "edit:cut-by-bytes": 7,
  "edit:cut-by-units": 11,
  "edit:echo": 28,
  "edit:joined-deletion": 17,
  "edit:joined-typing": 41,
  "edit:lines": 22,
  "edit:redo": 16,
  "edit:stale": 14,
  "edit:typed-over-selection": 20,
  "edit:undo": 33,
  "edit:up-or-down": 8,
};

const letter = g.element([...LETTERS]);

const piece = g.frequency([8, letter], [2, g.element([...MARKS])], [3, g.element([...SPACES])], [3, g.element([...SYMBOLS])], [2, g.element(BREAKS.map(named))]);
const text = (maxLen: number) => g.array(piece, { maxLen });

/** Mostly inside the short texts of a run, sometimes far outside. */
const offset = g.frequency([12, g.int(0, 12)], [3, g.int(0, 60)], [1, g.constant(4_000_000_000)]);

const MOVES = ["left", "right", "word_left", "word_right", "up", "down", "line_start", "line_end", "paragraph_start", "paragraph_end", "doc_start", "doc_end"];
const DELETES = ["delete_backward", "delete_forward", "delete_word_backward", "delete_word_forward", "delete_to_line_start", "delete_to_line_end", "delete_to_paragraph_end"];

const type = g.object({ op: g.constant("type" as const), text: g.frequency([5, g.tuple(piece)], [1, text(4)]) });

/** A mark typed wrong and taken back. */
const mistype = g.object({ op: g.constant("mistype" as const), letter, mark: g.element([...MARKS]) });

const paste = g.object({ op: g.constant("paste" as const), text: g.frequency([4, text(6)], [1, g.tuple(g.element(BREAKS.map(named)))]) });

/** The field's own text, which the engine has as a view. */
const itself = g.object({ op: g.constant("itself" as const), from: g.element(["text", "selected", "composition", "composition"] as const), pasted: g.bool() });

const move = g.object({ op: g.constant("command" as const), command: g.element(MOVES.flatMap((name) => [`move_${name}`, `select_${name}`])), times: g.int(1, 3) });
const remove = g.object({ op: g.constant("command" as const), command: g.element(["delete_backward", "delete_backward", "delete_forward", "delete_forward", ...DELETES]), times: g.int(1, 3) });
const other = g.object({ op: g.constant("command" as const), command: g.element(["select_all", "insert_newline", "insert_line_break", "insert_tab", "transpose", "copy", "cut", "paste", "cancel"]), times: g.constant(1) });
const history = g.object({ op: g.constant("command" as const), command: g.element(["undo", "undo", "redo"]), times: g.int(1, 3) });
const wild = g.object({ op: g.constant("wild" as const), command: g.element(["move_left", "select_right", "move_up", "select_down", "move_line_start", "move_line_end", "delete_to_line_start", "delete_to_line_end"]), at: offset, upstream: g.bool() });

/** Most carets are at the end, where there is nothing to delete forward. */
const fromStart = g.object({ op: g.constant("fromStart" as const), command: g.element(DELETES) });

const allTheWay = g.object({ op: g.constant("allTheWay" as const) });
const select = g.object({ op: g.constant("select" as const), anchor: offset, focus: offset, upstream: g.bool() });

const clause = g.tuple(g.int(0, 8), g.int(0, 8), g.int(0, 1));
const range = g.frequency([6, g.constant(0)], [1, g.int(1, 6)]);

const preedit = g.object({
  op: g.constant("preedit" as const),
  text: g.frequency([8, g.array(letter, { minLen: 1, maxLen: 4 })], [1, text(4)]),
  start: g.int(0, 9),
  end: g.int(0, 9),
  clauses: g.frequency([1, g.array(g.tuple(g.constant(0), g.constant(1), g.constant(1)), { maxLen: 1 })], [1, g.array(clause, { maxLen: 2 })]),
  before: range,
  after: range,
});

const commit = g.object({ op: g.constant("commit" as const), text: text(4), before: range, after: range });
const end = g.object({ op: g.element(["cancelIme", "cancelIme", "finish", "cancel"]) });

/** What the app does with the text it was told of: writes it back, changes it, or writes something else. */
const value = g.object({
  op: g.constant("value" as const),
  how: g.frequency([3, g.constant("echo")], [2, g.constant("upper")], [2, g.constant("without-a")], [1, g.constant("around")], [1, g.constant("new")], [1, g.constant("empty")], [1, g.constant("unclean")]),
  text: text(5),
  /** How many edits it has not heard of yet. */
  behind: g.frequency([5, g.constant(0)], [2, g.int(1, 2)]),
  /** Writes a second time before the user types. */
  again: g.frequency([3, g.constant(false)], [1, g.constant(true)]),
});

const focus = g.object({ op: g.constant("focus" as const), on: g.bool() });

const limits = g.object({
  multiline: g.bool(),
  max_utf16: g.frequency([3, g.constant(0)], [3, g.int(1, 14)]),
  max_bytes: g.frequency([5, g.constant(1 << 20)], [1, g.int(0, 24)]),
  read_only: g.frequency([7, g.constant(false)], [1, g.constant(true)]),
});

const limit = g.object({ op: g.constant("limits" as const), limits });

const start = g.object({
  op: g.constant("open" as const),
  multiline: g.frequency([2, g.constant(true)], [1, g.constant(false)]),
  max_utf16: g.frequency([2, g.constant(0)], [1, g.int(3, 14)]),
  max_bytes: g.frequency([4, g.constant(1 << 20)], [1, g.int(4, 24)]),
  columns: g.frequency([1, g.constant(0)], [2, g.int(1, 5)]),
  rtl: g.frequency([3, g.constant(false)], [1, g.constant(true)]),
  /** Near the end of its 32 bits too, where it wraps around. */
  seq: g.frequency([4, g.constant(0)], [1, g.constant(2 ** 32 - 3)]),
});

type Act =
  | { readonly op: "open"; readonly multiline: boolean; readonly max_utf16: number; readonly max_bytes: number; readonly columns: number; readonly rtl: boolean; readonly seq: number }
  | { readonly op: "type" | "paste"; readonly text: readonly string[] }
  | { readonly op: "itself"; readonly from: Own; readonly pasted: boolean }
  | { readonly op: "mistype"; readonly letter: string; readonly mark: string }
  | { readonly op: "command"; readonly command: string; readonly times: number }
  | { readonly op: "wild"; readonly command: string; readonly at: number; readonly upstream: boolean }
  | { readonly op: "allTheWay" }
  | { readonly op: "fromStart"; readonly command: string }
  | { readonly op: "select"; readonly anchor: number; readonly focus: number; readonly upstream: boolean }
  | { readonly op: "preedit"; readonly text: readonly string[]; readonly start: number; readonly end: number; readonly clauses: readonly (readonly number[])[]; readonly before: number; readonly after: number }
  | { readonly op: "commit"; readonly text: readonly string[]; readonly before: number; readonly after: number }
  | { readonly op: "cancelIme" | "finish" | "cancel" }
  | { readonly op: "value"; readonly how: string; readonly text: readonly string[]; readonly behind: number; readonly again: boolean }
  | { readonly op: "focus"; readonly on: boolean }
  | { readonly op: "limits"; readonly limits: Required<Limits> };

/** `made` and the models are of the last action; `done` counts the operations of the run before it. */
type State = { done: number; made: readonly Operation[]; models: readonly Model[] };

function valueOf(action: Extract<Act, { op: "value" }>, model: Model): string {
  const drawn = joined(action.text);

  switch (action.how) {
    case "echo":
      return model.text;
    case "upper":
      return model.text.toUpperCase();
    case "without-a":
      return model.text.replaceAll("a", "");
    case "around":
      return `(${model.text})`;
    case "empty":
      return "";
    case "unclean":
      return `${model.text}\u0000`;
    default:
      return drawn;
  }
}

function operationsOf(action: Act, model: Model): readonly Operation[] {
  switch (action.op) {
    case "open":
      return [
        { op: "open", multiline: action.multiline, max_utf16: action.max_utf16, max_bytes: action.max_bytes, seq: action.seq },
        { op: "view", columns: action.columns, rtl: action.rtl },
        { op: "focus", on: true },
      ];
    case "type":
    case "paste":
      return [{ op: "insert", text: joined(action.text), pasted: action.op === "paste" }];
    case "itself":
      return [{ op: "insert", from: action.from, pasted: action.pasted }];
    case "mistype":
      return [{ op: "insert", text: action.letter }, { op: "insert", text: action.mark }, { op: "run", command: "delete_backward" }];
    case "command":
      return Array.from({ length: action.times }, () => ({ op: "run", command: action.command }) as const);
    case "wild":
      return [{ op: "run", command: action.command, wild: action.at, upstream: action.upstream }];
    case "fromStart":
      return [{ op: "run", command: "move_doc_start" }, { op: "run", command: action.command }];
    case "allTheWay": {
      const steps = model.past.length + model.future.length;
      const times = (command: string, count: number) => Array.from({ length: count }, () => ({ op: "run", command }) as const);

      // One more each way, which has nothing left to do.
      return [...times("undo", model.past.length + 1), ...times("redo", steps + 1)];
    }

    case "preedit":
      return [{ op: "ime", kind: "preedit", text: joined(action.text), start: action.start, end: action.end, clauses: action.clauses, before: action.before, after: action.after }];
    case "commit":
      return [{ op: "ime", kind: "commit", text: joined(action.text), before: action.before, after: action.after }];
    case "cancelIme":
      return [{ op: "ime", kind: "cancel" }];
    case "value": {
      const text = valueOf(action, model);
      const seq = (model.seq - action.behind + 2 ** 32) % 2 ** 32;

      return [{ op: "value", text, seq }, ...(action.again ? [{ op: "value", text: `(${text})`, seq } as const] : [])];
    }

    case "limits":
      return [{ op: "limits", ...action.limits }];
    case "select":
    case "focus":
      return [action];
    default:
      return [{ op: action.op }];
  }
}

const NOTHING = { bytes: 0, utf16: 0, anchor: 0, focus: 0, upstream: false, seq: 0, steps: 0, history: 0, changed: [false, false, false], text: "", selected: "", composition: null } as const;

export default test<Act, State, typeof EDIT_HOSTS>({
  id: "edit",
  description: "typing, commands, input methods, app writes and limits on the real edit model and on a reference",
  maxSteps: STEPS,
  hosts: EDIT_HOSTS,
  cover: COVER,
  state: () => ({ done: 0, made: [], models: [opened({})] }),
  choices: (w) => {
    if (w.state.made.length === 0) return [generated("open", start)];
    // Nearly every other action ends a composition, so its own are more likely while there is one.
    const more = w.state.models.at(-1)?.composition === null ? 1 : 8;

    return [
      generated("type", type, 90),
      generated("mistype", mistype, 6),
      generated("paste", paste, 20),
      generated("itself", itself, 8),
      generated("move", move, 40),
      generated("remove", remove, 40),
      generated("other", other, 12),
      generated("history", history, 20),
      generated("allTheWay", allTheWay, 6),
      generated("fromStart", fromStart, 8),
      generated("wild", wild, 6),
      generated("select", select, 25),
      generated("preedit", preedit, 35),
      generated("commit", commit, 14 * more),
      generated("end", end, 14 * more),
      generated("value", value, 30),
      generated("focus", focus, 8),
      generated("limits", limit, 5),
    ];
  },
  act: (w, action) => {
    // Windows would take it, and macOS and Linux would not.
    if (/[\u2028\u2029]/u.test(JSON.stringify(action))) throw new Error("an action has U+2028 or U+2029 itself and not its name (gen/edit-texts.ts)");

    let model = w.state.models.at(-1) ?? opened({});
    const made = operationsOf(action, model);
    const models = [model];

    for (const operation of made) {
      model = next(model, operation);
      models.push(model);

      for (const side of EDIT_SIDES) w.hosts[side]?.send(operation);
    }

    w.state.done += w.state.made.length;
    w.state.made = made;
    w.state.models = models;
  },
  check: (w) => {
    const { done, made, models } = w.state;

    made.forEach((operation, index) => {
      const from = models[index] ?? opened({});
      const to = models[index + 1] ?? opened({});

      for (const side of EDIT_SIDES) {
        const answers = w.snapshots[side] ?? [];
        const seen = answers[done + index];

        if (seen === undefined) throw new Error(`${side} gave no answer to ${JSON.stringify(operation)}`);

        // The first operation starts a field, so what was before it is nothing.
        judge({ operation, from: operation.op === "open" ? to : from, to, was: answers[done + index - 1] ?? NOTHING, seen });
      }

      for (const label of labelsOf({ operation, from, to })) w.collect(label);
    });
  },
});

describeNote("imported the model");
