import { createSignal, render } from "@scx/solid";

import { AFTER, BEFORE, Labels } from "./labels.tsx";

/** Draws BEFORE, and when the host calls scxApp.update() changes all three labels to AFTER through signals. */

const [text, setText] = createSignal(BEFORE.text);
const [size, setSize] = createSignal(BEFORE.size);
const [weight, setWeight] = createSignal(BEFORE.weight);

render(() => <Labels text={text} size={size} weight={weight} />);

// SAFETY: the host reads scxApp by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = {
  update() {
    setText(AFTER.text);
    setSize(AFTER.size);
    setWeight(AFTER.weight);
  },
};
