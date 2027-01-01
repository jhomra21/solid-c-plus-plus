#pragma once

#include <cstdint>
#include <expected>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "scx/services/service.h"

/** The installed apps: listing and opening them (plans/launcher-l1-design.md, 5.1). */
namespace scx::launch {

struct App {
  /** What JS names the app by. */
  std::string id;
  std::string name;
  std::vector<std::string> alternates;
  /** Milliseconds since 1970, or 0 when the system does not say. */
  std::int64_t installed = 0;
  /**
   * What the system opens: the name inside the shell's AppsFolder on Windows, the bundle's path on
   * macOS. It never comes from JS and never goes there.
   */
  std::filesystem::path target;
};

using Done = std::expected<void, services::Failure>;

/** Where apps come from. It is used on the service thread only. */
class AppSource {
 public:
  AppSource() = default;
  AppSource(const AppSource&) = delete;
  AppSource& operator=(const AppSource&) = delete;
  AppSource(AppSource&&) = delete;
  AppSource& operator=(AppSource&&) = delete;
  virtual ~AppSource() = default;

  /** Calls `found` for each app until it returns false. An entry that is damaged is passed over. */
  virtual Done each(const std::function<bool(App)>& found) = 0;
  /** Opens the app, with no arguments. `not_found` when it is gone, `refused` when the user said
   * no. */
  virtual Done open(const App& app, const services::CancelToken& cancel) = 0;
};

/** The apps of this computer. */
std::shared_ptr<AppSource> system_apps();

/** The failure for an error number of the system: a Windows error, or a Cocoa one on macOS. */
services::Failure open_failure(std::int64_t code);

#ifdef __APPLE__
/** A folder to look for bundles in, `depth` levels down. A bundle itself counts as depth 0. */
struct AppFolder {
  std::filesystem::path path;
  int depth = 0;
};

/** The apps in those folders only, for the tests. */
std::shared_ptr<AppSource> apps_in(std::vector<AppFolder> folders);
#endif

/** Adds the service `apps`: list() and open(id). */
void add_apps(services::Registry& registry, std::shared_ptr<AppSource> source);

}  // namespace scx::launch
