import type { ObjectMaterial, Shape } from './scene';

export const SHAPES: readonly Shape[] = ['sphere', 'cube'];
export const MATERIALS: readonly ObjectMaterial[] = ['chrome', 'glass', 'red'];
export const MATERIAL_NAMES: Record<ObjectMaterial, string> = { chrome: 'Chrome', glass: 'Glass', red: 'Red' };

// Small pictures of every object, rendered by CYBRE3D itself.
const files = import.meta.glob<string>('./thumbnails/*.png', { eager: true, query: '?url', import: 'default' });

export function thumbnail(shape: Shape, material: ObjectMaterial): string {
  return files[`./thumbnails/${shape}-${material}.png`] ?? '';
}
