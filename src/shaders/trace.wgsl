// Whitted-style raytracer, one camera ray per pixel per pass.
// Colours are display values and are never converted to linear light:
// 1990s raytracers did the same, and it is part of the look.

struct Frame {
  size: vec2u,
  sampleIndex: u32,
  firstRow: u32,
  look: u32, // only for present.wgsl, like the seed
  seed: u32,
  isAdaptive: u32, // 1 to skip pixels that will not change any more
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
  mirror: f32, // how much a polished surface reflects, chrome and glass set their own
}

// Packed by scene.ts.
struct SceneObject {
  center: vec3f,
  size: f32, // radius of a sphere, half the edge of a cube, half the thickness of a bar
  turn: vec2f, // cosine and sine of the angle around the vertical axis
  tilt: vec2f, // the same for leaning to the side, which comes first
  halfLength: f32, // of a bar, from tip to tip. For a model, its place in the buffer of models
  shape: u32,
  material: u32,
  color: u32, // four bytes, or 0 for the colour of the material itself
  cuts: u32, // one bit for every object that cuts a hole into this one
  peers: u32, // one bit for every glass object that is one piece with this one
}

struct Scene {
  cameraPos: vec3f,
  objectCount: u32, // the objects that only cut holes come after these
  right: vec3f,
  floorMaterial: u32, // NO_FLOOR when the objects stand in open water
  up: vec3f,
  land: u32,
  forward: vec3f,
  clouds: u32, // 1 when there are some
  floorReach: f32, // from the middle of the floor to its edge
  objects: array<SceneObject, 32>,
}


