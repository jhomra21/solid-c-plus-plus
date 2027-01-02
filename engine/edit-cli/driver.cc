#include "driver.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>
#include <utility>
#include <vector>

#include "scx/core/alloc_counter.h"
#include "scx/core/nth.h"
#include "scx/edit/bindings.h"
#include "scx/text/segment.h"

namespace scx::edit_cli {

namespace {

using edit::Change;
using edit::Command;
using Clock = std::chrono::steady_clock;

/** In the order of edit::Command. */
constexpr auto kCommands = std::to_array<std::string_view>({
    "move_left",
    "move_right",
    "move_word_left",
    "move_word_right",
    "move_up",
    "move_down",
    "move_line_start",
    "move_line_end",
    "move_paragraph_start",
    "move_paragraph_end",
    "move_doc_start",
    "move_doc_end",
    "select_left",
    "select_right",
    "select_word_left",
    "select_word_right",
    "select_up",
    "select_down",
    "select_line_start",
    "select_line_end",
    "select_paragraph_start",
    "select_paragraph_end",
    "select_doc_start",
    "select_doc_end",
    "select_all",
    "delete_backward",
    "delete_forward",
    "delete_word_backward",
    "delete_word_forward",
    "delete_to_line_start",
    "delete_to_line_end",
    "delete_to_paragraph_end",
    "insert_newline",
    "insert_line_break",
    "insert_tab",
    "transpose",
    "copy",
    "cut",
    "paste",
    "undo",
    "redo",
    "cancel",
});

static_assert(kCommands.size() == std::to_underlying(Command::kCancel) + std::size_t{1});

std::optional<Command> command_named(std::string_view name) {
  const std::span commands(kCommands);
  const auto found = std::ranges::find(commands, name);

  if (found == commands.end()) return std::nullopt;

  return static_cast<Command>(found - commands.begin());
}

json::Value number(std::size_t value) { return {.data = static_cast<double>(value)}; }

json::Value text_value(std::string_view value) { return {.data = std::string(value)}; }

json::Member member(std::string_view key, json::Value value) {
  return {.key = std::string(key), .value = std::move(value)};
}

edit::Limits limits_of(Reader& reader) {
  return {
      .max_bytes = reader.number("max_bytes", edit::kMaxTextBytes),
      .max_utf16 = reader.number("max_utf16"),
      .multiline = reader.flag("multiline"),
      .read_only = reader.flag("read_only"),
  };
}

/** `text`, or the bytes of `hex`, as often as `times` says. */
std::string text_of(Reader& reader) {
  const std::string once = reader.text("text") + reader.bytes("hex");
  const std::uint32_t times = reader.number("times", 1);
  std::string made;

  for (std::uint32_t count = 0; count < times; ++count) made += once;

  return made;
}

text::Affinity affinity_of(bool upstream) {
  return upstream ? text::Affinity::kUpstream : text::Affinity::kDownstream;
}

json::Value composition_value(const edit::Composition* composition) {
  if (composition == nullptr) return {.data = nullptr};
  json::Array clauses;

  for (const edit::Clause& clause : composition->clauses) {
    json::Array made{number(clause.start), number(clause.end), number(clause.target ? 1 : 0)};

    clauses.push_back({.data = std::move(made)});
  }

  return {
      .data =
          json::Object{
              member("text", text_value(composition->text)),
              member("at", number(composition->at)),
              member("start", number(composition->sel_start)),
              member("end", number(composition->sel_end)),
              member("clauses", {.data = std::move(clauses)}),
          },
  };
}

std::size_t median(std::vector<std::size_t>& values) {
  const auto middle = values.begin() + static_cast<std::ptrdiff_t>(values.size() / 2);

  std::ranges::nth_element(values, middle);

  return *middle;
}

std::size_t since(Clock::time_point start) {
  return static_cast<std::size_t>(
      std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now() - start).count());
}

/** The median time to read the text once, which is what a key may not do. */
std::size_t scan_time(std::string_view text, std::size_t units) {
  constexpr int kScans = 9;
  std::vector<std::size_t> times;

  for (int count = 0; count < kScans; ++count) {
    const auto start = Clock::now();

    // The comparison keeps the compiler from leaving the work out.
    if (text::utf16_length(text) != units) return 0;
    times.push_back(since(start));
  }

  return median(times);
}

}  // namespace

