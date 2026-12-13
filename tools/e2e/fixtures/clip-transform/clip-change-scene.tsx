/**
 * The scene of the clip and transform change E2E (tools/e2e/clip-transform.test.ts), for a 400x300 window. Each case is a subtree
 * that is not on the window, or has nothing visible, until one prop changes, and the change moves nothing but the cached bounds:
 *
 *  - a: a clip that goes away (clip true -> false): the child sits outside the clipping parent's box, so it is cut to nothing and
 *       the whole subtree is skipped; without the clip it reaches the window.
 *  - b: scale 1 -> 8 about the right edge (origin_x 1, origin_y 0).
 *  - c: translate_x 0 -> -500.
 *  - d: origin_x 0 -> 1 with a fixed scale_x of 4: the scaled box grows to the left instead of the right.
 *  - e: scale_x 1 -> 10 about the right edge (origin_x 1).
 *  - f: scale_y 1 -> 10 about the bottom edge (origin_y 1).
 */
export type Values = {
  readonly clip: boolean;
  readonly scale: number;
  readonly translateX: number;
  readonly originX: number;
  readonly scaleX: number;
  readonly scaleY: number;
};

export const BEFORE: Values = { clip: true, scale: 1, translateX: 0, originX: 0, scaleX: 1, scaleY: 1 };
export const AFTER: Values = { clip: false, scale: 8, translateX: -500, originX: 1, scaleX: 10, scaleY: 10 };

export function Scene(props: { readonly values: () => Values }) {
  return (
    <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#16181d" }}>
      <view key="a-parent" style={{ positionType: "absolute", left: -300, top: 10, width: 100, height: 20, fill: "#16181d", clip: props.values().clip }}>
        <view key="a-child" style={{ positionType: "absolute", left: 300, top: 0, width: 100, height: 20, fill: "#ef4444" }} />
      </view>
      <view key="b-parent" style={{ positionType: "absolute", left: 410, top: 50, width: 10, height: 6, fill: "#eab308", scale: props.values().scale, originX: 1, originY: 0 }} />
      <view key="c-parent" style={{ positionType: "absolute", left: 600, top: 110, width: 40, height: 20, fill: "#22c55e", translateX: props.values().translateX }} />
      <view key="d-parent" style={{ positionType: "absolute", left: 430, top: 140, width: 20, height: 20, fill: "#3b82f6", scaleX: 4, originX: props.values().originX }} />
      <view key="e-parent" style={{ positionType: "absolute", left: 420, top: 170, width: 20, height: 20, fill: "#f97316", scaleX: props.values().scaleX, originX: 1 }} />
      <view key="f-parent" style={{ positionType: "absolute", left: 200, top: 320, width: 10, height: 20, fill: "#8b5cf6", scaleY: props.values().scaleY, originY: 1 }} />
    </view>
  );
}
