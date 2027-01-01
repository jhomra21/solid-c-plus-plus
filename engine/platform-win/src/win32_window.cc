#include <dwmapi.h>
#include <windows.h>
#include <windowsx.h>

#include <algorithm>
#include <cmath>
#include <limits>
#include <string>
#include <unordered_map>

#include "scx/core/startup_trace.h"
#include "scx/platform/window.h"

namespace scx::platform {

namespace {

constexpr wchar_t kClassName[] = L"scx.window";
constexpr float kBaseDpi = 96.0F;

/** Posted by wake() to break the message wait. The window procedure ignores it. */
constexpr UINT kWakeMessage = WM_APP;

std::wstring widen(const std::string& utf8) {
  if (utf8.empty()) return {};

  const int length =
      MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);

  std::wstring wide(static_cast<std::size_t>(length), L'\0');

  MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), wide.data(), length);

  return wide;
}

/** Per-monitor DPI v2 (D-04): Windows scales nothing for us and sends WM_DPICHANGED. */
void enable_per_monitor_dpi() {
  static const bool kDone =
      SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) != 0;

  (void)kDone;
}

class Win32Window;

/** The window being created; window_proc reads it during WM_NCCREATE. One main thread (D-23). */
Win32Window*& creating_window() {
  static Win32Window* window = nullptr;

  return window;
}

std::unordered_map<HWND, Win32Window*>& live_windows() {
  static std::unordered_map<HWND, Win32Window*> windows;

  return windows;
}

class Win32Window final : public Window {
 public:
  static std::expected<std::unique_ptr<Win32Window>, std::string> create(const WindowSpec& spec);

  Win32Window(const Win32Window&) = delete;
  Win32Window& operator=(const Win32Window&) = delete;
  Win32Window(Win32Window&&) = delete;
  Win32Window& operator=(Win32Window&&) = delete;

  ~Win32Window() override { request_close(); }

  WindowMetrics metrics() const override;
  NativeHandle native_handle() const override;
  void show() override;
  bool is_open() const override { return hwnd_ != nullptr; }
  void request_close() override;
  std::vector<Event> poll_events() override;
  std::vector<Event> wait_events(std::optional<std::chrono::milliseconds> timeout) override;
  void wake() override;

 private:
  Win32Window() = default;

  static LRESULT CALLBACK window_proc(HWND hwnd, UINT message, WPARAM wparam, LPARAM lparam);
  LRESULT handle_message(HWND hwnd, UINT message, WPARAM wparam, LPARAM lparam);
  void push(EventKind kind);
  void push_pointer(EventKind kind, LPARAM lparam);

  HWND hwnd_ = nullptr;
  HINSTANCE instance_ = nullptr;
  std::vector<Event> pending_;
  UINT dpi_ = USER_DEFAULT_SCREEN_DPI;
  /** True from creation as a hidden window until show(). */
  bool cloaked_ = false;
  /** The primary button is down and the window holds the mouse capture. */
  bool pressed_ = false;
};

bool register_class(HINSTANCE instance, WNDPROC procedure) {
  WNDCLASSEXW window_class{};

  if (GetClassInfoExW(instance, kClassName, &window_class) != 0) return true;
  window_class.cbSize = sizeof(window_class);
  window_class.style = CS_HREDRAW | CS_VREDRAW;
  window_class.lpfnWndProc = procedure;
  window_class.hInstance = instance;
  window_class.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  window_class.lpszClassName = kClassName;

  return RegisterClassExW(&window_class) != 0;
}

/** The outer window size that gives a client area of the given logical size at `dpi`. */
SIZE outer_size(const WindowSpec& spec, UINT dpi) {
  const float scale = static_cast<float>(dpi) / kBaseDpi;

  RECT rect{
      .left = 0,
      .top = 0,
      .right = static_cast<LONG>(std::lround(spec.width * scale)),
      .bottom = static_cast<LONG>(std::lround(spec.height * scale)),
  };

  AdjustWindowRectExForDpi(&rect, WS_OVERLAPPEDWINDOW, FALSE, 0, dpi);

  return {.cx = rect.right - rect.left, .cy = rect.bottom - rect.top};
}

