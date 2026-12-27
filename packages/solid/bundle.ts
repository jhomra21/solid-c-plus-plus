import { existsSync } from "node:fs";
import { resolve } from "node:path";

import type { PluginItem } from "@babel/core";

/**
 * Bundles an app's entry (a .tsx file) into one script the engine evaluates, with no module loader
 * at run time. The JSX is compiled by babel-preset-solid with generate "universal" and moduleName
 * "@scx/solid", so it emits calls to this package's renderer and no DOM code.
 *
 * Bun builds the bundle (resolution, tree shaking, one file). Bun's own transpiler would turn JSX
 * into React-style calls or DOM calls, so a Bun plugin first runs Babel on each .tsx file; the rest
 * is Bun's. This is the same split as vite-plugin-solid, with Bun in place of Vite.
 */

/**
 * Neither Babel preset ships types, and a `declare module` file would be the only other way to type
 * them. They are loaded by name at run time, which is all Babel needs: a preset is opaque to it.
 */
async function loadPreset(name: string): Promise<PluginItem> {
  const loaded = await import(Bun.resolveSync(name, import.meta.dir));

  return loaded.default;
}

const SOLID_OPTIONS = { generate: "universal", moduleName: "@scx/solid", hydratable: false } as const;

async function solidPlugin(): Promise<Bun.BunPlugin> {
  // Loaded here: the tear model hosts import this file while tear waits for them to describe themselves.
  const { transformAsync } = await import("@babel/core");
  const solid = await loadPreset("babel-preset-solid");
  const typescript = await loadPreset("@babel/preset-typescript");

  return {
    name: "scx-solid",
    setup(build) {
      build.onLoad({ filter: /\.tsx$/ }, async (args) => {
        const source = await Bun.file(args.path).text();

        const result = await transformAsync(source, {
          filename: args.path,
          babelrc: false,
          configFile: false,
          sourceMaps: false,
          presets: [
            [solid, SOLID_OPTIONS],
            [typescript, { isTSX: true, allExtensions: true, onlyRemoveTypeImports: true }],
          ],
        });

        if (result?.code === null || result?.code === undefined) {
          throw new Error(`Babel produced no code for ${args.path}`);
        }

        return { contents: result.code, loader: "js" };
      });
    },
  };
}

const RUNTIME_NAMESPACE = "scx-runtime";
const RUNTIME_ENTRY = resolve(import.meta.dir, "src", "runtime-entry.ts");
const PACKAGE_INDEX = resolve(import.meta.dir, "src", "index.ts");

/** What @scx/solid exports, read from its index (types leave no name behind). */
async function runtimeExportNames(): Promise<string[]> {
  const source = await Bun.file(PACKAGE_INDEX).text();

  return new Bun.Transpiler({ loader: "ts" }).scan(source).exports;
}

/**
 * Makes `import ... from "@scx/solid"` read the global the runtime script set (runtime-entry.ts)
 * instead of bundling Solid again. A missing runtime is a clear error at load, not a TypeError
 * deep inside an app.
 */
async function externalRuntimePlugin(): Promise<Bun.BunPlugin> {
  const names = await runtimeExportNames();

  const shim = [
    "const runtime = globalThis.__scx_solid;",
    'if (runtime === undefined) throw new Error("the scx Solid runtime script was not loaded before this app");',
    `export const { ${names.join(", ")} } = runtime;`,
  ].join("\n");

  return {
    name: "scx-external-runtime",
    setup(build) {
      build.onResolve({ filter: /^@scx\/solid$/u }, () => ({ path: "@scx/solid", namespace: RUNTIME_NAMESPACE }));
      build.onLoad({ filter: /.*/u, namespace: RUNTIME_NAMESPACE }, () => ({ contents: shim, loader: "js" }));
    },
  };
}

/**
 * "standalone": one script with its own copy of Solid. "app": only the app, which needs the runtime
 * script (bundleRuntime) evaluated first.
 */
export type BundleTarget = "standalone" | "app";

/** A built script and the files it was built from: what `scx dev` writes, and what it watches. */
export interface BuiltScript {
  script: Blob;
  /** Absolute paths of the source files Bun read for it: the entry and everything it imports. */
  inputs: string[];
}

async function buildScript(entry: string, plugins: readonly Bun.BunPlugin[]): Promise<BuiltScript> {
  const built = await Bun.build({
    entrypoints: [resolve(entry)],
    target: "browser",
    format: "iife",
    minify: { whitespace: true, syntax: true, identifiers: false },
    plugins: [...plugins],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    metafile: true,
  });

  if (!built.success || built.outputs[0] === undefined) {
    throw new Error(built.logs.map((entryLog) => String(entryLog)).join("\n") || "the bundle failed");
  }

  // Names that are not files (the runtime shim's namespace) are left out: nothing can change them.
  const inputs = Object.keys(built.metafile?.inputs ?? {})
    .map((name) => resolve(name))
    .filter((name) => existsSync(name));

  return { script: built.outputs[0], inputs };
}

async function writeScript(outFile: string, built: BuiltScript): Promise<number> {
  return Bun.write(resolve(outFile), built.script);
}

/**
 * Builds an app script in memory. A failed build throws one Error whose message is Bun's or Babel's report. `extra` plugins come last:
 * tools/tear patches one source file this way to plant a bug in a bundle it builds itself.
 */
export async function buildApp(entry: string, target: BundleTarget = "app", extra: readonly Bun.BunPlugin[] = []): Promise<BuiltScript> {
  const plugins = target === "app" ? [await externalRuntimePlugin(), await solidPlugin()] : [await solidPlugin()];

  return buildScript(entry, [...plugins, ...extra]);
}

export async function bundleApp(entry: string, outFile: string, target: BundleTarget = "standalone"): Promise<number> {
  return writeScript(outFile, await buildApp(entry, target));
}

/** The shared runtime script: Solid and the renderer, with nothing of an app and no host access. */
export async function bundleRuntime(outFile: string): Promise<number> {
  return writeScript(outFile, await buildScript(RUNTIME_ENTRY, [await solidPlugin()]));
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const runtimeOnly = args[0] === "--runtime";
  const appOnly = args[0] === "--app";
  const [entry, outFile] = runtimeOnly ? [RUNTIME_ENTRY, args[1]] : appOnly ? [args[1], args[2]] : args;

  if (entry === undefined || outFile === undefined) {
    console.error("usage: bun packages/solid/bundle.ts [--app] <app.tsx> <out.js> | --runtime <out.js>");
    process.exit(2);
  }

  const bytes = runtimeOnly ? await bundleRuntime(outFile) : await bundleApp(entry, outFile, appOnly ? "app" : "standalone");

  console.log(`${outFile}: ${bytes} bytes`);
}