struct Hit {
  distance: f32, // NO_HIT when the ray meets nothing
  normal: vec3f, // points out of the object
  material: u32,
  object: i32, // index in the scene, or NO_OBJECT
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
// Packed by model.ts. A box of a tree is two values: its lowest corner and the
// place of what is inside, its highest corner and the number of triangles
// inside, or 0 for two smaller boxes. A triangle is three corners with normals.
@group(0) @binding(6) var<storage, read> models: array<vec4u>;
// Sum of the squared brightness of all samples, one per pixel. Only used when adaptive.
@group(0) @binding(7) var<storage, read_write> squares: array<f32>;

const NO_HIT = -1.0;
const NO_OBJECT = -1;
const NO_FLOOR = 255u;
const EPSILON = 1e-3;

// How many times light may bounce or pass through a surface.
const MAX_DEPTH = 8u;
// A ray that would change the pixel by less than this is dropped.
const MIN_WEIGHT = 0.01;
// At most one ray waits per level of depth, so the stack cannot overflow.
const STACK_SIZE = MAX_DEPTH;

const LEAST_SAMPLES = 24u;
const MOST_ERROR = 0.0015;
// Uneven on purpose, so two different colours are rarely equally bright.
const BRIGHTNESS = vec3f(0.5, 0.8, 0.3);

const SHININESS = 120.0;
const GLASS_IOR = 1.5;
const GLASS_SHADOW = 0.55; // sunlight left after passing a glass object

const GLOSSY = 0u;
const CHROME = 1u;
const GLASS = 2u;
const CHECKER = 3u;
const WATER = 4u;
const ROCK = 5u;
const MARBLE = 6u;
const WOOD = 7u;
const ALIEN = 8u;
const LAVA = 9u;

// The kinds of land, in the order of LANDS in scene.ts.
const MOUNTAINS = 0u;
const ISLANDS = 1u;
const HILLS = 2u;
const DUNES = 3u;
const CANYON = 4u;
const CRATERS = 5u;
const ICE = 6u;

// What a scene does not use is left out, which makes the rest faster. renderer.ts sets these.
override CARVING = true;
override MODELS = true;
override SOIL = true;

const WATER_MATERIAL = 0u;
const TERRAIN_MATERIAL = 1u;
const GLASS_MATERIAL = 4u;
const CHECKER_LIGHT = vec3f(1.0, 1.0, 1.0);
const CHECKER_DARK = vec3f(0.05, 0.03, 0.10);

const SPHERE = 0u;
const CUBE = 1u;
const BAR = 2u;
const CYLINDER = 3u;
const CONE = 4u;
const PYRAMID = 5u;
const GEM = 6u;
const RING = 7u;
const MODEL = 8u;
const MODEL_STACK = 32;
const MAX_OTHERS = 9u; // 8 objects that cut or join one object, and itself. The same as in scene.ts.
const RING_RADIUS = 0.72; // of the middle of the tube, compared to the whole. The same as in scene.ts.
const BAR_POINT = 1.3; // length of the points of a bar, compared to its thickness. The same as in scene.ts.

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

fn turnZ(v: vec3f, turn: vec2f) -> vec3f {
  return vec3f(turn.x * v.x - turn.y * v.y, turn.y * v.x + turn.x * v.y, v.z);
}

// Directions between the world and the object's own space.
fn toObject(v: vec3f, index: u32) -> vec3f {
  let turn = scene.objects[index].turn;
  let tilt = scene.objects[index].tilt;
  return turnZ(turnY(v, vec2f(turn.x, -turn.y)), vec2f(tilt.x, -tilt.y));
}

fn toWorld(v: vec3f, index: u32) -> vec3f {
  return turnY(turnZ(v, scene.objects[index].tilt), scene.objects[index].turn);
}

// Distance in w, outward normal in xyz.
fn hitBox(o: vec3f, dir: vec3f, halfSize: vec3f) -> vec4f {
  let d = select(dir, vec3f(1e-9), abs(dir) < vec3f(1e-9)); // no division by zero
  let t1 = (-halfSize - o) / d;
  let t2 = (halfSize - o) / d;
  let near = min(t1, t2);
  let far = max(t1, t2);
  let enter = max(near.x, max(near.y, near.z));
  let leave = min(far.x, min(far.y, far.z));
  if (enter > leave || leave <= EPSILON) { return vec4f(0.0, 0.0, 0.0, NO_HIT); }
  if (enter > EPSILON) {
    let face = select(vec3f(0.0), -sign(d), near == vec3f(enter));
    return vec4f(normalize(face), enter);
  }
  let face = select(vec3f(0.0), sign(d), far == vec3f(leave));
  return vec4f(normalize(face), leave);
}

// The part of the ray inside a solid: where it goes in and out, with the
// outward normals there. Shapes cut it shorter and shorter.
struct Span {
  enter: f32,
  leave: f32,
  enterNormal: vec3f,
  leaveNormal: vec3f,
}

const WHOLE_RAY = Span(-1e9, 1e9, vec3f(0.0), vec3f(0.0));
const MISSED = vec4f(0.0, 0.0, 0.0, NO_HIT);

fn firstHit(span: Span) -> vec4f {
  if (span.enter > span.leave || span.leave <= EPSILON) { return MISSED; }
  if (span.enter > EPSILON) { return vec4f(normalize(span.enterNormal), span.enter); }
  return vec4f(normalize(span.leaveNormal), span.leave);
}

// Keeps what is on the inner side of a plane.
fn cutPlane(span: ptr<function, Span>, o: vec3f, d: vec3f, normal: vec3f, reach: f32) {
  var along = dot(d, normal);
  if (abs(along) < 1e-9) { along = 1e-9; }
  let t = (reach - dot(o, normal)) / along;
  if (along < 0.0) {
    if (t > (*span).enter) { (*span).enter = t; (*span).enterNormal = normal; }
  } else if (t < (*span).leave) {
    (*span).leave = t;
    (*span).leaveNormal = normal;
  }
}

fn sidesOf(i: u32) -> vec2f {
  return vec2f(select(1.0, -1.0, (i & 1u) == 1u), select(1.0, -1.0, (i & 2u) == 2u));
}

// A long bar along x with a ridge on every side and a point at both ends.
fn hitBar(o: vec3f, d: vec3f, halfThickness: f32, halfLength: f32) -> vec4f {
  var span = WHOLE_RAY;
  for (var i = 0u; i < 4u; i++) {
    let side = sidesOf(i);
    let normal = vec3f(1.0, side * BAR_POINT);
    cutPlane(&span, o, d, normal, halfLength);
    cutPlane(&span, o, d, -normal, halfLength);
    cutPlane(&span, o, d, vec3f(0.0, side), halfThickness);
  }
  return firstHit(span);
}

// Two pyramids, one upside down below the other.
fn hitGem(o: vec3f, d: vec3f, size: f32) -> vec4f {
  var span = WHOLE_RAY;
  for (var i = 0u; i < 4u; i++) {
    let side = sidesOf(i);
    let normal = vec3f(side.x, 0.75, side.y);
    cutPlane(&span, o, d, normal, 0.75 * size);
    cutPlane(&span, o, d, -normal, 0.75 * size);
  }
  return firstHit(span);
}

fn hitPyramid(o: vec3f, d: vec3f, size: f32) -> vec4f {
  var span = WHOLE_RAY;
  cutPlane(&span, o, d, vec3f(0.0, -1.0, 0.0), size);
  cutPlane(&span, o, d, vec3f(2.0, 1.0, 0.0), size);
  cutPlane(&span, o, d, vec3f(-2.0, 1.0, 0.0), size);
  cutPlane(&span, o, d, vec3f(0.0, 1.0, 2.0), size);
  cutPlane(&span, o, d, vec3f(0.0, 1.0, -2.0), size);
  return firstHit(span);
}

// The radius is size at the bottom. It shrinks to nothing at the top of a cone.
fn hitRound(o: vec3f, d: vec3f, size: f32, isCone: bool) -> vec4f {
  let shrink = select(0.0, 0.5, isCone);
  // At height y the radius is base - shrink * y.
  let base = select(size, 0.5 * size, isCone);
  let r = base - shrink * o.y;
  let a = d.x * d.x + d.z * d.z - shrink * shrink * d.y * d.y;
  let b = o.x * d.x + o.z * d.z + shrink * d.y * r;
  let c = o.x * o.x + o.z * o.z - r * r;

  var span = WHOLE_RAY;
  cutPlane(&span, o, d, vec3f(0.0, -1.0, 0.0), size);
  cutPlane(&span, o, d, vec3f(0.0, 1.0, 0.0), size);
  let discriminant = b * b - a * c;
  if (discriminant < 0.0) {
    return MISSED;
  }
  let root = sqrt(discriminant);
  let q = -(b + select(-1.0, 1.0, b >= 0.0) * root);
  var t1 = q / select(a, 1e-9, abs(a) < 1e-9);
  var t2 = c / select(q, 1e-9, abs(q) < 1e-9);
  if (t1 > t2) { let swap = t1; t1 = t2; t2 = swap; }
  if (a >= 0.0) {
    if (t1 > span.enter) { span.enter = t1; span.enterNormal = roundNormal(o + d * t1, shrink); }
    if (t2 < span.leave) { span.leave = t2; span.leaveNormal = roundNormal(o + d * t2, shrink); }
  } else if (d.y > 0.0) {
    // A steep ray up a cone is inside from below until it meets the side.
    if (t1 < span.leave) { span.leave = t1; span.leaveNormal = roundNormal(o + d * t1, shrink); }
  } else {
    if (t2 > span.enter) { span.enter = t2; span.enterNormal = roundNormal(o + d * t2, shrink); }
  }
  return firstHit(span);
}

fn roundNormal(p: vec3f, shrink: f32) -> vec3f {
  return vec3f(p.x, shrink * length(p.xz), p.z);
}

fn ringDistance(p: vec3f, size: f32) -> f32 {
  return length(vec2f(length(p.xy) - RING_RADIUS * size, p.z)) - (1.0 - RING_RADIUS) * size;
}

fn ringNormal(p: vec3f, size: f32) -> vec3f {
  let middle = normalize(p.xy + vec2f(1e-9, 0.0)) * RING_RADIUS * size;
  return normalize(p - vec3f(middle, 0.0));
}

// Stands upright. The exact solution is not precise enough in 32 bits, so
// the ray walks as far as the surface is away until it arrives.
fn hitRing(o: vec3f, d: vec3f, size: f32) -> vec4f {
  let along = -dot(o, d);
  let offset = o + d * along;
  let h2 = size * size - dot(offset, offset);
  if (h2 < 0.0) { return MISSED; }
  let end = along + sqrt(h2);
  var t = max(EPSILON, along - sqrt(h2));
  if (end <= EPSILON) { return MISSED; }

  // Rays that start on the surface go to the side they point to.
  let first = ringDistance(o + d * t, size);
  var side = sign(first);
  if (abs(first) < 3.0 * EPSILON && t < 2.0 * EPSILON) {
    side = select(-1.0, 1.0, dot(ringNormal(o, size), d) > 0.0);
    t += 2.0 * EPSILON;
  }
  let clear = t + 4.0 * EPSILON;
  for (var i = 0u; i < 96u && t < end; i++) {
    let gap = side * ringDistance(o + d * t, size);
    if (gap < 2e-4 && (t > clear || along - sqrt(h2) > EPSILON)) {
      return vec4f(ringNormal(o + d * t, size), t);
    }
    t += max(gap, 2e-4);
  }
  return MISSED;
}

fn unpackNormal(bits: u32) -> vec3f {
  let p = unpack2x16snorm(bits);
  let z = 1.0 - abs(p.x) - abs(p.y);
  let folded = (1.0 - abs(p.yx)) * select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));
  return normalize(vec3f(select(folded, p, z >= 0.0), z));
}

