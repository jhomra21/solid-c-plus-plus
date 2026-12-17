/**
 * End-to-end test of the op decoder: every bad buffer the failure list in engine/tree/src/decoder.cc names
 * is written as a real binary script and fed to the real scx-ops-replay executable. Each case checks that
 * the batch is refused with the right reason, that the tree is byte-for-byte the one before (the replay
 * prints the node count and a hash of the whole tree dump after every record), and that nothing crashed.
 *
 * The numbers in the comments are the items of that failure list. The files and results are kept in
 * artifacts/e2e/ops-replay/ so a failure can be replayed by hand: `scx-ops-replay artifacts/e2e/ops-replay/<case>.bin`.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Command, ElementType, EventBit, LIMITS, Prop } from "../../schema/generated/schema.ts";
import { f32Bits, nodeId, OpBatch, RECORD_APPLY, RECORD_FLUSH } from "./ops.ts";

import type { HeaderLies } from "./ops.ts";

const ARTIFACT_DIR = join("artifacts", "e2e", "ops-replay");
const TIMEOUT_MS = 30_000;
const ROOT = 1;
const PAGE = nodeId(2);
const BOX = nodeId(3);
const LABEL = nodeId(4);
const LABEL_TEXT = nodeId(5);
const SPARE = nodeId(6);
const NEVER_CREATED = nodeId(900);

type Outcome = {
  readonly file: string;
  readonly op: "apply" | "flush";
  readonly status: string;
  readonly reason: string;
  readonly detail?: string;
  readonly opIndex?: number;
  readonly listens?: number;
  readonly liveBindings?: number;
  readonly animatesIgnored?: number;
  readonly commandsIgnored?: number;
  readonly nodes: number;
  readonly frameSeq: number;
  readonly treeHash: string;
};

type Expectation = { readonly status: "rejected" | "pending" | "refused" | "taken" | "applied"; readonly reason: string };

type Case = {
  readonly name: string;
  /** Failure list items this case covers. */
  readonly items: string;
  /** Records applied successfully before the case, after the baseline. */
  readonly setup?: readonly Buffer[];
  readonly records: readonly Buffer[];
  readonly expect: Expectation;
};

function executablePath(): string {
  const preset = Bun.env["SCX_PRESET"] ?? (process.platform === "win32" ? "win-debug" : "mac-debug");

  return join("build", preset, "bin", process.platform === "win32" ? "scx-ops-replay.exe" : "scx-ops-replay");
}

/** A page with a box and a text label: five nodes below the root, frame 1. */
function baseline(): Buffer {
  return new OpBatch()
    .create(PAGE, ElementType.view)
    .create(BOX, ElementType.view)
    .create(LABEL, ElementType.text)
    .createText(LABEL_TEXT, "hello")
    .insert(LABEL, LABEL_TEXT)
    .insert(ROOT, PAGE)
    .insert(PAGE, BOX)
    .insert(PAGE, LABEL)
    .setF32(BOX, Prop.width, 40)
    .commit(1)
    .record();
}

/** Good ops, then the bad one, then a COMMIT: the good ones must be rolled back. */
function withGoodOpsBefore(bad: (batch: OpBatch) => OpBatch): OpBatch {
  const batch = new OpBatch().create(SPARE, ElementType.view).insert(PAGE, SPARE).setF32(BOX, Prop.height, 10);

  return bad(batch).commit(2);
}

function applyBad(bad: (batch: OpBatch) => OpBatch): Buffer {
  return withGoodOpsBefore(bad).record();
}

const REJECTED: Expectation = { status: "rejected", reason: "" };

function rejected(name: string, items: string, reason: string, bad: (batch: OpBatch) => OpBatch): Case {
  return { name, items, records: [applyBad(bad)], expect: { ...REJECTED, reason } };
}

function lies(name: string, items: string, reason: string, header: HeaderLies): Case {
  const batch = new OpBatch().create(SPARE, ElementType.view).insert(PAGE, SPARE).commit(2);

  return { name, items, records: [batch.record(RECORD_APPLY, header)], expect: { ...REJECTED, reason } };
}

/** A flushed chunk of LISTEN ops on the root: three words each, whole ops, no COMMIT. */
function listenChunk(ops: number): Buffer {
  const batch = new OpBatch();

  for (let count = 0; count < ops; count += 1) batch.listen(ROOT, 0);

  return batch.record(RECORD_FLUSH);
}

/** Two of these hold more than LIMITS.maxPendingChunkWords words, and each fits alone. */
const HALF_LIMIT_OPS = Math.floor(LIMITS.maxPendingChunkWords / 6) + 1;

