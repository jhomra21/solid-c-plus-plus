import { MeterModel } from "../../../examples/stress-daw/app/meters.ts";
import { METER_SLOTS, SLOT_PLAYHEAD, SLOT_SCROLL_X, SLOT_SCROLL_Y } from "../../../examples/stress-daw/app/config.ts";

import type { WasmEngine } from "./wasm-host.ts";

/**
 * The host half of examples/stress-daw in the browser: what examples/stress-daw/transport.cc and stress.cc do natively.
 * Each frame the host writes the playhead and the two scroll offsets into live slots, then either runs the app's
 * meters() (signals) or writes the 60 meter levels into slots (live). The numbers are the same as the C++ ones (the same
 * constants and the same mulberry32 generator, imported from the app), so the same frame draws the same pixels.
 */

/** Points travelled each frame at speed 1 (kPlayheadStep, kScrollXStep, kScrollYStep in transport.h). */
const PLAYHEAD_STEP = 3;
const SCROLL_X_STEP = 5;
const SCROLL_Y_STEP = 11;

export function pingPong(distance: number, extent: number): number {
  if (extent <= 0) return 0;
  const roundTrip = 2 * extent;
  const along = distance % roundTrip;

  return along <= extent ? along : roundTrip - along;
}

type Extents = { readonly playhead: number; readonly scrollX: number; readonly scrollY: number };

type AppMeters = { meters(): void };

function rectOf(engine: WasmEngine, key: string): readonly number[] {
  const rect = engine.keyRect(key);

  if (rect === undefined) throw new Error(`the scene has no element with key "${key}"`);

  return rect;
}

function readExtents(engine: WasmEngine): Extents {
  const pane = rectOf(engine, "arrangement");
  const content = rectOf(engine, "arrangement-content");
  const playhead = rectOf(engine, "playhead");
  const list = rectOf(engine, "list");
  const listContent = rectOf(engine, "list-content");

  return {
    playhead: Math.max(0, (pane[2] ?? 0) - (playhead[2] ?? 0)),
    scrollX: Math.max(0, (content[2] ?? 0) - (pane[2] ?? 0)),
    scrollY: Math.max(0, (listContent[3] ?? 0) - (list[3] ?? 0)),
  };
}

export class StressDriver {
  private readonly engine: WasmEngine;
  private readonly live: boolean;
  private readonly model: MeterModel;
  private readonly speed: number;
  private extents: Extents = { playhead: 0, scrollX: 0, scrollY: 0 };

  constructor(engine: WasmEngine, live: boolean, seed: number, speed = 1) {
    this.engine = engine;
    this.live = live;
    this.model = new MeterModel(seed);
    this.speed = speed;
  }

  /** Reads how far each moving thing can go from the laid-out tree. Call it after the first layout. */
  prepare(): void {
    this.extents = readExtents(this.engine);
  }

  private writeTransport(frame: number): void {
    const travelled = frame * this.speed;

    this.engine.liveSet(SLOT_PLAYHEAD, pingPong(travelled * PLAYHEAD_STEP, this.extents.playhead));
    this.engine.liveSet(SLOT_SCROLL_X, pingPong(travelled * SCROLL_X_STEP, this.extents.scrollX));
    this.engine.liveSet(SLOT_SCROLL_Y, pingPong(travelled * SCROLL_Y_STEP, this.extents.scrollY));
  }

  /** One frame's host work before the draw. */
  tick(frame: number): void {
    this.writeTransport(frame);

    if (this.live) {
      const levels = this.model.step();

      for (let slot = 0; slot < METER_SLOTS; slot += 1) this.engine.liveSet(slot, levels[slot] ?? 0);

      return;
    }

    // SAFETY: the stress-daw bundle sets scxApp with meters() before the first frame (examples/stress-daw/app/main.tsx).
    const app = (globalThis as { scxApp?: AppMeters }).scxApp;

    if (app === undefined) throw new Error("the stress-daw bundle did not define scxApp");
    app.meters();
  }
}
