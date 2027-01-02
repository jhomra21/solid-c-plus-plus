#include <windows.h>

#include <cstdlib>
#include <filesystem>
#include <format>
#include <fstream>
#include <span>
#include <string>

/**
 * The program that the tests open. It writes its command line to opened-<process id>.txt beside its
 * own file, and ends. A file named `window` there makes it show a window until it is closed, for
 * E5: a second start then brings the first one's window to the front and ends, as most apps do.
 */
namespace {

LRESULT CALLBACK on_message(HWND window, UINT message, WPARAM first, LPARAM second) {
  if (message == WM_DESTROY) PostQuitMessage(0);

  return DefWindowProcW(window, message, first, second);
}

/** `name` is the window's class and title: each copy of the program has its own. */
void run_window(HINSTANCE instance, const std::wstring& name) {
  if (HWND shown = FindWindowW(name.c_str(), nullptr); shown != nullptr) {
    SetForegroundWindow(shown);

    return;
  }

  WNDCLASSW type{};

  type.lpfnWndProc = on_message;
  type.hInstance = instance;
  type.lpszClassName = name.c_str();
  RegisterClassW(&type);
  CreateWindowExW(0, name.c_str(), name.c_str(), WS_OVERLAPPEDWINDOW | WS_VISIBLE, 80, 80, 320, 200,
                  nullptr, nullptr, instance, nullptr);
  MSG message{};

  while (GetMessageW(&message, nullptr, 0, 0) > 0) DispatchMessageW(&message);
}

std::filesystem::path own_path() {
  std::wstring path(32'768, L'\0');

  path.resize(GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size())));

  return path;
}

}  // namespace

int WINAPI wWinMain(HINSTANCE /*hInstance*/, HINSTANCE /*hPrevInstance*/, PWSTR /*lpCmdLine*/,
                    int /*nShowCmd*/) {
  const std::filesystem::path program = own_path();
  const std::filesystem::path folder = program.parent_path();
  const std::filesystem::path report = folder / std::format("opened-{}.txt", GetCurrentProcessId());

  {
    std::ofstream file(report);

    file << "arguments=";

    for (const wchar_t* argument : std::span(__wargv, __argc).subspan(1)) {
      file << std::filesystem::path(argument).string() << " ";
    }

    file << "\n";
  }

  if (std::filesystem::exists(folder / "window")) {
    run_window(GetModuleHandleW(nullptr), program.stem().native());
  }

  return 0;
}
