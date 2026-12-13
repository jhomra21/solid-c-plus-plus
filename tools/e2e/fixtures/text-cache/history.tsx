import { createSignal, render } from "@scx/solid";

import { AFTER, BEFORE, Labels } from "./labels.tsx";

/**
 * Draws BEFORE with a decoy line first. The decoy's glyphs take the first places of the glyph atlas, so the labels that follow land at
 * other atlas positions than in fresh.tsx. When the host calls scxApp.update() the decoy is removed and the labels change to AFTER, so
 * the picture after the update must equal fresh.tsx byte for byte (D-50: a glyph's pixels do not depend on where it sits in the atlas).
 */

const DECOY = "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789";

const [text, setText] = createSignal(BEFORE.text);
const [size, setSize] = createSignal(BEFORE.size);
const [weight, setWeight] = createSignal(BEFORE.weight);
const [decoy, setDecoy] = createSignal(DECOY);

render(() => <Labels text={text} size={size} weight={weight} decoy={decoy} />);

// SAFETY: the host reads scxApp by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = {
  update() {
    setDecoy("");
    setText(AFTER.text);
    setSize(AFTER.size);
    setWeight(AFTER.weight);
  },
};
