# Benchmark harness (D-38)

Measures an executable from the outside: memory, launch time, binary size and idle CPU. Nothing is compiled into the app, so scx and Rune are measured by the same code. Windows only for now; the Windows-specific code is under `win32/` behind the `Platform` type in `platform.ts`, so a macOS backend is one more folder.

## How this harness can be wrong

Written before the code, as the rule asks. Each line says what goes wrong and the guard (or the reason there is none).

| # | Failure | Guard |
| --- | --- | --- |
| 1 | **Memory read too early** (still growing) or too late (the app has trimmed itself: Rune gives memory back after 10 s idle). | One read at `--settle` seconds after process creation, the same 8 s `measure.ps1` uses. A second read `--idle` seconds later is stored as "working set change over the idle window". A median change above 5% of the first read prints a warning that the read was too early. The 8 s is Rune's own choice, kept so the numbers agree; the second read shows what a later read would say. |
| 2 | **A background process or the shell is counted** instead of the app. | The runner starts the exe itself with `Process.Start` (no `cmd`, no `bun`, no wrapper) and reads that pid. Child processes of the pid are listed; any child fails a guard. PresentMon records every present on the machine, and the harness keeps only rows with the app's pid. |
| 3 | **The app shows a window before its first present**, or presents before it shows. | Launch time uses PresentMon's display time for the first present that reached the screen (`CPUStartQPC + DisplayLatency`), not the window's creation. The first present *call* is reported as well: the gap between the two is the delay before the frame appears. A window that is shown blank before the first present is not counted as "launched". |
| 4 | **PresentMon misses presents or attributes them to the wrong process.** | The capture is machine-wide (a non-elevated PresentMon cannot name a process it did not see start, so `--process_name` drops the app) and filtered by pid afterwards. The session is checked running (`logman query -ets`) before the app starts, because a present before the session exists is lost. Runs with no present from the pid are counted and warned about, never silently filled in. Every run's CSV is kept in `launch/` for inspection. Time is measured with `Stopwatch.GetTimestamp` (QueryPerformanceCounter) taken just before `Process.Start`, the same clock as PresentMon's `--qpc_time`. The start time includes the `CreateProcess` call itself, the same for both apps. |
| 5 | **Turbo or thermal noise**, and other programs running. | Before each steady run the runner waits (up to 30 s) until the machine's total CPU is under `--quiet-max` (15%) and stores the load it saw. Runs started on a busy machine print a warning. Launch runs have no wait, so their spread shows the noise. Median and range are reported, never the mean, and the first launch is reported apart as the cold run. The power plan is recorded. No clock locking is done. |
| 6 | **A debug build is measured by mistake.** | Refused before the run if the profile, the path or an `.ilk` file says debug (`--allow-debug` overrides). After the run, a guard fails if a debug C runtime (`ucrtbased.dll`, `vcruntime140d.dll`, `msvcp140d.dll`) is loaded. The profile is a label you pass; it is recorded, not verified, so Rune is run from `target/perf` on purpose. |
| 7 | **DLLs are loaded from the system instead of next to the exe**, or a shipped DLL is not the one that runs. | The runner lists every module the process has loaded. A DLL beside the exe whose loaded copy is elsewhere is flagged. Modules outside the OS folder and outside the exe's folder are flagged. The shipped-size list is built from those loaded modules, not from what sits in the folder. |
| 8 | **The window ends up at a different size or scale on the two apps.** | The runner finds the app's visible window, reads its client rectangle and `GetDpiForWindow`, and computes the size in points. `--expect-logical WxH` fails a guard on a mismatch, and a size that changes between runs fails one too. The two apps do not open at the same size yet (Rune's hello opens 420x400 points here, scx's hello-window 800x500); that is recorded in each result and in the comparison, and is **not** a fair comparison until the ported scene exists. |
| 9 | **An app trimmed or grew memory by `GiveBack` timers during the idle window, or an idle app that still presents.** | Idle CPU is the process's CPU time over the window, from `Process.TotalProcessorTime` (granularity about 15.6 ms: a value of 0 means under that over 10 s). Presents in the window come from a separate PresentMon run, so PresentMon's overhead never touches the memory or CPU runs. |
| 10 | **GPU memory read differently for two apps.** | The same counter for both: `GPU Process Memory` (`Win32_PerfRawData_GPUPerformanceCounters_GPUProcessMemory`), `DedicatedUsage` summed over the pid's adapters, read at the same time as the working set. |
| 11 | **Environment leaks into one app** (`WGPU_ADAPTER_NAME`, `RUNE_CPU_FIRST`, `SCX_GPU_ADAPTER`). | Variables with the prefixes `RUNE_`, `WGPU_`, `HELLO_FLOOR_` and `SCX_` are removed from the app's environment unless `--env` sets them, and the list is stored. `measure.ps1` does the same for its switches. |
| 12 | **The harness's own cost** lands in the numbers. | The PowerShell runner compiles its helper before it starts the app, and sleeps while the app settles. It reads the app from outside, as `measure.ps1` does. A one-off probe run (`--probe-env`) only reads the adapter's name and is not measured. |

