/**
 * End-to-end test of paragraph layout (Phase 3 M1, plans/phase-3-design.md, 4.1): the real scx-text-lab-cli lays out a list of texts and
 * prints what FontEngine::layout and FontEngine::measure gave, natively and built for WebAssembly.
 *
 * Ways it can fail, written before the code (D-18). Rows 1 to 16 are the design's table, in its order. Where the design holds a row by a
 * generated tear rule, the row has a case over fixed texts here first, and the rule's name is given in words; the rule is added with its
 * planted bug in the second stage of M1.
 *
 *  1. A Latin line shapes differently from Phase 2: other glyphs, positions or atlas places than shape() gives, at any size or scale.
 *     [latin-unchanged]
 *  2. A line is wider than the wrap width although it holds more than one cluster. [lines-fit-width] (tear rule: wrap-fits)
 *  3. Text is lost or repeated at a line break: the lines' byte ranges do not cover the text once, in order. [lines-cover-text]
 *     (tear rule: wrap-covers)
 *  4. A hard break is ignored, in any of its forms, or a break at the end of the text gives no empty last line [hard-breaks], or CR LF
 *     gives two lines [crlf-is-one-break]. (tear rule: mandatory-breaks-hold)
 *  5. A word longer than the line overflows, is broken inside a cluster, or is broken although it fits on a line of its own.
 *     [long-word-breaks-at-clusters]
 *  6. Trailing white space starts a line, pushes a word down, counts toward the width, or makes a line of its own.
 *     [trailing-space-hangs]
 *  7. The visual order of a line with both directions is wrong: levels, the reset of trailing white space, or numbers.
 *     [bidi-visual-order] (tear rule: bidi-levels-match-reference)
 *  8. Arabic loses its joining forms at the edge of a run, of a shaped chunk or of a line. [arabic-joins-across-runs]
 *  9. A cluster is split between two faces, because its mark is missing from the face of its letter. [cluster-one-face]
 * 10. Breaking cached shapes at another width differs from a fresh layout in any number. [rebreak-equals-fresh]
 *     (tear rule: relayout-equals-fresh)
 * 11. The cache answers with a layout made for another width, line height, line cap, wrap, alignment, overflow, size, weight or
 *     direction, or measure() says another size than layout(). [cache-key-complete] [measure-equals-layout]
 *     (tear rules: width-monotone, measure-is-pure)
 * 12. A line with an ellipsis is wider than the box, cuts a cluster, is missing where text was left out, or is there where none was.
 *     [ellipsis-fits]
 * 13. Empty text, only spaces, only a newline, a zero width, one line with wrapping: an undefined size or a crash. [degenerate-inputs]
 * 14. Text over 1 MiB is laid out whole, or cut inside a cluster [text-cap]. A paragraph over 65,536 bytes is shaped in one call, is cut
 *     inside a cluster, or changes at the cut [paragraph-chunks].
 * 15. WebAssembly lays out differently from native. [layout-matches-wasm] (tear rule: layout-identical-across-hosts)
 * 16. An entry in use is evicted in the frame that uses it, so a layout handed out earlier in the frame points at freed memory.
 *     [cache-keeps-used], a case of tools/e2e/text-cache.test.ts
 *
 * Found while planning the code:
 *
 * 17. A cache hit copies the text, builds a key or allocates in any other way, by text or by LayoutRef, for one paragraph or several.
 *     [hit-allocates-nothing]
 * 18. A line entry dies with its shape entry, so measuring a text shapes it again; or it stays, and the lines painted from the shape
 *     made again differ. [line-entry-outlives-shape]
 * 19. The levels are bounded one by one, so together with the lines of shape() they pass the one budget; or what a frame was allowed to
 *     keep over it is never given back. [one-budget]
 * 20. A LayoutRef answers for another style or line spec, after its entry was evicted, or after reset_text(). [stale-layout-ref]
 * 21. The atlas is emptied and a line's quads still point at the old places. [quads-after-atlas-reset]
 * 22. ink_bounds() is smaller than what the glyphs cover, so culling drops ink that is on screen (marks stacked far out of the line).
 *     [ink-covers-glyphs]
 * 23. The base direction is taken from the whole text and not from each paragraph, a set direction is ignored, or start and end do not
 *     follow it. [base-direction]
 * 24. A line is aligned in the wrong box: trailing white space counts, one line per paragraph is aligned in its own width and not in
 *     that of the widest line, or a line wider than the box loses its start. [alignment]
 * 25. A fallback face changes the height of its line, or a set line height is not split above and below as paint does today.
 *     [line-height]
 * 26. A joiner, variation selector or other ignorable code point that a face has no glyph for pushes its cluster into another face.
 *     [ignorables-keep-face]
 * 27. A cluster with emoji presentation is not tried on the emoji face first, one with U+FE0E is, or a digit is taken for an emoji.
 *     [emoji-face-first]
 * 28. emoji_data.inc is not what the pinned emoji-data.txt gives. [emoji-data-current]
 * 29. Shaping or breaking reads the machine's locale. [locale-changes-nothing]
 * 30. Hostile text crashes, reads past an end, or takes time that grows with the square of its length: isolates never closed (each
 *     first-strong isolate makes SheenBidi scan to its end), embeddings nested past the limit, one combining mark 100,000 times, a script
 *     change at every letter, NUL and the other controls, U+001C to U+001E (paragraph separators to UAX #9 and not to UAX #14).
 *     [hostile-text]
 * 31. wrap none breaks a line at the width, ignores a hard break, or does not truncate with an ellipsis. [no-wrap]
 * 32. max_lines counts lines per paragraph and not for the whole text, or the last line kept at the end of a paragraph shows no sign
 *     that more text follows. [max-lines-across-paragraphs]
 * 33. An edit of one paragraph shapes the others again. [edit-shapes-one-paragraph]
 * 34. segment.h gives an offset inside a cluster, never moves on, goes past an end, or counts UTF-16 wrong for astral characters.
 *     [segment-boundaries]
 * 35. A glyph that is larger than the atlas, or that no longer fits, stops the line instead of being left out. [glyph-too-large]
 * 36. Sizes and widths at the ends of their types overflow: a huge pixel size, a negative width, a line cap of one and the largest.
 *     [extreme-numbers]
 * 37. A bad command line or request list is taken for a run. [usage]
 */
export {};
