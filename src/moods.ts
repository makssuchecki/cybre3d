type Vec3 = readonly [number, number, number];

/** Everything about the light, the sky and the air. Colours are display values, 0 to 1. */
export interface Mood {
  /** Direction towards the sun or the moon. The camera looks along -z. */
  lightDir: Vec3;
  lightColor: Vec3;
  /** Light that reaches everything, also inside shadows. */
  ambient: Vec3;

  /** Size of the disc in the sky, as a fraction of its distance. */
  discRadius: number;
  discColor: Vec3;
  /** Where the dark side of the disc starts: 2 is a full disc, less is a crescent. */
  discPhase: number;
  glow: Vec3;
  /** Higher keeps the glow closer to the disc. */
  glowPower: number;
  stars: number;

  zenith: Vec3;
  horizon: Vec3;
  /** Below 1 the zenith colour reaches further down, above 1 the horizon colour reaches further up. */
  skyCurve: number;

  /** Colour of the haze above the horizon, and of the fog. */
  haze: Vec3;
  hazeAmount: number;
  hazeHeight: number;
  fogDensity: number;
  /** The most that fog can cover. Below 1 the horizon stays visible. */
  fogLimit: number;

  water: Vec3;
}

export const MOODS = {
  day: {
    lightDir: [-0.6, 0.62, 0.5],
    lightColor: [1.45, 1.42, 1.35],
    ambient: [0.12, 0.12, 0.16],
    discRadius: 0.03,
    discColor: [1.0, 1.0, 0.92],
    discPhase: 2,
    glow: [0.25, 0.25, 0.2],
    glowPower: 40,
    stars: 0,
    zenith: [0.0, 0.1, 0.72],
    horizon: [0.3, 0.72, 1.0],
    skyCurve: 0.45,
    haze: [0.86, 0.96, 1.0],
    hazeAmount: 0.9,
    hazeHeight: 0.035,
    fogDensity: 0.004,
    fogLimit: 0.4,
    water: [0.0, 0.3, 0.5],
  },
  sunset: {
    lightDir: [-0.34, 0.075, -1.0],
    lightColor: [2.4, 1.25, 0.5],
    ambient: [0.38, 0.17, 0.36],
    discRadius: 0.06,
    discColor: [1.0, 0.92, 0.45],
    discPhase: 2,
    glow: [0.75, 0.32, 0.0],
    glowPower: 24,
    stars: 0,
    zenith: [0.16, 0.02, 0.42],
    horizon: [0.98, 0.26, 0.42],
    skyCurve: 0.6,
    haze: [1.0, 0.52, 0.2],
    hazeAmount: 0.9,
    hazeHeight: 0.06,
    fogDensity: 0.008,
    fogLimit: 0.7,
    water: [0.2, 0.02, 0.24],
  },
  night: {
    lightDir: [0.3, 0.2, -1.0],
    lightColor: [0.75, 1.0, 1.5],
    ambient: [0.1, 0.11, 0.26],
    discRadius: 0.07,
    discColor: [0.95, 0.98, 1.0],
    discPhase: 0.7,
    glow: [0.08, 0.2, 0.3],
    glowPower: 30,
    stars: 1,
    zenith: [0.0, 0.0, 0.06],
    horizon: [0.03, 0.1, 0.36],
    skyCurve: 0.6,
    haze: [0.06, 0.32, 0.46],
    hazeAmount: 0.8,
    hazeHeight: 0.05,
    fogDensity: 0.006,
    fogLimit: 0.6,
    water: [0.0, 0.03, 0.1],
  },
  fog: {
    lightDir: [-0.5, 0.5, -0.6],
    lightColor: [0.7, 0.6, 0.62],
    ambient: [0.34, 0.26, 0.38],
    discRadius: 0.03,
    discColor: [1.0, 0.95, 0.95],
    discPhase: 2,
    glow: [0.2, 0.15, 0.1],
    glowPower: 6,
    stars: 0,
    zenith: [0.36, 0.4, 0.72],
    horizon: [0.86, 0.66, 0.82],
    skyCurve: 1.2,
    haze: [0.95, 0.72, 0.8],
    hazeAmount: 1,
    hazeHeight: 0.18,
    fogDensity: 0.03,
    fogLimit: 1,
    water: [0.3, 0.26, 0.42],
  },
} satisfies Record<string, Mood>;

export type MoodName = keyof typeof MOODS;

// The order of the Mood struct in trace.wgsl: one vec3f and one f32 per row.
const LAYOUT = [
  ['lightDir', 'discRadius'],
  ['lightColor', 'discPhase'],
  ['discColor', 'stars'],
  ['ambient', 'skyCurve'],
  ['zenith', 'hazeHeight'],
  ['horizon', 'hazeAmount'],
  ['haze', 'fogDensity'],
  ['glow', 'glowPower'],
  ['water', 'fogLimit'],
] as const satisfies readonly (readonly [keyof Mood, keyof Mood])[];

export const MOOD_BYTES = LAYOUT.length * 16;

export function packMood(mood: Mood): Float32Array<ArrayBuffer> {
  return new Float32Array(LAYOUT.flatMap(([vector, scalar]) => [...mood[vector], mood[scalar]]));
}

/** Blends two moods: t = 0 gives a, t = 1 gives b. */
export function mixMoods(a: Mood, b: Mood, t: number): Mood {
  const mix = (from: number, to: number) => from + (to - from) * t;
  const result: Record<string, number | number[]> = {};
  for (const [vector, scalar] of LAYOUT) {
    result[vector] = a[vector].map((value, i) => mix(value, b[vector][i]!));
    result[scalar] = mix(a[scalar], b[scalar]);
  }
  return result as unknown as Mood;
}
