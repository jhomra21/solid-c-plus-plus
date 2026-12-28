# tools/ref: the picture cap (D-64, tear T5)

A picture from one adapter, backend or machine may differ from another's by at most a per-channel cap, with no pixel over it. This folder holds the three shared pieces (the adapter key, the cap comparison, `caps.json`) and the measurement behind the caps. The CPU reference renderer (D-64, later) reuses them; it is not built.

## Ways this can fail

Written before the code (D-18). The name in brackets is the check that proves the row; "goldens" is `tools/e2e/goldens.test.ts`.

| # | How it can go wrong | Check |
| --- | --- | --- |
| 1 | The adapter key is wrong, so another adapter's cap is used. [key-read] | goldens `[adapter-key]`: the key is read from the run's own adapter line and the shader cache's `key.txt` of that run (backend, vendor id); a line or a `key.txt` that is missing or does not match is an error, never a default. Cases with recorded lines. |
| 2 | A fallback to WARP is reported as hardware (hosted Windows says `integrated`). [warp-is-software] | goldens `[adapter-key]`: vendor 0x1414, device 0x8c is `software` whatever the line says. `measure.ts` fails when the adapter is not the one asked for. |
| 3 | An adapter with no row passes without anyone knowing. [no-row-said] | goldens `[caps-file]`: the lookup says it used the ceiling; `expectGolden` prints it. |
| 4 | A cap above 2 gets into the file. [ceiling] | goldens `[caps-file]`: loading `caps.json` fails on any cap above 2; a case with 3. |
| 5 | The rule is an average or a share. [zero-over] | goldens `[tolerance]`: one pixel one level over the cap fails; a delta equal to the cap on every pixel passes. |
| 6 | Two pictures of different sizes are compared over their common part. [sizes] | goldens `[tolerance]`: different sizes fail. |
| 7 | The rule is too loose to see a real bug. [real-bug] | goldens `[real-bug]`: the `translate-half-pixel` plant and one single altered pixel both fail the golden check. |
| 8 | A failure does not say how bad it is. [delta-said] | goldens `[real-bug]`: the message has the picture, the adapter, the cap, the worst delta, where it is and the count. |
| 9 | The shared comparison changes what the tear rules do. [tear-same] | `test:props:pictures` and `test:tear:plant`; `compare` in `shots.ts` keeps cap 0 and `compareMoved` keeps `MOVED_CAP` 2. |
| 10 | An update of goldens hides a change. [update-said] | `expectGolden` prints the delta of every golden it rewrites, and refuses to write one from a software adapter. The PNG diff is still reviewed in git. |
| 11 | An empty or truncated corpus file passes. [file-whole] | goldens `[corpus-file]`: the reader refuses zero apps, a cut file, a changed byte and a picture of the wrong length. |
| 12 | Corpus files of different generators or commits are compared. [same-corpus] | `measure.ts --against`: the drawing sources' hash and each app's spec hash must be equal; a dirty drawing source is refused. goldens `[corpus-file]` cases. |
| 13 | The corpus is blank or one adapter draws part of it. [all-drawn] | `measure.ts`: every child's adapter line must equal the first; the file holds every app; the share of blank pictures is printed and must be under half. |
| 14 | A difference over 2 is lost among 2,000 apps. [findings-kept] | `measure.ts --against` writes the app's spec, both pictures and the pixel for each, and exits 1. |
