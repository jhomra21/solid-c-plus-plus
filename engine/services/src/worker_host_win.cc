#include <objbase.h>
#include <windows.h>

#include <cstdlib>
#include <system_error>

#include "worker_host.h"

namespace scx::services {

WakeEvent::WakeEvent() : handle_(CreateEventW(nullptr, FALSE, FALSE, nullptr)) {
  if (handle_ == nullptr) {
    throw std::system_error(static_cast<int>(GetLastError()), std::system_category(),
                            "CreateEventW");
  }
}

WakeEvent::~WakeEvent() { CloseHandle(handle_); }

void WakeEvent::set() { SetEvent(handle_); }

void WakeEvent::wait() {
  // Calls from COM objects of this thread's apartment arrive as window messages.
  MsgWaitForMultipleObjectsEx(1, &handle_, INFINITE, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
  MSG message{};

  while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE) != 0) {
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }
}

void with_thread_setup(const std::function<void()>& body) {
  // The shell's objects want a single-threaded apartment.
  const HRESULT joined = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  SetThreadDescription(GetCurrentThread(), L"scx-services");
  body();

  if (SUCCEEDED(joined)) CoUninitialize();
}

void with_call_setup(const std::function<void()>& body) { body(); }

void end_process(int code) {
  // ExitProcess would run the DLLs' exit code with the other thread stopped wherever it was, maybe
  // holding a lock. Microsoft's page for it names TerminateProcess for this case.
  TerminateProcess(GetCurrentProcess(), static_cast<UINT>(code));
  std::abort();
}

}  // namespace scx::services
