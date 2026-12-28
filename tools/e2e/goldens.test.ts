/**
 * Goldens for hello, the reconcile lab and the 5,000-node scene (Phase 1 M5, D-57 Q5): every picture is checked with the shared
 * tolerance of golden.ts against a checked-in image made on the hardware adapter, on the hardware adapter and on WARP. Paint-lab's
 * own goldens (which hold the clip and transform scenes of M3) use the same helper.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. A picture changes with no one meaning it to -> its golden differs by more than 2 levels in more than 0.5% of the pixels.
 *  2. WARP and the hardware adapter draw a scene differently in a way that is not rounding -> the WARP run fails against the hardware golden.
 *  3. A second run on one machine is not the same picture -> expectIdentical, byte for byte, on the adapter of the run.
 *  4. The tolerance helper accepts too much or too little -> its own cases: a one-level change on every pixel passes, three levels on 1% does not.
 *  5. The tapped hello is not the "on" scene -> the after-tap snapshot of tap.json is checked against the golden of --scene on.
 *  6. Run batching (batch.h) changes a picture -> the 5,000-node golden was made with batching off and is checked with it on.
 *  7. A kept batch is patched or reused and draws another picture than a fresh process would -> hello after its tap, with batching forced on
 *     (a fill patched, the knob rebuilt) and off, is identical, byte for byte, to a fresh process started in that state.
 *
 * The shared pieces of the per-channel cap (D-64, tools/ref/README.md has their failure list) are checked here too; the golden
 * check itself is still the rule above.
 *
 * Goldens: tools/e2e/fixtures/{hello,reconcile-lab,bench-static}/. SCX_UPDATE_GOLDENS=1 rewrites them from the hardware adapter.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { keyName, readAdapter } from "../ref/adapter.ts";
import { capFor, CEILING, parseCaps } from "../ref/caps.ts";
import { comparePictures } from "../ref/compare.ts";
import { assertSameCorpus, decodeCorpus, encodeCorpus } from "../ref/corpus.ts";
import { loadPng, PRIMARY, runExecutable, SCENARIOS } from "./examples.ts";
import { CASES, goldenPath, snapArguments } from "./golden-cases.ts";
import { compareToGolden, expectGolden, expectIdentical, goldenName, LEVELS, SHARE, writeReport } from "./golden.ts";

import type { GoldenCase } from "./golden-cases.ts";
import type { GoldenDiff } from "./golden.ts";
import type { Image } from "./png.ts";

const ARTIFACT_DIR = join("artifacts", "e2e", "goldens");
const FIXTURES = join("tools", "e2e", "fixtures");
const TIMEOUT_MS = 90_000;

mkdirSync(ARTIFACT_DIR, { recursive: true });

async function snap(slug: string, environment: Readonly<Record<string, string>>, entry: GoldenCase, tag: string): Promise<string> {
  const name = entry.scene ?? "scene";
  const path = join(ARTIFACT_DIR, `${slug}-${entry.directory}-${tag}-${goldenName(name, entry.scale)}`);
  const run = await runExecutable(entry.executable, snapArguments(entry, path), environment);

  expect(run.code, run.stderr).toBe(0);
  expect(run.stderr.toLowerCase()).not.toContain("gpu error");

  return path;
}

function flat(value: number, level: number): Image {
  return { width: 100, height: 100, rgba: new Uint8Array(100 * 100 * 4).fill(level + value) };
}

describe("[tolerance] the shared helper", () => {
  test("a one-level change on every pixel passes, three levels on every pixel and two on none do not", () => {
    expect(compareToGolden(flat(1, 100), flat(0, 100)).share).toBe(0);
    expect(compareToGolden(flat(2, 100), flat(0, 100)).share).toBe(0);
    expect(compareToGolden(flat(3, 100), flat(0, 100)).share).toBe(1);
    expect(LEVELS).toBe(2);
    expect(SHARE).toBe(0.005);
  });

  test("0.5% of the pixels may differ and 0.6% may not", () => {
    const golden = flat(0, 100);
    const actual = flat(0, 100);

    for (let pixel = 0; pixel < 50; pixel += 1) actual.rgba[pixel * 4] = 200;
    expect(compareToGolden(actual, golden).share).toBeLessThanOrEqual(SHARE);

    for (let pixel = 0; pixel < 60; pixel += 1) actual.rgba[pixel * 4] = 200;
    expect(compareToGolden(actual, golden).share).toBeGreaterThan(SHARE);
  });
});

/** A cache directory with one key.txt as engine/gpu/src/device.cc writes it. */
function cacheWith(vendor: string, device: string, name: string, backend: string): string {
  const root = mkdtempSync(join(tmpdir(), "scx-key-"));

  mkdirSync(join(root, "one"));
  writeFileSync(join(root, "one", "key.txt"), `scx shader cache 1\nbackend ${backend}\nvendor ${vendor} device ${device}\nadapter ${name}\ndriver d\n`);

  return root;
}

