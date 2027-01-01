#include <windows.h>
// windows.h comes first: these need its types.
#include <shellapi.h>
#include <shlobj_core.h>
#include <shobjidl_core.h>
#include <wrl/client.h>
// And this one needs the types of the shell.
#include <propkey.h>
#include <propsys.h>

#include <algorithm>
#include <cstdint>
#include <format>
#include <memory>
#include <string_view>

#include "apps.h"

namespace scx::launch {

namespace {

using Microsoft::WRL::ComPtr;
using services::Failure;

struct FreeTaskMemory {
  template <typename T>
  void operator()(T* memory) const {
    CoTaskMemFree(memory);
  }
};

using ShellText = std::unique_ptr<wchar_t, FreeTaskMemory>;

/** Owns a shell item list. They are unaligned, which a unique_ptr of their type would lose. */
class IdList {
 public:
  explicit IdList(PIDLIST_ABSOLUTE list) : list_(list) {}
  IdList(const IdList&) = delete;
  IdList& operator=(const IdList&) = delete;
  IdList(IdList&&) = delete;
  IdList& operator=(IdList&&) = delete;
  ~IdList() { ILFree(list_); }

  PIDLIST_ABSOLUTE get() const { return list_; }

 private:
  PIDLIST_ABSOLUTE list_;
};

/** UTF-8. Half a surrogate pair becomes U+FFFD, so the result is always valid. */
std::string utf8(std::wstring_view wide) {
  const int size = WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()),
                                       nullptr, 0, nullptr, nullptr);

  std::string text(static_cast<std::size_t>(std::max(size, 0)), '\0');

  WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), text.data(), size,
                      nullptr, nullptr);

  return text;
}

Failure list_failure(HRESULT code) {
  return Failure{
      .code = "list_failed",
      .message =
          std::format("Windows could not list the apps ({:#x})", static_cast<unsigned long>(code)),
  };
}

std::wstring display_name(IShellItem& item, SIGDN kind) {
  PWSTR text = nullptr;

  if (FAILED(item.GetDisplayName(kind, &text))) return {};
  const ShellText owned(text);

  return text;
}

std::wstring property(IShellItem2& item, const PROPERTYKEY& key) {
  PWSTR text = nullptr;

  if (FAILED(item.GetString(key, &text))) return {};
  const ShellText owned(text);

  return text;
}

/** The folder of a packaged app. The SDK has no constant for this key, only its name. */
std::wstring package_folder(IShellItem2& item) {
  PROPERTYKEY key{};

  if (FAILED(PSGetPropertyKeyFromName(L"System.AppUserModel.PackageInstallPath", &key))) return {};

  return property(item, key);
}

bool is_web_link(std::wstring_view text) {
  const auto starts = [text](std::wstring_view scheme) {
    return text.size() >= scheme.size() &&
           std::ranges::equal(text.substr(0, scheme.size()), scheme, {}, [](wchar_t letter) {
             return letter >= L'A' && letter <= L'Z' ? static_cast<wchar_t>(letter - L'A' + L'a')
                                                     : letter;
           });
  };

  return starts(L"http://") || starts(L"https://");
}

/** A path like C:\x on a disk of this computer. A network drive that is gone answers after seconds.
 */
bool is_local(const std::filesystem::path& path) {
  return path.is_absolute() && path.root_name().native().size() == 2 &&
         GetDriveTypeW(path.root_path().c_str()) == DRIVE_FIXED;
}

/** When the file or folder was made here, in milliseconds since 1970. 0: unknown. */
std::int64_t made_at(const std::filesystem::path& path) {
  WIN32_FILE_ATTRIBUTE_DATA data{};

  if (!is_local(path) || GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &data) == 0) {
    return 0;
  }

  const std::uint64_t ticks =
      (static_cast<std::uint64_t>(data.ftCreationTime.dwHighDateTime) << 32U) |
      data.ftCreationTime.dwLowDateTime;

  // Windows counts tenths of a microsecond from 1601.
  constexpr std::int64_t kFrom1601{11'644'473'600'000};
  constexpr std::uint64_t kPerMillisecond{10'000};

  const auto time = static_cast<std::int64_t>(ticks / kPerMillisecond) - kFrom1601;

  return std::max<std::int64_t>(time, 0);
}

/**
 * Why the program behind a shortcut cannot start, or ERROR_SUCCESS. The apps folder ignores
 * SEE_MASK_FLAG_NO_UI: for a program that is gone or damaged it shows a dialog of its own and
 * blocks until someone answers it, so these two are found before the shell is asked.
 */
