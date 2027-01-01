#include "storage.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <memory>
#include <optional>
#include <span>
#include <string_view>
#include <utility>

#include "files.h"
#include "scx/core/json.h"
#include "scx/core/nth.h"
#include "scx/core/utf8.h"

namespace scx::launch {

namespace {

using services::CancelToken;
using services::Failure;
using services::Reply;
using services::Value;
using Args = std::span<const Value>;

constexpr auto kNames = std::to_array<std::string_view>({"settings", "usage", "apps"});

/** An antivirus or a backup holds a new file for some milliseconds, so a try is repeated. */
constexpr int kTries = 20;
constexpr std::chrono::milliseconds kPause{50};

std::unexpected<Failure> failure(std::string code, std::string message) {
  return std::unexpected(Failure{.code = std::move(code), .message = std::move(message)});
}

/** The text at `index`, when there are exactly `count` arguments. */
const std::string* text_at(Args args, std::size_t index, std::size_t count) {
  return args.size() == count ? std::get_if<std::string>(&nth(args, index).data) : nullptr;
}

/** Runs `action` again while another program keeps the file. A cancel ends the tries. */
template <typename Action>
auto patiently(const CancelToken& cancel, const Action& action) {
  auto result = action();

  for (int attempt = 1; attempt < kTries; ++attempt) {
    if (result || result.error().problem != FileProblem::kLocked) break;

    if (cancel.wait_for(kPause)) break;
    result = action();
  }

  return result;
}

std::string code_of(FileProblem problem, std::string_view other) {
  if (problem == FileProblem::kLocked) return "locked";

  return problem == FileProblem::kTooLarge ? "too_large" : std::string(other);
}

/** Runs on the service thread only. */
class Storage {
 public:
  explicit Storage(std::filesystem::path folder) : folder_(std::move(folder)) {}

  Reply read(Args args, const CancelToken& cancel) const {
    const std::string* name = text_at(args, 0, 1);

    if (name == nullptr) return failure("bad_arguments", "expected a name");
    const auto file = file_of(*name);

    if (!file) return unknown(*name);
    const auto text = patiently(cancel, [&] { return read_file(*file, kStorageLimit); });

    if (!text) {
      if (text.error().problem == FileProblem::kMissing) return Value{nullptr};

      return failure(code_of(text.error().problem, "read_failed"), text.error().message);
    }

    return is_valid_utf8(*text) && json::parse(*text) ? Reply(Value{*text}) : set_aside(*file);
  }

  Reply write(Args args, const CancelToken& cancel) {
    const std::string* name = text_at(args, 0, 2);
    const std::string* text = text_at(args, 1, 2);

    if (name == nullptr || text == nullptr) {
      return failure("bad_arguments", "expected a name and a text");
    }

    const auto file = file_of(*name);

    if (!file) return unknown(*name);

    if (text->size() > kStorageLimit) return failure("too_large", "the text is over 1 MiB");

    if (!is_valid_utf8(*text) || !json::parse(*text)) {
      return failure("not_json", "the text is not JSON, or is nested too deep");
    }

    return save(*file, *text, cancel);
  }

 private:
  std::optional<std::filesystem::path> file_of(std::string_view name) const {
    if (!std::ranges::contains(kNames, name)) return std::nullopt;

    return folder_ / (std::string(name) + ".json");
  }

  static std::unexpected<Failure> unknown(const std::string& name) {
    return failure("unknown_name", "storage has no \"" + name + "\"");
  }

  Reply save(const std::filesystem::path& file, std::string_view text, const CancelToken& cancel) {
    if (const auto made = make_private_folder(folder_); !made) {
      return failure("write_failed", made.error().message);
    }

    if (!cleaned_) {
      remove_leftovers(folder_);
      cleaned_ = true;
    }

    const auto written = patiently(cancel, [&] { return replace_file(file, text); });

    if (!written) {
      return failure(code_of(written.error().problem, "write_failed"), written.error().message);
    }

    return Value{nullptr};
  }

  /** The app starts with its defaults, and the broken text stays for a look at it. */
  static Reply set_aside(const std::filesystem::path& file) {
    std::filesystem::path aside = file;

    aside.replace_extension(".broken");
    const auto renamed = rename_over(file, aside);

    return failure(
        "broken", renamed
                      ? "the file is not JSON and was renamed to " + aside.filename().string()
                      : "the file is not JSON, and renaming it failed: " + renamed.error().message);
  }

  std::filesystem::path folder_;
  bool cleaned_ = false;
};

}  // namespace

void add_storage(services::Registry& registry, std::filesystem::path folder) {
  const auto storage = std::make_shared<Storage>(std::move(folder));

  registry.add_service("storage", services::Lane::kWorker);
  registry.add("storage", "read", [storage](Args args, const CancelToken& cancel) {
    return storage->read(args, cancel);
  });
  registry.add("storage", "write", [storage](Args args, const CancelToken& cancel) {
    return storage->write(args, cancel);
  });
}

}  // namespace scx::launch
