/**
 * What the host tells the app and what the scene's numbers are. The slot numbers and counts are
 * mirrored in examples/stress-daw/transport.h; the E2E test (tools/e2e/stress-daw.test.ts) fails
 * when the two disagree, because the meters would then paint the wrong slots.
 */

export const TRACKS = 30;
export const CLIPS = 2000;
export const ROWS = 10000;

/** Two bars per track: left is slot 2 * track, right is slot 2 * track + 1. */
export const METER_SLOTS = TRACKS * 2;
export const SLOT_PLAYHEAD = METER_SLOTS;
export const SLOT_SCROLL_X = METER_SLOTS + 1;
export const SLOT_SCROLL_Y = METER_SLOTS + 2;

export const WINDOW_WIDTH = 1440;
export const WINDOW_HEIGHT = 900;
export const HEADER_HEIGHT = 40;
export const TRACKS_WIDTH = 220;
export const LIST_WIDTH = 300;
export const ARRANGEMENT_WIDTH = WINDOW_WIDTH - TRACKS_WIDTH - LIST_WIDTH;
export const PANE_HEIGHT = WINDOW_HEIGHT - HEADER_HEIGHT;
export const LANE_HEIGHT = 26;
export const CLIP_STEP = 100;
export const ROW_HEIGHT = 20;

/** The options the host passes as globalThis.scxLaunch (engine/js-app, AppOptions::launch). */
export type Launch = {
  /** 1: the meters are bound to live slots that C++ writes. 0: Solid signals set them. */
  readonly live: number;
  /** 1: every list row has a text label. 0: rows are plain bars. */
  readonly labels: number;
  readonly seed: number;
  readonly stallMs: number;
};

const DEFAULTS: Launch = { live: 0, labels: 1, seed: 1, stallMs: 1000 };

export function launch(): Launch {
  // SAFETY: the host sets scxLaunch before it runs this script; outside the engine it is absent.
  const given = (globalThis as { scxLaunch?: Partial<Launch> }).scxLaunch;

  return { ...DEFAULTS, ...given };
}
