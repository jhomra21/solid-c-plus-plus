/**
 * Goldens for hello, the reconcile lab and the 5,000-node scene (Phase 1 M5, D-57 Q5): every picture is checked by golden.ts
 * against a checked-in image made on the hardware adapter, on the hardware adapter and on WARP, with the adapter's per-channel cap
 * and no pixel over it (D-64). Paint-lab's own goldens (which hold the clip and transform scenes of M3) use the same helper.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. A picture changes with no one meaning it to -> one pixel further off than the adapter's cap fails its golden.
 *  2. WARP and the hardware adapter draw a scene differently by more than WARP's cap -> the WARP run fails against the hardware golden.
 *  3. A second run on one machine is not the same picture -> expectIdentical, byte for byte, on the adapter of the run.
 *  4. The golden check accepts too much or too little -> [golden-check]: the cap on every pixel passes, one pixel one level more fails.
 *  5. The tapped hello is not the "on" scene -> the after-tap snapshot of tap.json is checked against the golden of --scene on.
 *  6. Run batching (batch.h) changes a picture -> the 5,000-node golden was made with batching off and is checked with it on.
 *  7. A kept batch is patched or reused and draws another picture than a fresh process would -> hello after its tap, with batching forced on
 *     (a fill patched, the knob rebuilt) and off, is identical, byte for byte, to a fresh process started in that state.
 *
 * The ways the cap and the adapter key can fail are numbered in tools/ref/README.md; their checks are below.
 *
 * Goldens: tools/e2e/fixtures/{hello,reconcile-lab,bench-static}/. SCX_UPDATE_GOLDENS=1 rewrites them from the hardware adapter.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { keyName, readAdapter } from "../ref/adapter.ts";
import { blendFor, capFor, CEILING, parseCaps, wayText } from "../ref/caps.ts";
import { comparePictures } from "../ref/compare.ts";
import { assertSameCorpus, decodeCorpus, encodeCorpus } from "../ref/corpus.ts";
import { loadPng, PRIMARY, runExecutable, SCENARIOS } from "./examples.ts";
import { CASES, goldenPath, snapArguments } from "./golden-cases.ts";
import { compareWithCap, expectGolden, expectIdentical, goldenName, runForGolden, writeReport } from "./golden.ts";
import { encodePng } from "./png.ts";
import { tapScriptInto } from "./script-helpers.ts";

import type { Adapter } from "../ref/adapter.ts";
import type { GoldenCase } from "./golden-cases.ts";
import type { Drawn, GoldenDiff } from "./golden.ts";
import type { Image } from "./png.ts";

const ARTIFACT_DIR = join("artifacts", "e2e", "goldens");
const FIXTURES = join("tools", "e2e", "fixtures");
const TIMEOUT_MS = 90_000;

mkdirSync(ARTIFACT_DIR, { recursive: true });

async function snap(slug: string, environment: Readonly<Record<string, string>>, entry: GoldenCase, tag: string): Promise<Drawn> {
  const name = entry.scene ?? "scene";
  const path = join(ARTIFACT_DIR, `${slug}-${entry.directory}-${tag}-${goldenName(name, entry.scale)}`);

  return await runForGolden(entry.executable, snapArguments(entry, path), path, environment);
}

function flat(value: number, level: number): Image {
  return { width: 100, height: 100, rgba: new Uint8Array(100 * 100 * 4).fill(level + value) };
}

function pngFile(name: string, image: Image): string {
  const path = join(mkdtempSync(join(tmpdir(), "scx-golden-test-")), name);

  writeFileSync(path, encodePng(image));

  return path;
}

/** An adapter of caps.json's rows, or of none, without a GPU. */
function adapterOf(backend: string, kind: string, vendor: number): Adapter {
  return { key: { backend, kind, vendor }, name: `test ${kind}`, driver: "" };
}

const RTX = adapterOf("d3d11", "discrete", 0x10de);
const WARP_D3D11 = adapterOf("d3d11", "software", 0x1414);
const NO_ROW = adapterOf("vulkan", "discrete", 0x1002);

function failureOf(check: () => void): string {
  try {
    check();
  } catch (thrown) {
    return thrown instanceof Error ? thrown.message : String(thrown);
  }

  throw new Error("the check passed");
}

