import { readScene } from './format';
import chromeBay from './presets/scenes/chrome-bay.json';
import craterPlanet from './presets/scenes/crater-planet.json';
import desertGate from './presets/scenes/desert-gate.json';
import goldenHour from './presets/scenes/golden-hour.json';
import iceCrown from './presets/scenes/ice-crown.json';
import moonTemple from './presets/scenes/moon-temple.json';
import planetNine from './presets/scenes/planet-nine.json';
import redCanyon from './presets/scenes/red-canyon.json';
import softDream from './presets/scenes/soft-dream.json';

/** In the order of the list. The first one opens with the program. */
const files = {
  'chrome-bay': chromeBay,
  'golden-hour': goldenHour,
  'crater-planet': craterPlanet,
  'red-canyon': redCanyon,
  'ice-crown': iceCrown,
  'moon-temple': moonTemple,
  'desert-gate': desertGate,
  'planet-nine': planetNine,
  'soft-dream': softDream,
};

// Rendered by CYBRE3D itself.
const pictures = import.meta.glob<string>('./presets/scenes/*.jpg', { eager: true, query: '?url', import: 'default' });

export const SCENES = Object.entries(files).map(([id, file]) => ({
  id,
  name: file.name,
  picture: pictures[`./presets/scenes/${id}.jpg`] ?? '',
  scene: readScene(file),
}));
