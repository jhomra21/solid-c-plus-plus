/**
 * End-to-end test of the carets, hits and selection rectangles of a layout (Phase 3 M1, plans/phase-3-design.md, 4.1.3, 4.4.1 and
 * 4.4.2): the real scx-text-lab-cli asks Layout for them and prints what it gave, natively and built for WebAssembly.
 *
 * Ways it can fail, written before the code (D-18). The generated rules over the same calls are in
 * tools/tear/props/text-layout.prop.test.ts; how those can fail is in tools/tear/README.md.
 *
 * Caret stops:
 *
 *  1. A cluster holds a caret: inside a letter and its marks, a joined emoji, a flag, a conjunct or CR LF. [rule:caret-on-boundary]
 *     [stops-skip-clusters]
 *  2. A cluster edge has no stop, so the caret jumps over a letter; or the stops of a line are not in order of x. [stops-at-every-edge]
 *  3. A ligature has stops at its ends only, or its letters get places outside it or in the wrong order. [stops-inside-ligature]
 *  4. At a direction boundary one offset has one stop and not two, the two have the wrong affinity, or a neighbour's stop at the same
 *     place is merged although its offset differs. [split-caret]
 *  5. The glyphs and the stops disagree: a stop is not where its letter's glyph starts, so the caret stands inside a letter.
 *     [stops-match-glyphs]
 *  6. White space that hangs has no stops, or they are on the wrong side in a right-to-left line. [stops-in-hanging-space]
 *  7. An empty line, the line after a final hard break, the empty text or a text of controls without glyphs has no stop, or it is not
 *     at the side its paragraph starts on. [stops-of-empty-lines]
 *  8. A line cut by an ellipsis has stops for the text that is not shown, or for the ellipsis. [stops-of-cut-lines]
 *  9. The stops of an aligned line, or of a line after the first, are relative to the line and not to the layout.
 *     [stops-follow-alignment]
 *
 * Carets:
 *
 * 10. At a soft wrap the two affinities of the offset give one line: the caret cannot be at the end of a line, or not at the start of
 *     the next. After a hard break the upstream affinity gives the line before the break. [affinity-at-soft-wrap]
 * 11. An offset inside a cluster or a code point, inside CR LF, past the end, or in text that is left out gives a caret between
 *     boundaries, no line, or a read past the end. [wild-offsets]
 * 12. caret_rect is not as high as its line, is at the wrong line, or has no width. [caret-rect]
 *
 * Hits:
 *
 * 13. A hit left, right, above or below the text is not on the nearest line and stop, or the largest and smallest coordinates
 *     overflow. [hit-outside]
 * 14. A hit in the middle of a letter goes to the wrong edge, in either direction, or a place exactly between two stops depends on the
 *     order of the list. [hit-nearest-edge]
 * 15. Hitting a caret's own rectangle gives a caret at another place. [hit-is-at-caret]
 *
 * Selection rectangles:
 *
 * 16. A selection over several lines misses a line, or covers white space or alignment beside the text. [selection-over-lines]
 * 17. Across a direction boundary a contiguous byte range is one rectangle that covers text outside it, or has rectangles that
 *     overlap, touch without being joined, or leave a letter out. [selection-over-bidi]
 * 18. An empty range gives a rectangle, a reversed range gives nothing, or an end inside a cluster cuts it. [selection-edges]
 * 19. Two ranges that meet overlap, or leave a gap between them. [selection-parts-meet]
 *
 * All of them:
 *
 * 20. A call after the shape was evicted gives other numbers, or keeps memory over the budget. [carets-after-eviction]
 * 21. A caret in a long text costs a pass over the whole text, by lines or by paragraphs. [caret-cost]
 * 22. Asking for a caret changes the layout, its glyphs, or what a later layout call answers. [carets-change-nothing]
 *
 * segment.h and the libraries:
 *
 * 23. A word or cluster step in a long text reads or copies all of it, and not its paragraph only. [segment-cost]
 * 24. Paragraphs found backward from an offset are not the ones found from the start of the text (CR LF cut in half, a hard break of two
 *     or three bytes, an offset at the very end). [segment-paragraphs]
 * 25. The reference for the bidirectional algorithm is wrong, so the rule that compares with it proves nothing. [bidi-reference-proven]
 * 26. The engine gives another order than the Unicode conformance data. [bidi-conformance]
 * 27. Line, cluster or word boundaries differ from the conformance data of libunibreak's Unicode version and nobody knows where.
 *     [break-conformance]
 * 28. The checked-in tables made from the data files are not what the pinned files give. [unicode-data-current]
 */
export {};
