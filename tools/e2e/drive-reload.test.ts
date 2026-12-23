/**
 * `reload-check` (tear T4, D-63): the failure list is "Failure list: reload-check, the headless DevWatch and the reload plants" in
 * engine/scx/README.md, rows 64 to 78, written before the code. The case names:
 *  64. One function for the window and the drive step. [reload-check-shared]
 *  65. A headless --dev does nothing alone. [headless-dev-passive]
 *  66. reload-check needs --dev. [reload-needs-dev]
 *  67. unchanged, and one reload per write. [reload-unchanged]
 *  68. A bundle that is missing is no change, and the next check after it is back reloads. [reload-retry]
 *  69. A failed bundle keeps A. [reload-kept]
 *  70 to 72. The drive loop, the frame renderer and the text engine follow the new document. [reload-env-fresh] [reload-paint-detached] [reload-text-reset]
 *  73. bundleBytes is the size of the file the loader saw. [reload-bytes]
 *  74. A looping bundle (V8 with a watchdog). [reload-loop]
 * Rows 75 to 77 are the plants of tools/tear/models/reload.tear.ts; row 78 is the lint of planted names and `test:tear:plant`.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";

import { binary, DEFAULT_BACKEND } from "./js.ts";

const DIRECTORY = join("artifacts", "e2e", "drive-reload");
const HELLO = join(DIRECTORY, "hello.js");
const TIMER = join(DIRECTORY, "timer.js");
const TIMEOUT_MS = 60_000;

type Line = { readonly type?: string; readonly message?: string; readonly status?: string; readonly bundleBytes?: number; readonly treeHash?: string; readonly nodes?: number; readonly timers?: number; readonly listeners?: number; readonly clock?: number; readonly errors?: number; readonly paint?: string; readonly sha256?: string; readonly damage?: string; readonly kept?: boolean };

/** A `scx-app --drive` child that is sent one line at a time, so a file can change between two steps. */
class Drive {
  private readonly child: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private readonly reader: AsyncIterator<Uint8Array>;
  private buffered = "";
  private stderr = "";

  constructor(bundle: string, extra: readonly string[]) {
    const child = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), "--drive", "--bundle", bundle, ...extra], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_WATCHDOG_MS: "300" } });

    this.child = child;
    this.reader = child.stdout[Symbol.asyncIterator]();
    void (async () => {
      for await (const chunk of child.stderr) this.stderr += new TextDecoder().decode(chunk);
    })();
  }

  async step(step: Readonly<Record<string, string | number | boolean>>): Promise<Line> {
    this.child.stdin.write(`${JSON.stringify(step)}\n`);
    void this.child.stdin.flush();

    for (;;) {
      const end = this.buffered.indexOf("\n");

      if (end >= 0) {
        const line = this.buffered.slice(0, end);

        this.buffered = this.buffered.slice(end + 1);

        if (line.startsWith("{")) {
          // SAFETY: --drive prints one JSON object per line (engine/scx/src/drive.cc).
          return JSON.parse(line) as Line;
        }

        continue;
      }

      const chunk = await this.reader.next();

      if (chunk.done) throw new Error(`scx-app ended while a step waited: ${this.stderr}`);
      this.buffered += new TextDecoder().decode(chunk.value, { stream: true });
    }
  }

  errors(): string {
    return this.stderr;
  }

  async end(): Promise<number | null> {
    void this.child.stdin.end();

    return this.child.exited;
  }
}

const hello = (extra: readonly string[] = []) => new Drive(join(DIRECTORY, "live.js"), extra);

function install(from: string): void {
  copyFileSync(from, join(DIRECTORY, "live.js"));
}

beforeAll(async () => {
  mkdirSync(DIRECTORY, { recursive: true });
  await bundleApp(join("examples", "hello", "app.tsx"), HELLO);
  await bundleApp(join("tools", "e2e", "fixtures", "timers", "fill-timer.tsx"), TIMER);
}, TIMEOUT_MS);

