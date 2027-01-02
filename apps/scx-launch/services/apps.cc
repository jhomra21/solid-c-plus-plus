#include "apps.h"

#include <algorithm>
#include <chrono>
#include <cstddef>
#include <set>
#include <span>
#include <string_view>
#include <utility>

#include "scx/core/json.h"
#include "scx/core/planted.h"
#include "scx/core/utf8.h"

namespace scx::launch {

namespace {

using services::CancelToken;
using services::Failure;
using services::Reply;
using services::Value;
using Args = std::span<const Value>;

/** An answer may have 1 MiB. The rest is for the brackets and commas around the entries. */
constexpr std::size_t kMostBytes = std::size_t{1000} * 1024;

/** Far above the third of a second it takes here, for a cold disk after the computer starts. */
constexpr std::chrono::seconds kListDeadline{30};

/** Windows may be waiting for the user to allow it. */
constexpr std::chrono::seconds kOpenDeadline{60};

std::unexpected<Failure> failure(std::string code, std::string message) {
  return std::unexpected(Failure{.code = std::move(code), .message = std::move(message)});
}

/** A name for one line of a list: no control characters, no spaces around it. */
std::string clean(std::string text) {
  std::ranges::replace_if(
      text, [](char letter) { return static_cast<unsigned char>(letter) < 0x20 || letter == 0x7F; },
      ' ');
  const std::size_t first = text.find_first_not_of(' ');

  if (first == std::string::npos) return {};

  return text.substr(first, text.find_last_not_of(' ') - first + 1);
}

Value value_of(const App& app) {
  json::Array alternates;

  for (const std::string& name : app.alternates) alternates.push_back(Value{name});

  json::Object entry{
      {.key = "id", .value = Value{app.id}},
      {.key = "name", .value = Value{app.name}},
      {.key = "alternates", .value = Value{std::move(alternates)}},
      {.key = "installed", .value = Value{static_cast<double>(app.installed)}},
  };

  return Value{std::move(entry)};
}

/** The apps of one list, as far as it got. */
class Collection {
 public:
  /** False when no more fits. */
  bool add(App app) {
    app.name = clean(std::move(app.name));

    if (app.name.empty() || app.id.empty() || !ids_.insert(app.id).second) return true;

    for (std::string& name : app.alternates) name = clean(std::move(name));
    std::erase_if(app.alternates, [&app](const std::string& name) {
      return name.empty() || name == app.name || !is_valid_utf8(name);
    });
    // What cannot be printed would spoil the whole answer.
    const auto text = json::print(value_of(app), kMostBytes - bytes_);

    if (!text) return text.error() != json::PrintProblem::kTooLong;
    bytes_ += text->size() + 1;
    apps_.push_back(std::move(app));

    return bytes_ < kMostBytes;
  }

  std::vector<App> take() { return std::move(apps_); }

 private:
  std::vector<App> apps_;
  std::set<std::string> ids_;
  std::size_t bytes_ = 0;
};

/** Runs on the service thread only. */
class Apps {
 public:
  explicit Apps(std::shared_ptr<AppSource> source) : source_(std::move(source)) {}

  Reply list(Args args, const CancelToken& cancel) {
    if (!args.empty()) return failure("bad_arguments", "list takes no arguments");

    if (const Done read = read_list(cancel); !read) return std::unexpected(read.error());
    json::Array answer;

    for (const App& app : last_) answer.push_back(value_of(app));

    return Value{std::move(answer)};
  }

  Reply open(Args args, const CancelToken& cancel) {
    const std::string* id =
        args.size() == 1 ? std::get_if<std::string>(&args.front().data) : nullptr;

    if (id == nullptr) return failure("bad_arguments", "expected the id of an app");

    if (!listed_) {
      if (const Done read = read_list(cancel); !read) return std::unexpected(read.error());
    }

    const auto app = std::ranges::find(last_, *id, &App::id);

    if (app == last_.end()) {
      if (planted::active(planted::kLaunchOpensAnyId)) return opened(App{.target = *id}, cancel);

      return failure("not_found", "no installed app has this id");
    }

    return opened(*app, cancel);
  }

 private:
  Reply opened(const App& app, const CancelToken& cancel) {
    // The list that open() made may have taken a while, and nobody can take a started app back.
    if (cancel.cancelled()) return failure("stopped", "the open was cancelled");
    const Done done = source_->open(app, cancel);

    return done ? Reply(Value{nullptr}) : std::unexpected(done.error());
  }

  /** Replaces the last list when the new one is complete. */
  Done read_list(const CancelToken& cancel) {
    Collection found;
    bool stopped = false;

    const auto is_stopped = [&cancel] {
      return !planted::active(planted::kLaunchListIgnoresCancel) && cancel.cancelled();
    };

    const Done read = source_->each([&](App app) {
      stopped = is_stopped();

      return !stopped && found.add(std::move(app));
    });

    if (!read) return read;

    // Once more: the cancel may have come after the last entry, or there was none.
    stopped = stopped || is_stopped();

    if (stopped && !planted::active(planted::kLaunchKeepsCancelledList)) {
      return failure("stopped", "the list was cancelled");
    }

    last_ = found.take();
    listed_ = true;

    return {};
  }

  std::shared_ptr<AppSource> source_;
  /** The last list that was completed, if one was. */
  std::vector<App> last_;
  bool listed_ = false;
};

}  // namespace

void add_apps(services::Registry& registry, std::shared_ptr<AppSource> source) {
  const auto apps = std::make_shared<Apps>(std::move(source));

  registry.add_service("apps", services::Lane::kWorker);
  registry.add(
      "apps", "list",
      [apps](Args args, const CancelToken& cancel) { return apps->list(args, cancel); },
      kListDeadline);
  registry.add(
      "apps", "open",
      [apps](Args args, const CancelToken& cancel) { return apps->open(args, cancel); },
      kOpenDeadline);
}

}  // namespace scx::launch
