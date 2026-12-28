import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * The adapter key a cap is recorded under: backend, adapter kind and vendor id. Nothing in the engine prints all three on one
 * line, so they are read from two things a run already writes: the `adapter ...` line on stderr (name, kind, backend) and the
 * `key.txt` of its shader cache directory (backend, vendor and device id, name, driver). Point SCX_CACHE_DIR at a directory of
 * your own, run, then call readAdapter() with that run's stderr.
 */

export type AdapterKey = { readonly backend: string; readonly kind: string; readonly vendor: number };

export type Adapter = { readonly key: AdapterKey; /** The name the adapter line prints, and the driver string. */ readonly name: string; readonly driver: string };

/** Microsoft Basic Render Driver (WARP). Dawn calls it "integrated" when it is picked by the hardware path, as on a hosted runner. */
const WARP = { vendor: 0x1414, device: 0x8c };

/** The browser reports the vendor's name and no id (GPUAdapterInfo.vendor). */
const BROWSER_VENDORS: ReadonlyMap<string, number> = new Map([["nvidia", 0x10de], ["amd", 0x1002], ["intel", 0x8086], ["apple", 0x106b], ["microsoft", 0x1414]]);

export function keyName(key: AdapterKey): string {
  return `${key.backend}/${key.kind}/0x${key.vendor.toString(16).padStart(4, "0")}`;
}

type CacheEntry = { readonly backend: string; readonly vendor: number; readonly device: number; readonly name: string; readonly driver: string };

function readEntry(path: string): CacheEntry | undefined {
  const text = readFileSync(path, "utf8").replaceAll("\r", "");
  const backend = /^backend (.+)$/mu.exec(text)?.[1];
  const ids = /^vendor 0x([0-9a-f]+) device 0x([0-9a-f]+)$/mu.exec(text);
  const name = /^adapter (.+)$/mu.exec(text)?.[1];
  const driver = /^driver (.*)$/mu.exec(text)?.[1] ?? "";

  if (backend === undefined || name === undefined || ids === null) return undefined;

  return { backend, vendor: Number.parseInt(ids[1] ?? "", 16), device: Number.parseInt(ids[2] ?? "", 16), name, driver };
}

function entries(cacheRoot: string): CacheEntry[] {
  if (!existsSync(cacheRoot)) return [];

  const written = readdirSync(cacheRoot).flatMap((directory) => {
    const path = join(cacheRoot, directory, "key.txt");

    return existsSync(path) ? [{ path, at: statSync(path).mtimeMs }] : [];
  });

  // Newest first: after a driver update the older directory is still there.
  return written.toSorted((a, b) => b.at - a.at).flatMap(({ path }) => {
    const entry = readEntry(path);

    return entry === undefined ? [] : [entry];
  });
}

/** The adapter of the run that wrote `stderr` and kept its shader cache under `cacheRoot`. Anything missing is an error, never a default. */
export function readAdapter(stderr: string, cacheRoot: string): Adapter {
  const line = /^\S+: adapter (.+) \((\w+), (\w+)\)\r?$/mu.exec(stderr);

  if (line === null) throw new Error(`the run printed no adapter line:\n${stderr.slice(0, 2000)}`);
  const [, name = "", kind = "", backend = ""] = line;
  const found = entries(cacheRoot).filter((entry) => entry.backend === backend && entry.name === name);
  const [first] = found;

  if (first === undefined) throw new Error(`no key.txt under ${cacheRoot} names ${name} on ${backend}; run with SCX_CACHE_DIR=${cacheRoot} and the shader cache on`);

  if (found.some((entry) => entry.vendor !== first.vendor || entry.device !== first.device)) throw new Error(`the key.txt files under ${cacheRoot} disagree about ${name} on ${backend}; delete the directory`);
  const warp = first.vendor === WARP.vendor && first.device === WARP.device;

  return { key: { backend: backend.toLowerCase(), kind: warp ? "software" : kind, vendor: first.vendor }, name, driver: first.driver };
}

/** The adapter of a browser page (engine/wasm/web/webgpu.ts): the backend is not reported, so it is "webgpu". */
export function browserAdapter(info: { readonly vendor: string; readonly architecture: string; readonly software: boolean }): Adapter {
  const vendor = BROWSER_VENDORS.get(info.vendor.toLowerCase()) ?? 0;

  return { key: { backend: "webgpu", kind: info.software ? "software" : "unknown", vendor }, name: `${info.vendor} ${info.architecture}`, driver: "" };
}