| 13 | **PresentMon cannot see a first frame that is not drawn through DXGI.** Found with Rune's hello: by default Rune draws its first frames on a CPU renderer (`RUNE_CPU_FIRST=auto`) and hands over to the GPU a few seconds later. PresentMon, which follows DXGI/D3D presents, saw no present in 0 of 60 launches (1 of 12 in a hand test; the earlier hits were launches that lived long enough to reach the hand-over). With `RUNE_CPU_FIRST=off` the first frame is a GPU present: 20 of 24 launches gave a row, first present call 234.1 ms median (p90 239.8, range 206.3 to 245.7), label `rune-hello-gpu-first`, with no display time from PresentMon, so that value is the present call, an earlier bound than "on screen". | Missing launches are counted, retried up to three times per wanted sample, and reported; with none the result is unknown. **Rune's default launch time is not measured** by this method, and the `RUNE_CPU_FIRST=off` figure is a different configuration that must be labeled as such. To time the default path, sample the window's pixels from outside, or cross-check with Rune's `launch-floor` marks. scx's hello-window presents through DXGI and was captured 20 of 20. |

What the harness cannot see is listed in each result's guards and in the report that accompanies it.

## How the pixel-sampled launch can be wrong

Written before the code. This method exists because PresentMon cannot see a frame that is not presented through DXGI (failure 13): it watches the screen from outside instead, so it works for any app. It measures "the label's pixels are on the screen", which is what a person sees.

| # | Failure | Guard |
| --- | --- | --- |
| P1 | **Polling resolution.** The loop sees the screen only when it asks. A frame that appears just after a sample is seen one sample late, so every result is late by up to one loop period. | The loop runs back to back (no sleep) and stores every sample's QPC time. The result stores the median and the largest gap between samples, and the report prints them beside the launch time as its resolution. A run whose largest gap is over 20 ms is flagged. |
| P2 | **DWM composition delay.** The desktop copy is the composed image, so a frame appears there one DWM composition (up to one refresh interval, 8.3 ms at 120 Hz, 16.7 ms at 60 Hz) after the app's present, and this is not the same quantity as PresentMon's display time. | Stated, not removed: both apps are measured the same way, so the offset is common to both. The machine's refresh rate is not read; the bias is at most one refresh interval and is added to the stated resolution. |
| P3 | **The window is not visible yet**, or not on top: a hidden, minimized, or covered window shows other pixels. | Each sample first finds the app's largest visible window by pid, then asks `WindowFromPoint` for the region's centre. If another window is there the sample is counted as occluded and skipped. A run that never gets a visible sample reports nothing, and the count of occluded samples is stored. |
| P4 | **The match is a false positive**: a white or black window before the first paint, the title bar, a cursor, or the taskbar. | A sample matches only if the window's corner pixel equals the app's background colour (within 6 per channel) AND at least 25 pixels in the label region are within 40 per channel of the label colour. A white initial window fails the first test; a blank background fails the second. Colours and region are set on the command line, so the result is only as good as they are. |
| P4b | **A flash is missed or invented** (D-41: a white or blank frame before the first paint fails the launch work). | Every sample that sees the app's visible window and finds its label region at least 90% pure white or pure black (within 8 per channel) counts as a flash; each launch stores the count (`flash`) and a run with any prints a "FLASH" note in the warnings. A cloaked or hidden window is not hit-tested as the app's (P3), so what shows through it is never counted. The sampler sees only what the desktop shows at its own pace (P1), so a flash shorter than one sample gap can be missed: no flash seen is not proof of none. |
| P5 | **The cursor is over the label region.** `CopyFromScreen` is asked not to draw the cursor, but a window under the cursor can still receive hover styling. | The cursor is not drawn in the capture. Hover cannot fire without a mouse move; runs where the cursor sits inside the window are not detected, so keep the mouse off the window while a run is going. |
| P6 | **The first launch differs** (cold file cache, shader caches). | Run 1 is reported as cold, the rest as warm, as for PresentMon. |
| P7 | **The sampler slows the app**: one process taking screenshots in a tight loop uses a core and the GPU's copy engine. | The cost is the same for both apps. The loop is a single thread; it is stated here, not removed. |
| P8 | **The app is DPI-scaled differently from the sampler.** | The sampler is per-monitor DPI aware (as the memory runner is), reads the window's DPI, and scales the region in points to pixels. |

