/**
 * The meter source: a deterministic pseudo-random level for each of the 60 bars, seeded per run.
 * examples/stress-daw/transport.cc runs the same arithmetic in C++ for the live-slot variant, so
 * both variants show the same levels frame for frame (the E2E test compares their pixels).
 */

import { METER_SLOTS } from "./config.ts";

const MULBERRY_STEP = 0x6d2b79f5;
const UINT32_RANGE = 4294967296;

/** How far a bar falls each frame when the new random value is lower. */
const FALL_PER_FRAME = 0.05;

/** mulberry32: the same 32-bit generator as transport.cc. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + MULBERRY_STEP) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);

    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

    return ((mixed ^ (mixed >>> 14)) >>> 0) / UINT32_RANGE;
  };
}

export class MeterModel {
  private readonly next: () => number;
  private readonly levels: number[] = Array.from({ length: METER_SLOTS }, () => 0);

  constructor(seed: number) {
    this.next = mulberry32(seed);
  }

  /** Advances every bar by one frame and returns the levels, in slot order. */
  step(): readonly number[] {
    for (let slot = 0; slot < METER_SLOTS; slot += 1) {
      this.levels[slot] = Math.max(this.next(), (this.levels[slot] ?? 0) - FALL_PER_FRAME);
    }

    return this.levels;
  }
}
