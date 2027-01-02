#include <algorithm>

#include "scx/core/nth.h"
#include "scx/text/limits.h"
#include "shape.h"
#include "unicode.h"

namespace scx::text {

namespace {

constexpr char32_t kTextPresentation = 0xFE0E;
constexpr char32_t kEmojiPresentation = 0xFE0F;

/** One extended grapheme cluster. It is never split between two items. */
struct Cluster {
  std::uint32_t start = 0;
  std::uint32_t end = 0;
  /** The first script in it that is not Common or Inherited; Common when there is none. */
  hb_script_t script = HB_SCRIPT_COMMON;
  bool emoji = false;
  bool text_style = false;
};

bool has_script(hb_script_t script) {
  return script != HB_SCRIPT_COMMON && script != HB_SCRIPT_INHERITED;
}

/** ASCII needs no table: its letters are Latin and the rest has no script. */
hb_script_t script_of(char32_t point) {
  if (point >= 0x80) return hb_unicode_script(hb_unicode_funcs_get_default(), point);
  const char32_t letter = point | 0x20U;

  return letter >= U'a' && letter <= U'z' ? HB_SCRIPT_LATIN : HB_SCRIPT_COMMON;
}

Cluster cluster_at(std::string_view text, const std::vector<std::uint8_t>& flags,
                   std::uint32_t start) {
  Cluster made{.start = start, .end = start};

  made.emoji = is_emoji_presentation(decode(text, start).value);

  while (made.end < text.size() &&
         (made.end == start || (nth(flags, made.end) & kClusterStart) == 0)) {
    const CodePoint point = decode(text, made.end);
    const hb_script_t script = script_of(point.value);

    if (!has_script(made.script) && has_script(script)) made.script = script;
    made.emoji = made.emoji || point.value == kEmojiPresentation;
    made.text_style = made.text_style || point.value == kTextPresentation;
    made.end += point.length;
  }

  return made;
}

bool covers(const Face& face, std::string_view cluster) {
  for (std::size_t at = 0; at < cluster.size();) {
    const CodePoint point = decode(cluster, at);
    hb_codepoint_t glyph = 0;

    if (!is_default_ignorable(point.value) &&
        hb_font_get_nominal_glyph(face.hb_font.get(), point.value, &glyph) == 0) {
      return false;
    }

    at += point.length;
  }

  return true;
}

/** The first face of the chain for which `wanted` holds and that covers the cluster. */
template <typename Wanted>
std::uint32_t first_covering(const FaceChain& chain, std::string_view cluster, Wanted wanted) {
  const auto count = static_cast<std::uint32_t>(chain.faces.size());

  for (std::uint32_t index = 0; index < count; ++index) {
    const Face& face = *nth(chain.faces, index);

    if (wanted(face) && covers(face, cluster)) return index;
  }

  return count;
}

std::uint32_t face_for(const FaceChain& chain, std::string_view text, const Cluster& cluster) {
  const std::string_view bytes = text.substr(cluster.start, cluster.end - cluster.start);
  const auto none = static_cast<std::uint32_t>(chain.faces.size());

  if (cluster.emoji && !cluster.text_style) {
    const auto found = first_covering(chain, bytes, [](const Face& face) { return face.emoji; });

    if (found != none) return found;
  }

  if (covers(*nth(chain.faces, chain.primary), bytes)) return chain.primary;

  const auto found = first_covering(
      chain, bytes, [&](const Face& face) { return !face.emoji || !cluster.text_style; });

  return found != none ? found : chain.primary;
}

/** What characters with no script of their own take at the start: that of the first one with one.
 */
hb_script_t leading_script(std::string_view text) {
  for (std::size_t at = 0; at < text.size();) {
    const CodePoint point = decode(text, at);
    const hb_script_t script = script_of(point.value);

    if (has_script(script)) return script;
    at += point.length;
  }

  // Digits and punctuation alone are shaped as Latin, as shape() does.
  return HB_SCRIPT_LATIN;
}

/** The last offset in (from, limit] that has `flag`, or 0. */
std::uint32_t last_flag(const std::vector<std::uint8_t>& flags, std::uint32_t from,
                        std::uint32_t limit, std::uint8_t flag) {
  for (std::uint32_t at = limit; at > from; --at) {
    if ((nth(flags, at) & flag) != 0) return at;
  }

  return 0;
}

/** Where the shaping chunk that starts at `from` ends. */
std::uint32_t chunk_end(std::string_view text, const std::vector<std::uint8_t>& flags,
                        std::uint32_t from) {
  const auto size = static_cast<std::uint32_t>(text.size());

  if (size - from <= kMaxShapeBytes) return size;
  const auto limit = from + static_cast<std::uint32_t>(kMaxShapeBytes);

  if (const auto at = last_flag(flags, from, limit, kBreakBefore); at != 0) return at;

  if (const auto at = last_flag(flags, from, limit, kClusterStart); at != 0) return at;

  // One cluster longer than the limit: no line can break here, so only its shaping is cut.
  return static_cast<std::uint32_t>(code_point_start(text, limit));
}

/** Appends an item, cut wherever a chunk ends inside it. */
class Chunks {
 public:
  Chunks(std::string_view text, const std::vector<std::uint8_t>& flags, std::vector<Item>& out)
      : text_(text), flags_(&flags), out_(&out), end_(chunk_end(text, flags, 0)) {}

