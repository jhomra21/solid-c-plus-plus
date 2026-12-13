#include "shaders.h"

#include <string>

namespace scx::gpu {

namespace {

// Both shaders draw instances as two triangles generated from the vertex index. The quad is grown
// by one pixel so the antialiased edge of a rounded rectangle is not clipped. Output is
// premultiplied alpha, matching the pipelines' blend state.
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

fn to_clip(pixel: vec2f) -> vec4f {
  let ndc = vec2f(pixel.x / globals.viewport.x * 2.0 - 1.0,
                  1.0 - pixel.y / globals.viewport.y * 2.0);
  return vec4f(ndc, 0.0, 1.0);
}
)";

constexpr std::string_view kRect = R"(
struct Instance {
  @location(0) rect: vec4f,
  @location(1) color: vec4f,
  @location(2) radius: f32,
}

struct VertexOut {
  @builtin(position) position: vec4f,
  @location(0) local: vec2f,
  @location(1) half_size: vec2f,
  @location(2) color: vec4f,
  @location(3) radius: f32,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32, instance: Instance) -> VertexOut {
  let half_size = instance.rect.zw * 0.5;
  let local = (corner(index) * 2.0 - 1.0) * (half_size + vec2f(1.0));
  var out: VertexOut;
  out.position = to_clip(instance.rect.xy + half_size + local);
  out.local = local;
  out.half_size = half_size;
  out.color = instance.color;
  out.radius = instance.radius;
  return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
  let radius = min(in.radius, min(in.half_size.x, in.half_size.y));
  let q = abs(in.local) - in.half_size + vec2f(radius);
  let distance = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - radius;
  let coverage = clamp(0.5 - distance, 0.0, 1.0);
  let alpha = in.color.a * coverage;
  return vec4f(in.color.rgb * alpha, alpha);
}
)";

constexpr std::string_view kGlyph = R"(
@group(0) @binding(1) var atlas: texture_2d<f32>;

struct Instance {
  @location(0) rect: vec4f,
  @location(1) uv: vec4f,
  @location(2) color: vec4f,
}

struct VertexOut {
  @builtin(position) position: vec4f,
  // The atlas texel under the fragment, in texels. Interpolated from whole numbers, so a pixel
  // center lands on the middle of one texel and the fragment reads that texel (no filter).
  @location(0) texel: vec2f,
  @location(1) color: vec4f,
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
  return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
  // Clamped to the atlas, so the read never leaves the texture even at a glyph's last pixel.
  let limit = vec2i(textureDimensions(atlas)) - vec2i(1);
  let texel = clamp(vec2i(floor(in.texel)), vec2i(0), limit);
  let coverage = textureLoad(atlas, texel, 0).r;
  let alpha = in.color.a * coverage;
  return vec4f(in.color.rgb * alpha, alpha);
}
)";

std::string join(std::string_view first, std::string_view second) {
  std::string joined(first);

  joined += second;

  return joined;
}

}  // namespace

std::string_view rect_shader() {
  static const std::string kSource = join(kCommon, kRect);

  return kSource;
}

std::string_view glyph_shader() {
  static const std::string kSource = join(kCommon, kGlyph);

  return kSource;
}

}  // namespace scx::gpu
