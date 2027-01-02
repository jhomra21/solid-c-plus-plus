#include <windows.h>
// windows.h comes first: these need its types.
#include <aclapi.h>
#include <sddl.h>
#include <userenv.h>

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstring>
#include <format>
#include <memory>
#include <span>
#include <system_error>
#include <utility>
#include <vector>

#include "files.h"
#include "scx/core/planted.h"
#include "storage.h"

namespace scx::launch {

namespace {

/** The longest path Windows takes, in letters. */
constexpr std::size_t kLongestPath = 32'768;

struct CloseFileHandle {
  void operator()(HANDLE handle) const { CloseHandle(handle); }
};

using Handle = std::unique_ptr<void, CloseFileHandle>;

struct FreeLocal {
  template <typename T>
  void operator()(T* memory) const {
    LocalFree(memory);
  }
};

FileProblem problem_of(DWORD code) {
  switch (code) {
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
      return FileProblem::kMissing;
    // A file that is being deleted, or is open without the right to delete it, gives "access
    // denied".
    case ERROR_ACCESS_DENIED:
    case ERROR_SHARING_VIOLATION:
    case ERROR_LOCK_VIOLATION:
    case ERROR_USER_MAPPED_FILE:
      return FileProblem::kLocked;
    default:
      return FileProblem::kFailed;
  }
}

std::unexpected<FileError> failed(const char* what, DWORD code) {
  return std::unexpected(FileError{
      .problem = problem_of(code),
      .message = std::format("{} failed with Windows error {}", what, code),
  });
}

Handle opened(HANDLE handle) { return Handle(handle == INVALID_HANDLE_VALUE ? nullptr : handle); }

/** The current user's SID as text. */
std::expected<std::wstring, FileError> user_sid() {
  HANDLE raw = nullptr;

  if (OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw) == 0) {
    return failed("OpenProcessToken", GetLastError());
  }

  const Handle token(raw);
  DWORD size = 0;

  GetTokenInformation(token.get(), TokenUser, nullptr, 0, &size);
  std::vector<std::byte> buffer(size);

  if (GetTokenInformation(token.get(), TokenUser, buffer.data(), size, &size) == 0) {
    return failed("GetTokenInformation", GetLastError());
  }

  TOKEN_USER user{};
  LPWSTR text = nullptr;

  std::memcpy(&user, buffer.data(), sizeof(user));

  if (ConvertSidToStringSidW(user.User.Sid, &text) == 0) {
    return failed("ConvertSidToStringSidW", GetLastError());
  }

  const std::unique_ptr<wchar_t, FreeLocal> owned(text);

  return std::wstring(text);
}

std::filesystem::path temporary_for(const std::filesystem::path& file) {
  static unsigned count = 0;

  ++count;

  return file.parent_path() / std::format("{}.{}-{}-{}{}", file.stem().string(),
                                          GetCurrentProcessId(), GetTickCount64(), count,
                                          kTemporaryEnding);
}

std::expected<void, FileError> write_all(HANDLE file, std::string_view text) {
  DWORD written = 0;
  const bool full = planted::active(planted::kLaunchDiskFull);
  const auto size = static_cast<DWORD>(full ? text.size() / 2 : text.size());

  if (WriteFile(file, text.data(), size, &written, nullptr) == 0) {
    return failed("WriteFile", GetLastError());
  }

  if (full || written != text.size()) return failed("WriteFile", ERROR_DISK_FULL);

  return FlushFileBuffers(file) == 0
             ? std::expected<void, FileError>(failed("FlushFileBuffers", GetLastError()))
             : std::expected<void, FileError>();
}

/** Renames the open file over `to`. Readers that share the old file keep it until they close it. */
std::expected<void, FileError> rename_open(HANDLE file, const std::filesystem::path& to) {
  const std::wstring& name = to.native();
  const std::size_t bytes = name.size() * sizeof(wchar_t);
  std::vector<std::byte> buffer(sizeof(FILE_RENAME_INFO) + bytes);

  const FILE_RENAME_INFO info{
      .Flags = FILE_RENAME_FLAG_REPLACE_IF_EXISTS | FILE_RENAME_FLAG_POSIX_SEMANTICS,
      .FileNameLength = static_cast<DWORD>(bytes),
  };

  std::memcpy(buffer.data(), &info, sizeof(info));
  std::memcpy(std::span(buffer).subspan(offsetof(FILE_RENAME_INFO, FileName)).data(), name.data(),
              bytes);

  if (SetFileInformationByHandle(file, FileRenameInfoEx, buffer.data(),
                                 static_cast<DWORD>(buffer.size())) == 0) {
    return failed("the rename", GetLastError());
  }

  return {};
}

void delete_open(HANDLE file) {
  FILE_DISPOSITION_INFO info{.DeleteFile = TRUE};

  SetFileInformationByHandle(file, FileDispositionInfo, &info, sizeof(info));
}

/** The bug that [storage-atomic] is there for: the old text is gone before the new one is whole. */
std::expected<void, FileError> write_in_place(const std::filesystem::path& file,
                                              std::string_view text) {
  const Handle open = opened(CreateFileW(file.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr,
                                         CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr));

  if (!open) return failed("CreateFileW", GetLastError());

  while (!text.empty()) {
    const std::string_view part = text.substr(0, 4096);

    if (const auto written = write_all(open.get(), part); !written) return written;
    text.remove_prefix(part.size());
  }

  return {};
}

}  // namespace

