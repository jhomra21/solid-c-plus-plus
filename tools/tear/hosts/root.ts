import { fileURLToPath } from "node:url";

/**
 * tear runs a model file with its own folder as the working directory, and the paths of the binaries and the site (tools/e2e/js.ts,
 * tools/web/build.ts) are made from the directory at the time they load. Importing this first moves the process to the repository
 * root, so they are the paths every other tear test sees ([model-cwd]).
 */
export const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

process.chdir(ROOT);
