/**
 * The data files the launcher's generators read, pinned in deps.lock.json like every other download. A file is kept under
 * build/launch-data by its hash and checked again each time it is read.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");

type Pin = { readonly version: string; readonly url: string; readonly sha256: string };

type Lock = { readonly dependencies: Readonly<Record<string, Pin>> };

export function pinOf(name: string): Pin {
  // SAFETY: deps.lock.json is a checked-in file; a missing entry is reported below.
  const lock = JSON.parse(readFileSync(join(ROOT, "deps.lock.json"), "utf8")) as Lock;
  const pin = lock.dependencies[name];

  if (pin === undefined) throw new Error(`deps.lock.json has no entry "${name}"`);

  return pin;
}

const hashOf = (bytes: Uint8Array): string => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

export async function pinned(name: string): Promise<Buffer> {
  const pin = pinOf(name);
  const directory = join(ROOT, "build", "launch-data");
  const path = join(directory, `${name}-${pin.sha256.slice(0, 16)}`);

  if (existsSync(path)) {
    const cached = readFileSync(path);

    if (hashOf(cached) === pin.sha256) return cached;
  }

  const response = await fetch(pin.url);

  if (!response.ok) throw new Error(`${pin.url}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = hashOf(bytes);

  if (actual !== pin.sha256) throw new Error(`SHA-256 mismatch for "${name}" ${pin.version}: expected ${pin.sha256}, got ${actual}`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(path, bytes);

  return bytes;
}

/** Writes a generated file, or with --check says whether it differs. Returns the exit code. */
export function emit(path: string, content: string, script: string): number {
  const full = join(ROOT, path);
  const current = existsSync(full) ? readFileSync(full, "utf8") : "";

  if (process.argv.includes("--check")) {
    console.log(current === content ? `${path} is up to date` : `stale: ${path} (run: bun run ${script})`);

    return current === content ? 0 : 1;
  }

  writeFileSync(full, content);
  console.log(`wrote ${path} (${Buffer.byteLength(content)} bytes)`);

  return 0;
}
