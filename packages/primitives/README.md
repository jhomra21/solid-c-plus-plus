# @scx/primitives

`View`, `Text` and `Pressable`: thin Solid components over the two intrinsics (`<view>`, `<text>`). The tree has exactly the nodes an app names, with no wrapper node around them, so a Solid app built from them has the same tree as the C++ builder's.

```tsx
import { Pressable, Text, View } from "@scx/primitives";
import * as tok from "@scx/tokens";

<View key="page" style={{ wFull: true, hFull: true, center: true, fill: tok.theme.dark.bg }}>
  <Text key="title" style={{ font: tok.type.title, color: tok.theme.dark.text }}>Lights off</Text>
  <Pressable key="switch" style={{ size: [38, 22], radius: 11 }} onPress={() => setOn(!on())} />
</View>;
```

| Component | Element | Props |
| --- | --- | --- |
| `View` | `view` | `key`, `style`, `ref`, `children` |
| `Text` | `text` | the same; the children are the text (a string, a number or a signal of them: one text node, changed in place) |
| `Pressable` | `view` | the same, `onPress`, `disabled` |

**`disabled`.** A Pressable always listens, so toggling `disabled` writes no op and the engine's event mask never changes. `disabled` is read when the press arrives: the handler does not run, and the press stays on that node, so an enabled ancestor does not get it.

**What is not here.** There are no accessibility props (`role`, `label`, `checked`, `focusable`) and no motion prop: the schema has none before Phase 5 and M8 (plans/phase-2-design.md P13), and the types refuse them (`tools/e2e/fixtures/primitives/types.tsx`). They arrive with the schema.

An app bundle contains the primitives it imports and imports `@scx/solid` from the global the runtime script sets, so the renderer and Solid exist once (`tools/e2e/primitives.test.ts` counts). Tests: `tools/e2e/primitives.test.ts`, `tools/e2e/hello-solid.test.ts`.
