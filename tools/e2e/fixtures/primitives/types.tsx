import { Pressable, Text, View } from "@scx/primitives";
import { type } from "@scx/tokens";

/**
 * A typecheck-only fixture (it is never bundled): the primitives take the element's own props and
 * refuse accessibility and motion props (plans/phase-2-design.md P13). Each // @ts-expect-error line
 * must be an error, or `bun run typecheck` fails on the unused directive.
 */

export const accepted = [
  <View key="a" style={{ size: [1, 2] }} ref={() => undefined} />,
  <Text key="b" style={{ font: type.title }}>{1}</Text>,
  <Pressable key="c" disabled onPress={() => undefined} style={{ center: true }} />,
  <Text key="d" style={{ font: { ...type.body } }}>hello</Text>,
];

export const refused = [
  // @ts-expect-error no role prop before Phase 5
  <View role="button" />,
  // @ts-expect-error no label prop before Phase 5
  <Text label="x" />,
  // @ts-expect-error no checked prop before Phase 5
  <Pressable checked />,
  // @ts-expect-error no motion prop before Phase 2 M8
  <View motion="snappy" />,
  // @ts-expect-error no focusable prop before Phase 5
  <Pressable focusable />,
  // @ts-expect-error a View has no onPress: Pressable does
  <View onPress={() => undefined} />,
  // @ts-expect-error disabled is Pressable's
  <View disabled />,
  // @ts-expect-error a style is an object, never a CSS string
  <View style="width: 3px" />,
];
