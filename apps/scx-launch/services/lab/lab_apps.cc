#include "lab_apps.h"

#include <chrono>
#include <cstddef>
#include <fstream>
#include <functional>
#include <iterator>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <utility>

#include "scx/core/json.h"

namespace scx::launch_lab {

namespace {

using launch::App;
using launch::Done;
using Found = std::function<bool(App)>;

std::string text_in(const json::Value& object, std::string_view key) {
  const json::Value* value = json::member(object, key);
  const auto* text = value == nullptr ? nullptr : std::get_if<std::string>(&value->data);

  return text == nullptr ? std::string() : *text;
}

double number_in(const json::Value& object, std::string_view key, double otherwise) {
  const json::Value* value = json::member(object, key);
  const auto* number = value == nullptr ? nullptr : std::get_if<double>(&value->data);

  return number == nullptr ? otherwise : *number;
}

json::Array list_in(const json::Value& object, std::string_view key) {
  const json::Value* value = json::member(object, key);
  const auto* list = value == nullptr ? nullptr : std::get_if<json::Array>(&value->data);

  return list == nullptr ? json::Array() : *list;
}

/** Writes the time of the computer's clock, in milliseconds since 1970, for a test to compare. */
void note_time(const std::filesystem::path& file) {
  const auto now = std::chrono::system_clock::now().time_since_epoch();

  std::ofstream(file) << std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
}

/** Works that long. A real list does not sleep, and macOS makes a sleep of a program in the
 * background longer. */
void work_for(std::chrono::milliseconds time) {
  const auto end = std::chrono::steady_clock::now() + time;

  while (std::chrono::steady_clock::now() < end) {
  }
}

/** "%FF" stands for a byte that is not UTF-8, which a JSON file cannot hold. */
std::string with_bad_byte(std::string text) {
  if (const std::size_t at = text.find("%FF"); at != std::string::npos) text.replace(at, 3, "\xff");

  return text;
}

App made_app(const json::Value& entry) {
  App app{
      .id = with_bad_byte(text_in(entry, "id")),
      .name = with_bad_byte(text_in(entry, "name")),
      .installed = static_cast<std::int64_t>(number_in(entry, "installed", 0)),
      .target = text_in(entry, "id"),
  };

  for (const json::Value& name : list_in(entry, "alternates")) {
    if (const auto* text = std::get_if<std::string>(&name.data); text != nullptr) {
      app.alternates.push_back(with_bad_byte(*text));
    }
  }

  return app;
}

/** The entries of the file, `repeat` times each with a number behind, then maybe a failure. */
Done each_made(const json::Value& plan, const Found& found) {
  const auto repeat = static_cast<int>(number_in(plan, "repeat", 1));

  for (const json::Value& entry : list_in(plan, "apps")) {
    for (int round = 0; round < repeat; ++round) {
      App app = made_app(entry);

      if (round > 0) app.id += "-" + std::to_string(round);

      if (!found(std::move(app))) return {};
    }
  }

  // The time after the last entry, in which no entry asks whether to go on.
  work_for(std::chrono::milliseconds(static_cast<int>(number_in(plan, "endPauseMs", 0))));

  if (const std::string code = text_in(plan, "failAtEnd"); !code.empty()) {
    return std::unexpected(services::Failure{.code = code, .message = "failed on purpose"});
  }

  return {};
}

class LabApps final : public launch::AppSource {
 public:
  explicit LabApps(std::filesystem::path folder)
      : folder_(std::move(folder)), system_(launch::system_apps()) {}

  Done each(const Found& found) override {
    const json::Value plan = read_plan();
    const std::chrono::milliseconds pause(static_cast<int>(number_in(plan, "pauseMs", 0)));

    // A test sees from outside that the list has begun.
    std::ofstream(folder_ / "listing") << "1";

    const Found slowly = [&](App app) {
      work_for(pause);

      return found(std::move(app));
    };

    const std::string from = text_in(plan, "from");

    made_ = from == "made";

    if (made_) {
      const Done done = each_made(plan, slowly);

      note_time(folder_ / "stopped-at");

      return done;
    }

#ifdef __APPLE__
    if (from == "folders") {
      constexpr int kDepth = 3;

      return launch::apps_in({
                                 {.path = folder_ / "missing", .depth = kDepth},
                                 {.path = folder_ / "apps", .depth = kDepth},
                             })
          ->each(slowly);
    }
#endif

    return system_->each(slowly);
  }

  Done open(const App& app, const services::CancelToken& cancel) override {
    if (!made_) return system_->open(app, cancel);

    // As a shell extension that never returns.
    while (number_in(read_plan(), "openHangs", 0) != 0) {
      std::this_thread::sleep_for(std::chrono::hours(1));
    }

    note_time(folder_ / "opened-at");
    std::ofstream(folder_ / "opened.txt", std::ios::app) << app.target.string() << "\n";

    return {};
  }

 private:
  json::Value read_plan() const {
    std::ifstream file(folder_ / "lab.json");
    const std::string text{std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
    auto plan = json::parse(text);

    return plan ? std::move(*plan) : json::Value{nullptr};
  }

  std::filesystem::path folder_;
  std::shared_ptr<launch::AppSource> system_;
  bool made_ = false;
};

}  // namespace

std::shared_ptr<launch::AppSource> lab_apps(std::filesystem::path folder) {
  return std::make_shared<LabApps>(std::move(folder));
}

}  // namespace scx::launch_lab
