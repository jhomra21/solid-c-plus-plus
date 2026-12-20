import { readFileSync } from "node:fs";
import { basename } from "node:path";

/** Flags that let the compiler change the result of floating-point math (D-58 C). The cross-OS tree dump (D-57) needs the same bits on every build. */
const FORBIDDEN_FLAGS: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  { name: "-ffast-math", pattern: /(?<![\w-])-ffast-math(?!\w)/u },
  { name: "-Ofast", pattern: /(?<![\w-])-Ofast(?!\w)/u },
  { name: "/fp:fast", pattern: /(?<![\w])[-/]fp:fast(?!\w)/u },
  { name: "-ffp-contract=fast", pattern: /(?<![\w-])-ffp-contract=fast(?!\w)/u },
  { name: "-funsafe-math-optimizations", pattern: /(?<![\w-])-funsafe-math-optimizations(?!\w)/u },
  { name: "-ffp-model=fast", pattern: /(?<![\w-])-ffp-model=fast(?!\w)/u },
  { name: "-ffinite-math-only", pattern: /(?<![\w-])-ffinite-math-only(?!\w)/u },
  { name: "-fassociative-math", pattern: /(?<![\w-])-fassociative-math(?!\w)/u },
  { name: "-freciprocal-math", pattern: /(?<![\w-])-freciprocal-math(?!\w)/u },
];

export type FlagHit = { readonly path: string; readonly line: number; readonly flag: string };

export type BuildFile = { readonly path: string; readonly text: string };

/** CMake's own files: every CMakeLists.txt, every *.cmake, anything under a cmake/ directory, and the preset files. */
export function isBuildFile(path: string): boolean {
  const normalized = path.replaceAll("\\", "/");
  const name = basename(normalized);

  return (
    name === "CMakeLists.txt" ||
    name === "CMakePresets.json" ||
    name === "CMakeUserPresets.json" ||
    name.endsWith(".cmake") ||
    normalized.startsWith("cmake/") ||
    normalized.includes("/cmake/")
  );
}

/** A CMake line without its `#` comment, so a comment that explains the ban is not a use. A `#` inside quotes stays. */
function withoutComment(line: string): string {
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];

    if (character === "\\") index += 1;
    else if (character === '"') quoted = !quoted;
    else if (character === "#" && !quoted) return line.slice(0, index);
  }

  return line;
}

function codeLines(file: BuildFile): string[] {
  const lines = file.text.split(/\r?\n/u);

  return file.path.endsWith(".json") ? lines : lines.map(withoutComment);
}

/** SCX_PLANTED_BUGS compiles known bugs into scx-app (D-63); a release preset must never have it (T1 row [plant-never-release]). */
const PLANTED = /SCX_PLANTED_BUGS/u;
const RELEASE_NAME = /release|rel-|minsizerel/iu;

type Preset = { readonly name?: string; readonly inherits?: string | readonly string[]; readonly cacheVariables?: Readonly<Record<string, string | boolean>> };

function presetsOf(text: string): readonly Preset[] {
  // SAFETY: CMakePresets.json has this shape (CMake's presets schema); a field of another type is left out by the checks below.
  const parsed = JSON.parse(text) as { configurePresets?: Preset[] };

  return parsed.configurePresets ?? [];
}

function parentsOf(preset: Preset): readonly string[] {
  return [preset.inherits ?? []].flat();
}

function definesPlanted(preset: Preset, byName: ReadonlyMap<string, Preset>, seen: ReadonlySet<string> = new Set()): boolean {
  const own = preset.cacheVariables?.["SCX_PLANTED_BUGS"];

  if (own !== undefined) return /^(ON|TRUE|1)$/iu.test(String(own));

  return parentsOf(preset).some((name) => {
    const parent = byName.get(name);

    return parent !== undefined && !seen.has(name) && definesPlanted(parent, byName, new Set([...seen, name]));
  });
}

function isRelease(preset: Preset, byName: ReadonlyMap<string, Preset>): boolean {
  const type = preset.cacheVariables?.["CMAKE_BUILD_TYPE"];

  if (type !== undefined) return /^(Release|RelWithDebInfo|MinSizeRel)$/u.test(String(type));

  return (
    RELEASE_NAME.test(preset.name ?? "") ||
    parentsOf(preset).some((name) => {
      const parent = byName.get(name);

      return parent !== undefined && isRelease(parent, byName);
    })
  );
}

/** The release presets of a CMakePresets.json that turn SCX_PLANTED_BUGS on, directly or by inheritance. */
export function plantedInRelease(file: BuildFile): readonly FlagHit[] {
  if (!file.path.endsWith("CMakePresets.json") || !PLANTED.test(file.text)) return [];
  const presets = presetsOf(file.text);
  const byName = new Map(presets.flatMap((preset) => (preset.name === undefined ? [] : [[preset.name, preset] as const])));

  return presets
    .filter((preset) => isRelease(preset, byName) && definesPlanted(preset, byName))
    .map((preset) => ({ path: file.path, line: file.text.split(/\r?\n/u).findIndex((line) => line.includes(`"${preset.name ?? ""}"`)) + 1, flag: `SCX_PLANTED_BUGS in release preset ${preset.name ?? ""}` }));
}

export function findForbiddenFlags(files: readonly BuildFile[]): FlagHit[] {
  return files.flatMap((file) => [
    ...plantedInRelease(file),
    ...codeLines(file).flatMap((line, index) =>
      FORBIDDEN_FLAGS.flatMap((flag) => (flag.pattern.test(line) ? [{ path: file.path, line: index + 1, flag: flag.name }] : [])),
    ),
  ]);
}

async function trackedBuildPaths(): Promise<string[]> {
  const child = Bun.spawn(["git", "ls-files", "-co", "--exclude-standard"], { stdout: "pipe", stderr: "inherit" });
  const output = await child.stdout.text();

  if ((await child.exited) !== 0) throw new Error("git ls-files failed");

  return [...new Set(output.split(/\r?\n/u))].filter((path) => path !== "" && !path.startsWith("build/") && isBuildFile(path));
}

/** Reads the given files, or every CMakeLists.txt, *.cmake, cmake/ file and preset file of the repository, and reports each forbidden flag. */
export async function checkBuildFlags(given: readonly string[] = []): Promise<{ readonly ok: boolean; readonly detail: string }> {
  const paths = given.length > 0 ? given : await trackedBuildPaths();
  const hits = findForbiddenFlags(paths.map((path) => ({ path, text: readFileSync(path, "utf8") })));

  if (hits.length === 0) return { ok: true, detail: "passed" };
  const lines = hits.map((hit) => (hit.flag.startsWith("SCX_PLANTED_BUGS") ? `${hit.path}:${hit.line}  build-flags: ${hit.flag}. A release build has no planted bugs (D-63).` : `${hit.path}:${hit.line}  build-flags: \`${hit.flag}\` is banned (D-58 C). Floating point must give the same result on every build.`));

  return { ok: false, detail: lines.join("\n") };
}

if (import.meta.main) {
  const outcome = await checkBuildFlags(process.argv.slice(2));

  if (!outcome.ok) console.log(outcome.detail);
  process.exitCode = outcome.ok ? 0 : 1;
}
