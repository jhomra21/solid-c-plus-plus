/**
 * The launcher's service `apps` (step L1c), called from JS through the real bridge in a window. The list of failures is in
 * plans/launcher-l1-design.md, section 7, rows 10 to 13f, 16b and 16c; the name in brackets is the row's. Output is kept in
 * artifacts/e2e/launch-services/.
 *
 * The opened programs are our own. They are in the Start menu or in ~/Applications only while this file runs.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { until } from "./dev-harness.ts";
import { BACKENDS } from "./js.ts";
import { appsOf, endsOf, labFolder, makeBundle, powershell, Probe, probesLeft, removeProbes, ROOT, startApps, startLab, steps, WINDOWS } from "./launch-run.ts";
import { endProcess, runs } from "./process.ts";

import type { JsonValue } from "../../packages/solid/src/service.ts";
import type { End } from "./launch-run.ts";

const TIMEOUT_MS = 120_000;
const MIB = 1024 * 1024;

/** Nobody listens at this address (RFC 5737), so a look at it waits for the network. */
const GONE_SERVER = "\\\\192.0.2.1\\apps\\gone.exe";

const made = (apps: readonly JsonValue[], more: { readonly [member: string]: JsonValue } = {}): JsonValue => ({ from: "made", apps, ...more });

function opened(folder: string): readonly string[] {
  const file = join(folder, "opened.txt");

  return existsSync(file) ? readFileSync(file, "utf8").trim().split(/\r?\n/u) : [];
}

/** The bundles below a folder, each by its real path: a second opinion on apps_mac.mm. */
function bundlesBelow(folder: string, depth: number): readonly string[] {
  if (depth === 0 || !existsSync(folder)) return [];

  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);

    if (name.startsWith(".")) return [];

    if (name.endsWith(".app")) return existsSync(path) ? [realpathSync(path)] : [];

    return lstatSync(path).isDirectory() ? bundlesBelow(path, depth - 1) : [];
  });
}

async function expectedIds(): Promise<readonly string[]> {
  if (WINDOWS) return (await startApps()).map((app) => app.id).filter((id) => !/^https?:/iu.test(id));

  return [...bundlesBelow("/Applications", 3), ...bundlesBelow("/System/Applications", 2), ...bundlesBelow(join(homedir(), "Applications"), 3), "/System/Library/CoreServices/Finder.app"];
}

/** The titles of all windows that are shown, for a dialog that nobody asked for. */
async function windowTitles(): Promise<readonly string[]> {
  return (await powershell("Get-Process | Where-Object MainWindowTitle | ForEach-Object MainWindowTitle")).split(/\r?\n/u);
}

afterAll(removeProbes);

