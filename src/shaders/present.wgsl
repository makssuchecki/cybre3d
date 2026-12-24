// Draws the average of the accumulated samples to the canvas.

struct Frame {
  size: vec2u,
  sampleIndex: u32,
  firstRow: u32,
}

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> accum: array<vec4f>;

@vertex
fn vertexMain(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  // One triangle that covers the whole screen.
  return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let id = vec2u(position.xy);
  let sum = accum[id.y * frame.size.x + id.x];
  return vec4f(sum.rgb / sum.a, 1.0); // alpha counts the samples
}
