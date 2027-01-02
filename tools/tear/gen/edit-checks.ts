import { assert } from "@anomaly/tear/mbt";

import type { Composition, Limits, Operation, Seen } from "../../e2e/edit-cli.ts";

/**
 * The edit model of plans/phase-3-design.md, 4.5, written a second time from its rules, and the promises of that section. It is slow on
 * purpose: every question about clusters, words, lines and offsets is answered by cutting up the whole text again, and an undo step is
 * the whole text before and after it. Clusters and words are those of `Intl.Segmenter`.
 *
 *  - composition-never-in-text: a preedit never makes the text longer, and leaves in it what the rules leave.
 *  - value-echo-is-noop: a value that is the text changes nothing.
 *  - stale-value-ignored: a value written before the app knew of the last edit changes nothing.
 *  - app-write-lands: any other value is what the field shows, and it does not count as an edit.
 *  - text-always-valid: the text is Unicode, its two lengths are right, it is within the limits, and a cut leaves out only what does not
 *    fit.
 *  - undo-redo-roundtrip: the steps are those of the rules, and undo and redo go through their texts.
 *  - edit-matches-model: everything else the state says.
 */

/** Positions are indexes of the string. */
type Spot = { readonly text: string; readonly anchor: number; readonly focus: number; readonly upstream: boolean };

type Step = { readonly before: Spot; after: Spot };

/** The step that the next edit may join: its kind, and where that edit has to be. */
type Open = { readonly kind: string; readonly at: number };

type Shown = Composition;

export type Model = Spot & {
  readonly composition: Shown | null;
  readonly limits: Required<Limits>;
  readonly columns: number;
  readonly rtl: boolean;
  readonly focused: boolean;
  readonly seq: number;
  readonly past: readonly Step[];
  readonly future: readonly Step[];
  readonly open: Open | null;
  /** The column Up and Down go back to. */
  readonly goal: number | null;
  /** The edit after which the app last changed the text, for a label. */
  readonly wroteAt: number | null;
};

export const MAX_BYTES = 1 << 20;

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
const wordSegmenter = new Intl.Segmenter("en", { granularity: "word" });

export const bytesOf = (text: string): number => Buffer.byteLength(text, "utf8");
const clustersOf = (text: string): string[] => [...graphemes.segment(text)].map(({ segment }) => segment);

/** Every index where a list of pieces can be cut, both ends included. */
function cuts(pieces: readonly string[]): number[] {
  const at = [0];

  for (const piece of pieces) at.push((at.at(-1) ?? 0) + piece.length);

  return at;
}

export const clusterCuts = (text: string): number[] => cuts(clustersOf(text));
const pointCuts = (text: string): number[] => cuts([...text]);

/** Where a word step can stop: the start of every word, mark or symbol, but not of white space. */
export const wordStops = (text: string): number[] => [...wordSegmenter.segment(text)].flatMap(({ segment, index }) => (/^\s/u.test(segment) ? [] : [index]));

const before = (stops: readonly number[], at: number): number => stops.findLast((stop) => stop < at) ?? 0;
const after = (stops: readonly number[], at: number, text: string): number => stops.find((stop) => stop > at) ?? text.length;

/** The last of the cuts that is not after a byte offset, and the first that is not before it. */
const floorByte = (text: string, stops: readonly number[], byte: number): number => stops.findLast((stop) => bytesOf(text.slice(0, stop)) <= byte) ?? 0;
const ceilByte = (text: string, stops: readonly number[], byte: number): number => stops.find((stop) => bytesOf(text.slice(0, stop)) >= byte) ?? text.length;
const byteAt = (text: string, index: number): number => bytesOf(text.slice(0, index));

/** An edit can join what is on its two sides into one cluster. The caret is then after it. */
const settle = (text: string, at: number): number => clusterCuts(text).find((cut) => cut >= at) ?? text.length;

/** A word can end inside a cluster, as in "🇸\u0308🇪🇸", and then a step goes on to the cluster's edge. */
const wordAfter = (text: string, at: number): number => settle(text, after(wordStops(text), at, text));
const wordBefore = (text: string, at: number): number => clusterCuts(text).findLast((cut) => cut <= before(wordStops(text), at)) ?? 0;

export function cleaned(text: string, multiline: boolean): string {
  return text
    .replaceAll(/\r\n|[\n\r\u0085\u2028\u2029]/gu, multiline ? "\n" : " ")
    .replaceAll(/\p{Cc}/gu, (control) => (control === "\t" || control === "\n" || control > "\u007F" ? control : ""));
}

