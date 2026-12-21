/**
 * `scx-gen` (tear T2): the C++ app of a generated spec. Rows 39 and 50 to 60 of engine/scx/README.md, the ones a spec file and `--drive` can
 * show. The case names:
 *  39. SHA-256 of files of 0, 1, 55, 56, 63, 64 and 65 bytes. [sha256-vectors]
 *  50. A bad spec exits 2 and names SCX_GEN_SPEC. [gen-bad-spec]
 *  54. A wait of 1 ms runs exactly one edit. [gen-edit-steps]
 *  55. Nothing is left after what was inserted is removed. [gen-nothing-left]
 */

import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { binary, DEFAULT_BACKEND } from "./js.ts";

const DIRECTORY = join("artifacts", "e2e", "gen");
const TIMEOUT_MS = 60_000;
const GEN = binary("scx-gen", DEFAULT_BACKEND);

mkdirSync(DIRECTORY, { recursive: true });

/** A reply line: the fields the cases read. */
type Line = { readonly type?: string; readonly nodes?: number; readonly timers?: number; readonly listeners?: number; readonly handlers?: number | null };

async function run(args: readonly string[], env: Readonly<Record<string, string>>, input = "") {
  const child = Bun.spawn([GEN, ...args], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });

  void child.stdin.write(input);
  void child.stdin.end();
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);

  // SAFETY: --drive prints one JSON object per line (engine/scx/src/drive.cc), with the fields of Line.
  const lines = out.split(/\r?\n/u).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Line);

  return { out, err, code, lines };
}

function spec(name: string, body: string): string {
  const path = join(DIRECTORY, name);

  writeFileSync(path, body);

  return path;
}

const VIEW = { parent: -1, kind: "View", props: [] };
const CHILD = { parent: 0, kind: "View", props: [] };

describe("scx-gen", () => {
  test("[sha256-vectors] the hash of a file of each padding length equals Bun's", async () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
      const bytes = Uint8Array.from({ length }, (_, at) => (at * 31 + 7) % 256);
      const path = join(DIRECTORY, `vector-${length}.bin`);

      writeFileSync(path, bytes);
      const done = await run(["--sha256", path], {});

      expect(done.out.trim()).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    }
  }, TIMEOUT_MS);

  test("[gen-bad-spec] each bad spec exits 2 and names SCX_GEN_SPEC", async () => {
    const bad = [
      join(DIRECTORY, "missing.json"),
      spec("not-json.json", "{not json"),
      spec("unknown.json", JSON.stringify({ nodes: [VIEW], extra: 1 })),
      spec("parent.json", JSON.stringify({ nodes: [VIEW, { parent: 5, kind: "View", props: [] }] })),
      spec("style.json", JSON.stringify({ nodes: [{ ...VIEW, props: [{ prop: "noSuchProp", bits: 1 }] }] })),
    ];

    for (const path of bad) {
      const done = await run(["--drive"], { SCX_GEN_SPEC: path });

      expect(done.code).toBe(2);
      expect(done.err).toContain("scx-gen");
    }

    expect((await run(["--drive"], { SCX_GEN_SPEC: "" })).code).toBe(2);
  }, TIMEOUT_MS);

  test("[gen-edit-steps] [gen-nothing-left] a wait of 1 ms runs one edit; removing what was inserted leaves the counts where they were", async () => {
    const path = spec("edits.json", JSON.stringify({ nodes: [VIEW], edits: [{ nodes: [VIEW, CHILD] }, { nodes: [VIEW, CHILD, { ...CHILD, kind: "Pressable" }] }, { nodes: [VIEW] }] }));
    const done = await run(["--drive"], { SCX_GEN_SPEC: path }, '{"step":"state"}\n{"step":"wait","ms":1}\n{"step":"state"}\n{"step":"wait","ms":1}\n{"step":"state"}\n{"step":"wait","ms":1}\n{"step":"state"}\n');
    const states = done.lines.filter((line) => line.type === "state");

    expect(done.code).toBe(0);
    const start = states[0]?.nodes ?? 0;

    expect(states.map((state) => state.nodes)).toEqual([start, start + 1, start + 2, start]);
    expect(states[3]).toMatchObject({ timers: 0, handlers: states[0]?.handlers, listeners: states[0]?.listeners });
  }, TIMEOUT_MS);
});
