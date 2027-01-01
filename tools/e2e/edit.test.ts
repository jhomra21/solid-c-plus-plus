/**
 * End-to-end test of the edit model (Phase 3 M7, plans/phase-3-design.md, 4.5): the real scx::edit::EditState, driven one operation at a
 * time by scx-edit-cli, natively and built for WebAssembly.
 *
 * Ways it can fail, written before the code (D-18). Rows 1 to 14 and 10b are the design's. The rules are in
 * tools/tear/models/edit.tear.ts; how those can prove nothing is in tools/tear/README.md.
 *
 * The design's list:
 *
 *  1. A command leaves text or selection different from the reference model. [rule:edit-matches-model]
 *  2. Undo or redo loses or invents text. [rule:undo-redo-roundtrip]
 *  3. Typing does not join one undo step, or joins across a paste, a caret move, a blur or another kind of edit; or an echo of the app
 *     between two letters splits the step. [undo-grouping]
 *  4. The history passes 128 steps or 1 MiB, or drops the newest step. [history-bounds]
 *  5. The text becomes invalid UTF-8 or passes a limit. [rule:text-always-valid]
 *  6. `max_length` counts bytes or scalars. [max-length-utf16]
 *  7. The preedit enters the text. [rule:composition-never-in-text]
 *  8. A commit is not one undo step together with the selection it replaced, or a cancel leaves the deleted selection deleted with no
 *     undo step. [composition-undo]
 *  9. A value echo moves the caret or clears undo. [rule:value-echo-is-noop]
 * 10. A stale value is applied. [rule:stale-value-ignored]
 * 10b. The app's second write is ignored because its first one raised `seq`. [rule:app-write-lands]
 * 11. The caret after a transform is wrong: a change before it, after it, around it, or of everything. [caret-through-diff]
 * 12. Backspace after a combining mark, on an emoji family, a flag or a line break takes too much or too little. [backspace-units]
 * 13. A single-line field keeps a newline; NUL or another control survives; CR LF becomes two breaks. [insert-cleaning]
 * 14. A command on empty text or at an end reads outside it. [edge-commands]
 *
 * Text and limits:
 *
 * 15. A cut at a limit splits a cluster or a surrogate pair; or an insert of which nothing fits still deletes the selection.
 *     [cut-at-cluster]
 * 16. A limit lowered below the present text cuts the text behind the app's back, lets it grow, or refuses a deletion.
 *     [limits-lowered]
 * 17. Invalid UTF-8 gets into the text, or the U+FFFD that replaces a byte is longer than it and passes the limit. [invalid-utf8]
 * 18. An edit joins the text on its two sides into one cluster and the caret stays inside it. [caret-after-join]
 * 19. A read-only field takes an edit, or refuses to move the caret or the app's value. [read-only]
 *
 * Undo:
 *
 * 20. One step larger than the whole budget is dropped, or keeps older steps alive beside it. [history-large-step]
 * 21. Undo after the app replaced the text brings back what the app refused, or writes at offsets of the old text.
 *     [value-clears-history]
 *
 * Input methods:
 *
 * 22. The offsets of a preedit are past its end, inside a character or reversed; clauses overlap or are empty. [ime-wild-offsets]
 * 23. `replace_before` or `replace_after` is larger than the text or ends inside a character, or the selection is deleted as well.
 *     [ime-replacement]
 * 24. A commit with no preedit before it does not replace the selection, or an empty commit or preedit deletes it.
 *     [ime-commit-without-preedit]
 * 25. A field at its limit cuts the preedit while it is composed, or its commit passes the limit. [composition-at-limit]
 * 26. A preedit without end grows the memory. [preedit-bounded]
 * 27. A caret move, a typed letter, `set_selection`, undo, a value or `read_only` during a composition loses the preedit, leaves it at a
 *     place that has moved, or keeps it. [composition-interrupted]
 *
 * The value protocol:
 *
 * 28. One of the 13 cases of 4.5.4 that the edit model decides goes another way. [value-protocol]
 * 29. `seq` wraps around and every later value is stale. [seq-wraps]
 * 30. `Change` or `seq` says that something changed when nothing did, or the reverse, so an `input` event is lost or sent twice.
 *     [change-flags]
 *
 * Movement and commands:
 *
 * 31. The Navigator gives a caret past the end or inside a cluster, and it is taken. [navigator-wild]
 * 32. Up and Down forget their column over a short line, or keep it after another movement. [goal-column]
 * 33. In right-to-left text, Left goes right, by letter, by word or out of a selection. [right-to-left]
 * 34. Deleting by word, to the line's start or end or to the paragraph's end takes the wrong range, or does not take the break at the
 *     end. [delete-ranges]
 * 35. Transpose splits a cluster, crosses a line break or works at the start of the text. [transpose]
 * 36. A key has the wrong command, or one that it should leave to the app: Up in a single-line field, a letter with Alt. [key-bindings]
 * 37. Two rows of the table are for one key, so the order of the rows decides. [bindings-unique]
 *
 * All of it:
 *
 * 38. A letter in a text of 1 MiB copies or reads all of it. [key-cost]
 * 39. Native and WebAssembly give different results. [hosts-agree]
 * 40. The test program takes an operation it does not know, or a wrong member, and a test passes that tested nothing. [host-refuses]
 *
 * That no file of the library includes the tree, the platform layer or the GPU is the lint rule `restrict-layer-includes`.
 */
export {};
