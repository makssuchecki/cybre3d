import type { Vec3 } from './scene';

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

export const MOOD_VECTORS = LAYOUT.map(([vector]) => vector);
export const MOOD_SCALARS = LAYOUT.map(([, scalar]) => scalar);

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
