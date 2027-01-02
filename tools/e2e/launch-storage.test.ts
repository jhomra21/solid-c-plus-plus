/**
 * The launcher's service `storage` (step L1c), called from JS through the real bridge in a window. The list of failures is in
 * plans/launcher-l1-design.md, section 7, rows 14 to 15h; the name in brackets is the row's. Output is kept in
 * artifacts/e2e/launch-services/. Every file is in a folder of the run's own, which only the lab program can be told to use.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { until } from "./dev-harness.ts";
import { BACKENDS } from "./js.ts";
import { endsOf, labFolder, powershell, startLab, steps, WINDOWS } from "./launch-run.ts";

import type { JsonValue } from "../../packages/solid/src/service.ts";
import type { Step } from "./fixtures/services/launch.tsx";
import type { End } from "./launch-run.ts";

const TIMEOUT_MS = 120_000;
const MIB = 1024 * 1024;
const WRITES = 200;
const BYTES = 200_000;
const OLD = '{"old":true}';
const ENDING = ".scx-tmp";

const read = (name: string): Step => ({ do: "storage", method: "read", args: [name] });
const write = (name: string, text: string): Step => ({ do: "storage", method: "write", args: [name, text] });
const codes = (ends: readonly End[]): readonly (string | undefined)[] => ends.map((end) => end.code);

type Prepared = { readonly folder: string; readonly storage: string };

/** A lab folder whose storage folder is there already, with these files. */
function prepared(label: string, files: Readonly<Record<string, string>> = {}): Prepared {
  const folder = labFolder(label);
  const storage = join(folder, "storage");

  mkdirSync(storage);

  for (const [name, text] of Object.entries(files)) writeFileSync(join(storage, name), text);

  return { folder, storage };
}

/** The name of a temporary file as files_win.cc and files_mac.mm make them. */
const leftover = (name: string, process: number): string => `${name}.${process}-${WINDOWS ? "123456x7" : "aB3xY9"}${ENDING}`;

/** What is in a folder, for a look before and after. */
const contents = (folder: string): readonly string[] =>
  existsSync(folder) ? readdirSync(folder).sort().map((name) => `${name} ${statSync(join(folder, name)).size} ${statSync(join(folder, name)).mtimeMs}`) : ["no folder"];

type Written = { readonly at: number; readonly letter: string };

/** Which text of writeMany this is. One that is not whole throws. */
function writtenOf(text: string): Written {
  const number = text.slice(1, 7);
  const letter = text[7] ?? "";

  if (!/^\d{6}$/u.test(number) || text !== `"${number}${letter.repeat(BYTES - 8)}"`) throw new Error(`not one whole text: ${text.length} letters, from ${JSON.stringify(text.slice(0, 20))} to ${JSON.stringify(text.slice(-20))}`);

  return { at: Number(number), letter };
}

/** Reads the file again and again for that long. Each time it has to be one whole text: a half one may be there only for a moment. */
async function wholeFor(file: string, ms: number): Promise<void> {
  const end = performance.now() + ms;

  while (performance.now() < end) {
    writtenOf(readFileSync(file, "utf8"));
    await Bun.sleep(0);
  }
}

/** Keeps the file the way a running process of ours, or another program, keeps it. Gives what lets it go. */
async function hold(file: string): Promise<() => Promise<void>> {
  const command = WINDOWS
    ? ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `$file = [IO.File]::Open('${file.replaceAll("'", "''")}', 'Open', 'ReadWrite', 'None'); [Console]::Out.WriteLine('held'); Start-Sleep 60`]
    : ["/usr/bin/perl", "-MFcntl=:flock", "-e", '$| = 1; open(my $f, "+<", $ARGV[0]) or die $!; flock($f, LOCK_EX) or die $!; print "held\\n"; sleep 60', file];

  const child = Bun.spawn(command, { stdout: "pipe", stderr: "inherit" });
  const first = await child.stdout.getReader().read();

  if (!new TextDecoder().decode(first.value).includes("held")) throw new Error(`nobody holds ${file}`);

  return async () => {
    child.kill();
    await child.exited;
  };
}

