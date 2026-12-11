import { existsSync } from "node:fs";

const CPP_EXTENSIONS = [".h", ".hh", ".hpp", ".hxx", ".c", ".cc", ".cpp", ".cxx", ".mm", ".m"];
const EXCLUDED_PREFIXES = ["node_modules/", "build/", "third_party/", "tools/oxlint/anti-slop/", "tools/lint/anti-slop-cpp/fixtures/"];

function isLintedCppFile(path: string): boolean {
  const excluded = EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix) || path.includes(`/${prefix}`));

  return !excluded && CPP_EXTENSIONS.some((extension) => path.endsWith(extension)) && existsSync(path);
}

/** Tracked and untracked, non-ignored C and C++ files, relative to the repository root. */
export async function listCppFiles(): Promise<string[]> {
  const child = Bun.spawn(["git", "ls-files", "-co", "--exclude-standard"], { stdout: "pipe", stderr: "inherit" });
  const output = await child.stdout.text();

  if ((await child.exited) !== 0) throw new Error("git ls-files failed");

  return [...new Set(output.split(/\r?\n/u).filter((path) => path !== ""))].filter(isLintedCppFile);
}
