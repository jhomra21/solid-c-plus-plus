import { transformAsync } from "@babel/core";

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

export async function bundleApp(entry: string, outFile: string): Promise<number> {
  const built = await Bun.build({
    entrypoints: [resolve(entry)],
    target: "browser",
    format: "iife",
    minify: { whitespace: true, syntax: true, identifiers: false },
    plugins: [await solidPlugin()],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });

  if (!built.success || built.outputs[0] === undefined) {
    throw new Error(built.logs.map((entryLog) => String(entryLog)).join("\n") || "the bundle failed");
  }

  return Bun.write(resolve(outFile), built.outputs[0]);
}

if (import.meta.main) {
  const [entry, outFile] = Bun.argv.slice(2);

  if (entry === undefined || outFile === undefined) {
    console.error("usage: bun packages/solid/bundle.ts <app.tsx> <out.js>");
    process.exit(2);
  }

  const bytes = await bundleApp(entry, outFile);

  console.log(`${outFile}: ${bytes} bytes`);
}