json::Value Driver::state(const Change& change) const {
  const edit::Range range = state_.selection();
  const bool upstream = range.affinity == text::Affinity::kUpstream;

  json::Array changed{
      {.data = change.text},
      {.data = change.selection},
      {.data = change.composition},
  };

  json::Object made{
      member("bytes", number(state_.text().size())),
      member("utf16", number(state_.utf16_size())),
      member("anchor", number(range.anchor)),
      member("focus", number(range.focus)),
      member("upstream", {.data = upstream}),
      member("seq", number(state_.seq())),
      member("steps", number(state_.history().steps())),
      member("history", number(state_.history().bytes())),
      member("changed", {.data = std::move(changed)}),
  };

  if (quiet_) return {.data = std::move(made)};
  made.push_back(member("text", text_value(state_.text())));
  made.push_back(member("selected", text_value(state_.selected_text())));
  made.push_back(member("composition", composition_value(state_.composition())));

  return {.data = std::move(made)};
}

Driver::Result Driver::open(Reader& reader) {
  const edit::Limits limits = limits_of(reader);
  const std::uint32_t seq = reader.number("seq");
  const bool quiet = reader.flag("quiet");

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);
  state_ = edit::EditState(limits, seq);
  view_ = {};
  quiet_ = quiet;

  return state({});
}

Driver::Result Driver::limits(Reader& reader) {
  const edit::Limits limits = limits_of(reader);

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  return state(state_.set_limits(limits));
}

Driver::Result Driver::view(Reader& reader) {
  const View view{.columns = reader.number("columns"), .rtl = reader.flag("rtl")};

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);
  view_ = view;

  return state({});
}

std::expected<std::string_view, std::string> Driver::source(Reader& reader,
                                                            std::string_view given) const {
  if (!reader.has("from")) return given;
  const std::string from = reader.text("from");

  if (from == "text") return state_.text();

  if (from == "selected") return state_.selected_text();

  if (from != "composition") return std::unexpected("from has to be text, selected or composition");
  const edit::Composition* composition = state_.composition();

  return composition == nullptr ? std::string_view{} : std::string_view(composition->text);
}

Driver::Result Driver::insert(Reader& reader) {
  const std::string text = text_of(reader);
  const auto input = source(reader, text);

  const edit::Origin origin = reader.flag("pasted") ? edit::Origin::kPasted : edit::Origin::kTyped;

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  if (!input) return std::unexpected(input.error());

  return state(state_.insert(*input, origin));
}

Driver::Result Driver::command(Reader& reader) {
  const std::string name = reader.text("command");
  const std::optional<Command> command = command_named(name);
  std::optional<text::Caret> wild;

  if (reader.has("wild")) {
    wild = text::Caret{
        .offset = reader.number("wild"),
        .affinity = affinity_of(reader.flag("upstream")),
    };
  }

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  if (!command) return std::unexpected("there is no command " + name);

  return state(state_.run(*command, Columns(state_, view_, wild)));
}

Driver::Result Driver::ime(Reader& reader) {
  using Kind = edit::ImeEvent::Kind;
  const std::string kind = reader.text("kind");

  edit::ImeEvent event{
      .text = text_of(reader),
      .sel_start = reader.number("start"),
      .sel_end = reader.number("end"),
      .clauses = reader.clauses("clauses"),
      .replace_before = reader.number("before"),
      .replace_after = reader.number("after"),
  };

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  if (kind == "preedit") {
    event.kind = Kind::kPreedit;
  } else if (kind == "commit") {
    event.kind = Kind::kCommit;
  } else if (kind == "cancel") {
    event.kind = Kind::kCancel;
  } else {
    return std::unexpected("kind has to be preedit, commit or cancel");
  }

  return state(state_.ime(event));
}

Driver::Result Driver::select(Reader& reader) {
  const std::uint32_t anchor = reader.number("anchor");
  const std::uint32_t focus = reader.number("focus");
  const text::Affinity affinity = affinity_of(reader.flag("upstream"));

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  return state(state_.set_selection(anchor, focus, affinity));
}