/** The text that an operation passes, or the field's own text at the moment of the call. */
function given(model: Model, operation: Extract<Operation, { op: "insert" | "value" }>): string {
  switch (operation.from) {
    case "text":
      return model.text;
    case "selected":
      return model.text.slice(startOf(model), endOf(model));
    case "composition":
      return model.composition?.text ?? "";
    default:
      return operation.text ?? "";
  }
}

/** A value is an echo when the field holds it already, as the field would clean it. No limit has a say. */
const isEcho = (model: Model, raw: string): boolean => raw === model.text || cleaned(raw, model.limits.multiline) === model.text;

/** As many clusters of `text` as the field has room for beside `rest`. */
function fitting(text: string, rest: string, limits: Required<Limits>): string {
  let taken = "";

  for (const cluster of clustersOf(text)) {
    const next = taken + cluster;

    if (bytesOf(rest) + bytesOf(next) > limits.max_bytes) break;

    if (limits.max_utf16 > 0 && rest.length + next.length > limits.max_utf16) break;
    taken = next;
  }

  return taken;
}

export function opened(limits: Limits, seq = 0): Model {
  return {
    text: "",
    anchor: 0,
    focus: 0,
    upstream: false,
    composition: null,
    limits: { max_bytes: Math.min(limits.max_bytes ?? MAX_BYTES, MAX_BYTES), max_utf16: limits.max_utf16 ?? 0, multiline: limits.multiline ?? false, read_only: limits.read_only ?? false },
    columns: 0,
    rtl: false,
    focused: false,
    seq,
    past: [],
    future: [],
    open: null,
    goal: null,
    wroteAt: null,
  };
}

const spotOf = ({ text, anchor, focus, upstream }: Model): Spot => ({ text, anchor, focus, upstream });
const caret = (at: number, upstream = false) => ({ anchor: at, focus: at, upstream });
const isRange = (model: Model): boolean => model.anchor !== model.focus;
const startOf = (model: Model): number => Math.min(model.anchor, model.focus);
const endOf = (model: Model): number => Math.max(model.anchor, model.focus);
const counted = (seq: number): number => (seq + 1) % 2 ** 32;

function selecting(model: Model, next: Pick<Spot, "anchor" | "focus" | "upstream">): Model {
  const same = next.anchor === model.anchor && next.focus === model.focus && next.upstream === model.upstream;

  return { ...model, ...next, open: same ? model.open : null };
}

/** Typed text joins the text typed right before it. A deletion joins one of its kind that it touches. */
function joins(model: Model, from: number, to: number, kind: string): boolean {
  if (model.open?.kind !== kind) return false;

  return kind === "typing" ? from === to && from === model.open.at : from <= model.open.at && model.open.at <= to;
}

function edited(model: Model, from: number, to: number, inserted: string, kind: string): Model {
  const text = model.text.slice(0, from) + inserted + model.text.slice(to);

  if (text === model.text) return selecting({ ...model, goal: null }, caret(settle(text, to)));
  const spot: Spot = { text, ...caret(settle(text, from + inserted.length)) };
  const last = model.past.at(-1);
  const past = last !== undefined && joins(model, from, to, kind) ? [...model.past.slice(0, -1), { ...last, after: spot }] : [...model.past, { before: spotOf(model), after: spot }];

  return { ...model, ...spot, past, future: [], goal: null, seq: counted(model.seq), open: kind === "alone" ? null : { kind, at: from + inserted.length } };
}

function put(model: Model, raw: string, kind: "typing" | "alone"): Model {
  const [from, to] = [startOf(model), endOf(model)];

  if (raw === "") return kind === "alone" && isRange(model) ? edited(model, from, to, "", kind) : model;
  const text = fitting(cleaned(raw, model.limits.multiline), model.text.slice(0, from) + model.text.slice(to), model.limits);

  return text === "" ? model : edited(model, from, to, text, kind);
}

// Input methods.

const dropped = (model: Model): Model => (model.composition === null ? model : { ...model, composition: null, open: null });

type Ime = Extract<Operation, { op: "ime" }>;

/** The range the event names, else the place of the preedit, else the selection. */
function replacedBy(model: Model, event: Ime): readonly [number, number] {
  const at = model.composition?.at ?? byteAt(model.text, model.focus);
  const points = pointCuts(model.text);

  if ((event.before ?? 0) + (event.after ?? 0) > 0) return [floorByte(model.text, points, Math.max(0, at - (event.before ?? 0))), ceilByte(model.text, points, at + (event.after ?? 0))];
  const place = floorByte(model.text, points, at);

  return model.composition === null ? [startOf(model), endOf(model)] : [place, place];
}

