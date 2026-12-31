/**
 * One case for each name in the failure list of `bun run lint:changed` (README.md, "Linting what changed"). The include rules run
 * on made-up files; what git reports runs on a clone of this repository, whose origin/master is set to its own HEAD. The clone is
 * outside the repository, or `bun test tools/lint` would run the test files inside it too.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { affectedFiles, changedSelection } from "./changed.ts";

const CLONE = mkdtempSync(join(tmpdir(), "scx-lint-changed-"));
const HEADER = "engine/core/include/scx/core/geometry.h";

/** The clone copies the whole repository and every case runs git on it several times. On a slow disk or a busy machine that takes longer than the 5 s Bun gives a hook or a test. */
const GIT_TIMEOUT_MS = 60_000;

setDefaultTimeout(GIT_TIMEOUT_MS);

function affected(files: Readonly<Record<string, string>>, changed: readonly string[]): string[] {
  const contents = new Map(Object.entries(files));

  return [...affectedFiles([...contents.keys()], changed, (path) => contents.get(path) ?? null).keys()].sort();
}

async function git(...args: string[]): Promise<string> {
  const child = Bun.spawn(["git", "-C", CLONE, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${err}`);

  return out;
}

async function clean(): Promise<void> {
  await git("reset", "-q", "--hard");
  await git("clean", "-q", "-f", "-d");
  await git("update-ref", "refs/remotes/origin/master", "HEAD");
}

async function selected(): Promise<{ full: string | null; files: ReadonlyMap<string, string> }> {
  return changedSelection(CLONE);
}

describe("the include rules", () => {
  test("[includer] a file that includes a changed header counts, inside any #if, and no other does", () => {
    const files = { "a/x.h": "", "b/one.cc": '#if 0\n  #  include "a/x.h"\n#endif\n', "b/two.cc": "#include <a/x.h>\n", "b/other.cc": '#include "a/y.h"\n' };

    expect(affected(files, ["a/x.h"])).toEqual(["a/x.h", "b/one.cc", "b/two.cc"]);
  });

  test("[levels] includes are followed through other headers, and a cycle ends", () => {
    const files = { "low.h": '#include "top.h"\n', "middle.h": '#include "low.h"\n', "top.h": '#include "middle.h"\n', "main.cc": '#include "top.h"\n' };

    expect(affected(files, ["low.h"])).toEqual(["low.h", "main.cc", "middle.h", "top.h"]);
  });

  test("[candidates] every file an include could mean counts, with .. or in other letter case", () => {
    const files = { "one/include/n/x.h": "", "two/include/n/X.h": "", "a.cc": '#include "n/x.h"\n', "two/src/b.cc": '#include "../include/n/x.h"\n' };

    expect(affected(files, ["one/include/n/x.h"])).toEqual(["a.cc", "one/include/n/x.h", "two/src/b.cc"]);
    expect(affected(files, ["two/include/n/X.h"])).toEqual(["a.cc", "two/include/n/X.h", "two/src/b.cc"]);
  });

  test("[macro] a file that includes through a macro counts when any header changes, and not when a source does", () => {
    const files = { "x.h": "", "font.cc": "#include FT_FREETYPE_H\n", "plain.cc": "" };

    expect(affected(files, ["x.h"])).toEqual(["font.cc", "x.h"]);
    expect(affected(files, ["plain.cc"])).toEqual(["plain.cc"]);
  });

  test("[other-extension] an included file of any name is followed", () => {
    const files = { "table.inc": '#include "names.txt"\n', "names.txt": "", "use.h": '#include "table.inc"\n' };

    expect(affected(files, ["names.txt"])).toEqual(["names.txt", "table.inc", "use.h"]);
  });
});

describe("what git reports", () => {
  beforeAll(async () => {
    const child = Bun.spawn(["git", "clone", "-q", ".", CLONE], { stdout: "inherit", stderr: "inherit" });

    if ((await child.exited) !== 0) throw new Error("git clone failed");
    await clean();
  }, GIT_TIMEOUT_MS);

  afterAll(() => {
    rmSync(CLONE, { recursive: true, force: true });
  });

  test("[nothing] with no change, no file is selected", async () => {
    await clean();
    const selection = await selected();

    expect(selection.full).toBeNull();
    expect(selection.files.size).toBe(0);
  });

  test("[deleted] a deleted header selects the files that included it", async () => {
    await clean();
    rmSync(join(CLONE, HEADER));
    const { files } = await selected();

    expect(files.get("engine/image/include/scx/image/png.h")).toBe(`includes ${HEADER}`);
  });

  test("[renamed] the files that include the old name of a header are selected", async () => {
    await clean();
    await git("mv", HEADER, "engine/core/include/scx/core/shapes.h");
    const { files } = await selected();

    expect([...files.values()]).toContain(`includes ${HEADER}`);
  });

  test("[untracked] a file git does not know yet is selected", async () => {
    await clean();
    writeFileSync(join(CLONE, "engine", "core", "src", "brand_new.cc"), "int x;\n");

    expect((await selected()).files.get("engine/core/src/brand_new.cc")).toBe("changed");
  });

  test("[staged] a change that is staged and then undone in the working tree still counts", async () => {
    await clean();
    const path = join(CLONE, HEADER);
    const before = readFileSync(path);

    appendFileSync(path, "// staged\n");
    await git("add", HEADER);
    writeFileSync(path, before);

    expect((await selected()).files.get(HEADER)).toBe("changed");
  });

  test("[generated] a changed generated header counts as a header, and a change to the schema checks everything", async () => {
    await clean();
    appendFileSync(join(CLONE, "engine", "tree", "include", "scx", "tree", "schema.h"), "// edited\n");
    const header = await selected();

    expect(header.full).toBeNull();
    expect(header.files.size).toBeGreaterThan(1);

    appendFileSync(join(CLONE, "schema", "props.json"), "\n");

    expect((await selected()).full).toBe("schema/props.json");
  });

  test("[no-base] without origin/master the selection fails", async () => {
    await clean();
    await git("update-ref", "-d", "refs/remotes/origin/master");

    await expect(selected()).rejects.toThrow("merge base");
  });

  test("[config] a configuration file checks everything and is named; Markdown does not", async () => {
    for (const path of [".clang-tidy", "engine/core/alloc/.clang-tidy", "CMakePresets.json", "cmake/Deps.cmake", "engine/core/CMakeLists.txt", "deps.lock.json", "tools/lint/files.ts", "tools/build/msvc.ts"]) {
      await clean();
      appendFileSync(join(CLONE, path), "\n");

      expect((await selected()).full, path).toBe(path);
    }

    await clean();
    appendFileSync(join(CLONE, "tools", "lint", "README.md"), "\n");

    expect((await selected()).full).toBeNull();
  });
});
