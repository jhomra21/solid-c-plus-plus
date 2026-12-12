#pragma once

#include <string_view>

#include "scx/core/color.h"
#include "scx/tree/builder.h"
#include "scx/tree/document.h"

namespace scx::rune_hello {

/**
 * Rune's dark theme (crates/rune-core/src/tok.rs, theme(true), lines 171 to 183, and accent(0,
 * true), lines 215 to 218) is written in OKLCH. These are the 8-bit sRGB values Rune's own renderer
 * resolves them to; its `--tree` dump of examples/hello at commit 9370c30d reports exactly these
 * fills (artifacts/bench/rune/hello-default-x1.tree.json). The e2e test checks them again.
 */
/** bg: oklch(0.185, 0.004, 265). tok.rs:174 */
inline constexpr Color kBackground = unpack_rgba8(0x121314ff);

/** text: oklch(0.955, 0.003, 265). tok.rs:177 */
inline constexpr Color kText = unpack_rgba8(0xeff0f2ff);

/** control_off: oklcha(1, 0, 0, 0.085), white at 8.5%. tok.rs:181 */
inline constexpr Color kControlOff = unpack_rgba8(0xffffff16);

/** knob: oklch(0.985, 0, 0). tok.rs:183 */
inline constexpr Color kKnob = unpack_rgba8(0xfafafaff);

/** accent(0, true): oklch(0.66, 0.17, 256). tok.rs:216 and 218 */
inline constexpr Color kAccent = unpack_rgba8(0x4392f7ff);

/** type_::TITLE: 13 points, weight 600 (tok.rs:141). Rune's line height is 1.25 times the size. */
inline constexpr float kTitleSize = 13;
inline constexpr float kTitleWeight = 600;
inline constexpr float kTitleLineHeight = 16.25F;

inline constexpr std::string_view kTitleOff = "Lights off";
inline constexpr std::string_view kTitleOn = "Lights on";

/** examples/hello/src/main.rs, `view`, lines 14 to 27. */
tree::Element scene(bool on);

/** Builds the scene into the document. False, with the reason, when the decoder refused it. */
bool build_scene(tree::Document& document, bool on, std::string& error);

/** Flips a built scene to `on` with ops on the existing nodes. False when a node is missing. */
bool apply_scene(tree::Document& document, bool on);

}  // namespace scx::rune_hello
