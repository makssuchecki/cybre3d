// Whitted-style raytracer, one camera ray per pixel per pass.
// Colours are display values and are never converted to linear light:
// 1990s raytracers did the same, and it is part of the look.

struct Frame {
  size: vec2u,
  sampleIndex: u32,
}

// Described in moods.ts, which also sets the order of the fields.
struct Mood {
  lightDir: vec3f, // normalised on use
  discRadius: f32,
  lightColor: vec3f,
  discPhase: f32,
  discColor: vec3f,
  stars: f32,
  ambient: vec3f,
  skyCurve: f32,
  zenith: vec3f,
  hazeHeight: f32,
  horizon: vec3f,
  hazeAmount: f32,
  haze: vec3f,
  fogDensity: f32,
  glow: vec3f,
  glowPower: f32,
  water: vec3f,
  fogLimit: f32,
}

struct Material {
  color: vec3f, // diffuse colour, or the tint of chrome and glass
  kind: u32,
}

// Packed by scene.ts.
struct SceneObject {
  center: vec3f,
  size: f32, // radius of a sphere, half the edge of a cube
  turn: vec2f, // cosine and sine of the angle around the vertical axis
  shape: u32,
  material: u32,
}

struct Scene {
  cameraPos: vec3f,
  objectCount: u32,
  right: vec3f,
  up: vec3f,
  forward: vec3f,
  objects: array<SceneObject, 16>,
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
@group(0) @binding(2) var<uniform> mood: Mood;
// Terrain heights at the corners of the grid cells.
@group(0) @binding(3) var heights: texture_2d<f32>;
// The highest point of each cell. Every mip level covers twice the area.
@group(0) @binding(4) var maxHeights: texture_2d<f32>;
@group(0) @binding(5) var<uniform> scene: Scene;

const NO_HIT = -1.0;
const EPSILON = 1e-3;

// How many times light may bounce or pass through a surface.
const MAX_DEPTH = 8u;
// A ray that would change the pixel by less than this is dropped.
const MIN_WEIGHT = 0.01;
// At most one ray waits per level of depth, so the stack cannot overflow.
const STACK_SIZE = MAX_DEPTH;

const SHININESS = 120.0;
const GLASS_IOR = 1.5;
const GLASS_SHADOW = 0.55; // sunlight left after passing a glass object

const GLOSSY = 0u;
const CHROME = 1u;
const GLASS = 2u;
const CHECKER = 3u;
const WATER = 4u;
const ROCK = 5u;

const WATER_MATERIAL = 0u;
const MATERIALS = array(
  Material(vec3f(1.0), WATER),
  Material(vec3f(0.94, 0.95, 0.98), CHROME),
  Material(vec3f(0.90, 0.99, 0.97), GLASS),
  Material(vec3f(1.0, 0.16, 0.10), GLOSSY),
  Material(vec3f(1.0), CHECKER),
  Material(vec3f(1.0), ROCK),
);
const CHECKER_LIGHT = vec3f(1.0, 1.0, 1.0);
const CHECKER_DARK = vec3f(0.05, 0.03, 0.10);

const SPHERE = 0u; // the other shape is a cube

// The checkerboard: a slab that stands in the water, with its top at y = 0.
const FLOOR = Box(vec3f(0.0, -0.5, 0.0), vec3f(3.0, 0.5, 3.0), vec2f(1.0, 0.0), 4u);

const TERRAIN_MATERIAL = 5u;
const TERRAIN_CORNER = vec2f(-40.0, -92.0); // x and z of the first corner, the same as in terrain.ts
const TERRAIN_SIZE = 80.0;
const MAX_TERRAIN_STEPS = 400;

const WATER_LEVEL = -0.25;
const WAVE_HEIGHT = 0.05;
const WATER_MIRROR = 0.3; // reflection when looking straight down, stronger than real water

// Measures the ray's distance to the centre directly. The textbook b*b - c
// loses all precision for shadow rays that start far away, near the horizon.
fn hitSphere(origin: vec3f, dir: vec3f, center: vec3f, radius: f32) -> f32 {
  let toCenter = center - origin;
  let along = dot(toCenter, dir);
  let offset = toCenter - along * dir;
  let h2 = radius * radius - dot(offset, offset);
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

// Distance in w, outward normal in xyz.
fn hitObject(origin: vec3f, dir: vec3f, index: u32) -> vec4f {
  let object = scene.objects[index];
  if (object.shape == SPHERE) {
    let t = hitSphere(origin, dir, object.center, object.size);
    return vec4f((origin + dir * t - object.center) / object.size, t);
  }
  return hitBox(origin, dir, Box(object.center, vec3f(object.size), object.turn, object.material));
}

// Infinite plane.
fn hitWater(origin: vec3f, dir: vec3f) -> f32 {
  if (abs(dir.y) < 1e-6) { return NO_HIT; }
  let t = (WATER_LEVEL - origin.y) / dir.y;
  return select(NO_HIT, t, t > EPSILON);
}

fn heightAt(corner: vec2i) -> f32 {
  return textureLoad(heights, corner, 0).r;
}

// Where the ray meets the curved surface between the four corners of a cell.
// start is the ray position inside the cell (x, height, z). Returns the
// distance from start, or NO_HIT when it is further than limit.
fn hitCell(cell: vec2i, start: vec3f, dir: vec3f, limit: f32) -> f32 {
  let h00 = heightAt(cell);
  let slopeX = heightAt(cell + vec2i(1, 0)) - h00;
  let slopeZ = heightAt(cell + vec2i(0, 1)) - h00;
  let twist = heightAt(cell + vec2i(1, 1)) - h00 - slopeX - slopeZ;

  // Ray height minus surface height is a*t*t + b*t + c.
  let a = -twist * dir.x * dir.z;
  let b = dir.y - slopeX * dir.x - slopeZ * dir.z - twist * (start.x * dir.z + start.z * dir.x);
  let c = start.y - h00 - slopeX * start.x - slopeZ * start.z - twist * start.x * start.z;
  if (c <= 0.0) { return 0.0; }

  let d = b * b - 4.0 * a * c;
  if (d < 0.0) { return NO_HIT; }
  let q = -0.5 * (b + select(-1.0, 1.0, b >= 0.0) * sqrt(d));
  var nearest = 1e9;
  if (abs(q) > 1e-12 && c / q > 0.0) { nearest = c / q; }
  if (abs(a) > 1e-12 && q / a > 0.0) { nearest = min(nearest, q / a); }
  return select(NO_HIT, nearest, nearest <= limit);
}

// Walks the ray over the grid. Where it stays above the highest point of a
// cell it skips the whole cell and tries a bigger one, otherwise it looks at
// smaller cells, down to the surface itself.
fn hitTerrain(origin: vec3f, worldDir: vec3f, limit: f32) -> f32 {
  // Work in cells. Heights and distances stay in world units.
  let cells = f32(textureDimensions(maxHeights, 0).x);
  let scale = cells / TERRAIN_SIZE;
  let o = vec3f((origin.x - TERRAIN_CORNER.x) * scale, origin.y, (origin.z - TERRAIN_CORNER.y) * scale);
  var dir = vec3f(worldDir.x * scale, worldDir.y, worldDir.z * scale);
  dir = select(dir, vec3f(1e-9), abs(dir) < vec3f(1e-9)); // no division by zero

  let topLevel = i32(textureNumLevels(maxHeights)) - 1;
  let highest = textureLoad(maxHeights, vec2i(0), topLevel).r;
  let t1 = (vec3f(0.0, WATER_LEVEL, 0.0) - o) / dir;
  let t2 = (vec3f(cells, highest, cells) - o) / dir;
  let near = min(t1, t2);
  let far = max(t1, t2);
  var t = max(0.0, max(near.x, max(near.y, near.z)));
  let end = min(limit, min(far.x, min(far.y, far.z)));

  let forward = sign(dir.xz);
  var level = max(topLevel - 2, 0);
  for (var i = 0; i < MAX_TERRAIN_STEPS && t < end; i++) {
    let size = f32(1 << u32(level));
    let position = o + dir * t;
    // The small push picks the next cell when the ray is exactly on a border.
    let cell = clamp(floor((position.xz + forward * 1e-3) / size), vec2f(0.0), vec2f(cells / size - 1.0));
    let border = (cell + max(forward, vec2f(0.0))) * size;
    let tBorder = (border - o.xz) / dir.xz;
    let next = max(min(tBorder.x, tBorder.y), t + 1e-5);

    if (min(position.y, o.y + dir.y * next) > textureLoad(maxHeights, vec2i(cell), level).r) {
      t = next;
      level = min(level + 1, topLevel);
    } else if (level > 0) {
      level--;
    } else {
      let start = vec3f(position.x - cell.x, position.y, position.z - cell.y);
      let found = hitCell(vec2i(cell), start, dir, next - t);
      if (found >= 0.0) { return select(NO_HIT, t + found, t + found < end); }
      t = next;
    }
  }
  return NO_HIT;
}

fn slopeAt(corner: vec2i) -> vec2f {
  let last = vec2i(textureDimensions(heights)) - 1;
  let low = max(corner - 1, vec2i(0));
  let high = min(corner + 1, last);
  return vec2f(
    heightAt(vec2i(high.x, corner.y)) - heightAt(vec2i(low.x, corner.y)),
    heightAt(vec2i(corner.x, high.y)) - heightAt(vec2i(corner.x, low.y)),
  );
}

// Blends the slopes of the four corners, which hides the grid.
fn terrainNormal(point: vec3f) -> vec3f {
  let cells = f32(textureDimensions(maxHeights, 0).x);
  let position = clamp((point.xz - TERRAIN_CORNER) * cells / TERRAIN_SIZE, vec2f(0.0), vec2f(cells - 0.001));
  let cell = vec2i(position);
  let f = fract(position);
  let slope = mix(
    mix(slopeAt(cell), slopeAt(cell + vec2i(1, 0)), f.x),
    mix(slopeAt(cell + vec2i(0, 1)), slopeAt(cell + vec2i(1, 1)), f.x),
    f.y,
  );
  let span = 2.0 * TERRAIN_SIZE / cells;
  return normalize(vec3f(-slope.x / span, 1.0, -slope.y / span));
}

fn isCloser(t: f32, hit: Hit) -> bool {
  return t > 0.0 && (hit.distance < 0.0 || t < hit.distance);
}

fn findHit(origin: vec3f, dir: vec3f) -> Hit {
  var hit = Hit(hitWater(origin, dir), vec3f(0.0, 1.0, 0.0), WATER_MATERIAL);
  for (var i = 0u; i < scene.objectCount; i++) {
    let found = hitObject(origin, dir, i);
    if (isCloser(found.w, hit)) { hit = Hit(found.w, found.xyz, scene.objects[i].material); }
  }
  let board = hitBox(origin, dir, FLOOR);
  if (isCloser(board.w, hit)) { hit = Hit(board.w, board.xyz, FLOOR.material); }
  let terrain = hitTerrain(origin, dir, select(1e9, hit.distance, hit.distance > 0.0));
  if (terrain > 0.0) {
    hit = Hit(terrain, terrainNormal(origin + dir * terrain), TERRAIN_MATERIAL);
  }
  return hit;
}

fn shadowOf(material: u32) -> f32 {
  return select(0.0, GLASS_SHADOW, MATERIALS[material].kind == GLASS);
}

// How much sun or moon reaches a point: one ray, so every shadow has a hard edge.
// Glass dims the light without bending it. The water is below the light
// and casts no shadow.
fn directLight(origin: vec3f, sun: vec3f) -> f32 {
  var light = 1.0;
  for (var i = 0u; i < scene.objectCount; i++) {
    if (hitObject(origin, sun, i).w > 0.0) { light *= shadowOf(scene.objects[i].material); }
  }
  if (hitBox(origin, sun, FLOOR).w > 0.0) { light = 0.0; }
  if (light > 0.0 && hitTerrain(origin, sun, 1e9) >= 0.0) { light = 0.0; }
  return light;
}

fn glow(dir: vec3f, sun: vec3f) -> vec3f {
  return mood.glow * pow(max(dot(dir, sun), 0.0), mood.glowPower);
}

fn hash(cell: vec3f) -> vec3f {
  var p = fract(cell * vec3f(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

// One possible star in each cell of a grid that the view direction runs through.
fn stars(dir: vec3f) -> f32 {
  let p = dir * 90.0;
  let random = hash(floor(p) + 200.0);
  let toStar = length(fract(p) - (0.25 + 0.5 * random));
  return select(0.0, fract(random.x * 57.0), toStar < 0.09);
}

fn sky(dir: vec3f, sun: vec3f) -> vec3f {
  let height = clamp(dir.y, 0.0, 1.0);
  var color = mix(mood.horizon, mood.zenith, pow(height, mood.skyCurve));
  color += mood.stars * stars(dir);

  // The sun or the moon, as a flat disc with a hard edge. A second disc,
  // moved to the side, cuts out the dark part of a crescent.
  if (dot(dir, sun) > 0.0) {
    let right = normalize(cross(sun, vec3f(0.0, 1.0, 0.0)));
    let p = vec2f(dot(dir, right), dot(dir, cross(right, sun))) / mood.discRadius;
    if (length(p) < 1.0) {
      let lit = length(p - mood.discPhase * vec2f(-0.8, 0.6)) > 1.0;
      color = select(mood.zenith, mood.discColor, lit);
    }
  }

  color = mix(color, mood.haze, mood.hazeAmount * exp(-height / mood.hazeHeight));
  return color + glow(dir, sun);
}

// Fog takes its colour from the sky at the horizon, behind the object.
fn fogColor(dir: vec3f, sun: vec3f) -> vec3f {
  let level = normalize(vec3f(dir.x, 0.0, dir.z) + vec3f(0.0, 0.0, 1e-6));
  return mix(mood.horizon, mood.haze, mood.hazeAmount) + glow(level, sun);
}

// The waves are only in the normal, the surface itself stays flat.
// They calm down with distance, or the horizon would turn into noise.
fn waterNormal(point: vec3f, distance: f32) -> vec3f {
  var p = point.xz;
  p += 0.35 * sin(p.yx * 0.9 + vec2f(0.0, 1.7)); // bends the wave fronts
  var slope = vec2f(0.0);
  var direction = vec2f(0.28, 0.96);
  var frequency = 1.7;
  var strength = 1.0;
  for (var i = 0; i < 5; i++) {
    slope += direction * strength * cos(dot(p, direction) * frequency + f32(i) * 2.1);
    direction = vec2f(direction.x * -0.74 - direction.y * 0.67, direction.x * 0.67 - direction.y * 0.74);
    frequency *= 1.63;
    strength *= 0.8;
  }
  slope *= WAVE_HEIGHT / (1.0 + distance * 0.03);
  return normalize(vec3f(-slope.x, 1.0, -slope.y));
}

fn checker(point: vec3f) -> vec3f {
  let tile = vec2i(floor(point.xz));
  return select(CHECKER_LIGHT, CHECKER_DARK, ((tile.x + tile.y) & 1) == 1);
}

fn noise(p: vec3f) -> f32 {
  let cell = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let c = cell + 200.0;
  let x00 = mix(hash(c).x, hash(c + vec3f(1.0, 0.0, 0.0)).x, u.x);
  let x10 = mix(hash(c + vec3f(0.0, 1.0, 0.0)).x, hash(c + vec3f(1.0, 1.0, 0.0)).x, u.x);
  let x01 = mix(hash(c + vec3f(0.0, 0.0, 1.0)).x, hash(c + vec3f(1.0, 0.0, 1.0)).x, u.x);
  let x11 = mix(hash(c + vec3f(0.0, 1.0, 1.0)).x, hash(c + vec3f(1.0, 1.0, 1.0)).x, u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}

// Colour by height and slope: sand at the water, then grass, banded rock on
// steep ground and snow on high ground that is flat enough to hold it.
fn rock(point: vec3f, normal: vec3f) -> vec3f {
  let coarse = noise(point * 1.1);
  let fine = noise(point * 6.0);
  let rough = 0.65 * coarse + 0.35 * fine - 0.5;

  let band = 0.5 + 0.5 * sin(point.y * 5.0 + 5.0 * coarse);
  var color = mix(vec3f(0.30, 0.17, 0.14), vec3f(0.68, 0.46, 0.33), band) * (0.75 + 0.5 * fine);

  let grass = smoothstep(0.62, 0.72, normal.y + 0.25 * rough) * smoothstep(3.6, 2.4, point.y + 2.5 * rough);
  color = mix(color, vec3f(0.16, 0.36, 0.12) * (0.7 + 0.6 * fine), grass);
  let sand = smoothstep(0.35, 0.15, point.y + 0.4 * rough);
  color = mix(color, vec3f(0.85, 0.72, 0.48), sand);
  let snow = smoothstep(0.42, 0.50, normal.y + 0.3 * rough) * smoothstep(3.8, 4.6, point.y + 2.5 * rough);
  return mix(color, vec3f(0.95, 0.97, 1.0), snow);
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
  let sun = normalize(mood.lightDir);
  var color = vec3f(0.0);
  var stack: array<Ray, STACK_SIZE>;
  var waiting = 0u;
  var ray = Ray(cameraOrigin, cameraDir, vec3f(1.0), 0u);

  loop {
    let hit = findHit(ray.origin, ray.dir);
    if (hit.distance < 0.0) {
      color += ray.weight * sky(ray.dir, sun);
      if (waiting == 0u) { break; }
      waiting--;
      ray = stack[waiting];
      continue;
    }

    let material = MATERIALS[hit.material];
    let isWater = material.kind == WATER;
    var point = ray.origin + ray.dir * hit.distance;
    if (isWater) { point.y = WATER_LEVEL; } // exact, even far away

    // A smoothed terrain normal can face away from the camera near a ridge.
    let isInside = dot(ray.dir, hit.normal) > 0.0 && material.kind != ROCK;
    // The terrain's normal is smoothed, so rays need more room to leave it.
    let gap = select(EPSILON, 0.01, material.kind == ROCK);
    let above = point + select(hit.normal, -hit.normal, isInside) * gap;
    var normal = select(hit.normal, -hit.normal, isInside);
    if (isWater) { normal = waterNormal(point, hit.distance); }
    var mirrored = reflect(ray.dir, normal);
    if (isWater) { mirrored = normalize(vec3f(mirrored.x, abs(mirrored.y), mirrored.z)); }

    // There is no fog inside glass.
    if (!isInside) {
      let fog = min(1.0 - exp(-hit.distance * mood.fogDensity), mood.fogLimit);
      color += ray.weight * fog * fogColor(ray.dir, sun);
      ray.weight *= 1.0 - fog;
    }

    let waterMirror = mix(WATER_MIRROR, 1.0, pow(1.0 - max(-dot(ray.dir, normal), 0.0), 4.0));

    if (!isInside) {
      let facing = dot(normal, sun);
      var light = 0.0;
      if (facing > 0.0) { light = directLight(above, sun); }

      if (material.kind != CHROME && material.kind != GLASS) {
        var base = material.color;
        if (material.kind == CHECKER) { base = checker(point - hit.normal * EPSILON); }
        if (material.kind == ROCK) { base = rock(point, hit.normal); }
        if (isWater) { base = mood.water * (1.0 - waterMirror); }
        color += ray.weight * base * (mood.ambient + mood.lightColor * light * max(facing, 0.0));
      }
      if (material.kind == CHROME || material.kind == GLASS || material.kind == GLOSSY) {
        color += ray.weight * mood.lightColor * light * pow(max(dot(mirrored, sun), 0.0), SHININESS);
      }
    }

    let depth = ray.depth + 1u;
    var next = Ray(above, mirrored, vec3f(0.0), depth); // weight 0: the path ends here
    if (depth <= MAX_DEPTH) {
      if (material.kind == CHROME) {
        next.weight = ray.weight * material.color;
      } else if (isWater) {
        next.weight = ray.weight * waterMirror;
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

  let dir = normalize(scene.forward + film.x * scene.right - film.y * scene.up);

  let color = vec4f(trace(scene.cameraPos, dir), 1.0);
  let pixel = id.y * frame.size.x + id.x;
  if (frame.sampleIndex == 0u) {
    accum[pixel] = color;
  } else {
    accum[pixel] += color;
  }
}