DWORD target_error(const std::filesystem::path& target) {
  if (!is_local(target)) return ERROR_SUCCESS;

  if (GetFileAttributesW(target.c_str()) == INVALID_FILE_ATTRIBUTES) {
    const DWORD code = GetLastError();

    return code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND ? code : ERROR_SUCCESS;
  }

  const std::wstring extension = target.extension().native();

  if (CompareStringOrdinal(extension.c_str(), -1, L".exe", -1, TRUE) != CSTR_EQUAL) {
    return ERROR_SUCCESS;
  }

  DWORD type = 0;

  // Without a Windows header a file counts as a DOS program, which 64-bit Windows cannot run.
  if (GetBinaryTypeW(target.c_str(), &type) != 0) {
    return type == SCS_32BIT_BINARY || type == SCS_64BIT_BINARY ? ERROR_SUCCESS
                                                                : ERROR_BAD_EXE_FORMAT;
  }

  // Any other answer, such as no right to read the file, is left for the shell to judge.
  return GetLastError() == ERROR_BAD_EXE_FORMAT ? ERROR_BAD_EXE_FORMAT : ERROR_SUCCESS;
}

class WindowsApps final : public AppSource {
 public:
  Done each(const std::function<bool(App)>& found) override {
    ComPtr<IShellItem> folder;

    HRESULT code =
        SHGetKnownFolderItem(FOLDERID_AppsFolder, KF_FLAG_DEFAULT, nullptr, IID_PPV_ARGS(&folder));

    if (FAILED(code)) return std::unexpected(list_failure(code));
    ComPtr<IEnumShellItems> items;

    code = folder->BindToHandler(nullptr, BHID_EnumItems, IID_PPV_ARGS(&items));

    if (FAILED(code)) return std::unexpected(list_failure(code));

    while (true) {
      ComPtr<IShellItem> item;

      code = items->Next(1, &item, nullptr);

      if (code == S_FALSE) return {};

      if (FAILED(code)) return std::unexpected(list_failure(code));

      if (!offer(item, found)) return {};
    }
  }

  Done open(const App& app, const services::CancelToken& /*cancel*/) override {
    const std::wstring name = L"shell:AppsFolder\\" + app.target.native();
    ComPtr<IShellItem2> details;

    // An app that is gone has no item any more.
    if (FAILED(SHCreateItemFromParsingName(name.c_str(), nullptr, IID_PPV_ARGS(&details)))) {
      return std::unexpected(open_failure(ERROR_FILE_NOT_FOUND));
    }

    const DWORD broken = target_error(property(*details.Get(), PKEY_Link_TargetParsingPath));

    if (broken != ERROR_SUCCESS) return std::unexpected(open_failure(broken));
    PIDLIST_ABSOLUTE raw = nullptr;
    const HRESULT code = SHGetIDListFromObject(details.Get(), &raw);

    if (FAILED(code)) return std::unexpected(open_failure(code));
    const IdList item(raw);
    SHELLEXECUTEINFOW info{};

    info.cbSize = sizeof(info);
    // NO_UI leaves the permission prompt working: "security prompts are exempted".
    info.fMask = SEE_MASK_INVOKEIDLIST | SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC;
    info.lpIDList = item.get();
    info.nShow = SW_SHOWNORMAL;

    if (ShellExecuteExW(&info) == 0) {
      return std::unexpected(open_failure(static_cast<std::int64_t>(GetLastError())));
    }

    return {};
  }

 private:
  static bool offer(const ComPtr<IShellItem>& item, const std::function<bool(App)>& found) {
    const std::wstring id = display_name(*item.Get(), SIGDN_PARENTRELATIVEPARSING);
    ComPtr<IShellItem2> details;

    if (id.empty() || FAILED(item.As(&details))) return true;
    const std::wstring target = property(*details.Get(), PKEY_Link_TargetParsingPath);

    if (is_web_link(id) || is_web_link(target)) return true;
    const std::wstring package = package_folder(*details.Get());

    return found(App{
        .id = utf8(id),
        .name = utf8(display_name(*item.Get(), SIGDN_NORMALDISPLAY)),
        .installed = made_at(package.empty() ? target : package),
        .target = id,
    });
  }
};

}  // namespace

std::shared_ptr<AppSource> system_apps() { return std::make_shared<WindowsApps>(); }

Failure open_failure(std::int64_t code) {
  switch (code) {
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
      return Failure{.code = "not_found", .message = "the app is not installed any more"};
    case ERROR_CANCELLED:
      return Failure{.code = "refused", .message = "the permission to open the app was refused"};
    default:
      return Failure{
          .code = "open_failed",
          .message = std::format("Windows could not open the app (error {})", code),
      };
  }
}

}  // namespace scx::launch