std::expected<std::unique_ptr<Win32Window>, std::string> Win32Window::create(
    const WindowSpec& spec) {
  enable_per_monitor_dpi();
  std::unique_ptr<Win32Window> window(new Win32Window());

  window->instance_ = GetModuleHandleW(nullptr);

  if (!register_class(window->instance_, window_proc)) {
    return std::unexpected("RegisterClassExW failed");
  }

  const SIZE size = outer_size(spec, GetDpiForSystem());
  const std::wstring title = widen(spec.title);

  creating_window() = window.get();
  window->hwnd_ = CreateWindowExW(0, kClassName, title.c_str(), WS_OVERLAPPEDWINDOW, CW_USEDEFAULT,
                                  CW_USEDEFAULT, size.cx, size.cy, nullptr, nullptr,
                                  window->instance_, nullptr);
  creating_window() = nullptr;

  if (window->hwnd_ == nullptr) return std::unexpected("CreateWindowExW failed");

  // The system DPI can differ from the DPI of the monitor the window opened on.
  window->dpi_ = GetDpiForWindow(window->hwnd_);

  const SIZE corrected = outer_size(spec, window->dpi_);

  SetWindowPos(window->hwnd_, nullptr, 0, 0, corrected.cx, corrected.cy,
               SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);

  const BOOL transitions = FALSE;
  const BOOL cloak = TRUE;

  if (spec.visible) {
    ShowWindow(window->hwnd_, SW_SHOW);
    UpdateWindow(window->hwnd_);
  } else {
    // On the desktop but invisible until show() (see there): the OS work of showing a window is
    // done now, while the program has other things to wait for.
    window->cloaked_ = true;
    DwmSetWindowAttribute(window->hwnd_, DWMWA_CLOAK, &cloak, sizeof(cloak));
    DwmSetWindowAttribute(window->hwnd_, DWMWA_TRANSITIONS_FORCEDISABLED, &cloak, sizeof(cloak));
    ShowWindow(window->hwnd_, SW_SHOWNA);
    DwmSetWindowAttribute(window->hwnd_, DWMWA_TRANSITIONS_FORCEDISABLED, &transitions,
                          sizeof(transitions));
  }

  startup::mark("window_prepared");

  return window;
}

void Win32Window::show() {
  if (hwnd_ == nullptr || !cloaked_) return;
  cloaked_ = false;
  // Windows fades a newly shown window in over about 110 ms, and shows a white client area until
  // the first present. Neither helps a window that opens on a finished frame: it was shown cloaked
  // (on the desktop but invisible, so the slow part of showing happened while the GPU started), and
  // uncloaking it with the fade off makes the finished frame appear at once.
  const BOOL no_transitions = TRUE;
  const BOOL transitions = FALSE;
  const BOOL cloak = FALSE;

  DwmSetWindowAttribute(hwnd_, DWMWA_TRANSITIONS_FORCEDISABLED, &no_transitions,
                        sizeof(no_transitions));
  DwmSetWindowAttribute(hwnd_, DWMWA_CLOAK, &cloak, sizeof(cloak));
  ShowWindow(hwnd_, SW_SHOW);
  DwmSetWindowAttribute(hwnd_, DWMWA_TRANSITIONS_FORCEDISABLED, &transitions, sizeof(transitions));
  startup::mark("window_shown");
}

WindowMetrics Win32Window::metrics() const {
  RECT client{};

  if (hwnd_ != nullptr) GetClientRect(hwnd_, &client);

  const float scale =
      hwnd_ != nullptr ? static_cast<float>(GetDpiForWindow(hwnd_)) / kBaseDpi : 1.0F;

  const auto width = static_cast<std::uint32_t>(client.right - client.left);
  const auto height = static_cast<std::uint32_t>(client.bottom - client.top);

  return {
      .logical_width = static_cast<float>(width) / scale,
      .logical_height = static_cast<float>(height) / scale,
      .scale = scale,
      .pixels = {.width = width, .height = height},
  };
}

NativeHandle Win32Window::native_handle() const {
  // SAFETY: HWND and HINSTANCE are opaque handles; NativeHandle carries them as opaque pointers.
  return {
      .kind = NativeHandle::Kind::kWin32,
      .window = reinterpret_cast<NativeWindow*>(hwnd_),
      .instance = reinterpret_cast<NativeInstance*>(instance_),
  };
}

void Win32Window::request_close() {
  if (hwnd_ == nullptr) return;
  HWND handle = hwnd_;

  hwnd_ = nullptr;
  DestroyWindow(handle);
}

std::vector<Event> Win32Window::poll_events() {
  MSG message{};

  while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE) != 0) {
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }

  std::vector<Event> events;

  events.swap(pending_);

  return events;
}

std::vector<Event> Win32Window::wait_events(std::optional<std::chrono::milliseconds> timeout) {
  // A window procedure queued these between two waits, inside a call such as SetWindowPos or
  // show(). No message will come for them, so there is nothing to sleep for.
  if (!pending_.empty()) return poll_events();

  const DWORD limit = timeout ? static_cast<DWORD>(std::clamp<std::int64_t>(
                                    timeout->count(), 0, std::numeric_limits<LONG>::max()))
                              : INFINITE;

  // MWMO_INPUTAVAILABLE returns for input that was already in the queue before this call, so a
  // message that arrived between two polls is never slept through.
  MsgWaitForMultipleObjectsEx(0, nullptr, limit, QS_ALLINPUT, MWMO_INPUTAVAILABLE);

  return poll_events();
}