const AFTER_DESTROY = [new OpBatch().destroy(BOX).commit(2).record()];

const CASES: readonly Case[] = [
  lies("bad-magic", "1", "bad_magic", { magic: 0x12345678 }),
  lies("bad-version", "1", "bad_version", { version: 2 }),
  lies("cursor-inside-header", "2", "bad_cursor", { writeCursor: 2 }),
  lies("write-cursor-past-buffer", "3", "buffer_overflow", { writeCursor: 5000 }),
  lies("string-cursor-past-buffer", "3", "buffer_overflow", { stringCursor: 5000 }),
  rejected("zero-word-count", "4", "zero_word_count", (batch) => batch.raw(1, [], 0)),
  rejected("truncated-op", "5", "truncated_op", (batch) => batch.raw(1, [SPARE], 9)),
  rejected("unknown-opcode", "6", "unknown_opcode", (batch) => batch.raw(99, [1])),
  rejected("word-count-too-small", "7", "bad_word_count", (batch) => batch.raw(1, [nodeId(7)])),
  rejected("style-block-count-lies", "7", "bad_word_count", (batch) => batch.styleBlock(BOX, [[Prop.width, f32Bits(5)]], 3)),
  rejected("command-wrong-arguments", "7", "bad_word_count", (batch) => batch.command(BOX, Command.scrollTo, [1])),
  {
    name: "no-commit",
    items: "8",
    records: [new OpBatch().create(SPARE, ElementType.view).insert(PAGE, SPARE).record()],
    expect: { status: "pending", reason: "no_commit" },
  },
  {
    name: "commit-inside-chunk",
    items: "9",
    records: [
      new OpBatch().create(SPARE, ElementType.view).commit(2).record(RECORD_FLUSH),
      new OpBatch().insert(PAGE, SPARE).commit(3).record(),
    ],
    expect: { status: "rejected", reason: "commit_in_chunk" },
  },
  {
    name: "frame-seq-repeats",
    items: "10",
    records: [new OpBatch().setF32(BOX, Prop.width, 9).commit(1).record()],
    expect: { status: "rejected", reason: "frame_seq_backwards" },
  },
  {
    name: "pending-chunks-over-the-limit",
    items: "32",
    records: [listenChunk(HALF_LIMIT_OPS), listenChunk(HALF_LIMIT_OPS), new OpBatch().commit(2).record()],
    expect: { status: "rejected", reason: "pending_chunk_limit" },
  },
  rejected("frame-seq-zero", "10", "frame_seq_backwards", (batch) => batch.commit(0)),
  rejected("id-zero", "11", "invalid_id", (batch) => batch.setF32(0, Prop.width, 1)),
  rejected("id-slot-past-limit", "11", "invalid_id", (batch) => batch.destroy(nodeId(LIMITS.maxNodes + 5))),
  rejected("unknown-id", "12", "unknown_id", (batch) => batch.setF32(NEVER_CREATED, Prop.width, 1)),
  {
    name: "stale-generation",
    items: "13",
    setup: AFTER_DESTROY,
    records: [new OpBatch().setF32(BOX, Prop.width, 1).commit(3).record()],
    expect: { status: "rejected", reason: "stale_id" },
  },
  {
    name: "create-with-wrong-generation",
    items: "13",
    setup: AFTER_DESTROY,
    records: [new OpBatch().create(nodeId(3, 0), ElementType.view).commit(3).record()],
    expect: { status: "rejected", reason: "stale_id" },
  },
  rejected("id-with-old-generation", "13", "stale_id", (batch) => batch.setF32(nodeId(3, 4), Prop.width, 1)),
  rejected("id-reused-while-alive", "14", "id_in_use", (batch) => batch.create(BOX, ElementType.view)),
  rejected("insert-cycle", "15", "cycle", (batch) => batch.insert(BOX, PAGE)),
  rejected("insert-into-itself", "15", "cycle", (batch) => batch.insert(BOX, BOX)),
  rejected("insert-view-into-text-element", "16", "text_parent", (batch) => batch.insert(LABEL, BOX)),
  rejected("insert-text-node-into-view", "16", "text_parent", (batch) => batch.insert(BOX, LABEL_TEXT)),
  rejected("insert-onto-text-node", "20", "text_parent", (batch) => batch.insert(LABEL_TEXT, BOX)),
  rejected("before-is-not-a-child", "17", "not_a_child", (batch) => batch.insert(PAGE, SPARE, BOX).insert(BOX, SPARE, LABEL)),
  rejected("before-is-the-child-itself", "17", "not_a_child", (batch) => batch.insert(PAGE, BOX, BOX)),
  rejected("remove-non-child", "17", "not_a_child", (batch) => batch.remove(BOX, LABEL)),
  rejected("destroy-root", "18", "root_op", (batch) => batch.destroy(ROOT)),
  rejected("insert-root", "18", "root_op", (batch) => batch.insert(PAGE, ROOT)),
  rejected("remove-root", "18", "root_op", (batch) => batch.remove(PAGE, ROOT)),
  rejected("set-text-on-element", "19", "not_text_node", (batch) => batch.setText(BOX, "no")),
  rejected("unknown-prop", "21", "unknown_prop", (batch) => batch.setF32(BOX, 99, 1)),
  rejected("unknown-prop-in-style-block", "21", "unknown_prop", (batch) => batch.styleBlock(BOX, [[0, 0]])),
  rejected("unknown-element-type", "22", "unknown_element_type", (batch) => batch.create(nodeId(7), 9)),
  rejected("f32-on-color-prop", "23", "prop_type_mismatch", (batch) => batch.setF32(BOX, Prop.fill, 1)),
  rejected("str-on-number-prop", "23", "prop_type_mismatch", (batch) => batch.setStr(BOX, Prop.width, "wide")),
  rejected("nan-value", "24", "bad_value", (batch) => batch.raw(6, [BOX, Prop.width, 0x7fc00000])),
  rejected("infinite-value", "24", "bad_value", (batch) => batch.raw(6, [BOX, Prop.width, 0x7f800000])),
  rejected("negative-width", "24", "bad_value", (batch) => batch.setF32(BOX, Prop.width, -1)),
  rejected("opacity-above-one", "24", "bad_value", (batch) => batch.setF32(BOX, Prop.opacity, 1.5)),
  rejected("opacity-below-zero", "24", "bad_value", (batch) => batch.setF32(BOX, Prop.opacity, -0.1)),
  rejected("shadow-blur-past-limit", "24", "bad_value", (batch) => batch.setF32(BOX, Prop.shadowBlur, 5000)),
  rejected("enum-past-last-name", "24", "bad_value", (batch) => batch.setU32(BOX, Prop.flexDirection, 9)),
  rejected("unknown-event-bits", "25", "bad_event_mask", (batch) => batch.listen(BOX, EventBit.layout * 2)),
  rejected("live-slot-past-table", "26", "bad_slot", (batch) => batch.bindLive(BOX, Prop.radius, LIMITS.maxLiveSlots, 1, 0)),
  rejected("live-binding-a-layout-prop", "31", "prop_type_mismatch", (batch) => batch.bindLive(BOX, Prop.width, 3, 1, 0)),
  rejected("unknown-command", "27", "bad_command", (batch) => batch.command(BOX, 99)),
  rejected("string-length-past-arena", "28", "string_range", (batch) => batch.createTextAt(nodeId(7), 0, 10)),
  rejected("string-offset-past-arena", "28", "string_range", (batch) => batch.createTextAt(nodeId(7), 0xfffffff0, 32)),
  rejected("string-over-limit", "28", "string_range", (batch) => batch.createTextAt(nodeId(7), 0, LIMITS.maxStringBytes + 1)),
  rejected("invalid-utf8", "29", "bad_utf8", (batch) => {
    const [offset, length] = batch.arena([0xff, 0xfe, 0x41]);

    return batch.createTextAt(nodeId(7), offset, length);
  }),
  rejected("overlong-utf8", "29", "bad_utf8", (batch) => {
    const [offset, length] = batch.arena([0xc0, 0x80]);

    return batch.createTextAt(nodeId(7), offset, length);
  }),
  {
    name: "bad-op-in-chunk-drops-the-batch",
    items: "30",
    records: [
      new OpBatch().create(SPARE, ElementType.view).insert(PAGE, SPARE).setF32(NEVER_CREATED, Prop.width, 1).record(RECORD_FLUSH),
      new OpBatch().setF32(BOX, Prop.width, 7).commit(2).record(),
    ],
    expect: { status: "rejected", reason: "unknown_id" },
  },
  {
    name: "truncated-chunk-is-refused",
    items: "5, 30",
    records: [
      new OpBatch().create(SPARE, ElementType.view).raw(1, [nodeId(7)], 9).record(RECORD_FLUSH),
      new OpBatch().setF32(BOX, Prop.width, 7).commit(2).record(),
    ],
    expect: { status: "rejected", reason: "truncated_op" },
  },
];

