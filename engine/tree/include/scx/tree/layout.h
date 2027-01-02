#pragma once

#include <cstdint>
#include <memory>

#include "scx/text/font_engine.h"
#include "scx/tree/tree.h"

namespace scx::tree {

/** What layout has done so far. Counters only grow. */
struct LayoutStats {
  /** Times Yoga laid the tree out. */
  std::uint64_t passes = 0;
  /** Times Yoga asked for the size of a text. */
  std::uint64_t measures = 0;
};

/**
 * Yoga layout for a tree: one Yoga node per element, rebuilt from the tree's dirty list, so a batch
 * costs work in proportion to what it touched. Text elements are Yoga leaves, measured with the
 * font engine at scale 1 in the width Yoga offers. Results are written back into the tree: rects in
 * logical points, relative to the parent, and the lines of each text. Yoga is an implementation
 * detail and stays out of this header.
 */
class Layout {
 public:
  Layout();
  Layout(const Layout&) = delete;
  Layout& operator=(const Layout&) = delete;
  Layout(Layout&&) = delete;
  Layout& operator=(Layout&&) = delete;
  ~Layout();

  /**
   * Brings the tree's rects up to date for a root of width x height logical points. Does nothing
   * when no layout prop changed and the size is the same.
   */
  void compute(Tree& tree, text::FontEngine& font, float width, float height);

  const LayoutStats& stats() const;

 private:
  struct Impl;

  std::unique_ptr<Impl> impl_;
};

}  // namespace scx::tree