describe("[adapter-key] what a cap is recorded under", () => {
  test("backend, kind and vendor id of a run; WARP is software even when the line says integrated", () => {
    const nvidia = cacheWith("0x10de", "0x2c05", "RTX [nvidia]", "D3D11");
    const warp = cacheWith("0x1414", "0x8c", "Basic [microsoft]", "D3D12");

    expect(keyName(readAdapter("scx-hello: adapter RTX [nvidia] (discrete, D3D11)\r\n", nvidia).key)).toBe("d3d11/discrete/0x10de");
    expect(keyName(readAdapter("scx-hello: adapter Basic [microsoft] (integrated, D3D12)\n", warp).key)).toBe("d3d12/software/0x1414");
  });

  test("a run with no adapter line, or no key.txt that names its adapter, is an error", () => {
    const cache = cacheWith("0x10de", "0x2c05", "RTX [nvidia]", "D3D11");

    expect(() => readAdapter("nothing\n", cache)).toThrow("no adapter line");
    expect(() => readAdapter("x: adapter RTX [nvidia] (discrete, D3D12)\n", cache)).toThrow("no key.txt");
    expect(() => readAdapter("x: adapter Other (discrete, D3D11)\n", cache)).toThrow("no key.txt");
  });
});

describe("[caps-file] tools/ref/caps.json", () => {
  test("every cap is at most the ceiling, and an adapter with no row is told apart from a measured one", () => {
    expect(capFor({ backend: "d3d11", kind: "discrete", vendor: 0x10de })).toEqual({ cap: 0, measured: true });
    expect(capFor({ backend: "vulkan", kind: "discrete", vendor: 0x1002 })).toEqual({ cap: CEILING, measured: false });
    expect(CEILING).toBe(2);
  });

  test("a cap over the ceiling, or two rows for one adapter, is refused", () => {
    const row = { backend: "d3d11", kind: "discrete", vendor: "0x10de", cap: 3 };

    expect(() => parseCaps(JSON.stringify({ rows: [row] }))).toThrow("from 0 to 2");
    expect(() => parseCaps(JSON.stringify({ rows: [{ ...row, cap: 1 }, { ...row, cap: 1 }] }))).toThrow("two rows");
  });
});

describe("[cap-compare] no share and no average: one pixel over the cap is counted", () => {
  test("a delta of the cap on every pixel is not over it, one pixel one level more is", () => {
    const golden = flat(0, 100);
    const one = flat(0, 100);

    expect(comparePictures(golden, flat(CEILING, 100), CEILING).over).toBe(0);
    one.rgba[(7 * 100 + 3) * 4] = 100 + CEILING + 1;
    expect(comparePictures(golden, one, CEILING)).toMatchObject({ over: 1, maxDelta: CEILING + 1, worstAt: { x: 3, y: 7 }, histogram: [9999, 0, 0, 1] });
    expect(() => compareToGolden({ width: 1, height: 1, rgba: new Uint8Array(4) }, golden)).toThrow("sizes differ");
  });

  test("[real-bug] a half pixel move (translate-half-pixel) and one wrong pixel are over the cap", async () => {
    const entry: GoldenCase = { executable: "scx-paint-lab", directory: "paint-lab", scene: "transform", scale: 1 };
    const png = await snap("planted", { SCX_PLANT_BUG: "translate-half-pixel" }, entry, "a");
    const golden = loadPng(goldenPath(entry));
    const moved = comparePictures(golden, loadPng(png), CEILING);
    const wrong = { ...golden, rgba: golden.rgba.slice() };

    wrong.rgba[0] = (wrong.rgba[0] ?? 0) ^ 0x80;
    console.log(`[real-bug] half pixel: ${moved.over} pixels over ${CEILING}, worst ${moved.maxDelta}; under D-57's share: ${(compareToGolden(loadPng(png), golden).share * 100).toFixed(3)}% (limit ${SHARE * 100}%)`);
    expect(moved.over).toBeGreaterThan(0);
    expect(comparePictures(golden, wrong, CEILING).over).toBe(1);
    expect(compareToGolden(wrong, golden).share).toBeLessThanOrEqual(SHARE);
  }, TIMEOUT_MS);
});

