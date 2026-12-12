import { existsSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import type { FileEntry, ModuleInfo } from "./types.ts";

export type BinaryReport = { readonly files: FileEntry[]; readonly shippedBytes: number; readonly note: string };

function entry(path: string, role: string): FileEntry {
  return { path, bytes: statSync(path).size, role };
}

function isSystem(path: string, systemRoots: readonly string[]): boolean {
  return systemRoots.some((root) => path.toLowerCase().startsWith(root.toLowerCase()));
}

/**
 * Everything the app needs at run time that does not come with Windows: the exe, every module it loaded that
 * lives outside the OS folder, and the files named with --ship. Debug info is listed beside it but not counted:
 * MSVC and rustc write it to a .pdb that is not loaded.
 */
export function binaryReport(exe: string, modules: readonly ModuleInfo[], ship: readonly string[], systemRoots: readonly string[]): BinaryReport {
  const files: FileEntry[] = [entry(resolve(exe), "executable")];
  const seen = new Set(files.map((file) => file.path.toLowerCase()));

  const add = (path: string, role: string): void => {
    if (seen.has(path.toLowerCase()) || !existsSync(path)) return;
    seen.add(path.toLowerCase());
    files.push(entry(path, role));
  };

  for (const module of modules) if (!isSystem(module.path, systemRoots)) add(module.path, "loaded module (not from Windows)");

  for (const path of ship) add(resolve(path), "shipped asset");
  const shippedBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  const pdb = resolve(exe).replace(/\.exe$/iu, ".pdb");

  if (pdb !== resolve(exe) && existsSync(pdb)) files.push(entry(pdb, "debug info, separate, not shipped, not counted"));

  return { files, shippedBytes, note: `Counted: ${basename(exe)} plus every module loaded from outside ${systemRoots.join(", ")} plus --ship files, from ${dirname(resolve(exe))}. Debug info is external (.pdb) so the exe is already "stripped"; the .pdb is listed, not counted. GPU driver user-mode DLLs live under the OS folder and are not counted.` };
}
