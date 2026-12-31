/**
 * The one per-pixel comparison of two pictures (D-64): a pixel's delta is its largest channel difference, a cap says how large it
 * may be, and there is no average and no share. The goldens, the tear picture rules and the corpus measurement all use it.
 */

export type Picture = { readonly width: number; readonly height: number; readonly rgba: Uint8Array };

/** Pixels with a delta of 0, 1, 2 and more. */
export type Histogram = [number, number, number, number];

export type Comparison = {
  readonly maxDelta: number;
  /** Where the largest delta is first seen, in b's coordinates; absent when nothing differs. */
  readonly worstAt: { readonly x: number; readonly y: number } | undefined;
  /** Pixels with a delta above the cap. */
  readonly over: number;
  readonly histogram: Histogram;
};

/** `wanted` picks pixels of a; b's pixel (x + dx, y + dy) is compared with a's (x, y). */
export type Region = { readonly wanted?: (x: number, y: number) => boolean; readonly dx?: number; readonly dy?: number };

/** The largest difference of one channel between the pixel at byte offset `from` of a and the one at `to` of b. */
export function pixelDelta(a: Uint8Array, from: number, b: Uint8Array, to: number): number {
  let worst = 0;

  for (let channel = 0; channel < 4; channel += 1) worst = Math.max(worst, Math.abs((a[from + channel] ?? 0) - (b[to + channel] ?? 0)));

  return worst;
}

export function countDelta(histogram: Histogram, delta: number): void {
  if (delta === 0) histogram[0] += 1;
  else if (delta === 1) histogram[1] += 1;
  else if (delta === 2) histogram[2] += 1;
  else histogram[3] += 1;
}

/** Compares the pixels of the region that both pictures have. A caller that needs equal sizes checks them first. */
export function comparePictures(a: Picture, b: Picture, cap: number, { wanted, dx = 0, dy = 0 }: Region = {}): Comparison {
  const histogram: Histogram = [0, 0, 0, 0];
  let maxDelta = 0;
  let worstAt: Comparison["worstAt"];
  let over = 0;

  for (let y = Math.max(0, -dy); y < Math.min(a.height, b.height - dy); y += 1) {
    for (let x = Math.max(0, -dx); x < Math.min(a.width, b.width - dx); x += 1) {
      if (wanted !== undefined && !wanted(x, y)) continue;
      const delta = pixelDelta(a.rgba, (y * a.width + x) * 4, b.rgba, ((y + dy) * b.width + (x + dx)) * 4);

      countDelta(histogram, delta);

      if (delta > cap) over += 1;

      if (delta <= maxDelta) continue;
      maxDelta = delta;
      worstAt = { x: x + dx, y: y + dy };
    }
  }

  return { maxDelta, worstAt, over, histogram };
}

/** The pixels the reference calls safe (design section 6), and how many of them are not equal to its own. */
export function compareSafe(safe: Uint8Array, expected: Picture, actual: Picture) {
  const result = comparePictures(expected, actual, 0, { wanted: (x, y) => safe[y * expected.width + x] === 1 });

  return { safe: result.histogram.reduce((sum, pixels) => sum + pixels, 0), differ: result.over };
}

export function addHistogram(into: Histogram, from: Histogram): void {
  into[0] += from[0];
  into[1] += from[1];
  into[2] += from[2];
  into[3] += from[3];
}