function clausesOf(event: Ime, text: string): Shown["clauses"] {
  const clauses = event.clauses ?? [];
  const points = new Set(pointCuts(text).map((cut) => byteAt(text, cut)));
  const good = clauses.every(([start = 0, end = 0], index) => start >= (clauses[index - 1]?.[1] ?? 0) && start < end && points.has(start) && points.has(end));

  return good ? clauses : [];
}

function preedited(model: Model, event: Ime): Model {
  const raw = event.text ?? "";
  const text = cleaned(raw, model.limits.multiline);

  if (text === "") return dropped(model);
  const [from, to] = replacedBy(model, event);
  const started = model.composition === null ? { ...model, open: null } : model;
  const next = from === to ? started : edited(started, from, to, "", "composition");
  const inside = (byte: number): number => byteAt(text, floorByte(text, pointCuts(text), byte));
  const [first, second] = [event.start ?? 0, event.end ?? 0];
  const kept = raw === text;

  return {
    ...next,
    composition: {
      text,
      at: byteAt(next.text, from),
      start: kept ? inside(Math.min(first, second)) : bytesOf(text),
      end: kept ? inside(Math.max(first, second)) : bytesOf(text),
      clauses: kept ? clausesOf(event, text) : [],
    },
  };
}

function committed(model: Model, event: Ime): Model {
  const [from, to] = replacedBy(model, event);
  const raw = event.text ?? "";
  const text = fitting(cleaned(raw, model.limits.multiline), model.text.slice(0, from) + model.text.slice(to), model.limits);
  const names = (event.before ?? 0) + (event.after ?? 0) > 0;
  const base = model.composition === null ? { ...model, open: null } : { ...model, composition: null };

  return { ...(text !== "" || (raw === "" && names) ? edited(base, from, to, text, "composition") : base), open: null };
}

const finished = (model: Model): Model => (model.composition === null ? model : committed(model, { op: "ime", kind: "commit", text: model.composition.text }));

// Lines, as the program's made-up layout breaks them: after so many clusters, or nowhere.

type Line = { readonly stops: readonly number[]; readonly wraps: boolean };

function linesOf(model: Model): Line[] {
  const lines: Line[] = [];
  let start = 0;

  for (const paragraph of model.text.split("\n")) {
    const stops = clusterCuts(paragraph).map((cut) => start + cut);
    const width = model.columns === 0 ? Math.max(1, stops.length) : model.columns;

    for (let first = 0; first === 0 || first < stops.length - 1; first += width) lines.push({ stops: stops.slice(first, first + width + 1), wraps: first + width < stops.length - 1 });
    start += paragraph.length + 1;
  }

  return lines;
}

/** The end of a line that wraps is the start of the next one, and the affinity says which is meant. */
function lineOf(lines: readonly Line[], at: number, upstream: boolean): number {
  const holds = (line: Line): boolean => line.stops.includes(at);

  return upstream ? lines.findIndex(holds) : lines.findLastIndex(holds);
}

function spotIn(line: Line | undefined, column: number): ReturnType<typeof caret> {
  const stops = line?.stops ?? [0];
  const last = column >= stops.length - 1;

  return caret(stops[last ? stops.length - 1 : column] ?? 0, last && line?.wraps === true);
}

// Commands.

type Run = Extract<Operation, { op: "run" }>;

/** What a layout would answer, or the wild caret of the operation, mended: a place inside a cluster is its start. */
function navigated(model: Model, run: Run, answer: ReturnType<typeof caret>): ReturnType<typeof caret> {
  if (run.wild === undefined) return answer;
  const at = floorByte(model.text, clusterCuts(model.text), run.wild);
  const exact = byteAt(model.text, at) === Math.min(run.wild, bytesOf(model.text));

  return caret(at, exact && run.upstream === true);
}

/** An end of the selection. Where it is the focus it is the caret, on the line where the caret is. */
function edgeOf(model: Model, end: boolean): ReturnType<typeof caret> {
  const at = end ? endOf(model) : startOf(model);

  return caret(at, at === model.focus && model.upstream);
}

/** Up and Down leave a selection from its near edge. */
function leaving(model: Model, down: boolean, extend: boolean): ReturnType<typeof caret> {
  if (extend || !isRange(model)) return caret(model.focus, model.upstream);

  return edgeOf(model, down);
}

