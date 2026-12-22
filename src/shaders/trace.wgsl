// Whitted-style raytracer, one camera ray per pixel per pass.
// Colours are display values and are never converted to linear light:
// 1990s raytracers did the same, and it is part of the look.

struct Frame {
  size: vec2u,
  sampleIndex: u32,
}

struct Material {
  color: vec3f, // diffuse colour, or the tint of chrome and glass
  kind: u32,
}

struct Sphere {
  center: vec3f,
  radius: f32,
  material: u32,
}

// Stands upright, turned around the vertical axis.
struct Box {
  center: vec3f,
  halfSize: vec3f,
  turn: vec2f, // cosine and sine of the angle
  material: u32,
}

struct Hit {
  distance: f32, // NO_HIT when the ray meets nothing
  normal: vec3f, // points out of the object
  material: u32,
}

struct Ray {
  origin: vec3f,
  dir: vec3f,
  weight: vec3f, // how much this ray adds to the pixel
  depth: u32,
}

@group(0) @binding(0) var<uniform> frame: Frame;
// Sum of all samples so far, one vec4f per pixel.
@group(0) @binding(1) var<storage, read_write> accum: array<vec4f>;

const NO_HIT = -1.0;
const EPSILON = 1e-3;

// How many times light may bounce or pass through a surface.
const MAX_DEPTH = 8u;
// A ray that would change the pixel by less than this is dropped.
const MIN_WEIGHT = 0.01;
// At most one ray waits per level of depth, so the stack cannot overflow.
const STACK_SIZE = MAX_DEPTH;

const CAMERA_POS = vec3f(0.3, 1.9, 6.6);
const CAMERA_TARGET = vec3f(0.3, 0.95, 0.0);
const TAN_HALF_FOV = 0.4;

const SUN_DIR = vec3f(-0.6, 0.62, 0.5); // towards the sun, normalised on use
const SKY_ZENITH = vec3f(0.02, 0.06, 0.62);
const SKY_HORIZON = vec3f(1.00, 0.66, 0.84);

const AMBIENT = 0.12;
const SUN_STRENGTH = 1.45; // bright enough to clip white tiles to pure white
const SHININESS = 120.0;
const GLASS_IOR = 1.5;
const GLASS_SHADOW = 0.55; // sunlight left after passing a glass object

const MATTE = 0u;
const GLOSSY = 1u;
const CHROME = 2u;
const GLASS = 3u;
const CHECKER = 4u;

const GROUND_MATERIAL = 0u;
const MATERIALS = array(
  Material(vec3f(1.0), CHECKER),
  Material(vec3f(0.94, 0.95, 0.98), CHROME),
  Material(vec3f(0.90, 0.99, 0.97), GLASS),
  Material(vec3f(1.0, 0.16, 0.10), GLOSSY),
);
const CHECKER_LIGHT = vec3f(1.0, 1.0, 1.0);
const CHECKER_DARK = vec3f(0.05, 0.03, 0.10);

const SPHERE_COUNT = 2u;
const SPHERES = array(
  Sphere(vec3f(-0.75, 1.0, 0.0), 1.0, 1u),
  Sphere(vec3f(0.45, 0.35, 2.1), 0.35, 3u),
);
// Hangs just above the ground, so the two surfaces never coincide.
const BOX = Box(vec3f(1.65, 0.66, 0.35), vec3f(0.65), vec2f(0.848, 0.530), 2u);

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

fn turnY(v: vec3f, turn: vec2f) -> vec3f {
  return vec3f(turn.x * v.x + turn.y * v.z, v.y, turn.x * v.z - turn.y * v.x);
}

// Distance in w, outward normal in xyz.
fn hitBox(origin: vec3f, dir: vec3f, box: Box) -> vec4f {
  let back = vec2f(box.turn.x, -box.turn.y);
  let o = turnY(origin - box.center, back);
  var d = turnY(dir, back);
  d = select(d, vec3f(1e-9), abs(d) < vec3f(1e-9)); // no division by zero
  let t1 = (-box.halfSize - o) / d;
  let t2 = (box.halfSize - o) / d;
  let near = min(t1, t2);
  let far = max(t1, t2);
  let enter = max(near.x, max(near.y, near.z));
  let leave = min(far.x, min(far.y, far.z));
  if (enter > leave || leave <= EPSILON) { return vec4f(0.0, 0.0, 0.0, NO_HIT); }
  if (enter > EPSILON) {
    let face = select(vec3f(0.0), -sign(d), near == vec3f(enter));
    return vec4f(turnY(normalize(face), box.turn), enter);
  }
  let face = select(vec3f(0.0), sign(d), far == vec3f(leave));
  return vec4f(turnY(normalize(face), box.turn), leave);
}

// Infinite plane at y = 0.
fn hitGround(origin: vec3f, dir: vec3f) -> f32 {
  if (abs(dir.y) < 1e-6) { return NO_HIT; }
  let t = -origin.y / dir.y;
  return select(NO_HIT, t, t > EPSILON);
}

fn isCloser(t: f32, hit: Hit) -> bool {
  return t > 0.0 && (hit.distance < 0.0 || t < hit.distance);
}