// Where the ray enters a box of the tree, or 1e9 when it misses.
fn enterBox(place: u32, o: vec3f, inverse: vec3f, limit: f32) -> f32 {
  let t1 = (bitcast<vec3f>(models[place].xyz) - o) * inverse;
  let t2 = (bitcast<vec3f>(models[place + 1u].xyz) - o) * inverse;
  let near = min(t1, t2);
  let far = max(t1, t2);
  let enter = max(max(near.x, near.y), max(near.z, 0.0));
  let leave = min(min(far.x, far.y), min(far.z, limit));
  return select(1e9, enter, enter <= leave);
}

// Looks only into boxes that the ray goes through, the nearest first.
fn hitModel(origin: vec3f, d: vec3f, size: f32, root: u32, isGlass: bool) -> vec4f {
  let o = origin / size;
  let start = EPSILON / size;
  let inverse = 1.0 / select(d, vec3f(1e-9), abs(d) < vec3f(1e-9));
  var nearest = 1e8;
  var triangle = 0u;
  var spot = vec2f(0.0);
  var stack: array<u32, MODEL_STACK>;
  var waiting = 0;
  var place = root;
  if (enterBox(root, o, inverse, nearest) > nearest) { return MISSED; }
  loop {
    let first = models[place].w;
    let count = models[place + 1u].w;
    var next = 0u;
    if (count == 0u) {
      let a = enterBox(first, o, inverse, nearest);
      let b = enterBox(first + 2u, o, inverse, nearest);
      let isNearA = a <= b;
      if (min(a, b) < 1e9) {
        next = select(first + 2u, first, isNearA);
        if (max(a, b) < 1e9 && waiting < MODEL_STACK) {
          stack[waiting] = select(first, first + 2u, isNearA);
          waiting++;
        }
      }
    } else {
      for (var i = first; i < first + 3u * count; i += 3u) {
        let corner = bitcast<vec3f>(models[i].xyz);
        let u = bitcast<vec3f>(models[i + 1u].xyz) - corner;
        let v = bitcast<vec3f>(models[i + 2u].xyz) - corner;
        let p = cross(d, v);
        let area = dot(u, p);
        if (abs(area) < 1e-12) { continue; }
        let s = o - corner;
        let a = dot(s, p) / area;
        let q = cross(s, u);
        let b = dot(d, q) / area;
        let t = dot(v, q) / area;
        if (a >= 0.0 && b >= 0.0 && a + b <= 1.0 && t > start && t < nearest) {
          nearest = t;
          triangle = i;
          spot = vec2f(a, b);
        }
      }
    }
    if (next == 0u) {
      if (waiting == 0) { break; }
      waiting--;
      next = stack[waiting];
    }
    place = next;
  }
  if (nearest > 1e7) { return MISSED; }

  let corner = bitcast<vec3f>(models[triangle].xyz);
  let u = bitcast<vec3f>(models[triangle + 1u].xyz) - corner;
  let v = bitcast<vec3f>(models[triangle + 2u].xyz) - corner;
  var normal = unpackNormal(models[triangle].w) * (1.0 - spot.x - spot.y)
    + unpackNormal(models[triangle + 1u].w) * spot.x + unpackNormal(models[triangle + 2u].w) * spot.y;
  // A rounded normal can lean over the edge. It has to stay on the side of the triangle that was hit.
  let isBehind = dot(cross(u, v), d) > 0.0;
  if ((dot(normal, d) > 0.0) != isBehind) { normal -= 1.01 * dot(normal, d) * d; }
  // Only glass has an inside. Everything else looks the same from both sides.
  if (isBehind && !isGlass) { normal = -normal; }
  return vec4f(normalize(normal), nearest * size);
}

