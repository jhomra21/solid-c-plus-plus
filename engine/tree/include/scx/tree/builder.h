#pragma once

#include <functional>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "scx/core/color.h"
#include "scx/tree/decoder.h"
#include "scx/tree/document.h"
#include "scx/tree/op_writer.h"

namespace scx::tree {

/**
 * What a press runs. The runtime keeps one per pressable node in a side table keyed by node id; the
 * tree itself only gets LISTEN (Phase 1 M4).
 * PERF: std::function is fine here: it is called once per press, never per frame or per node.
 */
using PressHandler = std::function<void()>;

/**
 * A chainable description of one element and its children, in the shape of Rune's builder:
 * `col().w_full().gap(16).fill(rgb(0x16181d)).child(el().key("knob").size(40, 40))`. It holds
 * plain data and touches no tree. `build()` lowers it to ops through the document's writer, so the
 * C++ builder and a JS writer share one mutation path.
 *
 * Each method is called on a temporary and returns the element by value, so chains do not copy.
 */
class Element {
 public:
  explicit Element(ElementType type) : type_(type) {}

  Element key(std::string_view value) &&;
  Element size(float width, float height) &&;
  Element width(float value) &&;
  Element height(float value) &&;
  Element w_full() &&;
  Element h_full() &&;
  Element fill(const Color& color) &&;
  Element radius(float value) &&;
  /** Per-corner radii, top left first and clockwise; each overrides radius for its corner. */
  Element radii(float top_left, float top_right, float bottom_right, float bottom_left) &&;
  Element border(float width, const Color& color) &&;
  /** Turns fill into a two-stop linear gradient from fill to `to`. Degrees: 0 up, 90 right, 180
   * down. Stops are 0 to 1 along the gradient line; outside them the end colors hold. */
  Element gradient(const Color& to, float angle_degrees = 180, float from_stop = 0,
                   float to_stop = 1) &&;
  /** A shadow under the box: offset, blur (CSS blur radius), spread and color. */
  Element shadow(float x, float y, float blur, float spread, const Color& color) &&;
  /** Multiplies into this element and its descendants (D-57). */
  Element opacity(float value) &&;
  /** Clips what is drawn inside the box (descendants, and a text element's own glyphs) to it. */
  Element clip() &&;
  /** Shifts the node and its subtree for paint and hit-testing, in points; layout is unchanged. */
  Element translate(float x, float y) &&;
  /** Scales the node and its subtree about the origin, on both axes. */
  Element scale(float factor) &&;
  Element scale_xy(float x, float y) &&;
  /** The fixed point of the scale, as fractions of the box (default 0.5, 0.5). */
  Element origin(float x, float y) &&;
  Element padding(float value) &&;
  Element gap(float value) &&;
  Element grow(float value) &&;
  Element align(AlignItems value) &&;
  Element justify(JustifyContent value) &&;
  Element direction(FlexDirection value) &&;
  Element center() &&;
  /** Positions the element at x, y inside its parent, out of the flow. */
  Element absolute(float x, float y) &&;
  Element child(Element value) &&;
  /** For text elements: the font size in logical points, and the text color. */
  Element font_size(float value) &&;
  /** CSS weight, 100 to 900: 400 regular, 600 semibold. */
  Element font_weight(float value) &&;
  /** The height of the line in points; the glyphs sit in the middle of it. */
  Element line_height(float value) &&;
  Element color(const Color& value) &&;
  /** Runs when a press (a down and an up on this node, or on a node inside it) ends on it. */
  Element on_press(PressHandler handler) &&;
  /** A motion token. Phase 1 stores it and ignores it: the change jumps (D-57, Q1). */
  Element motion(std::uint32_t token) &&;

  // What the reconciler reads. The element is plain data; none of these touches a tree.
  ElementType type() const { return type_; }
  const std::optional<std::string>& key() const { return key_; }
  /** A text element's content; empty for a view. */
  const std::string& content() const { return content_; }
  std::span<const Element> children() const { return children_; }
  const PressHandler& press() const { return press_; }
  std::optional<std::uint32_t> motion_token() const { return motion_; }
  /**
   * The props that end up set: a prop written twice counts as its last value, and a prop of a
   * group (width and width_percent) removes the others of the group written before it. Sorted by
   * prop id, so two elements compare entry by entry.
   */
  std::vector<StyleEntry> effective_style() const;

  /** Writes the element and everything under it, and inserts it last into `parent`. */
  NodeId emit(OpWriter& writer, NodeId parent) const;

 private:
  Element with_f32(PropId prop, float value) &&;
  Element with_bits(PropId prop, std::uint32_t bits) &&;

  ElementType type_;
  std::optional<std::string> key_;
  std::string content_;
  std::vector<StyleEntry> style_;
  std::vector<Element> children_;
  PressHandler press_;
  std::optional<std::uint32_t> motion_;

  friend Element text(std::string_view content);
};

/** A flexbox container. `col()` and `row()` set the direction; `el()` leaves the default (column).
 */
Element el();
Element col();
Element row();
/** One line of text. */
Element text(std::string_view content);

/** Emits `root` under the window root and commits. The result says whether the decoder took it. */
ApplyResult build(Document& document, const Element& root);

}  // namespace scx::tree