/** The place on the line above or below, or nothing, and the column that Up and Down go back to. */
function beside(model: Model, from: ReturnType<typeof caret>, down: boolean) {
  const lines = linesOf(model);
  const index = lineOf(lines, from.focus, from.upstream);
  const column = model.goal ?? lines[index]?.stops.indexOf(from.focus) ?? 0;
  const line = lines[down ? index + 1 : index - 1];

  return { column, place: line === undefined ? undefined : spotIn(line, column) };
}

function vertical(model: Model, run: Run, down: boolean, extend: boolean): Model {
  const from = leaving(model, down, extend);
  const { column, place } = beside(model, from, down);
  const ends = caret(down ? model.text.length : 0);
  // An answer that is the question means that there is no line.
  const isSame = run.wild === byteAt(model.text, from.focus) && (run.upstream ?? false) === from.upstream;
  const next = isSame ? ends : navigated(model, run, place ?? ends);

  return selecting({ ...model, goal: run.wild === undefined ? column : model.goal }, extend ? { ...next, anchor: model.anchor } : next);
}

/** Where a command other than Up and Down goes. */
function destination(model: Model, run: Run, name: string): ReturnType<typeof caret> {
  const { text, focus } = model;
  const lines = linesOf(model);
  const line = lines[lineOf(lines, focus, model.upstream)];
  const right = name.endsWith("right");
  const back = right === model.rtl;

  switch (name) {
    case "left":
    case "right":
      return navigated(model, run, caret(back ? before(clusterCuts(text), focus) : after(clusterCuts(text), focus, text)));
    case "word_left":
    case "word_right":
      return caret(back ? wordBefore(text, focus) : wordAfter(text, focus));
    case "line_start":
      return navigated(model, run, spotIn(line, 0));
    case "line_end":
      return navigated(model, run, spotIn(line, Number.POSITIVE_INFINITY));
    case "paragraph_start":
      return caret(text.slice(0, focus).lastIndexOf("\n") + 1);
    case "paragraph_end":
      return caret(focus + (text.slice(focus).split("\n")[0]?.length ?? 0));
    case "doc_end":
      return caret(text.length);
    default:
      return caret(0);
  }
}

function moved(model: Model, run: Run, name: string, extend: boolean): Model {
  if (name === "up" || name === "down") return vertical(model, run, name === "down", extend);
  const still = { ...model, goal: null };

  if (!extend && isRange(model) && (name === "left" || name === "right")) return selecting(still, edgeOf(model, (name === "right") !== model.rtl));
  const next = destination(model, run, name);

  return selecting(still, extend ? { ...next, anchor: model.anchor } : next);
}

/** Emoji, flags, keycaps and variation sequences go whole. */
const isSymbol = (cluster: string): boolean => [...cluster].some((point) => (point.codePointAt(0) ?? 0) >= 0x1f000 || /[\p{Variation_Selector}\u20E3]/u.test(point));

function backspaced(model: Model): number {
  const start = before(clusterCuts(model.text), model.focus);

  if (model.open?.kind !== "typing" || isSymbol(model.text.slice(start, model.focus))) return start;

  return before(pointCuts(model.text), model.focus);
}

/** What a deletion takes when nothing is selected. At an edge that is a line break, it takes the break. */
function deletion(model: Model, run: Run, name: string): readonly [number, number] {
  const { text, focus } = model;
  const toEnd = (end: number): number => (end === focus && text[focus] === "\n" ? focus + 1 : end);

  switch (name) {
    case "backward":
      return [backspaced(model), focus];
    case "forward":
      return [focus, after(clusterCuts(text), focus, text)];
    case "word_backward":
      return [wordBefore(text, focus), focus];
    case "word_forward":
      return [focus, wordAfter(text, focus)];
    case "to_line_start": {
      const start = destination(model, run, "line_start").focus;

      return [start === focus && text[focus - 1] === "\n" ? focus - 1 : start, focus];
    }

    case "to_line_end":
      return [focus, toEnd(destination(model, run, "line_end").focus)];
    default:
      return [focus, toEnd(destination(model, run, "paragraph_end").focus)];
  }
}

function deleted(model: Model, run: Run, name: string): Model {
  if (isRange(model)) return edited(model, startOf(model), endOf(model), "", "alone");
  const [from, to] = deletion(model, run, name);

  return from < to ? edited(model, from, to, "", name) : model;
}

