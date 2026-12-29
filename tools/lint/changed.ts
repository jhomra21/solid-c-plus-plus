/**
 * Which files clang-tidy has to read for `bun run lint:changed` (D-70). The ways this can fail are listed in README.md,
 * "Linting what changed".
 */
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

const BASE_REF = "origin/master";

/** A change to one of these can change the findings of a file that did not change. */
const CHECKS_EVERYTHING =
  /(^|\/)(\.clang-tidy|\.clang-format|CMakeLists\.txt)$|\.cmake$|^(tools\/(lint|build|schema)|cmake|third_party|schema)\/|^(CMakePresets|deps\.lock)\.json$/u;

const C_LIKE = /\.(h|hh|hpp|hxx|inc|inl|ipp|def|c|cc|cpp|cxx|m|mm)$/iu;
const HEADER = /\.(h|hh|hpp|hxx|inc|inl|ipp|def)$/iu;

/** An include directive and what follows it, also after a block comment and with `#import`. */
const INCLUDE = /^[ \t]*(?:\/\*.*?\*\/[ \t]*)*#[ \t]*(?:include|include_next|import)\b[ \t]*(.*)$/gmu;
const NAMED = /^(?:"([^"]+)"|<([^>]+)>)/u;

type Includes = { readonly names: readonly string[]; readonly macro: boolean };

function includesOf(text: string): Includes {
  const names: string[] = [];
  let macro = false;

  for (const [, rest = ""] of text.matchAll(INCLUDE)) {
    const named = NAMED.exec(rest);
    const name = named?.[1] ?? named?.[2];

    if (name === undefined) macro = true;
    else names.push(name);
  }

  return { names, macro };
}

/** Every file an include could mean: any whose path ends as the include says, whatever folders the build searches. */
function candidatesOf(name: string, byBaseName: ReadonlyMap<string, readonly string[]>): string[] {
  const tail = posix.normalize(name.replaceAll("\\", "/")).replace(/^(\.\.?\/)+/u, "").toLowerCase();
  const same = byBaseName.get(posix.basename(tail)) ?? [];

  return same.filter((path) => path.toLowerCase() === tail || path.toLowerCase().endsWith(`/${tail}`));
}

type Graph = { readonly includers: ReadonlyMap<string, readonly string[]>; readonly macroFiles: readonly string[] };

/** Who includes whom. `files` is every file of the repository; `read` gives null for a file that is not on disk. */
function includeGraph(files: readonly string[], changed: readonly string[], read: (path: string) => string | null): Graph {
  const byBaseName = new Map<string, string[]>();

  for (const path of new Set([...files, ...changed])) {
    const key = posix.basename(path).toLowerCase();

    byBaseName.set(key, [...(byBaseName.get(key) ?? []), path]);
  }

  const includers = new Map<string, string[]>();
  const macroFiles: string[] = [];
  const queue = files.filter((path) => C_LIKE.test(path));
  const seen = new Set(queue);

  // The queue grows with every included file, so one of any name is read for its own includes.
  for (const path of queue) {
    const { names, macro } = includesOf(read(path) ?? "");

    if (macro) macroFiles.push(path);

    for (const target of names.flatMap((name) => candidatesOf(name, byBaseName))) {
      includers.set(target, [...(includers.get(target) ?? []), path]);

      if (seen.has(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }

  return { includers, macroFiles };
}

/** The changed files, and every file that includes one directly or through others, each with why. */
export function affectedFiles(files: readonly string[], changed: readonly string[], read: (path: string) => string | null): Map<string, string> {
  const { includers, macroFiles } = includeGraph(files, changed, read);
  const reasons = new Map<string, string>(changed.map((path) => [path, "changed"]));
  const pending = changed.map((path) => ({ path, root: path }));
  const header = changed.find((path) => HEADER.test(path));

  const add = (path: string, root: string, why: string): void => {
    if (reasons.has(path)) return;
    reasons.set(path, why);
    pending.push({ path, root });
  };

  if (header !== undefined) {
    for (const path of macroFiles) add(path, header, `includes through a macro, and ${header} changed`);
  }

  for (const { path, root } of pending) {
    for (const includer of includers.get(path) ?? []) add(includer, root, `includes ${root}`);
  }

  return reasons;
}

async function git(root: string, args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  const child = Bun.spawn(["git", "-C", root, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return { code, out, err };
}

async function paths(root: string, args: readonly string[]): Promise<string[]> {
  const { code, out, err } = await git(root, args);

  if (code !== 0) throw new Error(`git ${args.join(" ")} failed: ${err.trim()}`);

  return out.split("\0").filter((path) => path !== "");
}

export type Selection = {
  readonly base: string;
  /** The changed file that makes clang-tidy check everything, or null. */
  readonly full: string | null;
  /** The files to check, each with why. */
  readonly files: ReadonlyMap<string, string>;
};

export async function changedSelection(root = "."): Promise<Selection> {
  const merge = await git(root, ["merge-base", "HEAD", BASE_REF]);

  if (merge.code !== 0) {
    throw new Error(`no merge base of HEAD and ${BASE_REF}, so what changed is unknown. Fetch it (git fetch origin master), or run bun run lint.`);
  }

  const base = merge.out.trim();
  // --no-renames: a rename is the old path deleted and the new one added.
  const diff = ["diff", "--name-only", "--no-renames", "-z", base];

  const lists = await Promise.all([
    paths(root, diff),
    paths(root, [...diff, "--cached"]),
    paths(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);

  const changed = [...new Set(lists.flat())].sort();
  const full = changed.find((path) => !path.endsWith(".md") && CHECKS_EVERYTHING.test(path)) ?? null;
  const files = await paths(root, ["ls-files", "-co", "--exclude-standard", "-z"]);
  const read = (path: string): string | null => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null);

  return { base, full, files: affectedFiles(files, changed, read) };
}
