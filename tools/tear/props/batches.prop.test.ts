/**
 * Rules: [small-buffer-equals-default], [dropped-batch-applies-nothing], [earlier-batch-survives] and
 * [refused-chunk-drops-one-batch] (D-65), over generated apps on the WebAssembly module,
 * whose writer buffers a caller can size. The failure list is the "T5 part 3" table of tools/tear/README.md, rows G2 to G2f,
 * written before the rules. The shipped buffers hold 65,536 words and no generated app fills them, so the flush and overflow paths
 * run only with small ones. The oracle is the engine itself: the same app with the shipped sizes, or with nothing after the drop.
 */

import { gen, property, registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll } from "bun:test";

import { appGen } from "../gen/app.ts";
import { editedAppGen } from "../gen/edit-gen.ts";
import type { AppSpec } from "../gen/spec.ts";
import { SCHEMA_TABLES } from "../gen/tables.ts";
import { genAppBundle } from "../hosts/bundle.ts";
import { keptOnNative, keptOnWasm, LATER_WRITE, onBothHosts, refusedChunkOnNative, refusedChunkOnWasm, SMALL } from "../hosts/queued.ts";
import { runOnWasm } from "../hosts/wasm.ts";
import { BATCH_LOSES_EARLIER } from "../pins/batch-loses-earlier.ts";
import type { LastBatch, Read } from "../pins/batch-loses-earlier.ts";
import { FLUSH_LAYS_OUT } from "../pins/flush-lays-out.ts";
import { LATER_WRITE_OVERRIDDEN } from "../pins/later-write-overridden-by-shorthand.ts";
import { READ_ON_ONE_SIDE } from "../pins/read-on-one-side-only.ts";
import { DROPPED_BATCH_KEEPS_CHUNKS } from "../pins/dropped-batch-keeps-chunks.ts";
import { REFUSED_CHUNK_STOPS_APP } from "../pins/refused-chunk-stops-app.ts";
import { assertShares, failure, over, SEED, tallyOf, TIMEOUT_MS } from "./support.ts";