type Good = { readonly name: string; readonly records: readonly Buffer[]; readonly check: (last: Outcome) => void };

const GOOD: readonly Good[] = [
  {
    name: "stored-and-ignored-ops-are-counted",
    records: [
      new OpBatch()
        .listen(BOX, EventBit.press | EventBit.pointerDown)
        .bindLive(BOX, Prop.radius, 3, 2, 1)
        .animate(BOX, Prop.width, 80, 1)
        .command(BOX, Command.focus)
        .commit(2)
        .record(),
    ],
    check: (last) => {
      expect(last.status).toBe("applied");
      expect([last.listens, last.liveBindings, last.animatesIgnored, last.commandsIgnored]).toEqual([1, 1, 1, 1]);
    },
  },
  {
    name: "destroy-removes-the-subtree",
    records: [new OpBatch().destroy(PAGE).commit(2).record()],
    check: (last) => {
      expect(last.status).toBe("applied");
      expect(last.nodes).toBe(1);
    },
  },
  {
    name: "chunk-is-applied-with-the-next-commit",
    records: [
      new OpBatch().create(SPARE, ElementType.view).record(RECORD_FLUSH),
      new OpBatch().insert(PAGE, SPARE).commit(2).record(),
    ],
    check: (last) => {
      expect(last.status).toBe("applied");
      expect(last.nodes).toBe(6);
    },
  },
  {
    name: "ops-after-the-last-commit-wait",
    records: [new OpBatch().create(SPARE, ElementType.view).commit(2).create(nodeId(7), ElementType.view).record()],
    check: (last) => {
      expect(last.status).toBe("applied");
      expect(last.nodes).toBe(6);
      expect(last.frameSeq).toBe(2);
    },
  },
];

