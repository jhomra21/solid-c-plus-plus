import { bindLive } from "@scx/solid";

import { HEADER_HEIGHT, LIST_WIDTH, PANE_HEIGHT, ROWS, ROW_HEIGHT, SLOT_SCROLL_Y, TRACKS_WIDTH, ARRANGEMENT_WIDTH, launch } from "./config.ts";

const ROW_NUMBERS = Array.from({ length: ROWS }, (_unused, index) => index);

function label(index: number): string {
  return `Clip ${String(index + 1).padStart(5, "0")}`;
}

/**
 * The vertically scrolling clip list: 10,000 rows, each a bar with a text label (when the host
 * asks for labels). There is no virtualization (Phase 4): every row is a node, laid out once and
 * painted every frame. The content is shifted by a translateY prop bound to a live slot.
 */
export function ClipList() {
  const labels = launch().labels === 1;

  return (
    <view
      key="list"
      style={{ positionType: "absolute", left: TRACKS_WIDTH + ARRANGEMENT_WIDTH, top: HEADER_HEIGHT, width: LIST_WIDTH, height: PANE_HEIGHT, fill: "#16181d" }}
    >
      <view
        key="list-content"
        style={{ width: LIST_WIDTH, flexDirection: "column" }}
        ref={(node) => bindLive(node, "translateY", SLOT_SCROLL_Y, -1)}
      >
        {ROW_NUMBERS.map((index) => (
          <view
            key={`row-${index}`}
            style={{ height: ROW_HEIGHT, flexDirection: "row", alignItems: "center", paddingLeft: 8, fill: index % 2 === 0 ? "#1b1d22" : "#202329" }}
          >
            {labels ? <text style={{ fontSize: 12, textColor: "#d1d5db" }}>{label(index)}</text> : undefined}
          </view>
        ))}
      </view>
    </view>
  );
}
