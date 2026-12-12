import { render } from "@scx/solid";

import { AFTER, Labels } from "./labels.tsx";

/** Draws AFTER from the start: what the changing scene must look like once it has changed. */

render(() => <Labels text={() => AFTER.text} size={() => AFTER.size} weight={() => AFTER.weight} />);

// SAFETY: the host reads scxApp by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = { update() {} };