void Win32Window::wake() {
  // PostMessageW is safe from any thread, and so is reading the handle: other threads stop calling
  // before request_close() clears it (window.h).
  if (hwnd_ != nullptr) PostMessageW(hwnd_, kWakeMessage, 0, 0);
}

void Win32Window::push(EventKind kind) { pending_.push_back({.kind = kind, .metrics = metrics()}); }

void Win32Window::push_pointer(EventKind kind, LPARAM lparam) {
  const WindowMetrics now = metrics();

  // The client position is in device pixels, and can be negative while the mouse is captured.
  pending_.push_back({
      .kind = kind,
      .metrics = now,
      .x = static_cast<float>(GET_X_LPARAM(lparam)) / now.scale,
      .y = static_cast<float>(GET_Y_LPARAM(lparam)) / now.scale,
  });
}

LRESULT Win32Window::handle_message(HWND hwnd, UINT message, WPARAM wparam, LPARAM lparam) {
  switch (message) {
    case WM_CLOSE:
      // The app decides: it calls request_close() when it is ready.
      push(EventKind::kCloseRequested);

      return 0;
    case WM_SIZE:
      if (wparam != SIZE_MINIMIZED) push(EventKind::kResized);

      return 0;
    case WM_DPICHANGED: {
      // Keep the top-left corner and scale the outer size by the DPI ratio.
      const UINT new_dpi = HIWORD(wparam);
      RECT bounds{};

      GetWindowRect(hwnd, &bounds);

      const double ratio = static_cast<double>(new_dpi) / dpi_;

      dpi_ = new_dpi;
      SetWindowPos(hwnd, nullptr, bounds.left, bounds.top,
                   static_cast<int>(std::lround((bounds.right - bounds.left) * ratio)),
                   static_cast<int>(std::lround((bounds.bottom - bounds.top) * ratio)),
                   SWP_NOZORDER | SWP_NOACTIVATE);
      // The scale changed even if the pixel size did not, so WM_SIZE may not have fired.
      push(EventKind::kResized);

      return 0;
    }
    case WM_PAINT: {
      // Validate the update region, or Windows sends WM_PAINT again for ever.
      PAINTSTRUCT paint{};

      BeginPaint(hwnd, &paint);
      EndPaint(hwnd, &paint);
      push(EventKind::kExposed);

      return 0;
    }
    case WM_LBUTTONDOWN:
      // Capture, so the release arrives even when the mouse has left the window.
      pressed_ = true;
      SetCapture(hwnd);
      push_pointer(EventKind::kPointerDown, lparam);

      return 0;
    case WM_LBUTTONUP:
      // Clear the flag first: ReleaseCapture() sends WM_CAPTURECHANGED at once.
      pressed_ = false;

      if (GetCapture() == hwnd) ReleaseCapture();
      push_pointer(EventKind::kPointerUp, lparam);

      return 0;
    case WM_CAPTURECHANGED:
      // Capture was taken away while a press was open (Alt+Tab, another window): the up will
      // never come.
      if (pressed_) {
        pressed_ = false;
        push(EventKind::kPointerCancel);
      }

      return 0;
    case WM_DISPLAYCHANGE:
      push(EventKind::kExposed);

      return 0;
    case kWakeMessage:
      return 0;
    case WM_ERASEBKGND:
      return 1;
    default:
      return DefWindowProcW(hwnd, message, wparam, lparam);
  }
}

LRESULT CALLBACK Win32Window::window_proc(HWND hwnd, UINT message, WPARAM wparam, LPARAM lparam) {
  if (message == WM_NCCREATE) {
    // Messages sent during CreateWindowExW (WM_SIZE) already need the handle for metrics().
    creating_window()->hwnd_ = hwnd;
    live_windows()[hwnd] = creating_window();
  }

  const auto found = live_windows().find(hwnd);

  if (found == live_windows().end()) return DefWindowProcW(hwnd, message, wparam, lparam);

  Win32Window* self = found->second;

  if (message == WM_NCDESTROY) live_windows().erase(found);

  return self->handle_message(hwnd, message, wparam, lparam);
}

}  // namespace

std::expected<std::unique_ptr<Window>, std::string> create_window(const WindowSpec& spec) {
  auto window = Win32Window::create(spec);

  if (!window) return std::unexpected(window.error());

  return std::unique_ptr<Window>(std::move(*window));
}

}  // namespace scx::platform
