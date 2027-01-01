/**
 * End-to-end test of text that wraps in the tree (Phase 3 M2, plans/phase-3-design.md, 4.1.6 and 4.8.1): real op buffers and real Solid
 * apps are laid out and painted by the engine's own executables.
 *
 * Ways it can fail, written before the code (D-18). Rows 1 to 11 are the design's table, in its order. Rows that the design holds by a
 * generated tear rule over the new props have a case over fixed trees here first; the generators come with the second stage of M2, and
 * the rule's name is given in words until then.
 *
 *  1. Text that wraps is marked fixed-measure, so Yoga keeps the height of another width. [fixed-measure-on-wrap]
 *  2. The measure function is not pure: what was measured before changes the answer, and Yoga's exact cache keeps a stale size.
 *     [edited-equals-fresh] (tear rule: measure-is-pure)
 *  3. Measure and paint break a text in different places, because points and pixels round differently: at scale 1, 1.25, 1.5 or 2 the
 *     painted lines are not those of a direct layout at the box's width, or a box as wide as its text wraps the last word.
 *     [measure-paint-agree]
 *  4. A Phase 2 picture changes because text wraps by default. [phase2-goldens-hold]
 *  5. A change of text_align or text_overflow runs a Yoga pass. [align-does-not-relayout]
 *  6. Lines outside the clip or the window are painted, or a line that can be seen is left out. [lines-culled]
 *  7. Ink outside its line (tall marks) is culled with the line, or is not damaged when it goes. [ink-bounds-damage]
 *  8. After a change of width, what is painted again differs from a full paint. [width-change-damage] (tear rule: retained-equals-full)
 *  9. The C++ builder and Solid give different trees for the same props, or a prop is refused, ignored or not in the dump.
 *     [builder-and-solid-agree]
 * 10. Text in a row does not wrap at the parent's width, or wraps there although flex_shrink 0 says it keeps its own.
 *     [wraps-at-parent-width]
 * 11. Text that fits costs more than it did: a measure call that hashes the text, a frame without changes that shapes, looks texts up by
 *     their bytes or allocates. [unchanged-text-is-free] (the times are P7's)
 *
 * Found while planning the code:
 *
 * 12. A change of scale moves a box, breaks lines in other places, or keeps quads or lines made for the old size.
 *     [scale-keeps-lines]
 * 13. A width of 0, less than 0 or NaN from Yoga, or one past the integers, gives a size that is not finite, no line, or an endless loop.
 *     [odd-widths]
 * 14. A text changes while its box does not: the old lines stay, or the change is not damaged. [text-changes-in-same-box]
 * 15. max_lines or text_overflow changes alone: the old lines stay, the box keeps its height, or the ellipsis is missing.
 *     [cap-changes-alone]
 * 16. Hundreds of texts resized together are shaped again in each frame, or the widths passed by push out what is on the screen.
 *     [resize-shapes-nothing]
 * 17. Text in an absolute box wraps at the wrong width: between left and right, with a width, or with neither. [absolute-wraps]
 * 18. Under a scale, a mirror or a squash, lines break where they did not without it, are aligned in the wrong box, or are culled.
 *     [transform-keeps-lines]
 * 19. A pointer to a layout is read after begin_frame, which ended its life: a layout made by measure is used by paint, or one from the
 *     frame before. [layout-pointer-life] (run with the address sanitizer)
 * 20. The atlas fills in the middle of a text: lines painted before that point show other glyphs' pixels, or the second try stops.
 *     [atlas-full-mid-text]
 * 21. A box narrower than the ellipsis, or than one letter, gets a measured width past the one it was offered. [narrower-than-ellipsis]
 * 22. text_wrap changes on a live node and the mark does not follow: a text that no longer wraps keeps its height, or one that starts to
 *     wrap is still fixed. [wrap-toggles]
 * 23. text_overflow changes the measured size although it is not a layout prop, so a box depends on which of two changes came first.
 *     [overflow-keeps-box]
 * 24. The height is not the number of lines times the line height: with a line height that is no whole pixel, lines drift out of the box.
 *     [lines-stay-in-box]
 * 25. Padding on a text counts as room for its lines. [padding-narrows-lines]
 * 26. Two texts with the same content and other boxes take each other's lines. [same-text-two-widths]
 * 27. A node keeps the layout of a text, width, alignment or size that it no longer has: after a rollback, a slot used again, or a
 *     change of a text node deep in it. [refs-follow-changes]
 * 28. A right-to-left text starts at the left edge of its box, or start and end do not follow direction. [direction-in-tree]
 * 29. A hard break in a text gives one line in the tree, or none that text_wrap none keeps. [hard-breaks-in-tree]
 * 30. A prop of text on a view is taken, or a value out of its range reaches the engine. [wrong-props-refused]
 * 31. WebAssembly wraps in other places than native. [wrap-matches-wasm]
 * 32. A text partly off the screen, or in a subtree moved by a live slot, is culled by the width of one line, or is shaped although no
 *     part of it can be seen. [culling-knows-lines]
 */
export {};