describe.each(BACKENDS.map((backend) => [backend.name, backend] as const))("the apps service on %s", (_name, backend) => {
  /** Runs `use` with a program of ours that the system lists, and takes it away again. */
  const withProbe = async (use: (probe: Probe) => Promise<void>, target?: string): Promise<void> => {
    const probe = await Probe.install(backend, { target });

    try {
      await probe.listed();
      await use(probe);
    } finally {
      probe.remove();
    }
  };

  describe("the computer's own apps", () => {
    test("[apps-complete] the list has what the system itself lists, and nothing twice", async () => {
      const [listed] = await steps(backend, "complete", [{ do: "list" }]);
      const ids = appsOf(listed).map((app) => app.id);

      writeFileSync(join(ROOT, `complete-${backend.name}.json`), JSON.stringify(listed, null, 2));
      expect(ids.length).toBeGreaterThan(5);
      expect(new Set(ids).size).toBe(ids.length);
      expect([...ids].sort()).toEqual([...new Set(await expectedIds())].sort());
      expect(appsOf(listed).filter((app) => app.name === "" || !Array.isArray(app.alternates))).toEqual([]);
    }, TIMEOUT_MS);

    test("[open-no-arguments] [apps-installed] an app of ours is found, has its time, and is started with no arguments", async () => {
      await withProbe(async (probe) => {
        const [listed, ended] = await steps(backend, "open", [{ do: "list" }, { do: "open", id: probe.id }]);
        const found = probe.in(listed);

        expect(ended?.code).toBeUndefined();
        expect(await probe.started()).toEqual(["arguments="]);
        expect(Math.abs(Date.now() - found.installed)).toBeLessThan(10 * 60_000);
      });
    }, TIMEOUT_MS);

    test("[open-gone] [open-no-dialog] an app that was removed after the list gives not_found and no dialog", async () => {
      await withProbe(async (probe) => {
        const run = await startLab(backend, "gone", [{ do: "list" }, { do: "wait", ms: 6000 }, { do: "open", id: probe.id }]);

        try {
          await until("the list", () => (existsSync(join(ROOT, "labs", `${backend.name}-gone`, "listing")) ? true : undefined));
          await Bun.sleep(3000);
          probe.remove();
          rmSync(probe.program, { force: true });
          const [listed, , ended] = await endsOf(run);

          expect(probe.in(listed).id).toBe(probe.id);
          expect(ended?.code).toBe("not_found");
          expect(ended?.ms).toBeLessThan(5000);
        } finally {
          await run.stop();
        }
      });
    }, TIMEOUT_MS);

    test("[apps-broken-entry] [open-no-dialog] an entry whose program is gone does not end the list, and opening it shows nothing", async () => {
      await withProbe(async (probe) => {
        rmSync(probe.program, { force: true });
        const before = WINDOWS ? await windowTitles() : [];
        const [listed, ended] = await steps(backend, "broken", [{ do: "list" }, { do: "open", id: probe.id }]);

        expect(appsOf(listed).length).toBeGreaterThan(5);
        expect(["not_found", "open_failed"]).toContain(ended?.code ?? "opened");
        expect(ended?.ms).toBeLessThan(5000);

        if (WINDOWS) expect((await windowTitles()).filter((title) => !before.includes(title) && title.includes("Scx Probe"))).toEqual([]);
      });
    }, TIMEOUT_MS);

    test("[open-fails] a program that the system cannot start gives open_failed", async () => {
      await withProbe(async (probe) => {
        writeFileSync(probe.program, "this is no program");
        const [, ended] = await steps(backend, "damaged", [{ do: "list" }, { do: "open", id: probe.id }]);

        expect(ended?.code).toBe("open_failed");
        expect(probe.starts()).toEqual([]);
      });
    }, TIMEOUT_MS);

    test("[open-near-id] [open-unknown-id] what is only nearly an id, or a command, starts nothing", async () => {
      await withProbe(async (probe) => {
        const { id } = probe;

        const near = [
          id.toUpperCase(), `shell:AppsFolder\\${id}`, `${id} `, ` ${id}`, `${id} --flag`, `"${id}"`, `${id}\0`, `${id}\0x`, `.\\${id}`, `x\\..\\${id}`,
          `${id}/`, "", "..", probe.program, `file://${probe.program}`, WINDOWS ? "cmd.exe" : "/bin/sh", "https://example.com/",
        ].filter((text) => text !== id);

        const ends = await steps(backend, "near", [{ do: "list" }, ...near.map((text) => ({ do: "open", id: text }) as const)]);

        expect(ends.slice(1).map((end) => end.code)).toEqual(near.map(() => "not_found"));
        expect(probe.starts()).toEqual([]);
      });
    }, TIMEOUT_MS);

    test("[open-at-exit] an app that is opened as the window closes still starts", async () => {
      await withProbe(async (probe) => {
        const { id } = probe;
        const run = await startLab(backend, "exit", [{ do: "list" }, { do: "startOpen", id }, { do: "startOpen", id }], { args: ["--exit-after-ms", "1500"] });

        expect(await run.ended()).toBe(0);
        expect((await probe.started(2)).length).toBe(2);
      });
    }, TIMEOUT_MS);

    test("[open-late-handler] an open that is cancelled at once ends with its code, and what comes late harms nothing", async () => {
      await withProbe(async (probe) => {
        const cancels = Array.from({ length: 5 }, () => ({ do: "cancelOpen", id: probe.id, ms: 0 }) as const);
        const ends = await steps(backend, "late", [{ do: "list" }, ...cancels, { do: "wait", ms: 2000 }, { do: "list" }]);

        for (const end of ends.slice(1, 6)) expect(["cancelled", undefined]).toContain(end.code);
        expect(appsOf(ends.at(-1)).length).toBeGreaterThan(5);
      });
    }, TIMEOUT_MS);

    test.skipIf(!WINDOWS)("[apps-remote-target] an app on a server that is gone does not hold the list", async () => {
      await withProbe(async (probe) => {
        const [listed] = await steps(backend, "remote", [{ do: "list" }]);

        expect(probe.in(listed).installed).toBe(0);
        expect(listed?.ms).toBeLessThan(5000);
      }, GONE_SERVER);
    }, TIMEOUT_MS);

    test.skipIf(!WINDOWS)("[open-web-link] a web link of the Start menu is not listed and cannot be opened", async () => {
      await withProbe(async (probe) => {
        const [listed, ended] = await steps(backend, "web", [{ do: "list" }, { do: "open", id: probe.id }]);

        expect(probe.id).toStartWith("http");
        expect(appsOf(listed).filter((app) => app.name === probe.name || /^https?:/iu.test(app.id))).toEqual([]);
        expect(ended?.code).toBe("not_found");
      }, "http://127.0.0.1:9/scx-probe");
    }, TIMEOUT_MS);

    test("[open-refused] the system's number for a refused permission has a code of its own", async () => {
      const numbers = WINDOWS ? [1223, 2, 3, 193] : [3072, 4, 260, 256];
      const ends = await steps(backend, "refused", numbers.map((number) => ({ do: "lab", method: "failure", args: [number] }) as const));

      expect(ends.map((end) => end.value)).toEqual(["refused", "not_found", "not_found", "open_failed"]);
    }, TIMEOUT_MS);
  });

  describe("programs of the tests", () => {
    test("[probe-one-name] two entries with the name of ours are an error, and not one of them opened by chance", async () => {
      await withProbe(async (probe) => {
        const twin = await Probe.install(backend, { twinOf: probe });

        try {
          const two = await until("both entries", async () => {
            const [listed] = await steps(backend, "twins", [{ do: "list" }]);

            return appsOf(listed).filter((app) => app.name === probe.name).length === 2 ? listed : undefined;
          }, 60_000, 500);

          expect(() => probe.in(two)).toThrow("2 apps are named");
        } finally {
          twin.remove();
        }
      });
    }, TIMEOUT_MS);

    test("[probe-half-made] an install that fails half way leaves nothing", async () => {
      await expect(Probe.install({ name: backend.name, preset: "no-such-preset" })).rejects.toThrow();
      removeProbes();
      expect(probesLeft()).toEqual([]);
    }, TIMEOUT_MS);

    test("[probe-own-process] a process id that another program has by now is left alone", async () => {
      await withProbe(async (probe) => {
        const other = Bun.spawn([process.execPath, "-e", "await Bun.sleep(60_000)"]);

        try {
          writeFileSync(join(probe.folder, `opened-${other.pid}.txt`), "");
          expect(probe.running()).toEqual([]);
          await probe.end();
          await Bun.sleep(300);
          expect(other.exitCode ?? other.signalCode).toBeNull();
          expect(endProcess(other.pid, probe.program)).toBe(false);
          // And a process of the program that is meant does end.
          expect(endProcess(other.pid, process.execPath)).toBe(true);
          await other.exited;
          expect(runs(other.pid, process.execPath)).toBe(false);
        } finally {
          other.kill();
          await other.exited;
        }
      });
    }, TIMEOUT_MS);
  });

  describe("lists that no computer has", () => {
    test("[apps-duplicates] two apps of one name both stay, and one id comes once", async () => {
      const apps = [{ id: "a", name: "Same" }, { id: "b", name: "Same" }, { id: "a", name: "Again" }];
      const [listed] = await steps(backend, "duplicates", [{ do: "list" }], { plan: made(apps) });

      expect(appsOf(listed).map((app) => `${app.id} ${app.name}`)).toEqual(["a Same", "b Same"]);
    }, TIMEOUT_MS);

    test("[apps-odd-names] a name that is empty or not text is left out, and the others are whole", async () => {
      const apps: readonly JsonValue[] = [
        { id: "bad-name", name: "x%FF" }, { id: "bad%FF", name: "Bad id" }, { id: "", name: "No id" }, { id: "empty", name: " \n " },
        { id: "lines", name: " Two\nlines\u007f ", alternates: ["", "Two lines", "x%FF", " Other\t"] }, { id: "wide", name: "é 漢字 😀 \u202e" },
      ];

      const [listed] = await steps(backend, "odd", [{ do: "list" }], { plan: made(apps) });

      expect(appsOf(listed)).toEqual([
        { id: "lines", name: "Two lines", alternates: ["Other"], installed: 0 },
        { id: "wide", name: "é 漢字 😀 \u202e", alternates: [], installed: 0 },
      ]);
    }, TIMEOUT_MS);

    test("[apps-many] a list stops before it is too large for an answer, and what is left out cannot be opened", async () => {
      const plan = made([{ id: "app", name: "n".repeat(500) }], { repeat: 4000 });
      const ends = await steps(backend, "many", [{ do: "list" }, { do: "open", id: "app-1" }, { do: "open", id: "app-3999" }], { plan });

      expect(appsOf(ends[0]).length).toBeGreaterThan(1500);
      expect(Buffer.byteLength(JSON.stringify(ends[0]?.value))).toBeLessThan(MIB);
      expect(ends.slice(1).map((end) => end.code)).toEqual([undefined, "not_found"]);
    }, TIMEOUT_MS);

    test("[apps-cancelled-list] a list that was cancelled half way does not replace the last whole one", async () => {
      const apps = Array.from({ length: 50 }, (_, at) => ({ id: `app-${at}`, name: `App ${at}` }));
      const slow = JSON.stringify(made(apps, { pauseMs: 20 }));
      const folder = labFolder(`${backend.name}-cancelled`);

      const ends = await steps(backend, "cancelled", [
        { do: "list" }, { do: "lab", method: "plan", args: [slow] }, { do: "cancelList", ms: 200 }, { do: "open", id: "app-49" },
      ], { plan: made(apps), folder });

      expect(ends[2]?.code).toBe("cancelled");
      expect(ends[3]?.code).toBeUndefined();
      expect(opened(folder)).toEqual(["app-49"]);
    }, TIMEOUT_MS);

    test("[apps-cancelled-late] a list that was cancelled after its last entry, or has none, does not replace the last whole one", async () => {
      const folder = labFolder(`${backend.name}-cancelled-late`);
      const plan = (apps: readonly JsonValue[]) => ({ do: "lab", method: "plan", args: [JSON.stringify(made(apps, { endPauseMs: 600 }))] }) as const;

      const ends = await steps(backend, "cancelled-late", [
        { do: "list" }, plan([{ id: "new", name: "New" }]), { do: "cancelList", ms: 250 }, { do: "open", id: "old" }, { do: "open", id: "new" },
        plan([]), { do: "cancelList", ms: 250 }, { do: "open", id: "old" },
      ], { plan: made([{ id: "old", name: "Old" }]), folder });

      expect(ends.map((end) => end.code)).toEqual([undefined, undefined, "cancelled", undefined, "not_found", undefined, "cancelled", undefined]);
      expect(opened(folder)).toEqual(["old", "old"]);
    }, TIMEOUT_MS);

    // With the planted bug the list does not look at the cancel, so open has to look by itself.
    test.each(["", "launch-list-ignores-cancel"])("[open-cancelled-late] an open that is cancelled during the list it made starts nothing (%s)", async (plant) => {
      const folder = labFolder(`${backend.name}-open-cancelled${plant}`);
      const plan = made([{ id: "app", name: "App" }], { endPauseMs: 600 });
      const ends = await steps(backend, "open-cancelled", [{ do: "cancelOpen", id: "app", ms: 250 }, { do: "wait", ms: 1000 }], { plan, folder, env: { SCX_PLANT_BUG: plant } });

      expect(ends[0]?.code).toBe("cancelled");
      expect(opened(folder)).toEqual([]);
    }, TIMEOUT_MS);

    test("[open-before-list] an open during a slow list cancels it and starts within 50 ms", async () => {
      const apps = Array.from({ length: 200 }, (_, at) => ({ id: `app-${at}`, name: `App ${at}` }));
      const slow = JSON.stringify(made(apps, { pauseMs: 10 }));
      const folder = labFolder(`${backend.name}-before`);

      const ends = await steps(backend, "before", [
        { do: "list" }, { do: "lab", method: "plan", args: [slow] }, { do: "openDuringList", id: "app-199", ms: 300 },
      ], { plan: made(apps), folder });

      // SAFETY: openDuringList gives both ends (launch.tsx).
      const both = ends[2] as { readonly listed: { readonly code?: string }; readonly opened: { readonly code?: string }; readonly askedAt: number };

      expect(both.listed.code).toBe("cancelled");
      expect(both.opened.code).toBeUndefined();
      // When the open began, by the clock of the computer: the answer comes back with a frame, which has its own time.
      const after = (name: string): number => Number(readFileSync(join(folder, name), "utf8")) - both.askedAt;

      expect(after("opened-at"), `the list stopped ${after("stopped-at")} ms after the open was asked for`).toBeLessThan(50);
      expect(opened(folder)).toEqual(["app-199"]);
    }, TIMEOUT_MS);

    test("[apps-half-list] a failure at the end gives its code, and the last whole list stays", async () => {
      const folder = labFolder(`${backend.name}-half`);
      const half = JSON.stringify(made([{ id: "new", name: "New" }], { failAtEnd: "list_failed" }));

      const ends = await steps(backend, "half", [
        { do: "list" }, { do: "lab", method: "plan", args: [half] }, { do: "list" }, { do: "open", id: "new" }, { do: "open", id: "old" },
      ], { plan: made([{ id: "old", name: "Old" }]), folder });

      expect(ends.slice(2).map((end) => end.code)).toEqual(["list_failed", "not_found", undefined]);
      expect(opened(folder)).toEqual(["old"]);
    }, TIMEOUT_MS);

    test("[open-unknown-id] an id from the stored list opens before any list was asked for, and an unknown one does not", async () => {
      const folder = labFolder(`${backend.name}-first`);
      const ends = await steps(backend, "first", [{ do: "open", id: "stored" }, { do: "open", id: "other" }], { plan: made([{ id: "stored", name: "Stored" }]), folder });

      expect(ends.map((end) => end.code)).toEqual([undefined, "not_found"]);
      expect(opened(folder)).toEqual(["stored"]);
    }, TIMEOUT_MS);

    test("[open-first-list-fails] an open whose own list fails gives that code and starts nothing", async () => {
      const folder = labFolder(`${backend.name}-first-fails`);
      const ends = await steps(backend, "first-fails", [{ do: "open", id: "stored" }], { plan: made([{ id: "stored", name: "Stored" }], { failAtEnd: "list_failed" }), folder });

      expect(ends[0]?.code).toBe("list_failed");
      expect(opened(folder)).toEqual([]);
    }, TIMEOUT_MS);

    test("[open-hung-exit] an open that never returns does not hold the process", async () => {
      const run = await startLab(backend, "hung", [{ do: "startOpen", id: "a" }], { plan: made([{ id: "a", name: "A" }], { openHangs: 1 }), args: ["--exit-after-ms", "1000"] });

      expect(await run.ended()).toBe(0);
      // A second for the thread and one for the window, as in services.test.ts; the thread sanitizer adds one of its own.
      expect(run.closingMs()).toBeLessThan((Bun.env["SCX_PRESET"] ?? "").includes("tsan") ? 3000 : 2000);
    }, TIMEOUT_MS);

    test("[apps-bad-arguments] arguments of the wrong type or number are refused", async () => {
      const wrong: readonly (readonly [string, readonly JsonValue[]])[] = [["list", [1]], ["open", []], ["open", [1]], ["open", [null]], ["open", [["a"]]], ["open", [{ id: "a" }]], ["open", ["a", "--flag"]]];
      const folder = labFolder(`${backend.name}-arguments`);
      const ends = await steps(backend, "arguments", wrong.map(([method, args]) => ({ do: "apps", method, args }) as const), { plan: made([{ id: "a", name: "A" }]), folder });

      expect(ends.map((end) => end.code)).toEqual(wrong.map(() => "bad_arguments"));
      expect(opened(folder)).toEqual([]);
    }, TIMEOUT_MS);
  });

  test.skipIf(WINDOWS)("[apps-links] [apps-broken-entry] [apps-missing-folder] links, damaged bundles and closed folders", async () => {
    const folder = labFolder(`${backend.name}-folders`);
    const apps = join(folder, "apps");

    makeBundle(join(apps, "One.app"), "First");
    makeBundle(join(apps, "sub", "Two.app"), "Two");
    makeBundle(join(apps, "Damaged.app"), "", "this is no property list");
    mkdirSync(join(apps, "Bare.app"));
    makeBundle(join(apps, "1", "2", "3", "Deep.app"), "Deep");
    symlinkSync(join(apps, "One.app"), join(apps, "Link.app"));
    symlinkSync(join(apps, "nowhere.app"), join(apps, "Dangling.app"));
    symlinkSync(apps, join(apps, "sub", "up"));
    mkdirSync(join(apps, "closed"), { mode: 0 });
    let listed: End | undefined;

    try {
      [listed] = await steps(backend, "folders", [{ do: "list" }], { plan: { from: "folders" }, folder });
    } finally {
      chmodSync(join(apps, "closed"), 0o700);
    }

    const base = realpathSync(apps);

    expect(appsOf(listed).map((app) => app.id)).toEqual(["Bare.app", "Damaged.app", "One.app", "sub/Two.app"].map((name) => join(base, name)));
    expect(appsOf(listed).find((app) => app.name === "One")?.alternates).toEqual(["First"]);
  }, TIMEOUT_MS);
});

test("[leaves-nothing] no entry, bundle or program of ours is left", async () => {
  removeProbes();
  expect(probesLeft()).toEqual([]);

  const running = WINDOWS
    ? await powershell("@(Get-Process | Where-Object ProcessName -like 'scx-probe-*').Count")
    : String(Bun.spawnSync(["pgrep", "-f", "Scx Probe"]).stdout.toString().trim().split("\n").filter((line) => line !== "").length);

  expect(running).toBe("0");
}, TIMEOUT_MS);
