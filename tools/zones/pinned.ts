/**
 * The data files the launcher's generators read, pinned in deps.lock.json like every other download. A file is kept under
 * build/launch-data/scx-downloads (as downloaded, which is all CI may cache) by its hash and checked again each time it is read.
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

const ATTEMPTS = 4;

/** The bytes, or why this try got none. */
async function attempt(url: string): Promise<Buffer | Error> {
  try {
    const response = await fetch(url);

    return response.ok ? Buffer.from(await response.arrayBuffer()) : new Error(`HTTP ${response.status}`);
  } catch (error) {
    return new Error(String(error));
  }
}

/** The file a pin names. A failed request is tried again after a growing pause; a file with another hash never is. */
export async function download(name: string, pin: Pin, wait: (ms: number) => Promise<void> = Bun.sleep): Promise<Buffer> {
  let got = await attempt(pin.url);

  for (let tried = 1; got instanceof Error && tried < ATTEMPTS; tried += 1) {
    console.warn(`${pin.url}: ${got.message}, trying again`);
    await wait(1000 * 2 ** (tried - 1));
    got = await attempt(pin.url);
  }

  if (got instanceof Error) throw new Error(`${pin.url}: ${got.message}, after ${ATTEMPTS} tries`);
  const actual = hashOf(got);

  if (actual !== pin.sha256) throw new Error(`SHA-256 mismatch for "${name}" ${pin.version}: expected ${pin.sha256}, got ${actual}`);

  return got;
}

export async function pinned(name: string): Promise<Buffer> {
  const pin = pinOf(name);
  const directory = join(ROOT, "build", "launch-data", "scx-downloads");
  const path = join(directory, `${name}-${pin.sha256.slice(0, 16)}`);

  if (existsSync(path)) {
    const cached = readFileSync(path);

    if (hashOf(cached) === pin.sha256) return cached;
  }

  const bytes = await download(name, pin);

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
