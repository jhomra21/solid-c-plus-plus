// scx-edit-cli --drive: one text field. Each line of stdin is one operation in JSON, and each gives
// one line of JSON on stdout. See README.md for the operations.

#include <cstddef>
#include <cstdio>
#include <exception>
#include <iostream>
#include <span>
#include <string>
#include <string_view>

#include "driver.h"
#include "scx/core/json.h"
#include "scx/core/planted.h"

namespace {

constexpr int kUsageError = 2;
constexpr std::size_t kMaxAnswer = std::size_t{1} << 26U;

int fail(const char* message, int code) noexcept {
  std::fputs("scx-edit-cli: ", stderr);
  std::fputs(message, stderr);
  std::fputs("\n", stderr);

  return code;
}

int drive() {
  scx::edit_cli::Driver driver;
  std::string line;

  while (std::getline(std::cin, line)) {
    const auto operation = scx::json::parse(line);

    if (!operation) return fail(("not JSON: " + operation.error().message).c_str(), kUsageError);
    const auto answer = driver.run(*operation);

    if (!answer) return fail(answer.error().c_str(), kUsageError);
    const auto printed = scx::json::print(*answer, kMaxAnswer);

    // The state may never hold text that is not UTF-8, and then it has no JSON.
    if (!printed) return fail("the state cannot be printed", 1);
    std::fwrite(printed->data(), 1, printed->size(), stdout);
    std::fputc('\n', stdout);
    std::fflush(stdout);
  }

  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    // SAFETY: argv is an array of argc C strings; it is only viewed, never written.
    const std::span<const char* const> arguments(argv + 1, static_cast<std::size_t>(argc - 1));

    if (const auto planted = scx::planted::check_environment(); !planted) {
      return fail(planted.error().c_str(), kUsageError);
    }

    if (arguments.size() != 1 || std::string_view(arguments.front()) != "--drive") {
      return fail("usage: scx-edit-cli --drive", kUsageError);
    }

    return drive();
  } catch (const std::exception& error) {
    return fail(error.what(), 1);
  }
}