/** The golden with one channel of the pixel at (3, 7) moved by `levels`. */
function altered(golden: Image, levels: number): Image {
  const rgba = golden.rgba.slice();
  const at = (7 * golden.width + 3) * 4;
  const level = rgba[at] ?? 0;

  rgba[at] = level < 128 ? level + levels : level - levels;

  return { ...golden, rgba };
}

describe("[golden-check] the cap of the run's adapter, and no pixel over it", () => {
  const golden = pngFile("golden.png", flat(0, 100));

  for (const [adapter, cap] of [[RTX, 0], [WARP_D3D11, 2], [NO_ROW, CEILING]] as const) {
    test(`the cap ${cap} of ${keyName(adapter.key)} on every pixel passes, one pixel one level more does not`, () => {
      const every = pngFile("every.png", flat(cap, 100));
      const one = pngFile("one.png", altered(flat(0, 100), cap + 1));

      expect(expectGolden({ picture: every, adapter }, golden, false, "flat")).toMatchObject({ cap, over: 0, worst: cap });
      expect(() => expectGolden({ picture: one, adapter }, golden, false, "flat")).toThrow(`1 pixels over the cap ${cap}`);
    });
  }

  test("[delta-said] a failure names the picture, adapter, cap, worst delta, position and count", () => {
    const one = pngFile("one.png", altered(flat(0, 100), 9));
    const message = failureOf(() => expectGolden({ picture: one, adapter: WARP_D3D11 }, golden, false, "scene x1"));

    expect(message).toContain(`scene x1 against ${golden}: 1 pixels over the cap 2 of d3d11/software/0x1414 (test software); worst delta 9 at (3, 7)`);
  });

  test("[no-row-said] an adapter with no row is said at the check, a measured one is not", () => {
    const said = spyOn(console, "log");

    try {
      expectGolden({ picture: golden, adapter: RTX }, golden, false, "measured");
      expect(said).not.toHaveBeenCalled();
      expectGolden({ picture: golden, adapter: NO_ROW }, golden, false, "unmeasured");
      expect(said.mock.calls.join("\n")).toContain("no cap row for vulkan/discrete/0x1002 (test discrete)");
    } finally {
      said.mockRestore();
    }
  });

  test("[update-said] a rewrite prints its delta; a software adapter writes nothing", () => {
    const before = Bun.env["SCX_UPDATE_GOLDENS"];
    const target = pngFile("target.png", flat(0, 100));
    const changed = pngFile("changed.png", altered(flat(0, 100), 9));
    const said = spyOn(console, "log");

    Bun.env["SCX_UPDATE_GOLDENS"] = "1";

    try {
      expect(() => expectGolden({ picture: changed, adapter: WARP_D3D11 }, target, true, "software")).toThrow("not written from a software adapter");
      expect(loadPng(target).rgba).toEqual(flat(0, 100).rgba);
      expectGolden({ picture: changed, adapter: RTX }, target, true, "hardware");
      expect(said.mock.calls.join("\n")).toContain(`[golden rewritten] ${target}: worst delta 9 at (3, 7)`);
      expect(loadPng(target).rgba).toEqual(loadPng(changed).rgba);
    } finally {
      said.mockRestore();

      if (before === undefined) delete Bun.env["SCX_UPDATE_GOLDENS"];
      else Bun.env["SCX_UPDATE_GOLDENS"] = before;
    }
  });
});

describe("[golden-run] the adapter key is this run's own", () => {
  test("[own-run] [no-race] two runs at once each read their own adapter, whatever cache the caller names", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "scx-other-cache-"));
    const entry: GoldenCase = { executable: "scx-hello", directory: "hello", scene: "off", scale: 1 };
    const environment = { SCX_CACHE_DIR: elsewhere, SCX_SHADER_CACHE: "off" };
    const runs = await Promise.all(SCENARIOS.map(async (scenario) => await snap(`own-${scenario.slug}`, { ...environment, ...scenario.environment }, entry, "a")));

    expect(readdirSync(elsewhere)).toEqual([]);

    for (const [index, scenario] of SCENARIOS.entries()) {
      const adapter = runs[index]?.adapter;

      if (scenario.slug === "warp") expect(adapter?.key).toMatchObject({ kind: "software", vendor: 0x1414 });
      else expect(adapter?.name).toBeTruthy();
    }
  }, TIMEOUT_MS);

  test("[no-line] [stale-picture] a run that draws nothing is an error, and leaves no old picture to compare", async () => {
    const stale = pngFile("stale.png", flat(0, 100));

    await expect(runForGolden("scx-hello", ["--list-scenes"], stale, PRIMARY.environment)).rejects.toThrow("no adapter line");
    expect(existsSync(stale)).toBe(false);
  }, TIMEOUT_MS);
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

