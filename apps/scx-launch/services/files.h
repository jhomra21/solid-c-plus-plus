#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <filesystem>
#include <string>
#include <string_view>
#include <vector>

/** What storage.cc needs from the system's files: files_win.cc and files_mac.mm. */
namespace scx::launch {

enum class FileProblem : std::uint8_t {
  kMissing,
  /** Another program has the file open in a way that keeps us out. It may pass. */
  kLocked,
  kTooLarge,
  kFailed,
};

struct FileError {
  FileProblem problem = FileProblem::kFailed;
  std::string message;
};

/** Every temporary file ends with this: `settings.<process id>-<letters and digits>.scx-tmp`. */
inline constexpr std::string_view kTemporaryEnding = ".scx-tmp";

#ifdef __APPLE__
/** The user's home folder from the account database. HOME and CFFIXED_USER_HOME do not move it. */
std::expected<std::filesystem::path, std::string> user_home();
#endif

/** Makes the folder, and those above it, when it is missing. A new one is for this user only. */
std::expected<void, FileError> make_private_folder(const std::filesystem::path& folder);

/** The whole file. The size is looked at before anything is read. */
std::expected<std::string, FileError> read_file(const std::filesystem::path& file,
                                                std::size_t limit);

/**
 * Writes `text` to a new file beside `file` and renames it over `file`. A reader finds the old text
 * or the new one, whole, and so does the next start after the process or the system crashed. After
 * a power cut too, but then the last save may be missing: the text is stored before the rename is,
 * and nobody waits for the rename. A link at `file` is replaced, not followed. On a failure the old
 * file is as it was and the new one is gone.
 */
std::expected<void, FileError> replace_file(const std::filesystem::path& file,
                                            std::string_view text);

/** Renames `from` over `to`. */
std::expected<void, FileError> rename_over(const std::filesystem::path& from,
                                           const std::filesystem::path& to);

/** The files in the folder with a name that replace_file() gives a temporary one. When the disk
 * fails on the way, those before it. */
std::vector<std::filesystem::path> leftovers_in(const std::filesystem::path& folder);

/**
 * Deletes the temporary files that killed processes left. One that is still being written is held
 * by its process (an open handle, or a lock on macOS) and stays. So does one that cannot be looked
 * at.
 */
void remove_leftovers(const std::filesystem::path& folder);

}  // namespace scx::launch
