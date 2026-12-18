import { Page } from "./runner.ts";
import type { AppName } from "./apps.ts";

/**
 * The entry every page loads. The page's <body data-app="..."> names the app; this boots it and leaves two globals for
 * the measurement harness (tools/web/measure.ts): scxReady, a promise of "ok" or the failure message, and scxPage.
 */

type ScxGlobals = { scxReady?: Promise<string>; scxPage?: Page };

function appName(): AppName {
  const name = document.body.dataset["app"];

  if (name === "hello-solid" || name === "stress-daw" || name === "paint-lab" || name === "timer-lab" || name === "dev") return name;

  throw new Error(`<body data-app> must be hello-solid, stress-daw, paint-lab, timer-lab or dev, not ${String(name)}`);
}

const GENERATION_POLL_MS = 100;

/**
 * `scx dev --web`: the server counts the saves; when the count is not the one this page loaded with, the page reloads, which
 * starts the engine again from the new script (the server sends Cache-Control: no-store, so nothing is cached).
 */
async function reloadOnNewGeneration(): Promise<void> {
  const read = async (): Promise<string> => (await fetch("/__scx/generation", { cache: "no-store" })).text();
  const loaded = await read();

  setInterval(() => {
    void read().then(
      (now) => {
        if (now !== loaded) location.reload();
      },
      () => undefined,
    );
  }, GENERATION_POLL_MS);
}

// SAFETY: these two globals are this file's own; tools/web/measure.ts reads them by name.
const globals = globalThis as ScxGlobals;

const app = appName();

if (app === "dev") void reloadOnNewGeneration();

globals.scxReady = Page.boot(app, location.search).then(
  (page) => {
    globals.scxPage = page;

    return "ok";
  },
  (error: Error) => error.message,
);