function transposed(model: Model): Model {
  const { text, focus } = model;
  const line = { start: text.slice(0, focus).lastIndexOf("\n") + 1, end: destination(model, { op: "run", command: "" }, "paragraph_end").focus };
  const left = clustersOf(text.slice(line.start, focus));
  const right = clustersOf(text.slice(focus, line.end));
  const second = right.shift() ?? left.pop();
  const first = left.pop();

  if (isRange(model) || first === undefined || second === undefined) return model;
  const from = line.start + left.join("").length;

  return edited(model, from, from + first.length + second.length, second + first, "alone");
}

function stepped(model: Model, step: Step | undefined, back: boolean): Model {
  if (step === undefined) return { ...model, open: null };
  const spot = back ? step.before : step.after;

  return {
    ...model,
    ...spot,
    seq: spot.text === model.text ? model.seq : counted(model.seq),
    past: back ? model.past.slice(0, -1) : [...model.past, step],
    future: back ? [step, ...model.future] : model.future.slice(1),
    open: null,
  };
}

function edit(model: Model, run: Run): Model {
  const name = run.command;

  if (name.startsWith("delete_")) return deleted(model, run, name.slice("delete_".length));

  switch (name) {
    case "insert_newline":
    case "insert_line_break":
      return put(model, "\n", "typing");
    case "insert_tab":
      return put(model, "\t", "typing");
    case "transpose":
      return transposed(model);
    default:
      return model;
  }
}

/** The clipboard is not the field's, a read-only field is not edited, and in a single-line field the keys for lines are the app's. */
function isLeftAlone(model: Model, name: string): boolean {
  const isMove = /^(?:move|select)_/u.test(name);

  return ["copy", "cut", "paste"].includes(name) || (model.limits.read_only && !isMove && name !== "cancel") || (!model.limits.multiline && /^insert_|_up$|_down$/u.test(name));
}

function ran(model: Model, run: Run): Model {
  const name = run.command;

  if (isLeftAlone(model, name)) return model;

  switch (name) {
    case "cancel":
      return { ...dropped(model), goal: null };
    case "undo":
      return { ...stepped(dropped(model), model.past.at(-1), true), goal: null };
    case "redo":
      return { ...stepped(dropped(model), model.future[0], false), goal: null };
    default:
  }

  const ready = finished(model);

  if (name === "select_all") return { ...selecting(ready, { anchor: 0, focus: ready.text.length, upstream: false }), goal: null };
  const movement = /^(move|select)_(.*)$/u.exec(name);

  return movement === null ? { ...edit(ready, run), goal: null } : moved(ready, run, movement[2] ?? "", movement[1] === "select");
}

// The app.

/** Half of the numbers are older than a number, and half are newer. */
const isOlder = (seq: number, than: number): boolean => seq !== than && (than - seq + 2 ** 32) % 2 ** 32 < 2 ** 31;

function shared(one: readonly string[], other: readonly string[]): number {
  const differs = one.findIndex((point, index) => point !== other[index]);

  return differs < 0 ? one.length : differs;
}

/** Whether the character before a place and the one after it are both of the text that did not change. */
function isApart(old: string, next: string, at: number): boolean {
  const [from, to] = [[...old], [...next]];
  const ahead = shared(from, to);
  const behind = shared(from.slice(ahead).reverse(), to.slice(ahead).reverse());

  return at < from.slice(0, ahead).join("").length || at > from.slice(0, from.length - behind).join("").length;
}

/** The place in the new text of a place in the old one: before the change it stays, after it, it moves along, and inside is its end. */
function carried(old: string, next: string, at: number): number {
  const [from, to] = [[...old], [...next]];
  const ahead = shared(from, to);
  const behind = shared(from.slice(ahead).reverse(), to.slice(ahead).reverse());
  const tail = from.slice(from.length - behind).join("").length;

  if (at >= old.length - tail) return next.length - (old.length - at);

  return Math.min(at <= from.slice(0, ahead).join("").length ? at : next.length - tail, next.length);
}

const landing = (model: Model, raw: string): string => fitting(cleaned(raw, model.limits.multiline), "", model.limits);

function valued(model: Model, raw: string, seq: number): Model {
  if (isEcho(model, raw) || isOlder(seq, model.seq)) return model;
  const text = landing(model, raw);

  if (text === model.text) return model;
  const place = (at: number): number => (model.focused ? settle(text, carried(model.text, text, at)) : text.length);

  // A caret between two letters that are still there is on the line it was on.
  const stays = model.focused && isApart(model.text, text, model.focus) && place(model.focus) === carried(model.text, text, model.focus);

  return { ...model, text, anchor: place(model.anchor), focus: place(model.focus), upstream: stays && model.upstream, composition: null, past: [], future: [], open: null, goal: null, wroteAt: model.seq };
}

