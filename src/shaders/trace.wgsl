// Whitted-style raytracer, one camera ray per pixel per pass.
// Colours are display values and are never converted to linear light:
// 1990s raytracers did the same, and it is part of the look.

struct Frame {
  size: vec2u,
  sampleIndex: u32,
}

struct Sphere {
  center: vec3f,
  radius: f32,
}

@group(0) @binding(0) var<uniform> frame: Frame;
// Sum of all samples so far, one vec4f per pixel.
@group(0) @binding(1) var<storage, read_write> accum: array<vec4f>;

const NO_HIT = -1.0;
const EPSILON = 1e-3;

const CAMERA_POS = vec3f(0.0, 1.5, 6.0);
const CAMERA_TARGET = vec3f(0.0, 0.95, 0.0);
const TAN_HALF_FOV = 0.4;

const SUN_DIR = vec3f(-0.6, 0.62, 0.5); // towards the sun, normalised on use
const SKY_ZENITH = vec3f(0.05, 0.12, 0.42);
const SKY_HORIZON = vec3f(0.80, 0.74, 0.84);

const SPHERE = Sphere(vec3f(0.0, 1.0, 0.0), 1.0);
const SPHERE_COLOR = vec3f(0.90, 0.22, 0.16);
const GROUND_COLOR = vec3f(0.36, 0.62, 0.58);
const AMBIENT = 0.25;
const SHININESS = 60.0;

// Measures the ray's distance to the centre directly. The textbook b*b - c
// loses all precision for shadow rays that start far away, near the horizon.
fn hitSphere(origin: vec3f, dir: vec3f, sphere: Sphere) -> f32 {
  let toCenter = sphere.center - origin;
  let along = dot(toCenter, dir);
  let offset = toCenter - along * dir;
  let h2 = sphere.radius * sphere.radius - dot(offset, offset);
  if (h2 < 0.0) { return NO_HIT; }
  let h = sqrt(h2);
  if (along - h > EPSILON) { return along - h; }
  if (along + h > EPSILON) { return along + h; }
  return NO_HIT;
}

// Infinite plane at y = 0.
fn hitGround(origin: vec3f, dir: vec3f) -> f32 {
  if (abs(dir.y) < 1e-6) { return NO_HIT; }
  let t = -origin.y / dir.y;
  return select(NO_HIT, t, t > EPSILON);
}

fn sky(dir: vec3f) -> vec3f {
  return mix(SKY_HORIZON, SKY_ZENITH, sqrt(clamp(dir.y, 0.0, 1.0)));
}

// One ray to the sun, lit or not. This is what keeps shadows hard.
// The ground is below everything, so only the sphere can cast a shadow.
fn inShadow(point: vec3f, normal: vec3f, sun: vec3f) -> bool {
  return hitSphere(point + normal * EPSILON, sun, SPHERE) > 0.0;
}

fn trace(origin: vec3f, dir: vec3f) -> vec3f {
  let tSphere = hitSphere(origin, dir, SPHERE);
  let tGround = hitGround(origin, dir);
  if (tSphere < 0.0 && tGround < 0.0) { return sky(dir); }

  let isSphere = tSphere > 0.0 && (tGround < 0.0 || tSphere < tGround);
  let point = origin + dir * select(tGround, tSphere, isSphere);
  let normal = select(vec3f(0.0, 1.0, 0.0), (point - SPHERE.center) / SPHERE.radius, isSphere);
  let color = select(GROUND_COLOR, SPHERE_COLOR, isSphere);

  let sun = normalize(SUN_DIR);
  let facing = dot(normal, sun);
  if (facing <= 0.0 || inShadow(point, normal, sun)) { return color * AMBIENT; }

  var lit = color * (AMBIENT + (1.0 - AMBIENT) * facing);
  if (isSphere) {
    lit += pow(max(dot(reflect(dir, normal), sun), 0.0), SHININESS);
  }
  return min(lit, vec3f(1.0));
}

// Position inside the pixel: the centre first, then an even spread (R2 sequence).
fn jitter(index: u32) -> vec2f {
  return fract(0.5 + f32(index) * vec2f(0.7548776662, 0.5698402910));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= frame.size)) { return; }

  let size = vec2f(frame.size);
  let film = (2.0 * (vec2f(id.xy) + jitter(frame.sampleIndex)) - size) / size.y;

  let forward = normalize(CAMERA_TARGET - CAMERA_POS);
  let right = normalize(cross(forward, vec3f(0.0, 1.0, 0.0)));
  let up = cross(right, forward);
  let dir = normalize(forward + TAN_HALF_FOV * (film.x * right - film.y * up));

  let color = vec4f(trace(CAMERA_POS, dir), 1.0);
  let pixel = id.y * frame.size.x + id.x;
  if (frame.sampleIndex == 0u) {
    accum[pixel] = color;
  } else {
    accum[pixel] += color;
  }
}
