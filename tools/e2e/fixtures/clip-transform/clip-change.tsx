import { createSignal, render } from "@scx/solid";

import { AFTER, BEFORE, Scene } from "./clip-change-scene.tsx";
import type { Values } from "./clip-change-scene.tsx";

/** Draws BEFORE, and when the host calls scxApp.update() changes every prop of the scene to AFTER through one signal. */

const [values, setValues] = createSignal<Values>(BEFORE);

render(() => <Scene values={values} />);

// SAFETY: the host reads scxApp by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = {
  update() {
    setValues(AFTER);
  },
};
