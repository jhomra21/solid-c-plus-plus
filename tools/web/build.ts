import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { bundleApp, bundleRuntime } from "../../packages/solid/bundle.ts";

/**
 * Assembles the static site the browser loads: build/web/. It copies the WebAssembly module (built by
 * bun run build wasm-release), bundles the Solid runtime and each app exactly as the native examples do, bundles the page's
 * TypeScript, copies the fonts and writes the two pages. Nothing here needs a GPU.
 *
 * Ways it can fail, each with its own message:
 *  1. the module is not built (no build/wasm-release/bin/scx.wasm): says to run bun run build wasm-release.
 *  2. a bundle fails (a Babel or Bun error): the error is printed and the build stops.
 *  3. a font is missing from assets/fonts.
 */

export const SITE = resolve("build", "web");

const MODULE_DIRECTORY = resolve("build", "wasm-release", "bin");
const APPS = ["hello-solid", "stress-daw", "paint-lab", "timer-lab"] as const;

const ENTRIES = {
  "hello-solid": resolve("examples", "hello", "app.tsx"),
  "stress-daw": resolve("examples", "stress-daw", "app", "main.tsx"),
  "paint-lab": resolve("examples", "paint-lab", "app.tsx"),
  // A test fixture, in the site so the virtual clock can be checked against native --at (tools/e2e/wasm.test.ts [virtual-clock]).
  "timer-lab": resolve("tools", "e2e", "fixtures", "timers", "fill-timer.tsx"),
} as const satisfies { readonly [app in (typeof APPS)[number]]: string };

const FONTS = ["Inter-Regular.ttf", "Inter-SemiBold.ttf"];

export function page(app: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>scx ${app}</title>
<style>html, body { margin: 0; background: #000; } canvas { display: block; }</style>
</head>
<body data-app="${app}">
<canvas id="scx-canvas" width="16" height="16"></canvas>
<script type="module" src="./main.js"></script>
</body>
</html>
`;
}

async function bundleMain(): Promise<void> {
  const built = await Bun.build({
    entrypoints: [resolve("engine", "wasm", "web", "main.ts")],
    outdir: SITE,
    target: "browser",
    format: "esm",
    minify: { whitespace: true, syntax: true, identifiers: false },
  });

  if (!built.success) throw new Error(built.logs.map((entry) => String(entry)).join("\n"));
}

export async function buildSite(): Promise<void> {
  for (const file of ["scx.js", "scx.wasm"]) {
    if (!existsSync(join(MODULE_DIRECTORY, file))) throw new Error(`${join(MODULE_DIRECTORY, file)} is missing. Run: bun run build wasm-release`);
  }

  mkdirSync(join(SITE, "apps"), { recursive: true });
  mkdirSync(join(SITE, "fonts"), { recursive: true });

  for (const file of ["scx.js", "scx.wasm"]) copyFileSync(join(MODULE_DIRECTORY, file), join(SITE, file));

  for (const font of FONTS) {
    const source = resolve("assets", "fonts", font);

    if (!existsSync(source)) throw new Error(`${source} is missing`);
    copyFileSync(source, join(SITE, "fonts", font));
  }

  await bundleRuntime(join(SITE, "runtime.js"));

  for (const app of APPS) {
    await bundleApp(ENTRIES[app], join(SITE, "apps", `${app}.js`), "app");
    writeFileSync(join(SITE, `${app}.html`), page(app));
  }

  await bundleMain();
}

if (import.meta.main) {
  await buildSite();
  console.log(`built ${SITE}: ${readFileSync(join(SITE, "main.js")).length} bytes of page script`);
}
