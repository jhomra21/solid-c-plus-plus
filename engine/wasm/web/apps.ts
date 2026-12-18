/**
 * What each example needs from the engine, taken from the native examples so the same script runs here:
 * examples/hello/solid_main.cc and examples/stress-daw/stress.cc (op buffer sizes, glyph atlas, clear color, fonts) and
 * the launch globals their JS reads (scxLaunch).
 */

export type AppName = "hello-solid" | "stress-daw" | "paint-lab" | "timer-lab" | "dev";

/** examples/paint-lab/app.tsx indexes this list with scxLaunch.scene; the names are the native --scene names. */
export const PAINT_LAB_SCENES = ["border", "radius", "gradient", "shadow", "opacity", "combined", "edges", "alpha", "zero", "zero-ref", "clip", "clip-nested", "clip-transform", "transform"] as const;

export type FontSpec = { readonly file: string; readonly weight: number };

export type AppConfig = {
  readonly opWords: number;
  readonly stringBytes: number;
  readonly atlasSide: number;
  readonly clear: number;
  readonly fonts: readonly FontSpec[];
  /** The window's logical size when the page does not ask for another. */
  readonly width: number;
  readonly height: number;
};

const REGULAR: FontSpec = { file: "Inter-Regular.ttf", weight: 400 };
const SEMIBOLD: FontSpec = { file: "Inter-SemiBold.ttf", weight: 600 };

export function appConfig(name: AppName): AppConfig {
  if (name === "hello-solid") {
    return { opWords: 2048, stringBytes: 8192, atlasSide: 512, clear: 0x121314ff, fonts: [SEMIBOLD], width: 420, height: 400 };
  }

  // tools/e2e/fixtures/timers/fill-timer.tsx: a box whose fill changes when a 400 ms timer fires (the E2E page only).
  if (name === "timer-lab") {
    return { opWords: 2048, stringBytes: 8192, atlasSide: 512, clear: 0x121314ff, fonts: [SEMIBOLD], width: 320, height: 200 };
  }

  // `scx dev --web`: whatever script the developer is editing, sized like the native generic host (engine/scx-app).
  if (name === "dev") {
    return { opWords: 65536, stringBytes: 262144, atlasSide: 512, clear: 0x121314ff, fonts: [REGULAR, SEMIBOLD], width: 800, height: 600 };
  }

  if (name === "paint-lab") {
    return { opWords: 8192, stringBytes: 8192, atlasSide: 512, clear: 0x1b1d22ff, fonts: [SEMIBOLD], width: 320, height: 240 };
  }

  return { opWords: 262144, stringBytes: 1048576, atlasSide: 512, clear: 0x0b0c0eff, fonts: [REGULAR, SEMIBOLD], width: 1440, height: 900 };
}

/** What the page's URL can change. Every field has a default, so a bare URL runs the app's usual scene. */
export type Settings = {
  /** hello-solid: start with the switch on. */
  readonly on: boolean;
  /** paint-lab: the scene name; an unknown name runs the first scene. */
  readonly scene: string;
  /** stress-daw: meters bound to live slots (true) or driven by signals (false). */
  readonly live: boolean;
  readonly labels: boolean;
  readonly seed: number;
  readonly width: number;
  readonly height: number;
  /** Device pixels per logical point; 0 means the browser's devicePixelRatio. */
  readonly scale: number;
  /** Run layout and the tree only, with no WebGPU. */
  readonly noGpu: boolean;
  /** Allow a software adapter (SwiftShader). Numbers from such a run are never reported as hardware. */
  readonly allowSoftware: boolean;
  /** Timers and performance.now run on a virtual clock that only a script's wait moves (the E2E page). */
  readonly virtualClock: boolean;
};

function flag(query: URLSearchParams, name: string, fallback: boolean): boolean {
  const value = query.get(name);

  return value === null ? fallback : value === "1" || value === "true";
}

function number(query: URLSearchParams, name: string, fallback: number): number {
  const value = Number(query.get(name) ?? fallback);

  return Number.isFinite(value) ? value : fallback;
}

export function parseSettings(name: AppName, search: string): Settings {
  const query = new URLSearchParams(search);
  const config = appConfig(name);

  return {
    on: query.get("scene") === "on",
    scene: query.get("scene") ?? "border",
    live: query.get("meters") === "live",
    labels: flag(query, "labels", true),
    seed: number(query, "seed", 1),
    width: number(query, "width", config.width),
    height: number(query, "height", config.height),
    scale: number(query, "scale", 0),
    noGpu: flag(query, "gpu", true) === false,
    allowSoftware: flag(query, "software", false),
    virtualClock: query.get("clock") === "virtual",
  };
}

/** The globals the app's JS reads as scxLaunch: the same names and values the native examples pass (engine/scx, JsAppSpec::launch). */
export type Launch = {
  readonly on?: number;
  readonly scene?: number;
  readonly live?: number;
  readonly labels?: number;
  readonly seed?: number;
  readonly stallMs?: number;
};

export function launchFor(name: AppName, settings: Settings): Launch {
  if (name === "hello-solid") return { on: settings.on ? 1 : 0 };

  if (name === "timer-lab" || name === "dev") return {};

  if (name === "paint-lab") return { scene: Math.max(0, PAINT_LAB_SCENES.findIndex((scene) => scene === settings.scene)) };

  return { live: settings.live ? 1 : 0, labels: settings.labels ? 1 : 0, seed: settings.seed, stallMs: 1000 };
}
