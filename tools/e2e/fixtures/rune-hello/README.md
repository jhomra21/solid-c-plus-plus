# Rune hello reference captures

These files are output of Rune's `examples/hello` (https://github.com/anomalyco/rune, MIT license, Copyright (c) Anomaly), at commit `9370c30d3881308676793cd5ddfd90aba18a63eb`. `tools/e2e/rune-hello.test.ts` compares `examples/rune-hello` against them (D-38, D-40). They are checked in so the test runs in CI, where Rune is not built.

They came from the Rune build that includes its headless CLI. Plain release and perf builds do not have it without the `tooling` feature:

```
cargo build --profile perf -p hello --features rune/tooling
hello.exe --snap hello-default-x1.png --tree hello-default-x1.tree.json --scale 1
hello.exe --snap hello-default-x2.png --tree hello-default-x2.tree.json --scale 2
hello.exe --snap hello-on-x1.png --tree hello-on-x1.tree.json --scale 1 --scene on
hello.exe --snap hello-on-x2.png --tree hello-on-x2.tree.json --scale 2 --scene on
```

They were captured on Windows (RTX 5070 Ti). `--snap` renders offscreen at a fixed 320x200 points, so the window and the display do not affect them. To refresh them, rebuild Rune at a new commit, run the commands above, and update the commit here.
