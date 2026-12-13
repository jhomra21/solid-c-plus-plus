import { createSignal, render } from "@scx/solid";

import { AFTER, Scene } from "./clip-change-scene.tsx";
import type { Values } from "./clip-change-scene.tsx";

/** Draws AFTER from the start, in a fresh process: the picture the changed scene has to equal. */

const [values] = createSignal<Values>(AFTER);

render(() => <Scene values={values} />);

// SAFETY: the host reads scxApp by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = { update() {} };
