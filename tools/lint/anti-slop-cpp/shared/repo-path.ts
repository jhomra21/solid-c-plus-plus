/** A path with forward slashes and no leading `./`, so it can be compared with a repository-relative one. */
export function normalizedPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//u, "");
}

/** True when `path` is the repository-relative `target`, whether it was given relative to the root or as an absolute path. */
export function isRepoFile(path: string, target: string): boolean {
  const normalized = normalizedPath(path);

  return normalized === target || normalized.endsWith(`/${target}`);
}

/** True when `path` is inside the repository-relative directory `directory` (written with a trailing slash). */
export function isInRepoDirectory(path: string, directory: string): boolean {
  const normalized = normalizedPath(path);

  return normalized.startsWith(directory) || normalized.includes(`/${directory}`);
}
