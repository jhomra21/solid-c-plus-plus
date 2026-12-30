#include "shaders.h"

#include <initializer_list>
#include <string>

#include "scx/gpu/instance.h"

namespace scx::gpu {

namespace {

// Both shaders draw instances as two triangles generated from the vertex index. Each instance's
// WGSL struct comes from instance.h, which is generated from the same JSON as the C++ struct the
// renderer uploads, so the two cannot disagree. Colors in the instance are straight alpha; the
// fragment shaders multiply by alpha once and return premultiplied color, matching the pipelines'
// One / OneMinusSrcAlpha blend (D-31).
constexpr std::string_view kCommon = R"(
struct Globals {
  viewport: vec2f,
  padding: vec2f,
}

@group(0) @binding(0) var<uniform> globals: Globals;

fn corner(index: u32) -> vec2f {
  var corners = array<vec2f, 6>(
      vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0),
      vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0));
  return corners[index];
}

// Signed distance to a rounded box centered on the origin. radii: top left, top right, bottom
// right, bottom left. Each radius is clamped to half the smaller side, so a radius that is too big
// gives a pill or a circle and never a seam.
fn rounded_distance(p: vec2f, hs: vec2f, radii: vec4f) -> f32 {
  let top = select(radii.x, radii.y, p.x > 0.0);
  let bottom = select(radii.w, radii.z, p.x > 0.0);
  let r = min(select(top, bottom, p.y > 0.0), min(hs.x, hs.y));
  let q = abs(p) - hs + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

fn edge_coverage(d: f32) -> f32 {
  return clamp(0.5 - d, 0.0, 1.0);
}

// Coverage of the clip rectangle (rect x, y, w, h and one corner radius) at a fragment position.
fn clip_coverage(position: vec2f, clip: vec4f, radius: f32) -> f32 {
  let clip_half = clip.zw * 0.5;
  return edge_coverage(rounded_distance(position - clip.xy - clip_half, clip_half, vec4f(radius)));
}

fn to_clip(pixel: vec2f) -> vec4f {
  let ndc = vec2f(pixel.x / globals.viewport.x * 2.0 - 1.0,
                  1.0 - pixel.y / globals.viewport.y * 2.0);
  return vec4f(ndc, 0.0, 1.0);
}
)";

constexpr std::string_view kRect = R"(
struct VertexOut {
  @builtin(position) position: vec4f,
  // The box's center and half size. The fragment takes its offset from the center out of its own
  // position: an interpolated offset is not exact, and a hard gradient stop shows the difference.
  @location(0) @interpolate(flat) box: vec4f,
  @location(1) @interpolate(flat) radii: vec4f,
  @location(2) @interpolate(flat) gradient: vec4f,
  @location(3) @interpolate(flat) clip: vec4f,
  @location(4) @interpolate(flat) fill: vec4f,
  @location(5) @interpolate(flat) fill_to: vec4f,
  @location(6) @interpolate(flat) border_color: vec4f,
  // border_width, opacity, blur, clip_radius
  @location(7) @interpolate(flat) params: vec4f,
  @location(8) @interpolate(flat) flags: u32,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32, instance: Instance) -> VertexOut {
  let hs = instance.rect.zw * 0.5;
  // The quad is grown by one pixel so the antialiased edge is not clipped; a blurred shadow grows
  // by three sigma, where the Gaussian is below 0.2 percent.
  let is_shadow = (instance.flags & FLAG_SHADOW) != 0u;
  let grow = select(1.0, 1.0 + 3.0 * instance.blur, is_shadow);
  let local = (corner(index) * 2.0 - 1.0) * (hs + vec2f(grow));
  var out: VertexOut;
  let center = instance.rect.xy + hs;
  out.position = to_clip(center + local);
  out.box = vec4f(center, hs);
  out.radii = instance.radii;
  out.gradient = instance.gradient;
  out.clip = instance.clip;
  out.fill = instance.fill;
  out.fill_to = instance.fill_to;
  out.border_color = instance.border_color;
  out.params = vec4f(instance.border_width, instance.opacity, instance.blur, instance.clip_radius);
  out.flags = instance.flags;
  return out;
}

fn premultiply(color: vec4f) -> vec4f {
  return vec4f(color.rgb * color.a, color.a);
}