  void add(Item item) {
    while (item.start < item.end) {
      Item part = item;

      part.end = std::min(item.end, end_);

      if (part.start < part.end) out_->push_back(part);
      item.start = part.end;

      if (part.end == end_ && end_ < text_.size()) end_ = chunk_end(text_, *flags_, end_);
    }
  }

 private:
  std::string_view text_;
  const std::vector<std::uint8_t>* flags_;
  std::vector<Item>* out_;
  std::uint32_t end_;
};

/** Most labels: what the walk over the clusters finds for them, without a look at each. */
bool is_one_item(std::string_view paragraph, const ShapedParagraph& shaped,
                 const FaceChain& chain) {
  return shaped.bidi.flat() && paragraph.size() <= kMaxShapeBytes && is_plain(paragraph) &&
         covers(*nth(chain.faces, chain.primary), paragraph);
}

void walk_clusters(std::string_view paragraph, const ShapedParagraph& shaped,
                   const FaceChain& chain, std::vector<Item>& out) {
  Chunks chunks(paragraph, shaped.flags, out);
  Item open{.script = leading_script(paragraph)};

  for (std::uint32_t at = 0; at < paragraph.size();) {
    const Cluster cluster = cluster_at(paragraph, shaped.flags, at);

    const Item next{
        .start = at,
        .end = cluster.end,
        .face = face_for(chain, paragraph, cluster),
        .script = has_script(cluster.script) ? cluster.script : open.script,
        .level = shaped.bidi.level_at(at),
    };

    const bool same =
        next.face == open.face && next.script == open.script && next.level == open.level;

    if (at > 0 && !same) chunks.add(open);

    if (at > 0 && same) {
      open.end = next.end;
    } else {
      open = next;
    }

    at = cluster.end;
  }

  chunks.add(open);
}

}  // namespace

void itemize(std::string_view paragraph, const ShapedParagraph& shaped, const FaceChain& chain,
             std::vector<Item>& out) {
  out.clear();

  if (paragraph.empty()) return;

  if (!is_one_item(paragraph, shaped, chain)) {
    walk_clusters(paragraph, shaped, chain, out);

    return;
  }

  out.push_back({
      .start = 0,
      .end = static_cast<std::uint32_t>(paragraph.size()),
      .face = chain.primary,
      .script = HB_SCRIPT_LATIN,
      .level = 0,
  });
}

}  // namespace scx::text