/** One class of a reference entry as the file holds it; an open class has no cap. */
type Measured = { cap: number | null; worst: number; histogram: number[] };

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

  test("[way-right] [unmeasured-said] each measured adapter has its way of blending, and one without a record is said to be unmeasured", () => {
    for (const backend of ["d3d11", "d3d12"]) {
      expect(blendFor({ backend, kind: "discrete", vendor: 0x10de })).toEqual({ blend: "rounded", recorded: true });
      expect(blendFor({ backend, kind: "software", vendor: 0x1414 })).toEqual({ blend: "rounded", recorded: true });
    }

    expect(blendFor({ backend: "metal", kind: "integrated", vendor: 0x106b })).toEqual({ blend: "exact", recorded: true });
    expect(blendFor({ backend: "webgpu", kind: "unknown", vendor: 0x10de })).toEqual({ blend: "exact", recorded: false });
    expect(blendFor(NO_ROW.key)).toEqual({ blend: "exact", recorded: false });
    expect(wayText(NO_ROW.key, blendFor(NO_ROW.key))).toBe("blending: exact, not measured: tools/ref/caps.json records no way for vulkan/discrete/0x1002");
    expect(wayText(RTX.key, blendFor(RTX.key))).toBe("blending: rounded, recorded for d3d11/discrete/0x10de in tools/ref/caps.json");
  });

  test("[way-right] an entry whose own way measured worse than the other, an unknown way or no numbers of the other is refused", () => {
    const clean: Measured = { cap: 0, worst: 0, histogram: [1, 0, 0, 0] };
    const over: Measured = { cap: null, worst: 3, histogram: [10, 0, 0, 3] };
    const entry = { date: "2026-12-31", pictures: 1, blend: "rounded", safeDiffer: 4, single: clean, composite: clean, clear: clean, otherBlend: { over: 0, safeDiffer: 4 } };
    const parsed = (more: Partial<typeof entry>) => () => parseCaps(JSON.stringify({ rows: [{ backend: "metal", kind: "integrated", vendor: "0x106b", cap: 2, reference: { ...entry, ...more } }] }));

    // Equal on both counts says nothing against the way.
    expect(parsed({})).not.toThrow();
    expect(parsed({ composite: over, otherBlend: { over: 3, safeDiffer: 4 } })).not.toThrow();
    expect(parsed({ composite: over, otherBlend: { over: 2, safeDiffer: 9 } })).toThrow("the other way measured better");
    expect(parsed({ otherBlend: { over: 0, safeDiffer: 3 } })).toThrow("the other way measured better");
    expect(parsed({ blend: "nearest" })).toThrow("neither exact nor rounded");
    expect(parsed({ blend: undefined })).toThrow("neither exact nor rounded");
    expect(parsed({ otherBlend: undefined })).toThrow("the other way of blending");
    expect(parsed({ otherBlend: { over: -1, safeDiffer: 0 } })).toThrow("the other way of blending");
    expect(() => parseCaps(JSON.stringify({ rows: [{ backend: "metal", kind: "integrated", vendor: "0x106b", cap: 2 }] }))).toThrow("no reference entry");
  });

  test("[reference-caps] a Direct3D or Metal row says what it measured against the reference, and each cap is the worst of its histogram", () => {
    const measured: Measured = { cap: 2, worst: 2, histogram: [10, 2, 1, 0] };
    const reference = { date: "2026-12-30", pictures: 1, blend: "exact", safeDiffer: 0, single: measured, composite: measured, clear: { cap: 0, worst: 0, histogram: [1, 0, 0, 0] }, otherBlend: { over: 5, safeDiffer: 5 } };
    const file = (more: { readonly reference?: Partial<typeof reference> }) => JSON.stringify({ rows: [{ backend: "d3d11", kind: "discrete", vendor: "0x10de", cap: 0, ...more }] });
    const broken = (more: Partial<typeof reference>) => () => parseCaps(file({ reference: { ...reference, ...more } }));

    const open = { cap: null, worst: 4, histogram: [10, 2, 1, 1] };

    expect(parseCaps(file({ reference })).size).toBe(1);
    expect(parseCaps(file({ reference: { ...reference, composite: open } })).size).toBe(1);
    expect(broken({ composite: { ...open, cap: 2 } })).toThrow("there is no cap");
    expect(broken({ composite: { ...open, worst: 2 } })).toThrow("largest delta");
    expect(() => parseCaps(file({}))).toThrow("no reference entry");
    expect(broken({ composite: undefined })).toThrow("composite is missing");
    expect(broken({ single: { cap: 3, worst: 3, histogram: [1, 0, 0, 1] } })).toThrow("from 0 to 2");
    expect(broken({ safeDiffer: -1 })).toThrow("safe pixels");
    expect(broken({ single: { ...measured, cap: 1 } })).toThrow("largest delta");
    expect(broken({ single: { ...measured, histogram: [10, 0, 0, 0] } })).toThrow("largest delta");
    expect(broken({ date: "" })).toThrow("no date");
    expect(broken({ pictures: 0 })).toThrow("no picture count");
  });
});

