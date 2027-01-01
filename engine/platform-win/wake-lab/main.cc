#include <windows.h>

#include <cstdio>
#include <exception>
#include <string_view>

#include "../../platform/wake-lab/lab.h"

// Makes Windows call the window procedure directly, with nothing in the message queue: from a timer
// while the loop sleeps, and between two waits (../../platform/wake-lab/lab.h).

namespace {

constexpr UINT kFireAfterMs = 100;

/** What the timer procedure, which takes no context, has to do. One main thread (D-23). */
struct Later {
  HWND window = nullptr;
  std::string_view name;
};

Later& later() {
  static Later waiting;

  return waiting;
}

void call_back(HWND window, std::string_view name) {
  if (name == scx::wake_lab::kRestore) {
    SendMessageW(window, WM_DISPLAYCHANGE, 0, 0);
  } else if (name == scx::wake_lab::kResignKey) {
    SendMessageW(window, WM_LBUTTONDOWN, 0, 0);
    ReleaseCapture();
  } else {
    RECT bounds{};

    GetWindowRect(window, &bounds);
    const LONG width = bounds.right - bounds.left;

    SetWindowPos(window, nullptr, 0, 0, width > 300 ? width - 40 : width + 40,
                 bounds.bottom - bounds.top, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
  }
}

void CALLBACK on_timer(HWND window, UINT /*message*/, UINT_PTR timer, DWORD /*time*/) {
  KillTimer(window, timer);
  call_back(later().window, later().name);
}

scx::wake_lab::Platform callbacks_of(const scx::platform::Window& window) {
  // SAFETY: on Windows the handle is the window's HWND.
  auto* const handle = reinterpret_cast<HWND>(window.native_handle().window);

  return {
      .call_back = [handle](std::string_view name) { call_back(handle, name); },
      .call_back_in_wait =
          [handle](std::string_view name) {
            later() = {.window = handle, .name = name};
            SetTimer(handle, 1, kFireAfterMs, on_timer);
          },
  };
}

}  // namespace

int main() {
  try {
    return scx::wake_lab::run(callbacks_of);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
