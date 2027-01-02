#import <AppKit/AppKit.h>
#include <dispatch/dispatch.h>

#include <algorithm>
#include <format>
#include <system_error>
#include <utility>

#include "apps.h"
#include "files.h"

namespace scx::launch {

namespace {

using services::CancelToken;
using services::Failure;

/** How long a cancelled open() goes on. */
constexpr std::int64_t kLookNs = 20 * NSEC_PER_MSEC;

std::string text_of(id value) {
  // What a property list holds may be of any type.
  NSString* const text = [value isKindOfClass:NSString.class] ? (NSString*)value : nil;
  const char* const bytes = text.UTF8String;

  return bytes == nullptr ? std::string() : std::string(bytes);
}

std::string without_ending(std::string name) {
  if (name.ends_with(".app")) name.resize(name.size() - 4);

  return name;
}

NSURL* url_of(const std::filesystem::path& path) {
  return [NSURL fileURLWithFileSystemRepresentation:path.c_str() isDirectory:YES relativeToURL:nil];
}

/** When the bundle came into its folder, or when it was made. 0: unknown. */
std::int64_t installed_at(NSURL* url) {
  for (NSURLResourceKey key in @[ NSURLAddedToDirectoryDateKey, NSURLCreationDateKey ]) {
    NSDate* date = nil;

    if ([url getResourceValue:&date forKey:key error:nil] && date != nil) {
      return std::max<std::int64_t>(static_cast<std::int64_t>(date.timeIntervalSince1970 * 1000),
                                    0);
    }
  }

  return 0;
}

App app_at(const std::filesystem::path& bundle) {
  NSURL* const url = url_of(bundle);
  NSString* const path = url.path;
  // nil when there is none, or it is damaged.
  NSURL* const list = [url URLByAppendingPathComponent:@"Contents/Info.plist"];
  NSDictionary* const info =
      list == nil ? nil : [NSDictionary dictionaryWithContentsOfURL:list error:nil];
  const std::string file_name = without_ending(bundle.filename().string());
  std::string name =
      path == nil ? file_name
                  : without_ending(text_of([NSFileManager.defaultManager displayNameAtPath:path]));

  return App{
      .id = bundle.string(),
      .name = std::move(name),
      .alternates =
          {
              text_of(info[@"CFBundleDisplayName"]),
              text_of(info[@"CFBundleName"]),
              file_name,
          },
      .installed = installed_at(url),
      .target = bundle,
  };
}

/** What the completion handler writes. It owns a part of it, so it may come after everybody left.
 */
struct Opening {
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  bool failed = false;
  std::int64_t code = 0;
};

class MacApps final : public AppSource {
 public:
  explicit MacApps(std::vector<AppFolder> folders) : folders_(std::move(folders)) {}

  Done each(const std::function<bool(App)>& found) override {
    for (const AppFolder& folder : folders_) {
      if (!visit(folder.path, folder.depth, found)) break;
    }

    return {};
  }

  Done open(const App& app, const CancelToken& cancel) override {
    std::error_code error;

    if (!std::filesystem::is_directory(app.target, error)) {
      return std::unexpected(open_failure(NSFileNoSuchFileError));
    }

    const auto opening = std::make_shared<Opening>();
    NSWorkspaceOpenConfiguration* const configuration =
        [NSWorkspaceOpenConfiguration configuration];

    // A failure is for the launcher to show, not for a dialog of the system.
    configuration.promptsUserIfNeeded = NO;
    [NSWorkspace.sharedWorkspace
        openApplicationAtURL:url_of(app.target)
               configuration:configuration
           completionHandler:^(NSRunningApplication* /*running*/, NSError* problem) {
             opening->failed = problem != nil;
             opening->code = problem.code;
             dispatch_semaphore_signal(opening->done);
           }];

    while (dispatch_semaphore_wait(opening->done, dispatch_time(DISPATCH_TIME_NOW, kLookNs)) != 0) {
      if (cancel.cancelled()) {
        return std::unexpected(Failure{.code = "stopped", .message = "the open was cancelled"});
      }
    }

    if (opening->failed) return std::unexpected(open_failure(opening->code));

    return {};
  }

 private:
  /** False when no more apps are wanted. A folder that is missing or closed to us has none. */
  static bool visit(const std::filesystem::path& path, int depth,
                    const std::function<bool(App)>& found) {
    std::error_code error;

    if (path.extension() == ".app") {
      // One app has one path, however it was reached.
      const auto bundle = std::filesystem::canonical(path, error);

      if (error || !std::filesystem::is_directory(bundle, error)) return true;

      @autoreleasepool {
        return found(app_at(bundle));
      }
    }

    if (depth == 0) return true;
    std::vector<std::filesystem::path> inside;

    for (std::filesystem::directory_iterator at(path, error), end; !error && at != end;
         at.increment(error)) {
      const std::filesystem::path& entry = at->path();
      const bool hidden = entry.filename().string().starts_with('.');

      // A link to a folder is not followed: it may lead back up.
      if (!hidden &&
          (entry.extension() == ".app" || std::filesystem::symlink_status(entry, error).type() ==
                                              std::filesystem::file_type::directory)) {
        inside.push_back(entry);
      }

      error.clear();
    }

    std::ranges::sort(inside);

    return std::ranges::all_of(inside,
                               [&](const auto& entry) { return visit(entry, depth - 1, found); });
  }

  std::vector<AppFolder> folders_;
};

}  // namespace

std::shared_ptr<AppSource> apps_in(std::vector<AppFolder> folders) {
  return std::make_shared<MacApps>(std::move(folders));
}

std::shared_ptr<AppSource> system_apps() {
  std::vector<AppFolder> folders{
      {.path = "/System/Library/CoreServices/Finder.app"},
      {.path = "/Applications", .depth = 3},
      {.path = "/System/Applications", .depth = 2},
  };

  if (const auto home = user_home(); home) {
    folders.push_back({.path = *home / "Applications", .depth = 3});
  }

  return apps_in(std::move(folders));
}

Failure open_failure(std::int64_t code) {
  switch (code) {
    case NSFileNoSuchFileError:
    case NSFileReadNoSuchFileError:
      return Failure{.code = "not_found", .message = "the app is not installed any more"};
    case NSUserCancelledError:
      return Failure{.code = "refused", .message = "the permission to open the app was refused"};
    default:
      return Failure{
          .code = "open_failed",
          .message = std::format("macOS could not open the app (error {})", code),
      };
  }
}

}  // namespace scx::launch