// Abramowitz and Stegun 7.1.26, absolute error below 1.5e-7.
fn erf_approx(x: f32) -> f32 {
  let a = abs(x);
  let t = 1.0 / (1.0 + 0.3275911 * a);
  let poly = ((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592;
  return sign(x) * (1.0 - poly * t * exp(-a * a));
}

// A box's shadow: the Gaussian-blurred edge of the box, taken along the distance to it. Exact for
// a straight edge, an approximation near corners and for boxes smaller than the blur. Blur 0 is
// the box's own antialiased edge.
fn shadow_coverage(d: f32, sigma: f32) -> f32 {
  if (sigma <= 0.0) {
    return edge_coverage(d);
  }
  return 0.5 - 0.5 * erf_approx(d / (sigma * 1.41421356));
}

// The gradient's color at the pixel, premultiplied so a transparent stop does not tint.
fn gradient_color(in: VertexOut, local: vec2f) -> vec4f {
  let dir = in.gradient.xy;
  let hs = in.box.zw;
  let length_along = max(2.0 * (abs(dir.x) * hs.x + abs(dir.y) * hs.y), 0.0001);
  let position = 0.5 + dot(local, dir) / length_along;
  let span = in.gradient.w - in.gradient.z;
  // Equal stops are a hard edge: no division by a span that is not there.
  let soft = clamp((position - in.gradient.z) / max(span, 0.000001), 0.0, 1.0);
  let t = select(step(in.gradient.z, position), soft, span > 0.000001);
  return mix(premultiply(in.fill), premultiply(in.fill_to), t);
}

fn box_color(in: VertexOut, local: vec2f) -> vec4f {
  let hs = in.box.zw;
  let cov_outer = edge_coverage(rounded_distance(local, hs, in.radii));
  var fill = premultiply(in.fill);
  if ((in.flags & FLAG_GRADIENT) != 0u) {
    fill = gradient_color(in, local);
  }
  let border_width = min(in.params.x, min(hs.x, hs.y));
  if (border_width <= 0.0) {
    return fill * cov_outer;
  }
  // The border is the ring between the outer edge and an edge pulled in by its width. An inner
  // box with no extent has no coverage, so a border as wide as half the box is solid.
  let inner_half = hs - vec2f(border_width);
  let inner_radii = max(in.radii - vec4f(border_width), vec4f(0.0));
  let inside = min(inner_half.x, inner_half.y) > 0.0;
  let cov_inner = select(0.0, edge_coverage(rounded_distance(local, inner_half, inner_radii)), inside);
  let ring = max(cov_outer - cov_inner, 0.0);
  let border = premultiply(in.border_color);
  // The fill shows through a translucent border (the background extends under it, as in CSS).
  return border * ring + fill * (cov_outer - ring * in.border_color.a);
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
  let local = in.position.xy - in.box.xy;
  var color: vec4f;
  if ((in.flags & FLAG_SHADOW) != 0u) {
    let d = rounded_distance(local, in.box.zw, in.radii);
    color = premultiply(in.fill) * shadow_coverage(d, in.params.z);
  } else {
    color = box_color(in, local);
  }
  if ((in.flags & FLAG_CLIP) != 0u) {
    color = color * clip_coverage(in.position.xy, in.clip, in.params.w);
  }
  return color * in.params.y;
}
)";

constexpr std::string_view kGlyph = R"(
@group(0) @binding(1) var atlas: texture_2d<f32>;

struct VertexOut {
  @builtin(position) position: vec4f,
  // The atlas texel under the fragment, in texels. Interpolated from whole numbers, so a pixel
  // center lands on the middle of one texel and the fragment reads that texel (no filter).
  @location(0) texel: vec2f,
  @location(1) color: vec4f,
  @location(2) opacity: f32,
  @location(3) @interpolate(flat) clip: vec4f,
  @location(4) @interpolate(flat) clip_radius: f32,
  @location(5) @interpolate(flat) flags: u32,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32, instance: Instance) -> VertexOut {
  let c = corner(index);
  // uv is x / side, so rounding uv * size gives the glyph's first texel and its size exactly.
  let size = vec2f(textureDimensions(atlas));
  let first = round(instance.uv.xy * size);
  let extent = round(instance.uv.zw * size);
  var out: VertexOut;
  out.position = to_clip(instance.rect.xy + c * instance.rect.zw);
  out.texel = first + c * extent;
  out.color = instance.color;
  out.opacity = instance.opacity;
  out.clip = instance.clip;
  out.clip_radius = instance.clip_radius;
  out.flags = instance.flags;
  return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
  // Clamped to the atlas, so the read never leaves the texture even at a glyph's last pixel.
  let limit = vec2i(textureDimensions(atlas)) - vec2i(1);
  let texel = clamp(vec2i(floor(in.texel)), vec2i(0), limit);
  let coverage = textureLoad(atlas, texel, 0).r;
  var alpha = in.color.a * coverage * in.opacity;
  if ((in.flags & FLAG_CLIP) != 0u) {
    alpha = alpha * clip_coverage(in.position.xy, in.clip, in.clip_radius);
  }
  return vec4f(in.color.rgb * alpha, alpha);
}
)";

std::string join(std::initializer_list<std::string_view> parts) {
  std::string joined;

  for (const std::string_view part : parts) joined += part;

  return joined;
}

}  // namespace

std::string_view rect_shader() {
  static const std::string kSource = join({kCommon, kFlagsWgsl, kPaintInstanceWgsl, kRect});

  return kSource;
}

std::string_view glyph_shader() {
  static const std::string kSource = join({kCommon, kFlagsWgsl, kGlyphInstanceWgsl, kGlyph});

  return kSource;
}

}  // namespace scx::gpu