describe("[corpus-file] the file another machine compares its pictures with", () => {
  const header = { seed: 1, sources: "s", commit: "c", adapter: "a", date: "d" };
  const apps = [{ spec: "one", scale: 1, picture: flat(0, 100) }];
  const file = encodeCorpus({ ...header, apps });

  test("reads back what was written", () => {
    expect(decodeCorpus(file)).toEqual({ ...header, apps });
  });

  test("an empty, cut or altered file is refused", () => {
    const altered = Buffer.from(file);

    altered[altered.length - 40] = (altered[altered.length - 40] ?? 0) ^ 1;
    expect(() => decodeCorpus(Buffer.alloc(0))).toThrow("cut short");
    expect(() => decodeCorpus(file.subarray(0, file.length - 1))).toThrow("does not match");
    expect(() => decodeCorpus(altered)).toThrow("does not match");
    expect(() => decodeCorpus(encodeCorpus({ ...header, apps: [] }))).toThrow("no apps");
    expect(() => decodeCorpus(encodeCorpus({ ...header, apps: [{ spec: "one", scale: 1, picture: { width: 2, height: 2, rgba: new Uint8Array(4) } }] }))).toThrow("bytes, not");
  });

  test("pictures of other sources or other apps are not compared", () => {
    const theirs = decodeCorpus(file);

    expect(() => assertSameCorpus(theirs, { sources: "s", specs: ["one"] })).not.toThrow();
    expect(() => assertSameCorpus(theirs, { sources: "t", specs: ["one"] })).toThrow("other sources");
    expect(() => assertSameCorpus(theirs, { sources: "s", specs: ["two"] })).toThrow("another app");
    expect(() => assertSameCorpus(theirs, { sources: "s", specs: [] })).toThrow("this run has 0");
  });
});

describe("[golden] hello, the reconcile lab and the 5,000-node scene against the checked-in pictures", () => {
  const report: Record<string, GoldenDiff> = {};

  for (const scenario of SCENARIOS) {
    for (const entry of CASES) {
      const label = `${scenario.slug} ${entry.directory} ${entry.scene ?? "scene"} x${entry.scale}`;

      test(label, async () => {
        const first = await snap(scenario.slug, scenario.environment, entry, "a");
        const second = await snap(scenario.slug, scenario.environment, entry, "b");
        const golden = goldenPath(entry);

        report[label] = expectGolden(first, golden, scenario === PRIMARY, label);
        writeReport(join(ARTIFACT_DIR, "golden-diff.json"), report);
        expectIdentical(first, second, label);
      }, TIMEOUT_MS);
    }
  }

  test("[batch-reuse] the picture after the tap, with the batch kept from the frame before, is a fresh process's, batching on and off", async () => {
    mkdirSync(join("artifacts", "e2e", "hello-script"), { recursive: true });

    for (const mode of ["on", "off"]) {
      const environment = { ...PRIMARY.environment, SCX_BATCH: mode };
      const run = await runExecutable("scx-hello", ["--script", join(FIXTURES, "hello-script", "tap.json")], environment);
      const fresh = join(ARTIFACT_DIR, `batch-${mode}-fresh-on.png`);

      expect(run.code, run.stderr).toBe(0);
      expect((await runExecutable("scx-hello", ["--scene", "on", "--snap", fresh], environment)).code).toBe(0);
      expectIdentical(join("artifacts", "e2e", "hello-script", "after.png"), fresh, `tapped hello, batching ${mode}`);
    }
  }, TIMEOUT_MS);

  test("the picture after the tap of hello-script is the golden of --scene on", async () => {
    mkdirSync(join("artifacts", "e2e", "hello-script"), { recursive: true });
    const run = await runExecutable("scx-hello", ["--script", join(FIXTURES, "hello-script", "tap.json")], PRIMARY.environment);

    expect(run.code, run.stderr).toBe(0);
    expectGolden(join("artifacts", "e2e", "hello-script", "after.png"), join(FIXTURES, "hello", goldenName("on", 1)), false, "tapped hello");
  }, TIMEOUT_MS);
});
