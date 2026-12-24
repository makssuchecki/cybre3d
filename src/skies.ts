import type { Mood } from './moods';
import alien from './presets/skies/alien.json';
import day from './presets/skies/day.json';
import dream from './presets/skies/dream.json';
import fog from './presets/skies/fog.json';
import night from './presets/skies/night.json';
import sunset from './presets/skies/sunset.json';

/** In the order of the buttons. */
const files = { day, sunset, night, fog, alien, dream };

export type SkyId = keyof typeof files;

// JSON has no tuples, so TypeScript sees the colours as lists of any length.
export const SKIES = files as unknown as Record<SkyId, { name: string; sky: Mood }>;
export const SKY_IDS = Object.keys(files) as SkyId[];

export const isSkyId = (id: string): id is SkyId => Object.hasOwn(files, id);
