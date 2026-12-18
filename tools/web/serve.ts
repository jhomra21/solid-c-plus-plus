import { existsSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";

import { SITE } from "./build.ts";

/**
 * A tiny static server for build/web/ (bun run web:serve). It sends the right Content-Type (a .wasm file must be
 * application/wasm for streaming compile) and no COOP/COEP headers: the engine runs without threads or SharedArrayBuffer, so
 * it needs neither. Without cross-origin isolation, performance.now() is coarsened by the browser (see engine/wasm/README.md).
 *
 * Ways it can fail: a path that climbs out of the site (../) is refused with 403; an unknown file is a 404; no site (not built) exits with a message.
 */

const TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".ttf", "font/ttf"],
  [".json", "application/json"],
]);

export function resolveRequest(root: string, pathname: string): string | undefined {
  const relative = normalize(decodeURIComponent(pathname === "/" ? "/hello-solid.html" : pathname)).replace(/^[/\\]+/u, "");
  const full = resolve(join(root, relative));

  return full === root || full.startsWith(root + sep) ? full : undefined;
}

/** Where the dev server's generation counter is read: the page polls it and reloads when it changes. */
export const GENERATION_PATH = "/__scx/generation";

/** What `scx dev --web` adds: the generation of the script, and files served from memory instead of from the site. */
export interface DevHooks {
  readonly generation: () => number;
  readonly files: ReadonlyMap<string, () => { readonly body: string; readonly type: string }>;
}

const NO_STORE = { "cache-control": "no-store" };

function devResponse(hooks: DevHooks, pathname: string): Response | undefined {
  if (pathname === GENERATION_PATH) return new Response(String(hooks.generation()), { headers: { ...NO_STORE, "content-type": "text/plain" } });
  const file = hooks.files.get(pathname)?.();

  return file === undefined ? undefined : new Response(file.body, { headers: { ...NO_STORE, "content-type": file.type } });
}

export function startServer(port: number, root = SITE, dev?: DevHooks): ReturnType<typeof Bun.serve> {
  if (!existsSync(root)) throw new Error(`${root} does not exist. Run: bun run web:build`);

  return Bun.serve({
    port,
    hostname: "127.0.0.1",
    fetch(request) {
      const pathname = new URL(request.url).pathname;
      const served = dev === undefined ? undefined : devResponse(dev, pathname);

      if (served !== undefined) return served;
      const full = resolveRequest(root, pathname);

      if (full === undefined) return new Response("forbidden", { status: 403 });
      const file = Bun.file(full);

      return file.size === 0 && !existsSync(full)
        ? new Response("not found", { status: 404 })
        : new Response(file, { headers: { "content-type": TYPES.get(extname(full)) ?? "application/octet-stream", ...NO_STORE } });
    },
  });
}

if (import.meta.main) {
  const port = Number(Bun.argv[2] ?? Bun.env["PORT"] ?? 8080);
  const server = startServer(port);

  console.log(`serving ${SITE} at http://127.0.0.1:${server.port}/ (hello-solid.html, stress-daw.html)`);
}