describe.each(BACKENDS.map((backend) => [backend.name, backend] as const))("the storage service on %s", (_name, backend) => {
  test("[storage-atomic] a process that is killed during 200 writes leaves the old text or the new one, never a mixture", async () => {
    const { folder, storage } = prepared(`${backend.name}-atomic`);
    const file = join(storage, "settings.json");
    const killed: JsonValue[] = [];
    const end = performance.now() + 45_000;

    for (let round = 0; round < 20 && performance.now() < end; round += 1) {
      const run = await startLab(backend, "atomic", [{ do: "writeMany", count: WRITES, bytes: BYTES, letter: "a" }], { folder });

      try {
        await run.until("written");
        await wholeFor(file, Math.random() * 400);
      } finally {
        await run.stop();
      }

      const said = Number(run.reported("written"));
      const { at } = writtenOf(readFileSync(file, "utf8"));

      // What was answered is there. Writes after it may have been done, and their answers were not seen.
      expect(at).toBeGreaterThanOrEqual(said);
      killed.push({ said, at, left: readdirSync(storage).filter((name) => name.endsWith(ENDING)).length });
    }

    writeFileSync(join(folder, "killed.json"), JSON.stringify(killed, null, 2));
    expect(killed.length).toBeGreaterThan(5);
    const ends = await steps(backend, "atomic-after", [read("settings"), write("settings", OLD), read("settings")], { folder });

    expect(codes(ends)).toEqual([undefined, undefined, undefined]);
    expect(ends[2]?.value).toBe(OLD);
    expect(readdirSync(storage)).toEqual(["settings.json"]);
  }, TIMEOUT_MS);

  test("[storage-two-writers] two processes that write at the same time leave one whole text", async () => {
    const { folder, storage } = prepared(`${backend.name}-two`, { "settings.json": `"000000${"z".repeat(BYTES - 8)}"` });
    const file = join(storage, "settings.json");
    const seen = new Set<string>();

    const runs = await Promise.all(["x", "y"].map((letter) => startLab(backend, `two-${letter}`, [{ do: "writeMany", count: WRITES, bytes: BYTES, letter }], { folder })));

    try {
      const ended = Promise.all(runs.map(endsOf));
      let running = true;

      void ended.finally(() => (running = false)).catch(() => undefined);

      while (running) {
        seen.add(writtenOf(readFileSync(file, "utf8")).letter);
        await Bun.sleep(1);
      }

      await ended;
    } finally {
      await Promise.all(runs.map((run) => run.stop()));
    }

    expect([...seen].sort()).toEqual(expect.arrayContaining(["x", "y"]));
    expect(readdirSync(storage)).toEqual(["settings.json"]);
  }, TIMEOUT_MS);

  test.skipIf(!WINDOWS)("[storage-shared] a file that another program keeps is tried again, then gives locked, and stays", async () => {
    const { folder, storage } = prepared(`${backend.name}-shared`, { "settings.json": OLD });
    const file = join(storage, "settings.json");
    const release = await hold(file);

    try {
      const ends = await steps(backend, "shared", [read("settings"), write("settings", '"new"')], { folder });

      expect(codes(ends)).toEqual(["locked", "locked"]);

      for (const end of ends) expect(end.ms).toBeLessThan(3000);
      const run = await startLab(backend, "shared-short", [{ do: "wait", ms: 500 }, read("settings"), write("settings", '"new"')], { folder });

      try {
        await until("the window", () => run.reported("started"));
        await Bun.sleep(900);
        await release();
        expect(codes((await endsOf(run)).slice(1))).toEqual([undefined, undefined]);
      } finally {
        await run.stop();
      }
    } finally {
      await release();
    }

    expect(readFileSync(file, "utf8")).toBe('"new"');
    expect(readdirSync(storage)).toEqual(["settings.json"]);
  }, TIMEOUT_MS);

  test("[storage-full] a disk that is full in the middle of a write keeps the old text and leaves no temporary file", async () => {
    const { folder, storage } = prepared(`${backend.name}-full`, { "settings.json": OLD });
    const ends = await steps(backend, "full", [{ do: "writeBytes", bytes: BYTES }, read("settings")], { folder, env: { SCX_PLANT_BUG: "launch-disk-full" } });

    expect(codes(ends)).toEqual(["write_failed", undefined]);
    expect(ends[1]?.value).toBe(OLD);
    expect(readdirSync(storage)).toEqual(["settings.json"]);
  }, TIMEOUT_MS);

  test("[storage-folder] a folder that is not there, or was deleted in between, is made by the next write", async () => {
    const folder = labFolder(`${backend.name}-folder`);
    const storage = join(folder, "storage");
    const run = await startLab(backend, "folder", [read("usage"), write("usage", "1"), { do: "wait", ms: 4000 }, read("usage"), write("usage", "2"), read("usage")], { folder });

    try {
      await until("the first write", () => (existsSync(join(storage, "usage.json")) ? true : undefined));
      await Bun.sleep(500);
      rmSync(storage, { recursive: true });
      const ends = await endsOf(run);

      expect(codes(ends)).toEqual(ends.map(() => undefined));
      expect([ends[0]?.value, ends[3]?.value, ends[5]?.value]).toEqual([null, null, "2"]);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[storage-read-only] a folder that may not be written gives a code, and reading goes on", async () => {
    const { folder, storage } = prepared(`${backend.name}-read-only`, { "settings.json": OLD });
    // WD: make files.
    const deny = (how: string): Promise<string> => powershell(`icacls '${storage}' ${how} | Out-Null; if ($LASTEXITCODE) { throw 'icacls' }`);

    await (WINDOWS ? deny("/deny '*S-1-1-0:(WD)'") : chmodSync(storage, 0o500));

    try {
      const ends = await steps(backend, "read-only", [read("settings"), write("settings", "1"), read("settings")], { folder });

      expect(codes(ends)).toEqual([undefined, "write_failed", undefined]);
      expect(ends[2]?.value).toBe(OLD);
    } finally {
      await (WINDOWS ? deny("/remove:d '*S-1-1-0'") : chmodSync(storage, 0o700));
    }

    const other = labFolder(`${backend.name}-file-there`);

    writeFileSync(join(other, "storage"), "a file");
    expect(codes(await steps(backend, "file-there", [read("settings"), write("settings", "1"), read("settings")], { folder: other }))).toEqual([undefined, "write_failed", undefined]);
    expect(readFileSync(join(other, "storage"), "utf8")).toBe("a file");
  }, TIMEOUT_MS);

  test("[storage-leftover] temporary files of dead processes go, and one that a running process has open stays", async () => {
    const held = leftover("apps", 7);
    const closed = leftover("apps", 8);
    const others = ["notes", "settings", "settings.json", "settings.backup", "settings.1-", "settings.-1", "settings.x-1", "settings.1-2-3", "other.1-aB3xY9"].map((name) => `${name}${ENDING}`);
    const files = { [leftover("settings", 1)]: "half", [leftover("usage", 4)]: "", [held]: "in use", "notes.txt": "", ...Object.fromEntries(others.map((name) => [name, "not ours"])) };
    const { folder, storage } = prepared(`${backend.name}-leftover`, files);
    const stays = [held, "notes.txt", ...others, ...(WINDOWS ? [] : [closed])];

    if (!WINDOWS) writeFileSync(join(storage, closed), "", { mode: 0 });
    const release = await hold(join(storage, held));

    try {
      expect(codes(await steps(backend, "leftover", [write("settings", OLD)], { folder }))).toEqual([undefined]);
      expect(readdirSync(storage).sort()).toEqual([...stays, "settings.json"].sort());
    } finally {
      await release();

      // CI uploads this folder, and cannot read the file either.
      if (existsSync(join(storage, closed))) chmodSync(join(storage, closed), 0o600);
    }
  }, TIMEOUT_MS);

  test("[storage-leftover-fails] a disk that fails during the clean-up does not fail the write", async () => {
    const { folder, storage } = prepared(`${backend.name}-leftover-fails`, { [leftover("usage", 1)]: "", [leftover("usage", 2)]: "" });

    expect(codes(await steps(backend, "leftover-fails", [write("settings", OLD), read("settings")], { folder, env: { SCX_PLANT_BUG: "launch-clean-up-fails" } }))).toEqual([undefined, undefined]);
    expect(readFileSync(join(storage, "settings.json"), "utf8")).toBe(OLD);
  }, TIMEOUT_MS);

  test("[storage-links] a file that is a link is replaced, and what it leads to is not touched", async () => {
    const { folder, storage } = prepared(`${backend.name}-links`);
    const outside = join(folder, "outside.json");

    writeFileSync(outside, OLD);
    linkSync(outside, join(storage, "settings.json"));

    // Windows lets only some accounts make a symbolic link, so there the hard link is the case.
    if (!WINDOWS) {
      symlinkSync(outside, join(storage, "usage.json"));
      symlinkSync(outside, join(storage, leftover("apps", 1)));
    }

    const ends = await steps(backend, "links", [write("settings", "1"), write("usage", "2"), read("settings"), read("usage")], { folder });

    expect(ends.slice(2).map((end) => end.value)).toEqual(["1", "2"]);
    expect(readFileSync(outside, "utf8")).toBe(OLD);
    // A link cannot be one of ours, so the clean-up leaves it.
    expect(readdirSync(storage).sort()).toEqual([...(WINDOWS ? [] : [leftover("apps", 1)]), "settings.json", "usage.json"]);
  }, TIMEOUT_MS);

  test("[storage-private] only the user, and on Windows the system and its administrators, can read the folder", async () => {
    const folder = labFolder(`${backend.name}-private`);
    const storage = join(folder, "storage");

    // The folder above lets everybody in, as %LOCALAPPDATA% lets a second group in on the owner's PC.
    await (WINDOWS ? powershell(`icacls '${folder}' /grant '*S-1-1-0:(OI)(CI)R' | Out-Null; if ($LASTEXITCODE) { throw 'icacls' }`) : chmodSync(folder, 0o777));
    await steps(backend, "private", [write("settings", OLD)], { folder });

    if (!WINDOWS) {
      expect((statSync(storage).mode & 0o777).toString(8)).toBe("700");
      expect((statSync(join(storage, "settings.json")).mode & 0o777).toString(8)).toBe("600");

      return;
    }

    const sids = (path: string): Promise<string> =>
      powershell(`(Get-Item -LiteralPath '${path}').GetAccessControl().GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]).IdentityReference.Value | Sort-Object -Unique`);

    const user = await powershell("[Security.Principal.WindowsIdentity]::GetCurrent().User.Value");
    const allowed = ["S-1-5-18", "S-1-5-32-544", user].sort();

    expect(await sids(folder)).toContain("S-1-1-0");
    expect((await sids(storage)).split(/\r?\n/u).sort()).toEqual(allowed);
    expect((await sids(join(storage, "settings.json"))).split(/\r?\n/u).sort()).toEqual(allowed);
  }, TIMEOUT_MS);

  test("[storage-broken] a file that is not JSON is renamed over an older one, fails once, and is then not there", async () => {
    const broken = '{"half":';
    const { folder, storage } = prepared(`${backend.name}-broken`, { "settings.json": broken, "settings.broken": "older", "usage.json": "", "apps.json": "[".repeat(100_000) });
    const ends = await steps(backend, "broken", [...["settings", "settings", "usage", "usage", "apps", "apps"].map(read), write("settings", OLD), read("settings")], { folder });

    expect(codes(ends)).toEqual(["broken", undefined, "broken", undefined, "broken", undefined, undefined, undefined]);
    expect([ends[1], ends[3], ends[5]].map((end) => end?.value)).toEqual([null, null, null]);
    expect(ends[7]?.value).toBe(OLD);
    expect(readFileSync(join(storage, "settings.broken"), "utf8")).toBe(broken);
    expect(readdirSync(storage).sort()).toEqual(["apps.broken", "settings.broken", "settings.json", "usage.broken"]);
  }, TIMEOUT_MS);

  test("[storage-broken-stuck] a broken file that cannot be renamed stays as it is, and a write replaces it", async () => {
    const { folder, storage } = prepared(`${backend.name}-stuck`, { "settings.json": "broken" });

    // A folder with that name is in the way.
    mkdirSync(join(storage, "settings.broken"));
    writeFileSync(join(storage, "settings.broken", "x"), "");
    const first = await steps(backend, "stuck", [read("settings"), read("settings")], { folder });

    expect(codes(first)).toEqual(["broken", "broken"]);
    expect(readFileSync(join(storage, "settings.json"), "utf8")).toBe("broken");
    const second = await steps(backend, "stuck-write", [write("settings", OLD), read("settings")], { folder });

    expect(second[1]?.value).toBe(OLD);
  }, TIMEOUT_MS);

  test("[storage-write-refuses] what read would refuse is not written, and the old text stays", async () => {
    const { folder, storage } = prepared(`${backend.name}-refuses`, { "settings.json": OLD });
    const wrong = ["", "{", "{'a':1}", "undefined", "NaN", "[1,]", '"\u0001"', "1 2", "\ufeff1", "[".repeat(100_000), `${"[".repeat(5000)}${"]".repeat(5000)}`];
    const ends = await steps(backend, "refuses", [...wrong.map((text) => write("settings", text)), write("settings", '"\ud800"'), read("settings")], { folder });

    expect(codes(ends).slice(0, wrong.length)).toEqual(wrong.map(() => "not_json"));
    // Half a surrogate pair is no UTF-8. The bridge refuses it before the service sees it.
    expect(["bad_arguments", "not_json"]).toContain(ends.at(-2)?.code ?? "written");
    expect(ends.at(-1)?.value).toBe(OLD);
    expect(readdirSync(storage)).toEqual(["settings.json"]);
  }, TIMEOUT_MS);

  // The bridge counts the text as JSON inside JSON: here 17 bytes more, and one more for each quote, backslash or line break.
  test("[storage-limits] the largest text goes both ways, and one byte more goes neither way", async () => {
    const { folder, storage } = prepared(`${backend.name}-limits`, { "usage.json": `"${"x".repeat(MIB - 1)}"`, "apps.json": `"${"x".repeat(MIB - 2)}"` });
    const ends = await steps(backend, "limits", [{ do: "writeBytes", bytes: MIB - 17 }, read("settings"), { do: "writeBytes", bytes: MIB - 16 }, read("usage"), read("apps")], { folder });

    expect(codes(ends)).toEqual([undefined, undefined, "arguments_too_large", "too_large", "answer_too_large"]);
    expect(ends[1]?.value).toEqual({ length: MIB - 17 });
    expect(statSync(join(storage, "settings.json")).size).toBe(MIB - 17);
    expect(statSync(join(storage, "usage.json")).size).toBe(MIB + 1);
  }, TIMEOUT_MS);

  test("[storage-names] only the three names are taken, and no other file is made or read", async () => {
    const { folder, storage } = prepared(`${backend.name}-names`);
    const wrong = ["", ".", "..", "../settings", "..\\settings", "settings.json", "SETTINGS", "settings ", "settings:x", "settings\0", "con", "nul", "apps/../usage", join(folder, "x"), "other"];
    const wild: readonly (readonly [string, readonly JsonValue[]])[] = [["read", []], ["read", [1]], ["read", ["settings", "x"]], ["write", ["settings"]], ["write", ["settings", null]], ["write", ["settings", { a: 1 }]], ["write", [null, "1"]]];

    const ends = await steps(backend, "names", [
      ...wrong.flatMap((name) => [read(name), write(name, "1")]),
      ...wild.map(([method, args]) => ({ do: "storage", method, args }) as const),
    ], { folder });

    expect(codes(ends)).toEqual([...wrong.flatMap(() => ["unknown_name", "unknown_name"]), ...wild.map(() => "bad_arguments")]);
    expect(readdirSync(storage)).toEqual([]);
    expect(readdirSync(folder)).toEqual(["storage"]);
  }, TIMEOUT_MS);

  test("[storage-no-override] the released launcher's folder comes from the system, and no variable moves it", async () => {
    const elsewhere = labFolder(`${backend.name}-elsewhere`);
    const home: readonly Step[] = [{ do: "lab", method: "home", args: [] }];
    const moved = Object.fromEntries(["HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "CFFIXED_USER_HOME", "SCX_LAUNCH_STORAGE"].map((name) => [name, elsewhere]));
    const real = WINDOWS ? join(await powershell("[Environment]::GetFolderPath('LocalApplicationData')"), "Scx-launch") : join(homedir(), "Library", "Application Support", "Scx-launch");
    const before = contents(real);

    expect((await steps(backend, "home", home))[0]?.value).toBe(real);
    expect((await steps(backend, "home-moved", home, { env: moved }))[0]?.value).toBe(real);
    expect(contents(real)).toEqual(before);
  }, TIMEOUT_MS);
});

test("[storage-no-override] the services of the released launcher read no variable", () => {
  const folder = join("apps", "scx-launch", "services");

  for (const name of readdirSync(folder).filter((entry) => /\.(?:cc|mm|h)$/u.test(entry))) {
    expect(readFileSync(join(folder, name), "utf8")).not.toMatch(/getenv|GetEnvironmentVariable|ExpandEnvironmentStrings(?!ForUser)|NSProcessInfo/u);
  }
});
