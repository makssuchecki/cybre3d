// Draws the average of the accumulated samples to the canvas, clean or the way
// an old screen or film would show it.

struct Frame {
  size: vec2u,
  sampleIndex: u32,
  firstRow: u32,
  look: u32, // the order of LOOKS in scene.ts
  seed: u32, // of the film grain
}

const VGA = 1u;
const COLORS_256 = 2u;
const FILM = 3u;
const CRT = 4u;

const OLD_LINES = 480.0; // of the shorter side, so every size of picture looks the same

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> accum: array<vec4f>;

@vertex
fn vertexMain(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  // One triangle that covers the whole screen.
  return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

fn average(at: vec2i) -> vec3f {
  let id = vec2u(clamp(at, vec2i(0), vec2i(frame.size) - 1));
  let sum = accum[id.y * frame.size.x + id.x];
  return sum.rgb / max(sum.a, 1.0); // alpha counts the samples
}

// p is in pixels. Blends the four nearest.
fn smoothly(p: vec2f) -> vec3f {
  let corner = floor(p - 0.5);
  let f = p - 0.5 - corner;
  let id = vec2i(corner);
  return mix(
    mix(average(id), average(id + vec2i(1, 0)), f.x),
    mix(average(id + vec2i(0, 1)), average(id + vec2i(1, 1)), f.x),
    f.y,
  );
}

// How far dither pushes a colour, from -0.5 to 0.5, in the 8 by 8 pattern of Bayer.
fn dither(at: vec2u) -> f32 {
  var value = 0u;
  for (var bit = 0u; bit < 3u; bit++) {
    let x = (at.x >> bit) & 1u;
    let y = (at.y >> bit) & 1u;
    value |= (((x ^ y) << 1u) | y) << (4u - 2u * bit);
  }
  return (f32(value) + 0.5) / 64.0 - 0.5;
}

fn hash(p: vec2f) -> f32 {
  let q = fract(vec3f(p.xyx) * 0.1031);
  let r = q + dot(q, q.yzx + 33.33);
  return fract((r.x + r.y) * r.z);
}

fn luminance(color: vec3f) -> f32 {
  return dot(color, vec3f(0.3, 0.59, 0.11));
}

fn film(position: vec2f, size: vec2f) -> vec3f {
  let shorter = min(size.x, size.y);
  let color = smoothly(position);
  // The grain keeps its size on every picture. Only a video changes it from frame to frame.
  let spot = floor(position * min(1.0, 1100.0 / shorter)) + 19.0 * f32(frame.seed);
  let grain = hash(spot) + hash(spot + 57.0) - 1.0;
  let light = luminance(color);
  let faded = mix(vec3f(light), color, 0.86) * vec3f(0.95, 0.93, 0.86) + vec3f(0.035, 0.03, 0.045);
  let corner = length((position - 0.5 * size) / size);
  return (faded + grain * 0.13 * (1.0 - 0.6 * light)) * (1.0 - 0.55 * corner * corner);
}

fn crt(position: vec2f, size: vec2f) -> vec3f {
  // The glass bulges.
  let centered = 2.0 * position / size - 1.0;
  let bent = centered * (1.0 + 0.035 * centered.yx * centered.yx);
  if (max(abs(bent.x), abs(bent.y)) > 1.0) { return vec3f(0.0); }
  let p = (0.5 * bent + 0.5) * size;
  let dot_ = min(size.x, size.y) / OLD_LINES;

  // The three beams do not meet exactly, and bright spots glow.
  var color = vec3f(
    smoothly(p - vec2f(0.5 * dot_, 0.0)).r,
    smoothly(p).g,
    smoothly(p + vec2f(0.5 * dot_, 0.0)).b,
  );
  var halo = vec3f(0.0);
  for (var i = 0; i < 12; i++) {
    let angle = f32(i) * 2.4;
    halo += smoothly(p + vec2f(cos(angle), sin(angle)) * dot_ * (1.0 + 0.5 * f32(i)));
  }
  color = color + 0.28 * halo / 12.0;

  let line = 0.5 + 0.5 * cos(2.0 * 3.14159 * p.y / (2.0 * dot_));
  let bright = luminance(color);
  let stripe = u32(p.x / dot_ * 1.5) % 3u;
  let mask = select(vec3f(0.84), vec3f(1.12), vec3<bool>(stripe == 0u, stripe == 1u, stripe == 2u));
  let edge = 1.0 - 0.35 * dot(centered * centered, centered * centered);
  return color * mask * mix(1.0 - 0.42 * line, 1.0, 0.45 * bright) * edge;
}

@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let size = vec2f(frame.size);
  switch (frame.look) {
    case VGA, COLORS_256: {
      let block = max(1.0, min(size.x, size.y) / OLD_LINES);
      let cell = floor(position.xy / block);
      let center = (cell + 0.5) * block;
      let part = 0.25 * block;
      var color = 0.25 * (smoothly(center + vec2f(part, part)) + smoothly(center + vec2f(-part, part))
        + smoothly(center + vec2f(part, -part)) + smoothly(center - vec2f(part, part)));
      if (frame.look == COLORS_256) {
        // A cube of six reds, greens and blues, as most programs used on 256 colours.
        color = floor(clamp(color, vec3f(0.0), vec3f(1.0)) * 5.0 + dither(vec2u(cell)) + 0.5) / 5.0;
      }
      return vec4f(color, 1.0);
    }
    case FILM: { return vec4f(film(position.xy, size), 1.0); }
    case CRT: { return vec4f(crt(position.xy, size), 1.0); }
    default: { return vec4f(average(vec2i(position.xy)), 1.0); }
  }
}