describe("[cap-compare] no share and no average: one pixel over the cap is counted", () => {
  test("a delta of the cap on every pixel is not over it, one pixel one level more is", () => {
    const golden = flat(0, 100);
    const one = flat(0, 100);

    expect(comparePictures(golden, flat(CEILING, 100), CEILING).over).toBe(0);
    one.rgba[(7 * 100 + 3) * 4] = 100 + CEILING + 1;
    expect(comparePictures(golden, one, CEILING)).toMatchObject({ over: 1, maxDelta: CEILING + 1, worstAt: { x: 3, y: 7 }, histogram: [9999, 0, 0, 1] });
    expect(() => compareWithCap({ width: 1, height: 1, rgba: new Uint8Array(4) }, golden, RTX, "small")).toThrow("sizes differ");
  });

  test("[real-bug] a half pixel move (translate-half-pixel) and one wrong pixel fail the golden check", async () => {
    const entry: GoldenCase = { executable: "scx-paint-lab", directory: "paint-lab", scene: "transform", scale: 1 };
    const planted = await snap("planted", { SCX_PLANT_BUG: "translate-half-pixel" }, entry, "a");
    const moved = failureOf(() => expectGolden(planted, goldenPath(entry), false, "planted"));
    const { cap } = capFor(planted.adapter.key);
    const picture = pngFile("altered.png", altered(loadPng(goldenPath(entry)), cap + 1));
    const one = failureOf(() => expectGolden({ picture, adapter: planted.adapter }, goldenPath(entry), false, "altered"));

    console.log(`[real-bug] ${moved.split("\n")[0]}\n[real-bug] ${one.split("\n")[0]}`);
    expect(moved).toMatch(/[1-9]\d* pixels over the cap/u);
    expect(one).toContain(`1 pixels over the cap ${cap}`);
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
        expectIdentical(first.picture, second.picture, label);
      }, TIMEOUT_MS);
    }
  }

  test("[batch-reuse] the picture after the tap, with the batch kept from the frame before, is a fresh process's, batching on and off", async () => {
    const tapped = join(ARTIFACT_DIR, "tapped");
    const script = tapScriptInto(tapped);

    for (const mode of ["on", "off"]) {
      const environment = { ...PRIMARY.environment, SCX_BATCH: mode };
      const run = await runExecutable("scx-hello", ["--script", script], environment);
      const fresh = join(ARTIFACT_DIR, `batch-${mode}-fresh-on.png`);

      expect(run.code, run.stderr).toBe(0);
      expect((await runExecutable("scx-hello", ["--scene", "on", "--snap", fresh], environment)).code).toBe(0);
      expectIdentical(join(tapped, "after.png"), fresh, `tapped hello, batching ${mode}`);
    }
  }, TIMEOUT_MS);

  test("the picture after the tap of hello-script is the golden of --scene on", async () => {
    const tapped = join(ARTIFACT_DIR, "tapped");
    const script = tapScriptInto(tapped);
    const drawn = await runForGolden("scx-hello", ["--script", script], join(tapped, "after.png"), PRIMARY.environment);

    expectGolden(drawn, join(FIXTURES, "hello", goldenName("on", 1)), false, "tapped hello");
  }, TIMEOUT_MS);
});
