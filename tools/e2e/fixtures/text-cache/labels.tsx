import type { Color } from "@scx/solid";

/**
 * The three labels of the text-cache E2E (tools/e2e/text-cache.test.ts): one whose text changes, one
 * whose font size changes and one whose font weight changes. They sit at fixed places, so the scene
 * with the changed values laid out from the start is the same picture as the scene after the change.
 */

export type LabelValues = { readonly text: string; readonly size: number; readonly weight: number };

export const BEFORE: LabelValues = { text: "alpha", size: 14, weight: 400 };
export const AFTER: LabelValues = { text: "alpha beta 42", size: 30, weight: 600 };

const WHITE: Color = "#ffffff";

export function Labels(props: {
  readonly text: () => string;
  readonly size: () => number;
  readonly weight: () => number;
  /** A line drawn first, before the labels, so its glyphs take the first places of the atlas (history.tsx). */
  readonly decoy?: () => string;
}) {
  return (
    <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#16181d" }}>
      <text key="decoy" style={{ positionType: "absolute", left: 10, top: 170, fontSize: 16, textColor: WHITE }}>{props.decoy?.() ?? ""}</text>
      <text key="changing-text" style={{ positionType: "absolute", left: 10, top: 10, fontSize: 18, textColor: WHITE }}>{props.text()}</text>
      <text key="changing-size" style={{ positionType: "absolute", left: 10, top: 60, fontSize: props.size(), textColor: WHITE }}>size Wg</text>
      <text key="changing-weight" style={{ positionType: "absolute", left: 10, top: 130, fontSize: 24, fontWeight: props.weight(), textColor: WHITE }}>weight Wg</text>
    </view>
  );
}
