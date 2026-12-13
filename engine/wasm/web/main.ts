import { Page } from "./runner.ts";
import type { AppName } from "./apps.ts";

/**
 * The entry every page loads. The page's <body data-app="..."> names the app; this boots it and leaves two globals for
 * the measurement harness (tools/web/measure.ts): scxReady, a promise of "ok" or the failure message, and scxPage.
 */

type ScxGlobals = { scxReady?: Promise<string>; scxPage?: Page };

function appName(): AppName {
  const name = document.body.dataset["app"];

  if (name === "rune-hello-solid" || name === "stress-daw" || name === "paint-lab") return name;

  throw new Error(`<body data-app> must be rune-hello-solid, stress-daw or paint-lab, not ${String(name)}`);
}

// SAFETY: these two globals are this file's own; tools/web/measure.ts reads them by name.
const globals = globalThis as ScxGlobals;

globals.scxReady = Page.boot(appName(), location.search).then(
  (page) => {
    globals.scxPage = page;

    return "ok";
  },
  (error: Error) => error.message,
);
