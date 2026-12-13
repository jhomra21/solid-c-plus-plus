import { createSignal, render } from "@scx/solid";

import { AFTER, BEFORE, Scene } from "./bounds-scene.tsx";
import type { Values } from "./bounds-scene.tsx";

/** Draws BEFORE, and when the host calls scxApp.update() changes the layout, text and font size to AFTER through one signal. */

const [values, setValues] = createSignal<Values>(BEFORE);

render(() => <Scene values={values} />);

// SAFETY: the host reads scxApp by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = {
  update() {
    setValues(AFTER);
  },
};
