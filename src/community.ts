import { parseScene, writeScene } from './format';
import type { Scene } from './scene';
import { download } from './studio';

// Scenes that people sent through GitHub. They are part of the page, so
// nothing is fetched from elsewhere, but each one loads only when it is opened.
const texts = import.meta.glob<string>('../community/*.json', { query: '?raw', import: 'default' });
const names = import.meta.glob<unknown>('../community/*.json', { eager: true, import: 'name' });
const authors = import.meta.glob<unknown>('../community/*.json', { eager: true, import: 'author' });
/** Rendered by CYBRE3D itself. */
const pictures = import.meta.glob<string>('../community/*.jpg', { eager: true, query: '?url', import: 'default' });

const ADDRESS = 'community/';
/** Longest name of a scene or a person. The same as in tools/check-community.mjs. */
const MAX_NAME = 40;

export interface CommunityHost {
  scene: Scene;
  /** Replaces the scene, as one step that can be undone. */
  show(scene: Scene): Promise<void>;
  say(message: string): void;
}

const textOf = (value: unknown) => (typeof value === 'string' ? value.slice(0, MAX_NAME) : '');

const SCENES = Object.keys(texts).map((path) => ({
  id: path.slice(path.lastIndexOf('/') + 1, -'.json'.length),
  name: textOf(names[path]) || 'Untitled',
  author: textOf(authors[path]) || 'unknown',
  picture: pictures[path.replace(/json$/, 'jpg')],
  load: texts[path]!,
}));

/** A name that is safe for a file: "Ring gate!" becomes "ring-gate". */
const fileNameOf = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replaceAll('ł', 'l')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'my-scene';

/** The gallery of scenes from other people, and the way to add one. */
export function createCommunity(host: CommunityHost) {
  const element = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
  const dialog = element<HTMLDialogElement>('#community');
  const nameField = element<HTMLInputElement>('#scene-name');
  const authorField = element<HTMLInputElement>('#scene-author');
  const note = element<HTMLElement>('#community-note');

  const open = async ({ id, name, author, load }: (typeof SCENES)[number]) => {
    try {
      await host.show(parseScene(await load()));
    } catch (error) {
      host.say(`Could not open ${name}: ${error instanceof Error ? error.message : String(error)}.`);
      return;
    } finally {
      dialog.close();
    }
    history.replaceState(null, '', `#${ADDRESS}${id}`);
    host.say(`${name} by ${author}. Change anything you like.`);
  };

  for (const entry of SCENES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.classList.toggle('blank', !entry.picture);
    if (entry.picture) button.style.backgroundImage = `url(${entry.picture})`;
    const name = document.createElement('span');
    name.textContent = entry.name;
    const author = document.createElement('small');
    author.textContent = entry.author;
    button.append(name, author);
    button.addEventListener('click', () => void open(entry));
    element('#gallery').append(button);
  }

  element('#open-community').addEventListener('click', () => {
    note.textContent = '';
    dialog.showModal();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close(); // a click beside it
  });
  element<HTMLFormElement>('#contribute').addEventListener('submit', (event) => {
    event.preventDefault();
    if (host.scene.mountains && 'picture' in host.scene.mountains) {
      note.textContent = 'The gallery takes no land from pictures. Click New land first.';
      return;
    }
    const name = nameField.value.trim();
    const file = { name, author: authorField.value.trim(), ...(JSON.parse(writeScene(host.scene)) as object) };
    const fileName = `${fileNameOf(name)}.json`;
    download(new Blob([`${JSON.stringify(file, null, 2)}\n`], { type: 'application/json' }), fileName);
    note.textContent = `Saved ${fileName}. Now drop it on the GitHub page.`;
  });

  return {
    /** Opens the scene that the address names, if it names one. */
    async openAddress(hash: string) {
      const entry = SCENES.find(({ id }) => hash === `#${ADDRESS}${id}`);
      if (entry) await open(entry);
    },
  };
}
