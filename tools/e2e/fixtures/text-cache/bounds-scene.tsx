/**
 * The scene of the subtree-bounds E2E (tools/e2e/text-cache.test.ts), for a 320x200 window. Every case is a subtree whose root is off
 * the window while something inside it is not, or becomes visible by a change that moves nothing but its cached bounds:
 *
 *  - g-*: a grandchild that overflows a 100x20 parent (and its child) which is off the window to the left.
 *  - h-*: a parent off to the right whose child has a static translateX back into view.
 *  - i-*: a parent that layout moves into view (left 600 -> 20).
 *  - j-*: a text in a narrow column of an off-window parent that goes from empty to a long line that reaches the window.
 *  - k-*: a text of an off-window parent that goes from empty at 8 pt to "Wg" at 48 pt, whose ink reaches the window.
 *  - z-*: a subtree that is off the window and stays off it, so culling has something to skip whole.
 */
export type Values = { readonly left: number; readonly text: string; readonly label: string; readonly size: number };

// Both texts are empty before the change: with culling off, a text that is off the window is still rasterized into the glyph atlas,
// and a different atlas layout moves the sampled texels by a hair, which D3D's 8 bit filtering turns into a one-level difference at the
// window edge. Culling on and off must draw the same glyphs in the same order for the pictures to be compared byte for byte.
export const BEFORE: Values = { left: 600, text: "", label: "", size: 8 };
export const AFTER: Values = { left: 20, text: "Wide line of text here that runs on", label: "Wg", size: 48 };

const WHITE = "#ffffff";

export function Scene(props: { readonly values: () => Values }) {
  return (
    <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#16181d" }}>
      <view key="g-parent" style={{ positionType: "absolute", left: -400, top: 5, width: 100, height: 20, fill: "#3b82f6" }}>
        <view key="g-mid" style={{ positionType: "absolute", left: 0, top: 0, width: 50, height: 20 }}>
          <view key="g-leaf" style={{ positionType: "absolute", left: 440, top: 0, width: 40, height: 20, fill: "#ef4444" }} />
        </view>
      </view>
      <view key="h-parent" style={{ positionType: "absolute", left: 500, top: 30, width: 50, height: 20, fill: "#f97316" }}>
        <view key="h-child" style={{ positionType: "absolute", left: 0, top: 0, width: 40, height: 20, fill: "#22c55e", translateX: -450 }} />
      </view>
      <view key="i-parent" style={{ positionType: "absolute", left: props.values().left, top: 60, width: 80, height: 20, fill: "#3b82f6" }}>
        <view key="i-child" style={{ positionType: "absolute", left: 5, top: 5, width: 30, height: 10, fill: "#eab308" }} />
      </view>
      <view key="j-parent" style={{ positionType: "absolute", left: -300, top: 90, width: 20, height: 30 }}>
        <text key="j-text" style={{ positionType: "absolute", left: 0, top: 0, width: 10, fontSize: 20, textColor: WHITE }}>{props.values().text}</text>
      </view>
      <view key="k-parent" style={{ positionType: "absolute", left: -45, top: 130, width: 10, height: 10 }}>
        <text key="k-text" style={{ positionType: "absolute", left: 0, top: 0, fontSize: props.values().size, textColor: WHITE }}>{props.values().label}</text>
      </view>
      <view key="z-parent" style={{ positionType: "absolute", left: 800, top: 150, width: 100, height: 40, fill: "#8b5cf6" }}>
        <view key="z-a" style={{ positionType: "absolute", left: 0, top: 0, width: 20, height: 20, fill: "#ef4444" }} />
        <view key="z-b" style={{ positionType: "absolute", left: 30, top: 0, width: 40, height: 10, fill: "#ffffff" }} />
      </view>
    </view>
  );
}