registerProfile("batches", { maxRuns: 25, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

// Three kinds of last batch and three read places, so more cases: with 25 a share misses its threshold on some seeds.
registerProfile("kept-batches", { maxRuns: 50, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

// Each case sends 17 MiB of text through every host, and the app it runs in hardly matters.
registerProfile("refused-chunk", { maxRuns: 1, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

const SPLIT = tallyOf([["batch:split", 90]]);

const DROPPED = tallyOf([["batch:dropped-after-flush", 90]]);

/** The app with two long texts in it, so its mount is more than one chunk however few nodes it has. */
function splitGen() {
  return editedAppGen(SCHEMA_TABLES).map((spec): AppSpec => ({ nodes: [...spec.nodes, ...fillers()], edits: spec.edits ?? [] }));
}

/** A text that fits the small string buffer alone and not twice, so the second one flushes the batch so far to the engine. */
const FILLER = "y".repeat(600);

const textNode = (text: string) => ({ parent: 0, kind: "Text" as const, style: [], text });

const fillers = () => [textNode(FILLER), textNode(FILLER)];

function seen(tally: ReturnType<typeof tallyOf>, label: string): void {
  tally.hits.set(label, (tally.hits.get(label) ?? 0) + 1);
}

propTest(
  "small-buffer-equals-default",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "batches" },
  over(splitGen(), SPLIT, async (spec) => {
    const bundle = await genAppBundle();
    const shipped = await runOnWasm(bundle, spec);
    const small = await runOnWasm(bundle, spec, SMALL);

    if (small.flushes > 0) seen(SPLIT, "batch:split");
    const problem = small.errors[0] ?? small.refusal;

    if (problem !== "") throw failure("small-buffer-equals-default", spec, "with small buffers: " + problem);

    if (small.tree !== shipped.tree) throw failure("small-buffer-equals-default", spec, "the tree with small buffers is not the tree with the shipped ones");
  }),
);

/** An app whose last node's text cannot fit the small string buffer. The rule adds a later batch: a style write on the root (LATER_WRITE),
 * which the engine never got and so has to refuse. The rule owns that write, so a pin cannot carry an older one. */
function tooBigGen() {
  return gen.record({ spec: appGen(SCHEMA_TABLES), length: gen.int({ min: SMALL.stringBytes + 1, max: 3 * SMALL.stringBytes }) }).map(
    ({ spec, length }): AppSpec => ({ nodes: [...spec.nodes, ...fillers(), textNode("x".repeat(length))] }),
  );
}

propTest(
  "dropped-batch-applies-nothing",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "batches" },
  over(
    tooBigGen(),
    DROPPED,
    async (spec) => {
      const bundle = await genAppBundle();
      const app: AppSpec = { nodes: spec.nodes, edits: [LATER_WRITE] };
      const nothingAfter = await runOnWasm(bundle, { nodes: spec.nodes }, SMALL);
      const later = await runOnWasm(bundle, app, SMALL);

      if (later.flushes > 0) seen(DROPPED, "batch:dropped-after-flush");

      if (!later.errors.some((message) => message.includes("(overflow)"))) {
        throw failure("dropped-batch-applies-nothing", app, "a text too big for the buffer was not reported as an overflow: " + (later.errors[0] ?? "no error"));
      }

      if (!later.refusal.startsWith("unknown_id")) {
        throw failure("dropped-batch-applies-nothing", app, "a later batch brought in nodes of the dropped one: the write to its root was not refused (" + (later.refusal || "applied") + ")");
      }

      if (later.tree !== nothingAfter.tree) throw failure("dropped-batch-applies-nothing", app, "a later batch brought part of the dropped one into the tree");
    },
    () => [],
    null,
    // A plant run has to find its bug with a generated case, which has a replay token; an example that fails has none.
    Bun.env["SCX_PLANT_BUG"] === undefined && Bun.env["SCX_PLANT_PROOF"] === undefined ? [DROPPED_BATCH_KEEPS_CHUNKS, LATER_WRITE_OVERRIDDEN] : [],
  ),
);

/** A plant run has to find its bug with a generated case, which has a replay token; an example that fails has none. */
function pinned<Value, T>(rule: T & { example: (values: [Value]) => T }, shrunk: Value): T {
  return Bun.env["SCX_PLANT_BUG"] === undefined && Bun.env["SCX_PLANT_PROOF"] === undefined ? rule.example([shrunk]) : rule;
}

/**
 * [earlier-batch-survives]: batches that committed and were not applied yet (timers between two frames) all apply, whatever the next
 * batch does: it fails with nothing flushed, fails after it flushed, or flushes and succeeds. A read, which applies, may come
 * between or inside. The oracle is the same engine with the shipped buffer sizes, and without the failed batch.
 */
const KEPT = tallyOf([["keeps:fails", 10], ["keeps:fails-after-flush", 10], ["keeps:applies-after-flush", 10], ["keeps:read-between", 10], ["keeps:read-inside", 10]]);

propTest(
  "dropped-batch-keeps-earlier",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "kept-batches" },
  pinned(
    pinned(
      property(
        gen.record({
          spec: editedAppGen(SCHEMA_TABLES),
          last: gen.constantFrom<LastBatch>("fails", "fails-after-flush", "applies-after-flush"),
          read: gen.constantFrom<Read>("none", "between", "inside"),
        }),
        async (queued) => {
          KEPT.cases += 1;
          seen(KEPT, "keeps:" + queued.last);

          if (queued.read !== "none") seen(KEPT, "keeps:read-" + queued.read);
          const problem = await onBothHosts(keptOnWasm(queued), keptOnNative(queued));

          if (problem !== "") throw failure("dropped-batch-keeps-earlier", queued.spec, "last batch " + queued.last + ", read " + queued.read + ": " + problem);
        },
      ),
      BATCH_LOSES_EARLIER,
    ),
    FLUSH_LAYS_OUT,
  ),
);

/**
 * [refused-chunk-drops-one-batch]: a batch past the engine's pending chunk limit is lost and nothing else is. The earlier batch
 * stays, a later one applies, and the engine reports no refused batch, which would stop the app.
 */
propTest(
  "refused-chunk-drops-one-batch",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "refused-chunk" },
  pinned(
    pinned(
      property(editedAppGen(SCHEMA_TABLES), async (spec) => {
        const problem = await onBothHosts(refusedChunkOnWasm(spec), refusedChunkOnNative(spec));

        if (problem !== "") throw failure("refused-chunk-drops-one-batch", spec, problem);
      }),
      REFUSED_CHUNK_STOPS_APP,
    ),
    READ_ON_ONE_SIDE,
  ),
);

afterAll(() => {
  assertShares("kept batches", KEPT);
  assertShares("split batches", SPLIT);
  assertShares("dropped batches", DROPPED);
});