std::expected<std::filesystem::path, std::string> storage_folder() {
  // SHGetKnownFolderPath follows a changed USERPROFILE, so the account's own setting is read and
  // filled in from the account's environment instead of this process's.
  std::array<wchar_t, kLongestPath> setting{};
  auto bytes = static_cast<DWORD>(setting.size() * sizeof(wchar_t));

  const LSTATUS read =
      RegGetValueW(HKEY_CURRENT_USER,
                   L"Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders",
                   L"Local AppData", RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND, nullptr,
                   setting.data(), &bytes);

  if (read != ERROR_SUCCESS) {
    return std::unexpected(std::format("Windows names no folder for app data (error {})", read));
  }

  HANDLE raw = nullptr;

  if (OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_IMPERSONATE | TOKEN_DUPLICATE,
                       &raw) == 0) {
    return std::unexpected(std::format("OpenProcessToken failed with {}", GetLastError()));
  }

  const Handle token(raw);
  std::array<wchar_t, kLongestPath> path{};

  if (ExpandEnvironmentStringsForUserW(token.get(), setting.data(), path.data(),
                                       static_cast<DWORD>(path.size())) == 0) {
    return std::unexpected(
        std::format("the folder for app data cannot be filled in (error {})", GetLastError()));
  }

  const std::filesystem::path folder(path.data());

  if (!folder.is_absolute()) return std::unexpected("the folder for app data is not a whole path");

  return folder / "Scx-launch";
}

std::expected<void, FileError> make_private_folder(const std::filesystem::path& folder) {
  std::error_code error;

  if (std::filesystem::is_directory(folder, error)) return {};
  std::filesystem::create_directories(folder.parent_path(), error);
  const auto sid = user_sid();

  if (!sid) return std::unexpected(sid.error());

  // P: nothing is inherited, since the folder above may let other accounts in. SY is the system,
  // BA the administrators, who can read every file anyway.
  const std::wstring rules = L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;" + *sid + L")";
  PSECURITY_DESCRIPTOR descriptor = nullptr;

  if (ConvertStringSecurityDescriptorToSecurityDescriptorW(rules.c_str(), SDDL_REVISION_1,
                                                           &descriptor, nullptr) == 0) {
    return failed("the access list", GetLastError());
  }

  const std::unique_ptr<void, FreeLocal> owned(descriptor);

  SECURITY_ATTRIBUTES attributes{
      .nLength = sizeof(SECURITY_ATTRIBUTES),
      .lpSecurityDescriptor = descriptor,
      .bInheritHandle = FALSE,
  };

  if (CreateDirectoryW(folder.c_str(), &attributes) != 0) return {};
  const DWORD code = GetLastError();

  // Another process of ours may have been first.
  if (std::filesystem::is_directory(folder, error)) return {};

  return failed("CreateDirectoryW", code);
}

std::expected<std::string, FileError> read_file(const std::filesystem::path& file,
                                                std::size_t limit) {
  const Handle open = opened(CreateFileW(file.c_str(), GENERIC_READ,
                                         FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                         nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));

  if (!open) return failed("CreateFileW", GetLastError());
  LARGE_INTEGER size{};

  if (GetFileSizeEx(open.get(), &size) == 0) return failed("GetFileSizeEx", GetLastError());

  if (std::cmp_greater(size.QuadPart, limit)) {
    return std::unexpected(FileError{
        .problem = FileProblem::kTooLarge,
        .message = "the file is larger than the limit",
    });
  }

  std::string text(static_cast<std::size_t>(size.QuadPart), '\0');
  DWORD read = 0;

  if (ReadFile(open.get(), text.data(), static_cast<DWORD>(text.size()), &read, nullptr) == 0) {
    return failed("ReadFile", GetLastError());
  }

  text.resize(read);

  return text;
}

std::expected<void, FileError> replace_file(const std::filesystem::path& file,
                                            std::string_view text) {
  if (planted::active(planted::kLaunchWriteInPlace)) return write_in_place(file, text);

  // Not shared for deleting, so no other process takes it for a leftover while it is open here.
  const Handle open =
      opened(CreateFileW(temporary_for(file).c_str(), GENERIC_WRITE | DELETE, FILE_SHARE_READ,
                         nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));

  if (!open) {
    auto error = failed("CreateFileW", GetLastError());

    // Nobody else knows the new name, so a refusal is about the folder and waiting does not help.
    if (error.error().problem == FileProblem::kLocked) error.error().problem = FileProblem::kFailed;

    return error;
  }

  auto done = write_all(open.get(), text);

  if (done) done = rename_open(open.get(), file);

  if (!done) delete_open(open.get());

  return done;
}

std::expected<void, FileError> rename_over(const std::filesystem::path& from,
                                           const std::filesystem::path& to) {
  if (MoveFileExW(from.c_str(), to.c_str(), MOVEFILE_REPLACE_EXISTING) == 0) {
    return failed("MoveFileExW", GetLastError());
  }

  return {};
}

void remove_leftovers(const std::filesystem::path& folder) {
  std::error_code error;

  for (const auto& entry : std::filesystem::directory_iterator(folder, error)) {
    if (planted::active(planted::kLaunchCleanUpFails)) {
      throw std::filesystem::filesystem_error("step", std::make_error_code(std::errc::io_error));
    }

    if (entry.path().extension() == kTemporaryEnding) DeleteFileW(entry.path().c_str());
  }
}

}  // namespace scx::launch