describe("--drive --dev reload-check", () => {
  test("[reload-check-shared] the window and the drive step call one dev_poll that is defined once", () => {
    const window = readFileSync(join("engine", "scx", "src", "windowed_run.cc"), "utf8");
    const headless = readFileSync(join("engine", "scx", "src", "headless_run.cc"), "utf8");
    const shared = readFileSync(join("engine", "scx", "src", "dev_reload.cc"), "utf8");
    const calls = (text: string) => text.match(/\bdev_poll\(/gu)?.length ?? 0;

    expect(calls(window)).toBe(1);
    expect(calls(headless)).toBe(1);
    expect(shared).toContain("DevCheck dev_poll(");
    expect(window).not.toContain("DevCheck dev_poll(");
    expect(headless).not.toContain("DevCheck dev_poll(");
    expect(window).not.toContain("runtime_->reload(");
    expect(headless).not.toContain("->reload(");
  });

  test("[reload-needs-dev] [headless-dev-passive] without --dev the step is an error; with it a write alone changes nothing", async () => {
    install(HELLO);
    const plain = hello();
    const refused = await plain.step({ step: "reload-check" });

    expect(refused.type).toBe("error");
    expect(refused.message).toContain("--dev");
    expect(await plain.end()).toBe(1);

    const dev = hello(["--dev"]);
    const before = await dev.step({ step: "state" });

    copyFileSync(TIMER, join(DIRECTORY, "live.js"));
    await Bun.sleep(700);
    expect((await dev.step({ step: "wait", ms: 1 })).type).toBe("step");
    expect((await dev.step({ step: "state" })).treeHash).toBe(before.treeHash);
    expect((await dev.step({ step: "reload-check", extra: 1 })).type).toBe("error");
    expect(await dev.end()).toBe(1);
  }, TIMEOUT_MS);

  test("[reload-unchanged] [reload-env-fresh] [reload-paint-detached] [reload-text-reset] one write is one reload, and later steps read the new app", async () => {
    install(HELLO);
    const fresh = new Drive(TIMER, []);
    const expected = await fresh.step({ step: "state" });
    const expectedPicture = await fresh.step({ step: "snap" });

    await fresh.end();
    const dev = hello(["--dev"]);

    const unchanged = await dev.step({ step: "reload-check" });

    expect([unchanged.status, unchanged.paint]).toEqual(["unchanged", "none"]);
    await dev.step({ step: "snap" });
    expect((await dev.step({ step: "reload-check" })).paint).toBe("current");
    install(TIMER);
    const reloaded = await dev.step({ step: "reload-check" });

    expect([reloaded.status, reloaded.paint]).toEqual(["reloaded", "detached"]);
    expect((await dev.step({ step: "reload-check" })).status).toBe("unchanged");
    const after = await dev.step({ step: "state" });

    expect(after.treeHash).toBe(expected.treeHash);
    expect([after.nodes, after.timers, after.listeners]).toEqual([expected.nodes, expected.timers, expected.listeners]);
    const picture = await dev.step({ step: "snap" });

    expect([picture.damage, picture.kept]).toEqual(["whole", false]);
    expect(picture.sha256).toBe(expectedPicture.sha256);
    expect((await dev.step({ step: "reload-check" })).paint).toBe("current");
    expect(await dev.end()).toBe(0);
  }, TIMEOUT_MS);

  test("[reload-kept] [reload-bytes] [reload-retry] a syntax error and a cut file leave the app as it was, and a missing file is no change", async () => {
    install(HELLO);
    const dev = hello(["--dev"]);
    const live = join(DIRECTORY, "live.js");
    const before = await dev.step({ step: "state" });

    const same = async (): Promise<void> => {
      const now = await dev.step({ step: "state" });

      expect([now.treeHash, now.nodes, now.timers, now.listeners, now.errors, now.clock]).toEqual([before.treeHash, before.nodes, before.timers, before.listeners, before.errors, before.clock]);
    };

    writeFileSync(live, `${readFileSync(HELLO, "utf8")}\n}{ not javascript`);
    expect((await dev.step({ step: "reload-check" })).status).toBe("kept");
    expect((await dev.step({ step: "reload-check" })).status).toBe("unchanged");
    await same();
    const timer = readFileSync(TIMER, "utf8");
    const cut = timer.slice(0, Math.floor(timer.length / 2));

    writeFileSync(live, cut);
    const seen = await dev.step({ step: "reload-check" });

    expect([seen.status, seen.bundleBytes]).toEqual(["kept", Buffer.byteLength(cut)]);
    await same();
    rmSync(live);
    // A file that is not there has no stamp, so the watch sees no change (the window does the same, dev.test.ts [bundle-missing]).
    expect((await dev.step({ step: "reload-check" })).status).toBe("unchanged");
    await same();
    install(TIMER);
    expect((await dev.step({ step: "reload-check" })).status).toBe("reloaded");
    expect(await dev.end()).toBe(0);
  }, TIMEOUT_MS);

  test("[reload-loop] a bundle that never ends is kept on V8 with a watchdog; JavaScriptCore has none (D-44)", async () => {
    if (DEFAULT_BACKEND.name === "jsc") return;
    install(HELLO);
    const dev = hello(["--dev"]);
    const before = await dev.step({ step: "state" });

    writeFileSync(join(DIRECTORY, "live.js"), `for (;;) {}\n${readFileSync(TIMER, "utf8")}`);
    expect((await dev.step({ step: "reload-check" })).status).toBe("kept");
    expect((await dev.step({ step: "state" })).treeHash).toBe(before.treeHash);
    expect(await dev.end()).toBe(0);
  }, TIMEOUT_MS);
});