Resolution, stated: the loop period reported in each result (typically 2 to 4 ms for a 140x35 point region), plus up to one DWM refresh interval. Differences between apps smaller than about 10 ms are inside that and are not claims.
## What is measured, and how

| Metric | Method |
| --- | --- |
| Private working set | `Win32_PerfRawData_PerfProc_Process.WorkingSetPrivate` for the pid, read through CIM `--settle` seconds (default 8) after `Process.Start`: the same call, counter and delay as `examples/hello-floor/measure.ps1` in Rune. MB are 1 MiB, as there. Private bytes are stored beside it. |
| GPU dedicated memory | `GPU Process Memory` counter, `DedicatedUsage` for `pid_<pid>_*`, same moment. |
| Launch time (pixel sampling) | An external loop copies the screen region where the label is drawn and stops at the first sample that shows the label (P1 to P8). Needs `--pixel-bg RRGGBB --pixel-text RRGGBB` (and optionally `--pixel-region dx0,dy0,dx1,dy1`, points relative to the client centre). The only launch method that sees Rune's default CPU-first path. |
| Peak working set | `Win32_PerfRawData_PerfProc_Process.WorkingSetPeak` at the same read as the working set: the highest working set since process start, so it includes startup spikes and shared pages. It is not private; compare it only with itself. |
| Launch time | PresentMon (below); see failure 13 for its limit. From a QPC timestamp taken immediately before `Process.Start` to the display time of the first presented frame. Run 1 is reported as cold, runs 2..N as warm: median, p90 (nearest rank) and range. |
| Idle CPU | CPU time (user plus kernel) between the memory read and `--idle` seconds later (default 10), with no input, divided by the elapsed time. |
| Presents in the idle window | PresentMon, one separate run, rows with the app's pid between the two CPU readings. |
| Binary size | The exe plus every module it loaded from outside the OS folder plus every `--ship` file (fonts and assets loaded from disk, later a JS bundle). Each file is listed. Debug info is a separate `.pdb` for both apps, so the exe is already stripped; the `.pdb` is listed and not counted. |

## PresentMon

Pinned in `presentmon.lock.json`: GameTechDev/PresentMon v2.6.1, `PresentMon-2.6.1-x64.exe`, SHA-256 `809c3396…2845a`. That equals the digest GitHub shows for the release asset, and the file has a valid Authenticode signature from Intel Corporation (checked with `Get-AuthenticodeSignature`). The harness downloads it on first use into `artifacts/bench/tools/` (git-ignored) and checks the hash on every run; a mismatch deletes the file and fails the metric. It is open source, built on Windows ETW (`Microsoft-Windows-DXGI`, `DxgKrnl`, `Win32k`, `Dwm` events), the same source Windows' own tools use for present timing, so the app needs no code for it.

It needs an ETW session, which needs administrator rights or membership of "Performance Log Users". Without that the harness reports launch time and presents as `unknown (no ETW rights)` and prints the fix:

```
net localgroup "Performance Log Users" <your user> /add     (administrator shell; then sign out and in)
```

## Use

```
bun run bench -- --label rune-hello --exe C:\Users\you\src\rune\target\perf\hello.exe --profile perf `
  --expect-logical 420x400 --commit <sha> --probe-env RUNE_GPU_LOG=1
bun run bench -- --label scx-hello-window --exe build\win-release\bin\scx-hello-window.exe `
  --profile win-release --expect-logical 800x500 --ship assets\fonts\Inter-Regular.ttf
bun run bench:compare -- rune-hello scx-hello-window [--out artifacts/bench/compare.md]
```

App arguments go after `--args` (`... --args --scene on`). Results go to `artifacts/bench/<label>/`: `result.json`, `result.md`, `launch/run-N.csv` (PresentMon output) and `presents.csv`. The exit code is 1 when a guard fails; the files are still written.

`bun run bench:typecheck` type-checks this folder (the root `tsconfig.json` does not list it yet).

## Not done

- macOS: not in scope; implement `Platform` in a new folder.
- The scx Solid-on-V8 variant and the pixel/layout comparison belong to the ported scene (D-38).
- Clock locking, process affinity and `SetPriorityClass` are not changed, to keep both apps on equal, default terms.
