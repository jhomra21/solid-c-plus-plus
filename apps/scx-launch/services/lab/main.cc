#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <filesystem>
#include <fstream>
#include <span>
#include <stdexcept>
#include <string>
#include <utility>

#include "apps.h"
#include "lab_apps.h"
#include "scx/js_app.h"
#include "storage.h"

namespace {

/** The lab's folder. Only this program can be told where to write; the launcher asks the system. */
std::filesystem::path lab_folder() {
  // SAFETY of getenv: nothing in this program sets the environment.
  const char* folder = std::getenv("SCX_LAUNCH_LAB");

  if (folder == nullptr) throw std::runtime_error("SCX_LAUNCH_LAB names no folder");

  return folder;
}

/** failure(number): the code that open() gives for an error number of the system. */
scx::services::Reply failure_code(std::span<const scx::services::Value> args,
                                  const scx::services::CancelToken& /*cancel*/) {
  const double* number = args.empty() ? nullptr : std::get_if<double>(&args.front().data);

  if (number == nullptr) {
    return std::unexpected(
        scx::services::Failure{.code = "bad_arguments", .message = "expected a number"});
  }

  scx::services::Failure failure = scx::launch::open_failure(static_cast<std::int64_t>(*number));

  return scx::services::Value{std::move(failure.code)};
}

/** home(): the folder the released launcher would use. */
scx::services::Reply home(std::span<const scx::services::Value> /*args*/,
                          const scx::services::CancelToken& /*cancel*/) {
  const auto folder = scx::launch::storage_folder();

  if (!folder) {
    return std::unexpected(scx::services::Failure{.code = "no_folder", .message = folder.error()});
  }

  return scx::services::Value{folder->string()};
}

/** plan(text): what the apps of the next list are (lab_apps.h). */
scx::services::Reply plan(std::span<const scx::services::Value> args,
                          const scx::services::CancelToken& /*cancel*/) {
  const auto* text = args.empty() ? nullptr : std::get_if<std::string>(&args.front().data);

  if (text == nullptr) {
    return std::unexpected(
        scx::services::Failure{.code = "bad_arguments", .message = "expected a text"});
  }

  std::ofstream(lab_folder() / "lab.json") << *text;

  return scx::services::Value{true};
}

/** take(name): waits until the test makes that file in the lab's folder. `waiting` says it began.
 */
scx::services::Reply take(std::span<const scx::services::Value> args,
                          const scx::services::CancelToken& cancel) {
  const auto* name = args.empty() ? nullptr : std::get_if<std::string>(&args.front().data);

  if (name == nullptr) {
    return std::unexpected(
        scx::services::Failure{.code = "bad_arguments", .message = "expected a name"});
  }

  constexpr std::chrono::milliseconds kLook{5};

  std::ofstream(lab_folder() / "waiting") << "1";

  while (!std::filesystem::exists(lab_folder() / *name)) {
    if (cancel.wait_for(kLook)) {
      return std::unexpected(
          scx::services::Failure{.code = "stopped", .message = "the wait was cancelled"});
    }
  }

  return scx::services::Value{true};
}

void add_services(scx::services::Registry& registry) {
  const std::filesystem::path folder = lab_folder();

  scx::launch::add_apps(registry, scx::launch_lab::lab_apps(folder));
  scx::launch::add_storage(registry, folder / "storage");
  registry.add_service("lab", scx::services::Lane::kWorker);
  registry.add("lab", "failure", failure_code);
  registry.add("lab", "home", home);
  registry.add("lab", "plan", plan);
  registry.add("lab", "take", take);
}

}  // namespace

int main(int argc, char** argv) {
  try {
    return scx::run(
        scx::JsAppSpec{
            .name = "scx-launch-services-lab",
            .snap_size = {.width = 320, .height = 200},
            .background = scx::unpack_rgba8(0x121314ff),
            .fonts =
                {
                    {.file = "Inter-Regular.ttf", .weight = 400},
                    {.file = "Inter-SemiBold.ttf", .weight = 600},
                },
            .services = add_services,
        },
        argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
