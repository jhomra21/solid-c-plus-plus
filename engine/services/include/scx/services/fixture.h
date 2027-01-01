#pragma once

#include <expected>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "scx/services/provider.h"
#include "scx/services/waiting_items.h"

namespace scx::services {

/** One answer of a fixture file. */
struct FixtureAnswer {
  /** The arguments it is for, as JSON text. None: any. */
  std::optional<std::string> arguments;
  bool ok = false;
  std::string text;
};

/**
 * The services of a headless run: answers from a file (--services), in the turn after the call,
 * with no thread and no real service, so a script gives the same picture every time. The limits are
 * the bridge's, so what works here works in a window.
 *
 * The file is one object: service, then method, then an answer or a list of them, of which the
 * first that fits is given. An answer is {"answer": VALUE} or {"error": {"code","message"}}, and
 * with "arguments": [..] it is only for a call with exactly those:
 *
 *   {"storage": {"read": [{"arguments": ["usage"], "answer": null},
 *                         {"error": {"code": "not_found", "message": "no such name"}}]}}
 */
class Fixture final : public Provider {
 public:
  /** A run that was given no file: every call is refused as `unavailable`. */
  Fixture() = default;
  /** Reads the file. The error is one line that names what is wrong and where. */
  static std::expected<std::unique_ptr<Fixture>, std::string> load(
      const std::filesystem::path& path);

  void close_session(SessionId session) override;
  Refusal call(const Request& request) override;
  void cancel(CallKey key) override;
  bool ready() const override { return !waiting_.empty(); }
  std::vector<Item> take() override;

 private:
  using Answers = std::vector<FixtureAnswer>;
  using Methods = std::map<std::string, Answers, std::less<>>;
  using Services = std::map<std::string, Methods, std::less<>>;

  /** None: there is no file. */
  std::optional<Services> services_;
  WaitingItems waiting_;
};

}  // namespace scx::services
