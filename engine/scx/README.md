# scx (the runner)

`scx::run(AppSpec<State>, argc, argv)` in `scx/scx.h` is the one entry point of a C++ app (D-57, Phase 1 M1). It parses the flags, starts the GPU first (D-42), and then either runs the windowed frame loop or renders headless. `scx/frame_renderer.h` (`scx-frame`, `scx::FrameRenderer`) is the frame pipeline: layout, paint, atlas upload and render for one `tree::Document`. It moved here from `scx-headless`, because windowed and offscreen frames both use it and the WASM build links it without the runner.

```cpp
struct State { bool on = false; };

int main(int argc, char** argv) {
  return scx::run(scx::AppSpec<State>("hello")
                      .size(320, 200)                       // --snap size, and the window's unless set below
                      .window_size(420, 400)
                      .background(kBackground)
                      .font("Inter-SemiBold.ttf", 600)      // a file in assets/fonts (or --font-dir)
                      .view(view)                           // tree::Element(const State&), called once in M1
                      .scene("off", [](State& s) { s.on = false; })
                      .scene("on", [](State& s) { s.on = true; }),
                  argc, argv);
}
```

A scene is a named change to the initial state, applied before the view runs. The first scene is the default. M1 has no state changes after that: M4 adds `Cx<State>`, handlers and the reconciler, and the view will then be called again.

## Flags

| Flag | Meaning |
| --- | --- |
| `--snap out.png` | Render offscreen and write a PNG of the device size. No window. |
| `--tree out.json` | Lay the tree out and write the dump (`schema/generated/tree-dump.schema.json`). No window and no GPU unless `--snap` is also given. |
| `--hit x,y` | Lay the tree out, find the topmost node at the point (window logical points, two finite numbers) and print one line, `{"type":"hit","x":..,"y":..,"key":"name"|null,"id":N|null}`. No window and no GPU unless `--snap` is also given; no events are dispatched. `key` is null when nothing is hit or the node has no key. |
| `--scene NAME` | The scene to build. Works headless and windowed. |
| `--size WxH` | Logical size in points, two positive whole numbers. Default: the app's size (headless) or the window size. |
| `--scale S` | Device pixels per point, a number above 0 and at most 8. Default 1 headless; the display's in a window. |
| `--list-scenes` | Print the scene names, one per line, and exit 0. |
| `--font-dir DIR` | Where the app's font files are. Default: `assets/fonts` of this checkout, as compiled in. |
| `--title TEXT` | Windowed: the window title. |
| `--frames N`, `--exit-after-ms N` | Windowed, for tests: close after N frames, or after N milliseconds. |
| `--log-frames` | Windowed: one JSON line on stdout per frame drawn. |
| `--window-snap out.png` | Windowed, for tests: write the first frame as presented, then exit. |
| `--show early\|late` | Windowed: show the window at creation, or (default) after its first frame (D-42). |

A flag that takes a value takes the next argument; a value that starts with `--` is a missing value. A repeated flag: the last one wins. `--flag=value` is not accepted.

`SCX_GPU_ADAPTER=warp|none`, `SCX_GPU_BACKEND` and `SCX_TRACE_STARTUP=1` work as in `engine/gpu` and `engine/core`. `SCX_GPU_ADAPTER=none` makes the adapter request fail, which is how the E2E test covers "no GPU adapter" on a machine that has one.

## Exit codes and the failure list

Exit 0 is success. Exit 1 is a failure while running (a font that will not load, a scene the tree refused, a GPU error). Exit 2 is a request the runner cannot honor, found before any work: it prints **one line** to stderr, `<app name>: <message>`, and no output file is created or touched.

Written before the code (D-18). Each is a case in `tools/e2e/hello.test.ts`:

| # | Failure | Exit | Message names |
| --- | --- | --- | --- |
| 1 | Unknown flag (`--bogus`, or `--size=1x1`) | 2 | the flag |
| 2 | A flag with no value after it, or a value that starts with `--` | 2 | the flag |
| 3 | Unknown scene | 2 | the scene, and the scenes there are |
| 4 | `--size` that is not `WxH` of positive whole numbers, is zero (`0x100`), or is huge (a device side above 16384 pixels, size times scale) | 2 | `--size` and the limit |
| 5 | `--scale` that is not a number, is not finite, is 0 or negative, or is above 8 | 2 | `--scale` |
| 6 | An output path (`--snap`, `--tree`, `--window-snap`) that cannot be written: a parent that is a file, a directory, an empty path, or no permission | 2 | the path |
| 7 | `--snap` and no GPU adapter (`SCX_GPU_ADAPTER=none`) | 2 | `--snap` and the adapter message |
| 8 | A windowed-only flag (`--frames`, `--exit-after-ms`, `--log-frames`, `--window-snap`, `--show`, `--title`) together with `--snap`, `--tree`, `--hit` or `--list-scenes`; or `--scale` with none of `--snap`, `--tree`, `--hit` and `--list-scenes` | 2 | both flags |
| 9 | `--font-dir` that is not a directory | 2 | the path |
| 10 | `--frames` or `--exit-after-ms` that is not a positive whole number | 2 | the flag |
| 11 | `--hit` that is not `x,y` (one number, three numbers, text, `nan`, `inf`) | 2 | `--hit` |

Not exit 2, and covered elsewhere: a font file missing from a valid directory (1), a scene the decoder refuses (1), a GPU validation error (1). Failure 6 is checked before rendering, by opening the file for append and removing it again when it did not exist. A write that fails later (disk full) is exit 1.

`--tree` and `--hit` alone never create a GPU device, so it works with no adapter.

## Startup (D-42, D-55)

`run` starts `gpu::RendererStart` first, loads the font while the worker runs, creates the window hidden, joins the worker, builds the scene and draws the first frame, then shows the window. `SCX_TRACE_STARTUP=1` prints these marks, in order: `main`, `font_loaded`, `window_created`, `renderer_created`, `scene_built`, `loop_entered`, `first_frame_callback`, `frame_begin`, `layout_done`, `paint_done`, `acquire_begin`, `acquire_end`, `frame_acquired`, `submit_begin`, `gpu_submitted`, `present_begin`, `present_returned`, `show_begin`, `show_end`, `first_frame_done`. They split the span D-55 left unexplained, between `scene_built` and the first frame. The Mac measurement is a separate step.
