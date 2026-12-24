import { readScene } from './format';
import chromeBay from './presets/scenes/chrome-bay.json';
import goldenHour from './presets/scenes/golden-hour.json';
import moonTemple from './presets/scenes/moon-temple.json';
import planetNine from './presets/scenes/planet-nine.json';
import softDream from './presets/scenes/soft-dream.json';

/** In the order of the list. The first one opens with the program. */
const files = {
  'chrome-bay': chromeBay,
  'golden-hour': goldenHour,
  'moon-temple': moonTemple,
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
