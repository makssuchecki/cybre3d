import { parseScene, writeScene } from './format';
import type { Scene } from './scene';

const PREFIX = '#s=';
/** Longer addresses get cut off by chat programs, and nothing honest needs them. */
const MAX_LINK = 12_000;
/** A few kilobytes can unpack into gigabytes. A scene never needs more than this. */
const MAX_UNPACKED = 200_000;

export const isSceneLink = (hash: string) => hash.startsWith(PREFIX);

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

/** The part of an address that holds the whole scene. Throws an Error for scenes that do not fit. */
export async function linkFrom(scene: Scene): Promise<string> {
  if (scene.mountains && 'picture' in scene.mountains) {
    throw new Error('Mountains from a picture do not fit in a link. Save the scene as a file instead');
  }
  if (scene.objects.some(({ model }) => model)) {
    throw new Error('Models from files do not fit in a link. Save the scene as a file instead');
  }
  const short = JSON.stringify(JSON.parse(writeScene(scene)), (_, value: unknown) =>
    typeof value === 'number' ? Math.round(value * 1000) / 1000 : value,
  );
  const packed = new Blob([short]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const link = PREFIX + toBase64Url(new Uint8Array(await new Response(packed).arrayBuffer()));
  if (link.length > MAX_LINK) throw new Error('This scene does not fit in a link. Save it as a file instead');
  return link;
}

/** Reads a scene from an address, which can come from anybody. Throws an Error that says what is wrong with it. */
export async function sceneFromLink(hash: string): Promise<Scene> {
  if (hash.length > MAX_LINK) throw new Error('the link is too long');
  const damaged = new Error('the link is damaged');
  let text = '';
  try {
    const binary = atob(hash.slice(PREFIX.length).replaceAll('-', '+').replaceAll('_', '/'));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > MAX_UNPACKED) {
        void reader.cancel();
        throw damaged;
      }
    }
  } catch {
    throw damaged;
  }
  return parseScene(text);
}