// Distance in w, outward normal in xyz. With isSolid the normal of a model
// points outward even where the ray leaves it.
fn hitObject(origin: vec3f, dir: vec3f, index: u32, isSolid: bool) -> vec4f {
  let object = scene.objects[index];
  if (object.shape == SPHERE) {
    let t = hitSphere(origin, dir, object.center, object.size);
    return vec4f((origin + dir * t - object.center) / object.size, t);
  }
  // Most rays miss the sphere around the object.
  let offset = origin - object.center;
  let nearest = offset - dir * dot(offset, dir);
  var around = object.size * 1.7321;
  if (object.shape == BAR) { around = object.halfLength; }
  if (dot(nearest, nearest) > around * around) { return MISSED; }

  let o = toObject(offset, index);
  let d = toObject(dir, index);
  var found: vec4f;
  switch (object.shape) {
    case CUBE: { found = hitBox(o, d, vec3f(object.size)); }
    case CYLINDER: { found = hitRound(o, d, object.size, false); }
    case CONE: { found = hitRound(o, d, object.size, true); }
    case PYRAMID: { found = hitPyramid(o, d, object.size); }
    case GEM: { found = hitGem(o, d, object.size); }
    case RING: { found = hitRing(o, d, object.size); }
    case MODEL: {
      if (MODELS) { found = hitModel(o, d, object.size, u32(object.halfLength), isSolid || object.material == GLASS_MATERIAL); }
    }
    default: { found = hitBar(o, d, object.size, object.halfLength); }
  }
  if (found.w < 0.0) { return found; }
  return vec4f(toWorld(found.xyz, index), found.w);
}

