import { ENUMS, Prop } from "../../../schema/generated/schema.ts";

/** A color: "#rrggbb", "#rrggbbaa", or the packed 0xRRGGBBAA number. */
export type Color = `#${string}` | number;

type Enum<Name extends keyof typeof ENUMS> = (typeof ENUMS)[Name][number];

/**
 * Every layout and paint prop of schema/props.json except `key`, which is a prop of the element.
 * Numbers are logical points; the names are the schema's. A style is this typed object, never a CSS
 * string.
 */
export type Style = {
  width?: number;
  height?: number;
  widthPercent?: number;
  heightPercent?: number;
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
  flexDirection?: Enum<"flexDirection">;
  flexGrow?: number;
  flexShrink?: number;
  flexBasis?: number;
  gap?: number;
  padding?: number;
  paddingLeft?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  margin?: number;
  marginLeft?: number;
  marginTop?: number;
  marginRight?: number;
  marginBottom?: number;
  alignItems?: Enum<"alignItems">;
  alignSelf?: Enum<"alignSelf">;
  justifyContent?: Enum<"justifyContent">;
  positionType?: Enum<"positionType">;
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  fill?: Color;
  radius?: number;
  textColor?: Color;
  fontSize?: number;
  fontWeight?: number;
  lineHeight?: number;
  translateX?: number;
  translateY?: number;
  fillLevel?: number;
  borderWidth?: number;
  borderColor?: Color;
  radiusTopLeft?: number;
  radiusTopRight?: number;
  radiusBottomRight?: number;
  radiusBottomLeft?: number;
  gradientTo?: Color;
  gradientAngle?: number;
  gradientFromStop?: number;
  gradientToStop?: number;
  shadowColor?: Color;
  shadowX?: number;
  shadowY?: number;
  shadowBlur?: number;
  shadowSpread?: number;
  opacity?: number;
  /** Clips what is drawn inside the box (descendants, and a text element's own glyphs) to it. */
  clip?: boolean;
  /** Scale about the origin, both axes; scaleX and scaleY override it per axis. */
  scale?: number;
  scaleX?: number;
  scaleY?: number;
  /** The scale's fixed point as fractions of the box; default 0.5. */
  originX?: number;
  originY?: number;
};

/** Fails to compile when the schema gains a prop that Style does not have. */
type MissingFromStyle = Exclude<keyof typeof Prop, "key" | keyof Style>;

export const styleCoversSchema: [MissingFromStyle] extends [never] ? true : never = true;
