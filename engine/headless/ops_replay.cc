// scx-ops-replay: feeds recorded op buffers to the engine and says what became of each.
//
//   scx-ops-replay [--tree out.json] [--size WxH] [--scale S] [--damage] [--damage-check]
//                  [--hit x,y] [--font file] script.bin...
//
// A script is a sequence of records, each: u32 kind, u32 wordCount, u32 stringBytes, then
// wordCount u32 words (the whole buffer, header included, exactly as the script wants the engine to
// see it, lying cursors and all), then stringBytes bytes padded to a multiple of 4. All values are
// little endian. Kind 0 loads the record into the op buffer and applies it; kind 1 loads it and
// flushes it as a chunk, which the next apply takes along. Kind 2 writes a live slot: two words,
// the slot and the float's bits, and no strings.
//
// Every record prints one JSON line: its outcome, the reason name when it was refused, and the
// node count and a hash of the tree dump afterwards (with --hit, also the node at the point,
// as "hit":{"key":..,"id":..}, so a test can see a recycled id; with --damage, also
// "damage":[x,y,w,h] or null: the device pixels that differ from the picture painted after the
// record before it, as the engine's damage tracker says, no GPU needed), so a test can see that a
// refused batch left the tree exactly as it was. --damage-check implies --damage and turns on the
// damage checking mode: a frame whose marks missed a change prints the message and exits 1, and
// every line also has "damageFull" (the compare of every instance of both frames, which the
// "damage" must lie inside) and "compare":{"full","marked","runs","items","batch"}: what the
// compare did and how the frame's batch was made (rebuilt, patched, reused). The mode batches
// every frame that has damage, as the window does, and checks the batch.
// --tree writes the final tree, laid out at --size.

#include <algorithm>
#include <bit>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <exception>
#include <filesystem>
#include <format>
#include <fstream>
#include <iostream>
#include <iterator>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "scx/core/nth.h"
#include "scx/text/font_engine.h"
#include "scx/tree/damage.h"
#include "scx/tree/document.h"
#include "scx/tree/dump.h"
#include "scx/tree/hit_test.h"
#include "scx/tree/paint.h"
#include "scx/tree/reason.h"
#include "scx/tree/retained_paint.h"

namespace {

constexpr std::uint32_t kKindFlush = 1;
constexpr std::uint32_t kKindLive = 2;

struct Options {
  std::vector<std::filesystem::path> scripts;
  std::optional<std::filesystem::path> tree;
  std::filesystem::path font = SCX_DEFAULT_FONT_PATH;
  float width = 640;
  float height = 400;
  float scale = 1;
  bool damage = false;
  bool damage_check = false;
  std::optional<std::pair<float, float>> hit;
};

struct Record {
  std::uint32_t kind = 0;
  std::vector<std::uint32_t> words;
  std::vector<std::uint8_t> strings;
};

std::optional<std::vector<std::uint8_t>> read_file(const std::filesystem::path& path) {
  std::ifstream file(path, std::ios::binary);

  if (!file) return std::nullopt;

  return std::vector<std::uint8_t>(std::istreambuf_iterator<char>(file),
                                   std::istreambuf_iterator<char>());
}

std::optional<std::uint32_t> read_word(std::span<const std::uint8_t> bytes, std::size_t& at) {
  if (at + 4 > bytes.size()) return std::nullopt;

  const std::uint32_t word = static_cast<std::uint32_t>(scx::nth(bytes, at)) |
                             (static_cast<std::uint32_t>(scx::nth(bytes, at + 1)) << 8U) |
                             (static_cast<std::uint32_t>(scx::nth(bytes, at + 2)) << 16U) |
                             (static_cast<std::uint32_t>(scx::nth(bytes, at + 3)) << 24U);

  at += 4;

  return word;
}

std::optional<Record> read_record(std::span<const std::uint8_t> bytes, std::size_t& at) {
  const auto kind = read_word(bytes, at);
  const auto word_count = read_word(bytes, at);
  const auto string_bytes = read_word(bytes, at);

  if (!kind || !word_count || !string_bytes) return std::nullopt;

  if (*kind > kKindLive) return std::nullopt;
  const std::size_t padded = (static_cast<std::size_t>(*string_bytes) + 3U) & ~std::size_t{3};

  if (at + (static_cast<std::size_t>(*word_count) * 4) + padded > bytes.size()) return std::nullopt;
  Record record{.kind = *kind};

  for (std::uint32_t word = 0; word < *word_count; ++word) {
    const auto next = read_word(bytes, at);

    if (!next) return std::nullopt;
    record.words.push_back(*next);
  }

  record.strings.assign(bytes.begin() + static_cast<std::ptrdiff_t>(at),
                        bytes.begin() + static_cast<std::ptrdiff_t>(at + *string_bytes));
  at += padded;

  return record;
}

std::string escape(std::string_view text) {
  std::string out;

  for (const char letter : text) {
    if (letter == '"' || letter == '\\') out += '\\';
    out += letter < ' ' ? ' ' : letter;
  }

  return out;
}

std::string fnv1a(std::string_view text) {
  std::uint64_t hash = 14695981039346656037ULL;

  for (const char letter : text) {
    hash ^= static_cast<unsigned char>(letter);
    hash *= 1099511628211ULL;
  }

  return std::format("{:016x}", hash);
}

class Replay {
 public:
  Replay(scx::text::FontEngine font, const Options& options)
      : font_(std::move(font)),
        width_(options.width),
        height_(options.height),
        scale_(options.scale),
        damage_(options.damage),
        check_(options.damage_check),
        hit_(options.hit),
        retained_(options.damage_check ? scx::tree::BatchMode::kOn : scx::tree::BatchMode::kAuto,
                  options.damage_check) {}

