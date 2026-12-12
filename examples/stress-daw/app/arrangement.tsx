import { bindLive } from "@scx/solid";

import { ARRANGEMENT_WIDTH, CLIPS, CLIP_STEP, HEADER_HEIGHT, LANE_HEIGHT, PANE_HEIGHT, SLOT_PLAYHEAD, SLOT_SCROLL_X, TRACKS, TRACKS_WIDTH } from "./config.ts";

const LANE_COLORS: readonly `#${string}`[] = ["#6366f1", "#8b5cf6", "#ec4899", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6"];
const COLUMNS = Math.ceil(CLIPS / TRACKS);
const CONTENT_WIDTH = COLUMNS * CLIP_STEP;
const CONTENT_HEIGHT = TRACKS * LANE_HEIGHT;

const CLIP_NUMBERS = Array.from({ length: CLIPS }, (_unused, index) => index);

/**
 * The horizontally scrolling arrangement: 2,000 clips on 30 lanes, and the playhead. The content
 * and the playhead are shifted by translateX props bound to live slots (C++ writes them every
 * frame), the same in both variants. Nothing is clipped: the clips that scroll out of the pane are
 * covered by the panes painted after it (tracks, list, header), which is why it comes first.
 */
export function Arrangement() {
  return (
    <view
      key="arrangement"
      style={{ positionType: "absolute", left: TRACKS_WIDTH, top: HEADER_HEIGHT, width: ARRANGEMENT_WIDTH, height: PANE_HEIGHT, fill: "#101114" }}
    >
      <view
        key="arrangement-content"
        style={{ positionType: "absolute", left: 0, top: 0, width: CONTENT_WIDTH, height: CONTENT_HEIGHT }}
        ref={(node) => bindLive(node, "translateX", SLOT_SCROLL_X, -1)}
      >
        {CLIP_NUMBERS.map((index) => (
          <view
            key={`clip-${index}`}
            style={{
              positionType: "absolute",
              left: Math.floor(index / TRACKS) * CLIP_STEP + 4,
              top: (index % TRACKS) * LANE_HEIGHT + 3,
              width: 92,
              height: 20,
              radius: 3,
              fill: LANE_COLORS[index % LANE_COLORS.length] ?? "#6366f1",
            }}
          />
        ))}
      </view>
      <view
        key="playhead"
        style={{ positionType: "absolute", left: 0, top: 0, width: 2, height: CONTENT_HEIGHT, fill: "#f43f5e" }}
        ref={(node) => bindLive(node, "translateX", SLOT_PLAYHEAD)}
      />
    </view>
  );
}
