import type { ObjectMaterial, Shape } from './scene';

// Small pictures of every object, rendered by CYBRE3D itself.
const files = import.meta.glob<string>('./thumbnails/*.webp', { eager: true, query: '?url', import: 'default' });

export function thumbnail(shape: Shape, material: ObjectMaterial): string {
  return files[`./thumbnails/${shape}-${material}.webp`] ?? '';
}