Driver::Result Driver::value(Reader& reader) {
  const std::string text = text_of(reader);
  const auto input = source(reader, text);
  const std::uint32_t seq = reader.number("seq");

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  if (!input) return std::unexpected(input.error());

  return state(state_.set_value(*input, seq));
}

Driver::Result Driver::focus(Reader& reader) {
  const bool on = reader.flag("on");

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  return state(state_.set_focused(on));
}

Driver::Result Driver::finish(Reader& reader) {
  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  return state(state_.finish_composition());
}

Driver::Result Driver::cancel(Reader& reader) {
  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  return state(state_.cancel_composition());
}

Driver::Result Driver::binding(Reader& reader) {
  constexpr std::uint32_t kAllMods = 0xFF;
  const std::uint32_t key = reader.number("key");
  const std::uint32_t mods = reader.number("mods");
  const std::string platform = reader.text("platform");
  const bool multiline = reader.flag("multiline");

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  if (mods > kAllMods) return std::unexpected("mods has to be 8 bits");

  if (platform != "mac" && platform != "windows") {
    return std::unexpected("platform has to be mac or windows");
  }

  const auto found = edit::command_for(
      {.key = key, .mods = static_cast<std::uint8_t>(mods)},
      platform == "mac" ? edit::Platform::kMac : edit::Platform::kWindows, multiline);

  if (!found) return json::Value{.data = json::Object{member("command", {.data = nullptr})}};

  return json::Value{
      .data =
          json::Object{member("command", text_value(nth(kCommands, std::to_underlying(*found))))},
  };
}

/** Types `text` `times` times, one call each, and says what one took. */
Driver::Result Driver::keys(Reader& reader) {
  const std::string text = reader.text("text");
  const std::uint32_t times = reader.number("times", 1);

  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);

  if (times == 0) return std::unexpected("times has to be above 0");
  std::vector<std::size_t> taken;
  std::uint64_t allocations = 0;

  taken.reserve(times);

  for (std::uint32_t count = 0; count < times; ++count) {
    const std::uint64_t allocated = allocation_count();
    const auto start = Clock::now();

    state_.insert(text);
    taken.push_back(since(start));
    allocations += allocation_count() - allocated;
  }

  return json::Value{
      .data =
          json::Object{
              member("key_ns", number(median(taken))),
              member("scan_ns", number(scan_time(state_.text(), state_.utf16_size()))),
              member("allocations", number(allocations)),
              member("bytes", number(state_.text().size())),
              member("steps", number(state_.history().steps())),
          },
  };
}

/** What the preedit holds of memory, which can be more than its length. */
Driver::Result Driver::memory(Reader& reader) {
  if (const std::string problem = reader.problem(); !problem.empty())
    return std::unexpected(problem);
  const edit::Composition* composition = state_.composition();

  return json::Value{
      .data =
          json::Object{
              member("preedit", number(composition == nullptr ? 0 : composition->text.capacity())),
          },
  };
}

std::expected<json::Value, std::string> Driver::run(const json::Value& operation) {
  Reader reader(operation);
  const std::string name = reader.text("op");

  if (name == "binding") return binding(reader);
  using Run = Result (Driver::*)(Reader&);

  constexpr auto kOperations = std::to_array<std::pair<std::string_view, Run>>({
      {"open", &Driver::open},
      {"limits", &Driver::limits},
      {"view", &Driver::view},
      {"insert", &Driver::insert},
      {"run", &Driver::command},
      {"ime", &Driver::ime},
      {"select", &Driver::select},
      {"value", &Driver::value},
      {"focus", &Driver::focus},
      {"finish", &Driver::finish},
      {"cancel", &Driver::cancel},
      {"keys", &Driver::keys},
      {"memory", &Driver::memory},
  });

  const std::span operations(kOperations);
  const auto found = std::ranges::find(operations, name, &std::pair<std::string_view, Run>::first);

  if (found == operations.end()) return std::unexpected("there is no operation " + name);

  return (this->*found->second)(reader);
}

}  // namespace scx::edit_cli