/** No maximum is a very large one. */
const unitsOf = (limits: Required<Limits>): number => (limits.max_utf16 === 0 ? Number.POSITIVE_INFINITY : limits.max_utf16);

function limited(model: Model, wanted: Limits): Model {
  const { limits } = opened(wanted);
  const now = model.limits;
  const joinsLines = now.multiline && !limits.multiline;
  const isTighter = joinsLines || limits.max_bytes < now.max_bytes || unitsOf(limits) < unitsOf(now);
  const kept = limits.read_only || joinsLines ? dropped(model) : model;
  const base: Model = isTighter ? { ...kept, limits, past: [], future: [], open: null } : { ...kept, limits };
  const text = limits.multiline ? model.text : model.text.replaceAll("\n", " ");

  return text === model.text ? base : { ...base, text, anchor: settle(text, model.anchor), focus: settle(text, model.focus) };
}

function selected(model: Model, operation: Extract<Operation, { op: "select" }>): Model {
  const ready = finished(model);
  const [size, grown] = [bytesOf(model.text), bytesOf(ready.text) - bytesOf(model.text)];
  const stops = clusterCuts(ready.text);

  // The offsets are of the text before the composition went into it.
  const moved_ = (byte: number): number => {
    const inside = Math.min(byte, size);

    return model.composition !== null && inside > model.composition.at ? inside + grown : inside;
  };

  const [anchor, focus] = [floorByte(ready.text, stops, moved_(operation.anchor)), floorByte(ready.text, stops, moved_(operation.focus))];

  return { ...selecting(ready, { anchor, focus, upstream: byteAt(ready.text, focus) === moved_(operation.focus) && operation.upstream === true }), goal: null };
}

type OfApp = Extract<Operation, { op: "open" | "limits" | "view" | "value" | "focus" }>;

const isOfApp = (operation: Operation): operation is OfApp => ["open", "limits", "view", "value", "focus"].includes(operation.op);

function byApp(model: Model, operation: OfApp): Model {
  switch (operation.op) {
    case "open":
      return opened(operation, operation.seq);
    case "limits":
      return limited(model, operation);
    case "view":
      return { ...model, columns: operation.columns ?? 0, rtl: operation.rtl ?? false };
    case "value":
      return valued(model, given(model, operation), operation.seq ?? 0);
    case "focus":
      return operation.on ? { ...model, focused: true } : { ...finished(model), open: null, focused: false };
  }
}

function composed(model: Model, event: Ime): Model {
  if (model.limits.read_only) return model;

  if (event.kind === "cancel") return dropped(model);

  return event.kind === "commit" ? committed(model, event) : preedited(model, event);
}

/** What the field is after an operation. */
export function next(model: Model, operation: Operation): Model {
  if (isOfApp(operation)) return byApp(model, operation);

  switch (operation.op) {
    case "insert":
      return model.limits.read_only ? model : put(finished(model), given(model, operation), operation.pasted === true ? "alone" : "typing");
    case "run":
      return ran(model, operation);
    case "ime":
      return composed(model, operation);
    case "select":
      return selected(model, operation);
    case "finish":
      return finished(model);
    case "cancel":
      return dropped(model);
  }
}

/** What of the state a test compares. */
function summary(seen: Seen) {
  const { text, selected: chosen, anchor, focus, upstream, composition, seq } = seen;

  return { text, selected: chosen, anchor, focus, upstream, composition, seq };
}

function expected(model: Model): ReturnType<typeof summary> {
  const { text, upstream, composition, seq } = model;

  return { text, selected: text.slice(startOf(model), endOf(model)), anchor: byteAt(text, model.anchor), focus: byteAt(text, model.focus), upstream, composition, seq };
}

type Plain = null | undefined | boolean | number | string | readonly Plain[] | { readonly [key: string]: Plain };

const differs = (one: Plain, other: Plain): boolean => JSON.stringify(one) !== JSON.stringify(other);

function changes(from: Model, to: Model): readonly boolean[] {
  // In bytes: the ends of "ß" and of "SS" are different places of a string and the same offset.
  const placeOf = ({ text, anchor, focus, upstream }: Model) => [byteAt(text, anchor), byteAt(text, focus), upstream];

  // A call that commits a preedit and deletes it again made two edits, which the app has to hear of or its next write is stale.
  return [from.text !== to.text || from.seq !== to.seq, differs(placeOf(from), placeOf(to)), differs(from.composition, to.composition)];
}

