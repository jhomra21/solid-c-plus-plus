// scx-text-lab-cli: runs a list of text operations on one FontEngine and prints what each gave, one
// JSON object a line. See README.md for the operations.

#include <algorithm>
#include <clocale>
#include <cstdint>
#include <cstdio>
#include <exception>
#include <expected>
#include <fstream>
#include <iterator>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "operations.h"
#include "scx/core/planted.h"
#include "scx/text/font_engine.h"

namespace {

using scx::text_lab::Operation;
using scx::text_lab::Operations;

constexpr int kUsageError = 2;

struct Options {
  std::vector<scx::text::FontFile> fonts;
  std::string operations;
  std::uint32_t atlas_side = scx::text::FontEngine::kDefaultAtlasSide;
};

/** `value` as a whole number above 0, or 0. */
std::uint32_t positive(std::string_view value) {
  std::uint32_t number = 0;

  for (const char digit : value) {
    if (digit < '0' || digit > '9' || number > 100'000) return 0;
    number = (number * 10) + static_cast<std::uint32_t>(digit - '0');
  }

  return number;
}

/** `<weight>:<path>` */
std::expected<scx::text::FontFile, std::string> font_of(std::string_view value) {
  const std::size_t colon = value.find(':');
  const std::uint32_t weight = positive(value.substr(0, colon));

  if (colon == std::string_view::npos || weight == 0) {
    return std::unexpected("--font needs <weight>:<path>, got " + std::string(value));
  }

  return scx::text::FontFile{.path = std::string(value.substr(colon + 1)), .weight = weight};
}

std::expected<void, std::string> take(Options& options, std::string_view flag,
                                      std::string_view value) {
  if (flag == "--font") {
    auto font = font_of(value);

    if (!font) return std::unexpected(font.error());
    options.fonts.push_back(std::move(*font));
  } else if (flag == "--ops") {
    options.operations = value;
  } else if (flag == "--atlas-side") {
    options.atlas_side = positive(value);

    if (options.atlas_side == 0) return std::unexpected("--atlas-side needs a number above 0");
  } else if (flag == "--locale") {
    // For the test that no layout reads it.
    if (std::setlocale(LC_ALL, std::string(value).c_str()) == nullptr) {
      return std::unexpected("this machine has no locale " + std::string(value));
    }
  } else {
    return std::unexpected("unknown flag " + std::string(flag));
  }

  return {};
}

std::expected<Options, std::string> parse(std::span<const char* const> arguments) {
  Options options;

  for (auto at = arguments.begin(); at != arguments.end(); at += 2) {
    if (std::next(at) == arguments.end()) {
      return std::unexpected(std::string(*at) + " needs a value");
    }

    if (auto done = take(options, *at, *std::next(at)); !done) return std::unexpected(done.error());
  }

  if (options.fonts.empty()) return std::unexpected("no --font");

  if (options.operations.empty()) return std::unexpected("no --ops");

  return options;
}

std::expected<Operations, std::string> read_operations(const std::string& path) {
  std::ifstream file(path, std::ios::binary);

  if (!file) return std::unexpected("cannot open " + path);

  const std::string text{std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};

  return scx::text_lab::parse_operations(text);
}

int fail(const std::string& message, int code) {
  std::fputs(("scx-text-lab-cli: " + message + "\n").c_str(), stderr);

  return code;
}

int run(std::span<const char* const> arguments) {
  if (const auto planted = scx::planted::check_environment(); !planted) {
    return fail(planted.error(), kUsageError);
  }

  const auto options = parse(arguments);

  if (!options) return fail(options.error(), kUsageError);
  const auto operations = read_operations(options->operations);

  if (!operations) return fail(operations.error(), kUsageError);
  auto fonts = scx::text::FontEngine::load_family(options->fonts, options->atlas_side);

  if (!fonts) return fail(fonts.error(), 1);
  scx::text_lab::Lab lab(*fonts);

  for (const Operation& operation : *operations) {
    const std::string line = lab.run(operation) + "\n";

    std::fwrite(line.data(), 1, line.size(), stdout);
  }

  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    // SAFETY: argv is an array of argc C strings; it is only viewed, never written.
    const std::span<const char* const> arguments(argv + 1, static_cast<std::size_t>(argc - 1));

    return run(arguments);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