fn findHit(origin: vec3f, dir: vec3f) -> Hit {
  var hit = Hit(hitGround(origin, dir), vec3f(0.0, 1.0, 0.0), GROUND_MATERIAL);
  for (var i = 0u; i < SPHERE_COUNT; i++) {
    let sphere = SPHERES[i];
    let t = hitSphere(origin, dir, sphere);
    if (isCloser(t, hit)) {
      hit = Hit(t, (origin + dir * t - sphere.center) / sphere.radius, sphere.material);
    }
  }
  let box = hitBox(origin, dir, BOX);
  if (isCloser(box.w, hit)) {
    hit = Hit(box.w, box.xyz, BOX.material);
  }
  return hit;
}

fn shadowOf(material: u32) -> f32 {
  return select(0.0, GLASS_SHADOW, MATERIALS[material].kind == GLASS);
}

// How much sun reaches a point: one ray, so every shadow has a hard edge.
// Glass dims the light without bending it. The ground is below everything
// and casts no shadow.
fn sunlight(origin: vec3f, sun: vec3f) -> f32 {
  var light = 1.0;
  for (var i = 0u; i < SPHERE_COUNT; i++) {
    let sphere = SPHERES[i];
    if (hitSphere(origin, sun, sphere) > 0.0) { light *= shadowOf(sphere.material); }
  }
  if (hitBox(origin, sun, BOX).w > 0.0) { light *= shadowOf(BOX.material); }
  return light;
}

fn sky(dir: vec3f) -> vec3f {
  return mix(SKY_HORIZON, SKY_ZENITH, pow(clamp(dir.y, 0.0, 1.0), 0.4));
}

fn checker(point: vec3f) -> vec3f {
  let tile = vec2i(floor(point.xz));
  return select(CHECKER_LIGHT, CHECKER_DARK, ((tile.x + tile.y) & 1) == 1);
}

// Exact Fresnel reflectance for unpolarised light. eta is the refractive index
// on the ray's side divided by the one behind the surface.
fn fresnel(cosIn: f32, eta: f32) -> f32 {
  let sin2Out = eta * eta * (1.0 - cosIn * cosIn);
  if (sin2Out >= 1.0) { return 1.0; } // total internal reflection
  let cosOut = sqrt(1.0 - sin2Out);
  let s = (eta * cosIn - cosOut) / (eta * cosIn + cosOut);
  let p = (cosIn - eta * cosOut) / (cosIn + eta * cosOut);
  return 0.5 * (s * s + p * p);
}

fn isVisible(weight: vec3f) -> bool {
  return max(weight.r, max(weight.g, weight.b)) > MIN_WEIGHT;
}

// Glass follows both its reflection and its refraction instead of picking one
// at random, which keeps the picture free of noise. WGSL has no recursion, so
// the reflection waits on a stack while the refraction is traced.
fn trace(cameraOrigin: vec3f, cameraDir: vec3f) -> vec3f {
  let sun = normalize(SUN_DIR);
  var color = vec3f(0.0);
  var stack: array<Ray, STACK_SIZE>;
  var waiting = 0u;
  var ray = Ray(cameraOrigin, cameraDir, vec3f(1.0), 0u);

  loop {
    let hit = findHit(ray.origin, ray.dir);
    if (hit.distance < 0.0) {
      color += ray.weight * sky(ray.dir);
      if (waiting == 0u) { break; }
      waiting--;
      ray = stack[waiting];
      continue;
    }

    let material = MATERIALS[hit.material];
    var point = ray.origin + ray.dir * hit.distance;
    if (hit.material == GROUND_MATERIAL) { point.y = 0.0; } // exact, even far away

    let isInside = dot(ray.dir, hit.normal) > 0.0;
    let normal = select(hit.normal, -hit.normal, isInside);
    let above = point + normal * EPSILON;
    let mirrored = reflect(ray.dir, normal);

    if (!isInside) {
      let facing = dot(normal, sun);
      var light = 0.0;
      if (facing > 0.0) { light = sunlight(above, sun); }

      if (material.kind != CHROME && material.kind != GLASS) {
        let base = select(material.color, checker(point), material.kind == CHECKER);
        color += ray.weight * base * (AMBIENT + SUN_STRENGTH * light * max(facing, 0.0));
      }
      if (material.kind != MATTE && material.kind != CHECKER) {
        color += ray.weight * light * pow(max(dot(mirrored, sun), 0.0), SHININESS);
      }
    }

    let depth = ray.depth + 1u;
    var next = Ray(above, mirrored, vec3f(0.0), depth); // weight 0: the path ends here
    if (depth <= MAX_DEPTH) {
      if (material.kind == CHROME) {
        next.weight = ray.weight * material.color;
      } else if (material.kind == GLASS) {
        let eta = select(1.0 / GLASS_IOR, GLASS_IOR, isInside);
        let reflected = fresnel(-dot(ray.dir, normal), eta);
        next.weight = ray.weight * reflected;

        let refractWeight = ray.weight * (1.0 - reflected) * material.color;
        if (isVisible(refractWeight)) {
          if (isVisible(next.weight)) {
            stack[waiting] = next;
            waiting++;
          }
          let bent = normalize(refract(ray.dir, normal, eta));
          next = Ray(point - normal * EPSILON, bent, refractWeight, depth);
        }
      }
    }

    if (isVisible(next.weight)) {
      ray = next;
    } else {
      if (waiting == 0u) { break; }
      waiting--;
      ray = stack[waiting];
    }
  }
  return min(color, vec3f(1.0));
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