/** One operation: the model before and after it, and what the program said before and after it. */
export type Judged = { readonly operation: Operation; readonly from: Model; readonly to: Model; readonly was: Seen; readonly seen: Seen };

const show = (value: Plain): string => JSON.stringify(value);

function judgeValue({ operation, from, was, seen }: Judged): void {
  if (operation.op !== "value") return;
  const raw = given(from, operation);
  const same = !differs([summary(was), was.steps, [false, false, false]], [summary(seen), seen.steps, seen.changed]);

  if (isEcho(from, raw)) {
    assert(same, "value-echo-is-noop", `the value ${show(raw)} is the text already, and it made ${show(summary(was))} into ${show(summary(seen))}`);
  } else if (isOlder(operation.seq ?? 0, was.seq)) {
    assert(same, "stale-value-ignored", `the value ${show(raw)} is from edit ${operation.seq ?? 0} and the last is ${was.seq}, and the text became ${show(seen.text)}`);
  } else {
    assert(seen.text === landing(from, raw) && seen.seq === was.seq, "app-write-lands", `the app wrote ${show(raw)} at edit ${was.seq}, and the field has ${show(seen.text)} at ${seen.seq}`);
  }
}

/** Text goes in and may be cut: typed, pasted, committed, by a call that finishes the composition first, or from the app. */
function mayCut({ operation, from, was }: Judged): boolean {
  switch (operation.op) {
    case "insert":
    case "ime":
    case "finish":
      return true;
    case "value":
      return !isEcho(from, given(from, operation)) && !isOlder(operation.seq ?? 0, was.seq);
    case "run":
      return from.composition !== null && !operation.command.startsWith("delete_");
    default:
      return from.composition !== null;
  }
}

function judgeText(judged: Judged): void {
  const { operation, to, was, seen } = judged;
  const { max_utf16: units, max_bytes: bytes } = to.limits;
  const isStep = operation.op === "run" && (operation.command === "undo" || operation.command === "redo");

  assert(seen.text.isWellFormed() && seen.bytes === bytesOf(seen.text) && seen.utf16 === seen.text.length, "text-always-valid", `${show(seen.text)} is said to have ${seen.bytes} bytes and ${seen.utf16} units`);

  // Text over a limit that came later may stay, and undo may bring back what was deleted of it.
  if (!isStep) assert((units === 0 || seen.utf16 <= Math.max(units, was.utf16)) && seen.bytes <= Math.max(bytes, was.bytes), "text-always-valid", `${seen.utf16} units and ${seen.bytes} bytes are over the limits ${units} and ${bytes}`);

  if (mayCut(judged) && units > 0) assert(seen.utf16 === to.text.length, "text-always-valid", `with room for ${units} units, ${show(operation)} left ${seen.utf16} and not ${to.text.length}`);
}

export function judge(judged: Judged): void {
  const { operation, from, to, was, seen } = judged;

  if (operation.op === "ime" && operation.kind === "preedit") {
    assert(seen.utf16 <= was.utf16 && seen.text === to.text, "composition-never-in-text", `the preedit ${show(operation.text)} made ${show(was.text)} into ${show(seen.text)}`);
  }

  judgeText(judged);
  judgeValue(judged);
  const isStep = operation.op === "run" && (operation.command === "undo" || operation.command === "redo");
  const steps = to.past.length + to.future.length;

  if (isStep) assert(seen.text === to.text, "undo-redo-roundtrip", `${operation.command} gave ${show(seen.text)} and not ${show(to.text)}`);
  // Where the text is wrong, that is the failure, and the last rule names it.
  assert(seen.steps === steps || seen.text !== to.text, "undo-redo-roundtrip", `after ${show(operation)} there are ${seen.steps} steps and not ${steps}`);
  assert(!differs(summary(seen), expected(to)), "edit-matches-model", `${show(operation)} gave ${show(summary(seen))} and not ${show(expected(to))}`);
  assert(!differs(seen.changed, changes(from, to)), "edit-matches-model", `${show(operation)} says that text, selection and composition changed: ${show(seen.changed)}, not ${show(changes(from, to))}`);
}

type Case = Omit<Judged, "was" | "seen">;

