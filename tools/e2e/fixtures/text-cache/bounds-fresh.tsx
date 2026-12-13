import { render } from "@scx/solid";

import { AFTER, Scene } from "./bounds-scene.tsx";

/** Draws AFTER from the start: what the changing scene must look like once it has changed. */

render(() => <Scene values={() => AFTER} />);

// SAFETY: the host reads scxApp by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = { update() {} };
