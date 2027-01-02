# scx-edit

The model of a text field (plans/phase-3-design.md, 4.5): its text, selection, composition and undo history, and the table of key bindings. It knows no tree, platform, GPU or font. Of the engine it uses `scx-text`, for `segment.h` and `text::Caret`, and `scx-core` through it. The lint rule `restrict-layer-includes` refuses any other include. It compiles for native and WebAssembly and gives the same states on both.

- `scx/edit/edit_state.h`: `EditState`, one field. Every call returns a `Change`: what it did to the text, the selection and the composition.
- `scx/edit/history.h`: `History`, its undo steps.
- `scx/edit/bindings.h`: `command_for(key, platform, multiline)`, the command of a key or none. The rows are in `src/bindings.inc`.

`engine/edit-cli` runs it from the command line. `tools/e2e/edit.test.ts` has the list of what can go wrong and a table for each, and `tools/tear/models/edit.tear.ts` holds random sessions against a second model in TypeScript.

## For the owner of a field

- **Offsets** are bytes of `text()`. Any number is taken: one past the end is the end, and one inside a cluster is its start.
- **Input events.** Send one when `Change::text` is set, except after `set_value` and `set_limits`. It is set whenever `seq()` rose.
- **Input methods.** When `Change::composition` is set by a call other than `ime()`, the field ended the composition itself: call `reset_composition()` of the platform.
- **Focus.** Call `set_focused`. Losing it commits the preedit and ends the undo step; a new value in a field without it puts the caret at the end.
- **Limits during a composition.** A limit that gets tighter clears the undo history, and with it the step of the selection that the preedit deleted. Cancelling the composition after that does not bring the selection back, and neither does undo.
- **Clipboard.** Copy and cut take `selected_text()`. Cut is then `insert("", Origin::kPasted)`, and paste is `insert(text, Origin::kPasted)`. `run` does nothing for the three commands.
- **Navigator.** Movement by character, line and up or down needs a layout, which the owner has. `run` finishes a composition before it asks, so the navigator must answer for `text()` as it is when it is called, and not for the layout of the last frame.
- **Keys.** In a single-line field `run` does nothing for Up, Down, a line break and a tab, so Enter is free to submit.

## What a key costs

A letter typed into a text of N bytes:

| Step | Work |
| --- | --- |
| The text, a `std::string` | moves the bytes after the caret once, with `memmove`. When the string is full it is copied once into a larger one, which the standard library makes rare |
| The caret | the clusters around it, from 64 bytes up, and one small allocation |
| The length in UTF-16 units | the letter. The length is kept, not counted |
| The undo step | appends the letter to the step that is open |

Nothing reads the whole text. Two keys cost more than a letter does. A held Backspace is one undo step, and each press puts the cluster it takes in front of what the step already holds, so it moves those bytes, at most the 1 MiB of the history. And in a long run of flags the caret's cluster depends on how many halves of flags are before it, so the caret reads back to the start of the run.

`[key-cost]` in `tools/e2e/edit.test.ts` holds it to this with 961,000 bytes, by time against one reading of the text and by the number of allocations. On the development PC (Windows, debug build) a letter takes 0.6 µs at the end and 13 µs at the start, and reading the text once 17 ms. On WebAssembly (release, Bun) it is 0.2 to 0.4 µs, 11 µs and 1.4 ms.

The library adds 23.6 KB (9.8 KB after gzip) to a WebAssembly module that already has the segmentation of `scx-text`, measured with two small release programs, with and without it.

Not for every key: a word step reads its paragraph; moving to the start or end of a paragraph reads up to there; `set_value` compares the value with the text, so an echo of the app reads both once.

Memory of one field, besides its text (at most 1 MiB):

- Undo: at most 128 steps and 1 MiB of text. The newest step stays even when it alone is larger: at most 2 MiB, one whole text replaced by another.
- A preedit: at most 64 KiB, whatever was sent, and its clauses, of which none is empty.

These count text. A string that grew by single letters can hold up to twice its length.

## Rules that are easy to miss

- Inserted text, values and preedits are cleaned: bytes that are not UTF-8 become U+FFFD as in browsers; CR LF, CR, NEL, LS and PS become a line feed, or a space in a single-line field; other ASCII controls but tab go.
- Text over a limit is cut between clusters. When nothing of it fits, the insert does nothing, and the selection stays.
- Undo joins edits in a row of one kind. Everything that moves the caret or the focus ends a step; a click where the caret already is, and an echo of the app, do not.
- Backspace right after typing takes one code point of a cluster with marks. Emoji, flags, keycaps and whatever has a variation selector go whole.
- A word step stops at the start of a word. A word boundary of UAX #29 can be inside a cluster, and then the step goes on to the cluster's edge.
- `seq` counts edits of the user and wraps around; `set_value` compares by distance.