  void run(const Record& record, const std::string& name);
  std::string dump();

  /** The first message of the damage checking mode, or empty. */
  const std::string& failure() const { return failure_; }

 private:
  std::string hit_json();
  std::string damage_json();
  std::string_view batch_frame(const scx::tree::PixelRect& rect);
  void run_live(const Record& record, const std::string& name);
  void print(std::string_view body);

  scx::text::FontEngine font_;
  scx::tree::Document document_;
  float width_;
  float height_;
  float scale_;
  bool damage_;
  bool check_;
  std::optional<std::pair<float, float>> hit_;
  scx::tree::RetainedPaint retained_;
  std::string failure_;
};

std::string Replay::dump() {
  document_.update_layout(font_, width_, height_);

  return scx::tree::dump_json(document_.tree());
}

std::string Replay::hit_json() {
  if (!hit_) return {};

  const auto found =
      scx::tree::hit_test(document_.tree(), document_.live_slots(), hit_->first, hit_->second);

  const scx::tree::Node* node = found ? document_.tree().node(found->index) : nullptr;
  const std::string* key = node != nullptr ? node->props.str(scx::tree::PropId::kKey) : nullptr;

  return std::format(R"(,"hit":{{"key":{},"id":{}}})",
                     key != nullptr ? scx::tree::json_string(*key) : std::string("null"),
                     found ? std::to_string(found->id) : std::string("null"));
}

/** What the window does with a frame that has damage: batch it. Returns how the batch was made. */
std::string_view Replay::batch_frame(const scx::tree::PixelRect& rect) {
  using scx::tree::BatchHow;

  if (rect.empty()) return "none";
  retained_.scene();

  if (std::string problem = retained_.check_scene(); !problem.empty() && failure_.empty()) {
    failure_ = std::move(problem);
  }

  switch (retained_.stats().batch_how) {
    case BatchHow::kNone:
      return "none";
    case BatchHow::kRebuilt:
      return "rebuilt";
    case BatchHow::kPatched:
      return "patched";
    case BatchHow::kReused:
      return "reused";
  }

  return "none";
}

/** The damage of the picture the tree paints now against the last one painted, as JSON. */
std::string Replay::damage_json() {
  if (!damage_) return {};

  const auto side = [this](float logical) {
    return static_cast<std::uint32_t>(std::max(1.0F, std::round(logical * scale_)));
  };

  const scx::PixelSize viewport{.width = side(width_), .height = side(height_)};
  document_.update_layout(font_, width_, height_);

  retained_.paint(document_, font_, viewport, scale_, scx::Color{}, true);
  const scx::tree::PixelRect rect = retained_.compare();

  if (std::string problem = retained_.check(); !problem.empty() && failure_.empty()) {
    failure_ = std::move(problem);
  }

  const std::string_view batch = check_ ? batch_frame(rect) : "none";

  retained_.keep();

  const auto json = [](const scx::tree::PixelRect& one) {
    if (one.empty()) return std::string("null");

    return std::format("[{},{},{},{}]", one.x, one.y, one.width, one.height);
  };

  if (!check_) return std::format(R"(,"damage":{})", json(rect));

  const scx::tree::DamageInfo& info = retained_.damage_info();

  return std::format(
      R"(,"damage":{},"damageFull":{},"compare":{{"full":{},"marked":{},"runs":{},"items":{},"batch":"{}"}})",
      json(rect), json(retained_.full_damage()), info.full, info.marked, info.runs, info.compared,
      batch);
}

void Replay::print(std::string_view body) {
  const std::string hash = fnv1a(dump());

  std::cout << std::format(R"({{{},"nodes":{},"frameSeq":{},"treeHash":"{}"{}{}}})", body,
                           document_.tree().node_count(), document_.tree().frame_seq(), hash,
                           hit_json(), damage_json())
            << '\n';
}

void Replay::run_live(const Record& record, const std::string& name) {
  const std::uint32_t slot = !record.words.empty() ? scx::nth(record.words, 0) : 0;

  const float value =
      record.words.size() > 1 ? std::bit_cast<float>(scx::nth(record.words, 1)) : 0.0F;

  document_.live_slots().set(slot, value);
  print(std::format(R"("file":"{}","op":"live","slot":{},"status":"applied")", escape(name), slot));
}

void Replay::run(const Record& record, const std::string& name) {
  if (record.kind == kKindLive) {
    run_live(record, name);

    return;
  }

  document_.buffer().assign(record.words, record.strings);

  if (record.kind == kKindFlush) {
    const bool taken = document_.flush_chunk(document_.buffer());

    print(std::format(R"("file":"{}","op":"flush","status":"{}","reason":"{}")", escape(name),
                      taken ? "taken" : "refused",
                      scx::tree::reason_name(document_.chunk_error().reason)));

    return;
  }

  const scx::tree::ApplyResult result = document_.apply();
  constexpr std::array<std::string_view, 3> kStatus{"applied", "pending", "rejected"};

  print(std::format(R"("file":"{}","op":"apply","status":"{}","reason":"{}","detail":"{}",)"
                    R"("opIndex":{},"ops":{},"commits":{},"listens":{},"liveBindings":{},)"
                    R"("animatesIgnored":{},"commandsIgnored":{})",
                    escape(name), scx::nth(kStatus, static_cast<std::size_t>(result.status)),
                    scx::tree::reason_name(result.reason), escape(result.detail), result.op_index,
                    result.stats.ops, result.stats.commits, result.stats.listens,
                    result.stats.live_bindings, result.stats.animates_ignored,
                    result.stats.commands_ignored));
}

std::optional<float> parse_float(std::string_view text) {
  float value = 0;
  const auto done = std::from_chars(text.data(), text.data() + text.size(), value);

  if (done.ec != std::errc() || done.ptr != text.data() + text.size()) return std::nullopt;

  return value;
}

bool parse_size(std::string_view text, Options& options) {
  const std::size_t cross = text.find('x');

  if (cross == std::string_view::npos) return false;
  const auto width = parse_float(text.substr(0, cross));
  const auto height = parse_float(text.substr(cross + 1));

  if (!width || !height) return false;
  options.width = *width;
  options.height = *height;

  return true;
}

bool parse_point(std::string_view text, Options& options) {
  const std::size_t comma = text.find(',');

  if (comma == std::string_view::npos) return false;
  const auto x = parse_float(text.substr(0, comma));
  const auto y = parse_float(text.substr(comma + 1));

  if (!x || !y) return false;
  options.hit = std::pair{*x, *y};

  return true;
}

/** Applies a flag that takes a value; false when the flag or its value is not understood. */
bool apply_flag(std::string_view flag, std::string_view value, Options& options) {
  if (flag == "--tree") {
    options.tree = value;

    return true;
  }

  if (flag == "--font") {
    options.font = value;

    return true;
  }

  if (flag == "--size") return parse_size(value, options);

  if (flag == "--scale") {
    const auto scale = parse_float(value);

    if (!scale || !(*scale > 0)) return false;
    options.scale = *scale;

    return true;
  }

  return flag == "--hit" && parse_point(value, options);
}

std::optional<Options> parse_options(std::span<const char* const> args) {
  Options options;

  for (auto arg = args.begin(); arg != args.end(); ++arg) {
    const std::string_view flag = *arg;

    if (!flag.starts_with("--")) {
      options.scripts.emplace_back(flag);

      continue;
    }

    if (flag == "--damage" || flag == "--damage-check") {
      options.damage = true;
      options.damage_check = options.damage_check || flag == "--damage-check";

      continue;
    }

    const auto value = std::next(arg);

    if (value == args.end() || !apply_flag(flag, *value, options)) return std::nullopt;
    arg = value;
  }

  return options;
}

int replay_file(Replay& replay, const std::filesystem::path& path) {
  const auto bytes = read_file(path);

  if (!bytes) {
    std::cerr << "scx-ops-replay: cannot read " << path.string() << '\n';

    return 1;
  }

  std::size_t at = 0;
  const std::string name = path.filename().string();

  while (at < bytes->size()) {
    const auto record = read_record(*bytes, at);

    if (!record) {
      std::cerr << "scx-ops-replay: " << name << " is not a replay script\n";

      return 1;
    }

    replay.run(*record, name);

    if (!replay.failure().empty()) {
      std::cerr << "scx-ops-replay: " << name << ": " << replay.failure() << '\n';

      return 1;
    }
  }

  return 0;
}

int run(std::span<const char* const> args) {
  const auto options = parse_options(args);

  if (!options || options->scripts.empty()) {
    std::cerr << "usage: scx-ops-replay [--tree out.json] [--size WxH] [--scale S] [--damage] "
                 "[--damage-check] [--hit x,y] [--font file] script.bin...\n";

    return 2;
  }

  auto font = scx::text::FontEngine::load(options->font);

  if (!font) {
    std::cerr << "scx-ops-replay: " << font.error() << '\n';

    return 1;
  }

  Replay replay(std::move(*font), *options);

  for (const auto& script : options->scripts) {
    if (const int failed = replay_file(replay, script); failed != 0) return failed;
  }

  if (options->tree) {
    std::filesystem::create_directories(options->tree->parent_path());
    std::ofstream(*options->tree, std::ios::binary) << replay.dump();
  }

  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    // SAFETY: argv is an array of argc C strings; it is only viewed, never written.
    const std::span<const char* const> args(argv + 1, static_cast<std::size_t>(argc - 1));

    return run(args);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