const wrote = ({ from, to }: Case): boolean => from.text !== to.text;
const ended = ({ from, to }: Case): boolean => from.composition !== null && to.composition === null;
const isRun = ({ operation }: Case, name: RegExp): boolean => operation.op === "run" && name.test(operation.command);
const isIme = ({ operation }: Case, kind: string): boolean => operation.op === "ime" && operation.kind === kind;
const isTyped = ({ operation }: Case): boolean => operation.op === "insert" && operation.pasted !== true;
const isJoined = (each: Case): boolean => wrote(each) && each.from.past.length === each.to.past.length;

/** Backspace took less than the cluster before the caret. */
function tookMark(each: Case): boolean {
  const { from, to } = each;
  const cluster = from.focus - before(clusterCuts(from.text), from.focus);

  return isRun(each, /^delete_backward$/u) && !isRange(from) && from.composition === null && wrote(each) && from.text.length - to.text.length < cluster;
}

/** The clean text that an operation puts in, and what stays beside it. */
function entering({ operation, from }: Case): { readonly text: string; readonly rest: string } | undefined {
  const { multiline, read_only: isReadOnly } = from.limits;

  if (operation.op === "value") {
    const raw = given(from, operation);

    return isEcho(from, raw) || isOlder(operation.seq ?? 0, from.seq) ? undefined : { text: cleaned(raw, multiline), rest: "" };
  }

  if (isReadOnly) return undefined;

  if (operation.op === "insert") {
    const ready = finished(from);

    return { text: cleaned(given(from, operation), multiline), rest: ready.text.slice(0, startOf(ready)) + ready.text.slice(endOf(ready)) };
  }

  if (operation.op !== "ime" || operation.kind !== "commit") return undefined;
  const [start, end] = replacedBy(from, operation);

  return { text: cleaned(operation.text ?? "", multiline), rest: from.text.slice(0, start) + from.text.slice(end) };
}

/** The limit, and not the other one or the cleaning, is why less went in. */
function cutBy(each: Case, limit: "units" | "bytes"): boolean {
  const entry = entering(each);

  if (entry === undefined) return false;
  const { limits } = each.from;
  const alone = limit === "units" ? { ...limits, max_bytes: MAX_BYTES } : { ...limits, max_utf16: 0 };
  const taken = fitting(entry.text, entry.rest, alone);

  return taken !== entry.text && taken === fitting(entry.text, entry.rest, limits);
}

/** The rare states a run has to reach ([edit-shares] in tools/tear/README.md). */
const LABELS = {
  "edit:undo": (each) => isRun(each, /^undo$/u) && each.from.past.length > each.to.past.length,
  "edit:redo": (each) => isRun(each, /^redo$/u) && each.from.future.length > each.to.future.length,
  "edit:joined-typing": (each) => isTyped(each) && isJoined(each),
  "edit:joined-deletion": (each) => isRun(each, /^delete_/u) && isJoined(each),
  "edit:typed-over-selection": (each) => isTyped(each) && wrote(each) && isRange(each.from),
  "edit:composition-over-selection": (each) => isIme(each, "preedit") && each.from.composition === null && isRange(each.from) && wrote(each),
  "edit:composition-committed": (each) => isIme(each, "commit") && ended(each),
  "edit:composition-cancelled": (each) => isIme(each, "cancel") && ended(each),
  "edit:composition-interrupted": (each) => each.operation.op !== "ime" && ended(each),
  "edit:echo": ({ operation, from }) => operation.op === "value" && isEcho(from, given(from, operation)) && from.text !== "",
  "edit:stale": ({ operation, from }) => operation.op === "value" && !isEcho(from, given(from, operation)) && isOlder(operation.seq ?? 0, from.seq),
  "edit:app-wrote": (each) => each.operation.op === "value" && wrote(each),
  "edit:app-wrote-focused": (each) => each.operation.op === "value" && wrote(each) && each.from.focused,
  "edit:app-wrote-twice": (each) => each.operation.op === "value" && wrote(each) && each.from.wroteAt === each.from.seq,
  "edit:cut-by-units": (each) => cutBy(each, "units"),
  "edit:cut-by-bytes": (each) => cutBy(each, "bytes"),
  "edit:lines": ({ from, to }) => to.text.length > from.text.length && to.text.includes("\n"),
  "edit:up-or-down": (each) => isRun(each, /_(?:up|down)$/u) && each.from.focus !== each.to.focus,
  "edit:code-point-backspace": tookMark,
} satisfies Record<string, (each: Case) => boolean>;

export const labelsOf = (each: Case): readonly string[] => Object.entries(LABELS).flatMap(([label, holds]) => (holds(each) ? [label] : []));