// An object the way it shows. One with holes, or one that is joined to others,
// follows the ray from surface to surface of everything involved, up to the
// first one that is left. A ray is inside of whatever it is going to leave next.
// There is only one call of hitObject, because every copy of it takes the
// graphics driver seconds to compile.
fn hitVisible(origin: vec3f, dir: vec3f, index: u32) -> vec4f {
  let cuts = scene.objects[index].cuts;
  var others = cuts | scene.objects[index].peers;
  let isWhole = !CARVING || others == 0u;
  var next: array<vec4f, MAX_OTHERS>;
  var objects: array<u32, MAX_OTHERS>;
  var count = 1u;
  var place = 0u; // in the lists, of the object to look at
  var object = index;
  var start = 0.0;

  for (var step = 0; step < 56; step++) {
    var found = hitObject(origin + dir * start, dir, object, !isWhole);
    if (isWhole) { return found; }
    found.w = select(-1.0, found.w + start, found.w > 0.0);
    if (place == 0u && found.w < 0.0) { return MISSED; }
    next[place] = found;
    objects[place] = object;

    if (others != 0u && count < MAX_OTHERS) {
      object = firstTrailingBit(others);
      others &= others - 1u;
      place = count;
      count++;
      continue;
    }

    place = 0u;
    var nearest = next[0].w;
    for (var i = 1u; i < count; i++) {
      if (next[i].w < 0.0) { continue; }
      // Where two surfaces lie in the same place, the hole wins.
      let t = next[i].w + select(2.0, -2.0, dot(next[i].xyz, dir) < 0.0) * 1e-4;
      if (t < nearest) { nearest = t; place = i; }
    }
    object = objects[place];
    let isCut = place > 0u && ((cuts >> object) & 1u) == 1u;
    var isLeft = place == 0u || (isCut && dot(next[0].xyz, dir) > 0.0);
    for (var i = 1u; i < count && isLeft; i++) {
      // A joined object hides the surface of this one, but not of a hole through both.
      if (i == place || (isCut && ((cuts >> objects[i]) & 1u) == 0u)) { continue; }
      if (next[i].w > 0.0 && dot(next[i].xyz, dir) > 0.0) { isLeft = false; }
    }
    start = next[place].w;
    if (isLeft) { return vec4f(select(next[place].xyz, -next[place].xyz, isCut), start); }
  }
  return MISSED;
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

// The floor: a slab that stands in the water, with its top at y = 0.
fn hitFloor(origin: vec3f, dir: vec3f) -> vec4f {
  return hitBox(origin + vec3f(0.0, 0.5, 0.0), dir, vec3f(scene.floorReach, 0.5, scene.floorReach));
}

fn findHit(origin: vec3f, dir: vec3f) -> Hit {
  // Mountains and islands stand in the sea. Other land goes on to the horizon.
  let ground = select(TERRAIN_MATERIAL, WATER_MATERIAL, scene.land <= ISLANDS);
  var hit = Hit(hitWater(origin, dir), vec3f(0.0, 1.0, 0.0), ground, NO_OBJECT);
  for (var i = 0u; i < scene.objectCount; i++) {
    let found = hitVisible(origin, dir, i);
    if (isCloser(found.w, hit)) { hit = Hit(found.w, found.xyz, scene.objects[i].material, i32(i)); }
  }
  if (scene.floorMaterial != NO_FLOOR) {
    let board = hitFloor(origin, dir);
    if (isCloser(board.w, hit)) { hit = Hit(board.w, board.xyz, scene.floorMaterial, NO_OBJECT); }
  }
  let terrain = hitTerrain(origin, dir, select(1e9, hit.distance, hit.distance > 0.0));
  if (terrain > 0.0) {
    hit = Hit(terrain, terrainNormal(origin + dir * terrain), TERRAIN_MATERIAL, NO_OBJECT);
  }
  return hit;
}

fn shadowOf(material: u32) -> f32 {
  return select(0.0, GLASS_SHADOW, material == GLASS_MATERIAL);
}

// How much sun or moon reaches a point: one ray, so every shadow has a hard edge.
// Glass dims the light without bending it. The water is below the light
// and casts no shadow.
fn directLight(origin: vec3f, sun: vec3f) -> f32 {
  var light = 1.0;
  for (var i = 0u; i < scene.objectCount; i++) {
    if (hitVisible(origin, sun, i).w > 0.0) { light *= shadowOf(scene.objects[i].material); }
    if (light == 0.0) { return 0.0; }
  }
  if (scene.floorMaterial != NO_FLOOR && hitFloor(origin, sun).w > 0.0) {
    light *= shadowOf(scene.floorMaterial);
  }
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

  if (scene.clouds == 1u && dir.y > 0.01) {
    // A flat layer high above, seen from below. It thins out into the haze.
    let p = vec3f(dir.x, 0.0, dir.z) / (dir.y + 0.06) * 0.9 + vec3f(3.0, 0.0, 9.0);
    let puffs = clouds(p + 0.6 * clouds(p * 0.7 + 4.0)) + 0.16 * (noise(p * 0.45) - 0.5);
    let cover = smoothstep(0.50, 0.68, puffs) * smoothstep(0.01, 0.16, dir.y);
    let shade = smoothstep(0.55, 0.85, puffs);
    let bright = min(mood.ambient + 0.62 * mood.lightColor + 0.25 * mood.horizon, vec3f(1.0));
    color = mix(color, mix(bright, 0.62 * bright + 0.25 * mood.horizon, shade), 0.94 * cover);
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

// Several octaves of noise, 0 to 1.
fn clouds(point: vec3f) -> f32 {
  var p = point;
  var sum = 0.0;
  var strength = 0.5;
  for (var i = 0; i < 4; i++) {
    sum += strength * noise(p);
    p = p.yzx * 2.03 + 7.1;
    strength *= 0.5;
  }
  return sum / 0.9375;
}

fn checker(p: vec3f) -> vec3f {
  let tile = vec3i(floor(p));
  return select(CHECKER_LIGHT, CHECKER_DARK, ((tile.x + tile.y + tile.z) & 1) == 1);
}

fn marble(p: vec3f) -> vec3f {
  let bend = clouds(p * 0.7);
  let vein = abs(sin((p.x + 0.7 * p.y + 0.5 * p.z) * 1.1 + 8.0 * bend));
  let color = mix(vec3f(0.20, 0.23, 0.34), vec3f(0.95, 0.94, 0.92), pow(vein, 0.45));
  return color * (0.86 + 0.2 * noise(p * 5.0));
}

// Rings around a trunk that stands a little crooked.
fn wood(p: vec3f) -> vec3f {
  let trunk = p.xz + vec2f(0.35, 0.2) * p.y + vec2f(0.5, 0.3);
  let ring = fract(length(trunk) * 5.0 + 1.4 * noise(p * vec3f(1.5, 0.6, 1.5)));
  let grain = noise(p * vec3f(26.0, 2.0, 26.0));
  let color = mix(vec3f(0.80, 0.46, 0.18), vec3f(0.36, 0.15, 0.05), smoothstep(0.15, 0.9, ring) * smoothstep(1.0, 0.92, ring));
  return color * (0.8 + 0.35 * grain);
}

// Bands of colour that no mineral has.
fn alien(p: vec3f) -> vec3f {
  let n = clouds(p * 1.5);
  let bands = 0.5 + 0.5 * cos(6.2832 * (2.6 * n + vec3f(0.62, 0.05, 0.42)));
  let ridge = smoothstep(0.0, 0.16, abs(fract(n * 7.0) - 0.5));
  return (0.1 + 1.1 * bands) * mix(0.35, 1.0, ridge);
}

// Where the crust is open: 1 in the middle of a crack.
fn lavaCrack(p: vec3f) -> f32 {
  return crackAt(clouds(p * 1.9));
}

fn crackAt(n: f32) -> f32 {
  return smoothstep(0.085, 0.0, abs(n - 0.5));
}

// The numbers are the same as MATERIAL_INDEX in scene.ts. A switch, because
// some graphics cards copy a whole constant array for every look into it.
fn materialOf(index: u32) -> Material {
  switch (index) {
    case WATER_MATERIAL: { return Material(vec3f(1.0), WATER, 0.0); }
    case TERRAIN_MATERIAL: { return Material(vec3f(1.0), ROCK, 0.0); }
    case 2u: { return Material(vec3f(0.94, 0.95, 0.98), CHROME, 0.0); }
    case 3u: { return Material(vec3f(1.0, 0.74, 0.28), CHROME, 0.0); } // gold
    case GLASS_MATERIAL: { return Material(vec3f(0.90, 0.99, 0.97), GLASS, 0.0); }
    case 5u: { return Material(vec3f(1.0, 0.16, 0.10), GLOSSY, 0.0); } // red
    case 6u: { return Material(vec3f(1.0), CHECKER, 0.0); }
    case 7u: { return Material(vec3f(1.0), MARBLE, 0.14); }
    case 8u: { return Material(vec3f(1.0), WOOD, 0.05); }
    case 9u: { return Material(vec3f(1.0), ALIEN, 0.10); }
    default: { return Material(vec3f(1.0), LAVA, 0.0); }
  }
}

// p is in the object's own space, so the pattern moves and turns with it.
fn colorOf(material: Material, p: vec3f) -> vec3f {
  switch (material.kind) {
    case CHECKER: { return checker(p); }
    case MARBLE: { return marble(p); }
    case WOOD: { return wood(p); }
    case ALIEN: { return alien(p); }
    case LAVA: { return vec3f(0.13, 0.09, 0.09) * (0.5 + noise(p * 9.0)); }
    default: { return material.color; }
  }
}

fn lavaGlow(p: vec3f) -> vec3f {
  let crack = lavaCrack(p);
  return crack * mix(vec3f(0.9, 0.08, 0.0), vec3f(1.0, 0.75, 0.15), crack * crack);
}

// Dents the surface of the rough materials. Only the shading changes.
fn bumped(kind: u32, p: vec3f, normal: vec3f) -> vec3f {
  let step = 0.02;
  let isAlien = kind == ALIEN;
  var slope = vec3f(0.0);
  // Both sides along every axis. One call in a loop compiles much faster than six.
  for (var i = 0; i < 6; i++) {
    let axis = i >> 1u;
    let direction = select(-1.0, 1.0, (i & 1) == 1);
    var side = vec3f(0.0);
    side[axis] = direction * step;
    let n = clouds((p + side) * select(1.9, 1.5, isAlien));
    slope[axis] += direction * select(-crackAt(n), n, isAlien);
  }
  slope *= select(0.10, 0.5, kind == ALIEN) / (2.0 * step);
  return normalize(normal - 0.5 * (slope - normal * dot(slope, normal)));
}

// The same for whatever was hit. The floor lies straight in the world.
fn turnedBack(hit: Hit, v: vec3f) -> vec3f {
  if (hit.object == NO_OBJECT) { return v; }
  return toObject(v, u32(hit.object));
}

fn turned(hit: Hit, v: vec3f) -> vec3f {
  if (hit.object == NO_OBJECT) { return v; }
  return toWorld(v, u32(hit.object));
}

// Position in the pattern of a material. One unit is half the size of an
// object, or one tile of the floor.
fn patternPosition(hit: Hit, point: vec3f) -> vec3f {
  // Just below the surface, or a face between two tiles would flicker.
  let inner = point - hit.normal * EPSILON;
  if (hit.object == NO_OBJECT) { return inner + vec3f(0.0, 1.0, 0.0); }
  let object = scene.objects[hit.object];
  return turnedBack(hit, inner - object.center) * 2.0 / object.size;
}

// The colours of the other kinds of land. detail is 1 nearby and 0 far away,
// where small patterns would turn into flicker.
fn soil(point: vec3f, normal: vec3f, detail: f32) -> vec3f {
  let coarse = noise(point * 0.35 + 30.0);
  let medium = mix(0.5, noise(point * 1.7), detail);
  let fine = mix(0.5, noise(point * 9.0), detail);
  switch (scene.land) {
    case HILLS: {
      let meadow = mix(vec3f(0.20, 0.46, 0.12), vec3f(0.52, 0.66, 0.20), smoothstep(0.3, 0.7, 0.6 * coarse + 0.4 * medium));
      let earth = vec3f(0.45, 0.32, 0.18);
      return mix(earth, meadow, smoothstep(0.62, 0.78, normal.y + 0.15 * (medium - 0.5))) * (0.78 + 0.44 * fine);
    }
    case DUNES: {
      let sand = mix(vec3f(0.93, 0.66, 0.36), vec3f(0.98, 0.80, 0.52), coarse);
      return sand * (0.92 + 0.16 * fine);
    }
    case CANYON: {
      let layer = point.y * 3.1 + 0.9 * medium;
      let band = 0.5 + 0.5 * sin(layer * 2.3) * sin(layer * 0.9 + 1.0);
      let wall = mix(vec3f(0.56, 0.20, 0.11), vec3f(0.95, 0.62, 0.38), band);
      let dust = mix(vec3f(0.80, 0.42, 0.24), vec3f(0.88, 0.54, 0.32), coarse);
      return mix(wall, dust, smoothstep(0.80, 0.93, normal.y)) * (0.85 + 0.3 * fine);
    }
    case CRATERS: {
      let dust = mix(vec3f(0.38, 0.38, 0.42), vec3f(0.70, 0.69, 0.68), smoothstep(0.25, 0.75, 0.7 * coarse + 0.3 * medium));
      return dust * (0.80 + 0.4 * fine);
    }
    default: {
      let snow = mix(vec3f(0.80, 0.90, 0.97), vec3f(0.97, 0.99, 1.0), medium);
      let wall = mix(vec3f(0.16, 0.52, 0.72), vec3f(0.50, 0.82, 0.92), 0.5 + 0.5 * sin(point.y * 7.0 + 3.0 * medium));
      // Snow lies on the sheets, and the frozen sea between them is bare.
      let bare = mix(vec3f(0.34, 0.66, 0.80), vec3f(0.60, 0.85, 0.93), coarse);
      let crack = detail * smoothstep(0.035, 0.0, abs(noise(vec3f(point.x, 0.0, point.z) * 0.8) - 0.5));
      let flat = mix(mix(bare, vec3f(0.92, 0.98, 1.0), crack), snow, smoothstep(-0.2, 0.15, point.y));
      return mix(wall, flat, smoothstep(0.75, 0.92, normal.y));
    }
  }
}

// Small dents: ripples in the sand, stones in the dust.
fn soilNormal(point: vec3f, normal: vec3f, detail: f32) -> vec3f {
  if (scene.land == ICE) { return normal; }
  let isDune = scene.land == DUNES;
  var n: vec3f;
  for (var i = 0; i < select(3, 1, isDune); i++) {
    var p = point * select(vec3f(5.0), vec3f(0.6, 0.0, 0.6), isDune);
    if (i > 0) { p[2 * i - 2] += 0.3; }
    n[i] = noise(p);
  }
  var slope = 0.45 * (n.yz - n.x);
  if (isDune) { slope = vec2f(0.35, 0.94) * 0.16 * cos((point.x * 0.35 + point.z * 0.94 + 1.6 * n.x) * 15.0); }
  return normalize(normal - detail * vec3f(slope.x, 0.0, slope.y));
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
  if (scene.land == ISLANDS) { return color; } // too warm for snow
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

    var material = materialOf(hit.material);
    if (hit.object != NO_OBJECT && scene.objects[hit.object].color != 0u) {
      material.color = unpack4x8unorm(scene.objects[hit.object].color).rgb;
    }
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
    let isSoil = SOIL && material.kind == ROCK && scene.land > ISLANDS;
    let detail = exp(-hit.distance * 0.035);
    if (isSoil) {
      normal = soilNormal(point, normal, detail);
      // Bare ice is a dull mirror.
      if (scene.land == ICE) { material.mirror = 0.3 * smoothstep(0.98, 1.0, normal.y) * smoothstep(0.1, -0.2, point.y); }
    }
    let pattern = patternPosition(hit, point);
    if (material.kind == ALIEN || material.kind == LAVA) {
      normal = turned(hit, bumped(material.kind, pattern, turnedBack(hit, normal)));
    }
    var mirrored = reflect(ray.dir, normal);
    if (isWater) { mirrored = normalize(vec3f(mirrored.x, abs(mirrored.y), mirrored.z)); }
    if (material.mirror > 0.0) {
      // A dent can send the reflection into the object. Turn it back out.
      mirrored = normalize(mirrored - 1.01 * min(dot(mirrored, hit.normal), 0.0) * hit.normal);
    }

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
        var base: vec3f;
        if (material.kind == ROCK) {
          if (isSoil) { base = soil(point, hit.normal, detail) * (1.0 - material.mirror); } else { base = rock(point, hit.normal); }
        } else if (isWater) {
          base = mood.water * (1.0 - waterMirror);
        } else {
          base = colorOf(material, pattern) * (1.0 - material.mirror);
          // Far away the tiles are smaller than a pixel. Their average is calmer than noise.
          if (material.kind == CHECKER && hit.object == NO_OBJECT) {
            base = mix(base, 0.5 * (CHECKER_LIGHT + CHECKER_DARK), smoothstep(50.0, 220.0, hit.distance));
          }
        }
        color += ray.weight * base * (mood.ambient + mood.lightColor * light * max(facing, 0.0));
        if (material.kind == LAVA) { color += ray.weight * lavaGlow(pattern); }
      }
      if (material.kind == CHROME || material.kind == GLASS || material.kind == GLOSSY || material.mirror > 0.0) {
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
      } else if (material.mirror > 0.0) {
        next.weight = ray.weight * material.mirror;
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

// Whether more samples would change a pixel by less than the eye can see. The
// samples are spread evenly, so their error shrinks faster than that of random ones.
fn isSettled(pixel: u32) -> bool {
  let sum = accum[pixel];
  let mean = dot(sum.rgb, BRIGHTNESS) / sum.a;
  let variance = max(squares[pixel] / sum.a - mean * mean, 0.0);
  return sqrt(variance) * pow(sum.a, -0.8) < MOST_ERROR;
}

// Looks at the neighbours too, because an edge can hide between the first samples of a pixel.
fn isAreaSettled(at: vec2i) -> bool {
  let last = vec2i(frame.size) - 1;
  for (var y = max(at.y - 1, 0); y <= min(at.y + 1, last.y); y++) {
    for (var x = max(at.x - 1, 0); x <= min(at.x + 1, last.x); x++) {
      if (!isSettled(u32(y) * frame.size.x + u32(x))) { return false; }
    }
  }
  return true;
}

// Position inside the pixel: the centre first, then an even spread (R2 sequence).
fn jitter(index: u32) -> vec2f {
  return fract(0.5 + f32(index) * vec2f(0.7548776662, 0.5698402910));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let at = vec2u(id.x, id.y + frame.firstRow);
  if (any(at >= frame.size)) { return; }

  let pixel = at.y * frame.size.x + at.x;
  let isFirst = frame.sampleIndex == 0u;
  if (frame.isAdaptive == 1u && frame.sampleIndex >= LEAST_SAMPLES && isAreaSettled(vec2i(at))) { return; }

  let size = vec2f(frame.size);
  let count = select(u32(accum[pixel].a), 0u, isFirst);
  let film = (2.0 * (vec2f(at) + jitter(count)) - size) / size.y;

  let dir = normalize(scene.forward + film.x * scene.right - film.y * scene.up);

  let color = vec4f(trace(scene.cameraPos, dir), 1.0);
  accum[pixel] = select(accum[pixel] + color, color, isFirst);
  if (frame.isAdaptive == 1u) {
    let brightness = dot(color.rgb, BRIGHTNESS);
    squares[pixel] = select(squares[pixel], 0.0, isFirst) + brightness * brightness;
  }
}
