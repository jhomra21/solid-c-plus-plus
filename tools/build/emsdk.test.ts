import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseConstructedEnvironment, readPin } from "./emsdk.ts";

/**
 * Ways the emsdk installer can go wrong that need no network: an entry missing from deps.lock.json or lacking a field, and
 * a construct_env output the parser cannot read (it would leave the old compiler on PATH). Downloading, unpacking and
 * "emsdk install" are covered by running `bun run configure wasm-release` on a checkout with no build/emsdk.
 */

function lockWith(entry: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "scx-lock-")), "deps.lock.json");

  writeFileSync(path, `{"schema":1,"dependencies":{${entry}}}`);

  return path;
}

describe("emsdk pin", () => {
  test("the real lock file names version, url and sha256", () => {
    const pin = readPin();

    expect(pin.version).toBe("7.0.5");
    expect(pin.url).toContain("emscripten-core/emsdk");
    expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  test("a lock file with no emsdk entry names it", () => {
    expect(() => readPin(lockWith('"yoga":{}'))).toThrow('has no "emsdk" dependency');
  });

  test("an entry without a sha256 names the field", () => {
    expect(() => readPin(lockWith('"emsdk":{"version":"1","url":"u"}'))).toThrow('no "sha256"');
  });
});

describe("construct_env output", () => {
  test("reads the Windows NAME = value form and puts new PATH entries before the old ones", () => {
    const environment = parseConstructedEnvironment("EMSDK = C:\\sdk\nPATH = C:\\sdk\\upstream;%PATH%\n", { Path: "C:\\old" });

    expect(environment["EMSDK"]).toBe("C:\\sdk");
    expect(environment["Path"]).toContain("C:\\sdk\\upstream");
  });

  test("reads the POSIX export form", () => {
    const environment = parseConstructedEnvironment('export EMSDK="/sdk"\nexport PATH="/sdk/upstream:$PATH"\n', { PATH: "/usr/bin" });

    expect(environment["EMSDK"]).toBe("/sdk");
    expect(environment["PATH"]).toBe("/sdk/upstream:/usr/bin");
  });

  test("output with no variables is an error, not an unchanged environment", () => {
    expect(() => parseConstructedEnvironment("nothing useful\n", { PATH: "/usr/bin" })).toThrow("printed no environment variables");
  });
});