type Replay = { readonly code: number; readonly stderr: string; readonly outcomes: readonly Outcome[] };

function parseOutcome(line: string): Outcome {
  // SAFETY: scx-ops-replay prints one JSON object of exactly this shape per record.
  return JSON.parse(line) as Outcome;
}

async function replay(name: string, records: readonly Buffer[]): Promise<Replay> {
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  const file = join(ARTIFACT_DIR, `${name}.bin`);

  writeFileSync(file, Buffer.concat(records));
  const child = Bun.spawn([executablePath(), file], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  const outcomes = stdout.split(/\r?\n/u).flatMap((line) => (line.startsWith("{") ? [parseOutcome(line)] : []));

  writeFileSync(join(ARTIFACT_DIR, `${name}.json`), `${JSON.stringify(outcomes, null, 2)}\n`);

  return { code, stderr, outcomes };
}

function lastOf(outcomes: readonly Outcome[]): Outcome {
  const last = outcomes.at(-1);

  if (last === undefined) throw new Error("the replay printed nothing");

  return last;
}

describe("scx-ops-replay: bad buffers are refused and leave the tree alone", () => {
  rmSync(ARTIFACT_DIR, { recursive: true, force: true });

  test.each(CASES.map((testCase) => [testCase.name, testCase] as const))(
    "%s",
    async (_name, testCase) => {
      const setup = [baseline(), ...(testCase.setup ?? [])];
      const result = await replay(testCase.name, [...setup, ...testCase.records]);
      const before = result.outcomes[setup.length - 1];
      const last = lastOf(result.outcomes);

      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.outcomes.length).toBe(setup.length + testCase.records.length);
      expect(before?.status).toBe("applied");
      expect(last.status).toBe(testCase.expect.status);
      expect(last.reason).toBe(testCase.expect.reason);
      expect(last.nodes).toBe(before?.nodes ?? -1);
      expect(last.frameSeq).toBe(before?.frameSeq ?? -1);
      expect(last.treeHash).toBe(before?.treeHash ?? "");
    },
    TIMEOUT_MS,
  );

  test("every item of the failure list has a case", () => {
    const covered = new Set(CASES.flatMap((testCase) => testCase.items.split(", ")));

    for (let item = 1; item <= 29; item += 1) expect(covered.has(String(item))).toBe(true);

    for (const item of ["30", "31", "32"]) expect(covered.has(item)).toBe(true);
  });
});

describe("scx-ops-replay: good buffers apply", () => {
  test.each(GOOD.map((good) => [good.name, good] as const))(
    "%s",
    async (_name, good) => {
      const result = await replay(good.name, [baseline(), ...good.records]);

      expect(result.code).toBe(0);
      expect(result.outcomes[0]?.status).toBe("applied");
      expect(result.outcomes[0]?.nodes).toBe(5);
      good.check(lastOf(result.outcomes));
    },
    TIMEOUT_MS,
  );
});
