// scx-layout-fuzz: edits random trees and compares each with a fresh one (D-67).
//
//   scx-layout-fuzz --seed N --cases N [--first N] [--text fixed|wrap|mixed] [--relink 0|1]
//                   [--deep 0|1]
//
// It runs on Yoga alone, so it also reaches what no app can yet: text that wraps, and more visits
// than a node keeps. The rows it checks are E1 to E13 in tools/build/README.md.
//
// Writes one JSON line: {"cases":N,"differ":N,"mostVisits":N,"freshHash":"..."}. Exit 0: no case
// differs. Exit 1: some do, and the first is printed with the command that repeats it. Exit 2: the
// command line was not understood.

#include <charconv>
#include <cstdint>
#include <cstdio>
#include <exception>
#include <iostream>
#include <optional>
#include <span>
#include <string>
#include <string_view>

#include "fuzz_hash.h"
#include "layout_case.h"

namespace {

struct Cli {
  scx::fuzz::LayoutOptions run;
  std::uint64_t first = 0;
  std::uint64_t cases = 0;
  bool have_seed = false;
};

std::optional<std::uint64_t> parse_number(std::string_view text) {
  std::uint64_t value = 0;
  const auto done = std::from_chars(text.data(), text.data() + text.size(), value);

  if (text.empty() || done.ec != std::errc() || done.ptr != text.data() + text.size())
    return std::nullopt;

  return value;
}

bool apply_text(std::string_view value, Cli& cli) {
  using scx::fuzz::TextKind;

  if (value == "fixed") {
    cli.run.text = TextKind::kFixed;
  } else if (value == "wrap") {
    cli.run.text = TextKind::kWrap;
  } else if (value == "mixed") {
    cli.run.text = TextKind::kMixed;
  } else {
    return false;
  }

  return true;
}

bool apply_switch(std::uint64_t value, bool& on) {
  on = value == 1;

  return value <= 1;
}

bool apply_number(std::string_view flag, std::uint64_t value, Cli& cli) {
  if (flag == "--relink") return apply_switch(value, cli.run.relink);

  if (flag == "--deep") return apply_switch(value, cli.run.deep);

  if (flag == "--seed") {
    cli.run.seed = value;
    cli.have_seed = true;
  } else if (flag == "--cases") {
    cli.cases = value;
  } else if (flag == "--first") {
    cli.first = value;
  } else {
    return false;
  }

  return true;
}

bool apply_flag(std::string_view flag, std::string_view value, Cli& cli) {
  if (flag == "--text") return apply_text(value, cli);
  const auto number = parse_number(value);

  return number && apply_number(flag, *number, cli);
}

std::optional<Cli> parse(std::span<const char* const> args) {
  Cli cli;

  for (auto arg = args.begin(); arg != args.end(); arg += 2) {
    if (std::next(arg) == args.end() || !apply_flag(*arg, *std::next(arg), cli))
      return std::nullopt;
  }

  if (!cli.have_seed || cli.cases == 0) return std::nullopt;

  return cli;
}

std::string_view name_of(scx::fuzz::TextKind kind) {
  switch (kind) {
    case scx::fuzz::TextKind::kWrap:
      return "wrap";
    case scx::fuzz::TextKind::kMixed:
      return "mixed";
    case scx::fuzz::TextKind::kFixed:
      break;
  }

  return "fixed";
}

void print_failure(const Cli& cli, std::uint64_t index, std::string_view what) {
  std::cerr << "scx-layout-fuzz: failure: case " << index << ": " << what << '\n';
  std::cerr << "scx-layout-fuzz: repeat with: scx-layout-fuzz --seed " << cli.run.seed
            << " --first " << index << " --cases 1 --text " << name_of(cli.run.text) << " --relink "
            << (cli.run.relink ? 1 : 0) << " --deep " << (cli.run.deep ? 1 : 0) << '\n';
}

int run(std::span<const char* const> args) {
  const auto cli = parse(args);

  if (!cli) {
    std::cerr << "usage: scx-layout-fuzz --seed N --cases N [--first N] [--text fixed|wrap|mixed] "
                 "[--relink 0|1] [--deep 0|1]\n";

    return 2;
  }

  scx::fuzz::LayoutFuzzer fuzzer(cli->run);
  std::uint64_t differ = 0;

  for (std::uint64_t at = 0; at < cli->cases; ++at) {
    const std::string what = fuzzer.run(cli->first + at);

    if (what.empty()) continue;

    if (differ == 0) print_failure(*cli, cli->first + at, what);
    ++differ;
  }

  std::cout << R"({"cases":)" << cli->cases << R"(,"differ":)" << differ << R"(,"mostVisits":)"
            << fuzzer.most_visits() << R"(,"freshHash":")" << scx::fuzz::hex16(fuzzer.fresh_hash())
            << "\"}\n";

  return differ == 0 ? 0 : 1;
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
