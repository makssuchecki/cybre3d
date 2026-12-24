import format from '../docs/format.md?raw';
import guide from '../mcp/guide.md?raw';
import { readScene, writeScene } from './format';
import { modelsOf, type Scene } from './scene';
import { SKIES, SKY_IDS } from './skies';

const KEY_START = '#claude=';
const KEY_NAME = 'cybre3d-claude-key';
/** Stands for the picture that the mountains already come from, which is too long to send around. */
const SAME_PICTURE = 'unchanged';

export interface ClaudeHost {
  scene: Scene;
  /** Replaces the scene, as one step that can be undone. */
  show(scene: Scene): Promise<void>;
  /** A small picture of the scene, as base64 of a JPEG. */
  takePicture(): Promise<string>;
  say(message: string): void;
}

/** The scene as Claude reads it: skies by name where possible, and no long pictures. */
function describe(scene: Scene): Record<string, unknown> {
  const file = JSON.parse(writeScene(scene), (_, value: unknown) =>
    typeof value === 'number' ? Math.round(value * 1000) / 1000 : value,
  ) as Record<string, unknown>;
  const known = SKY_IDS.find((id) => SKIES[id].sky === scene.sky);
  if (known) file.sky = known;
  if (scene.mountains && 'picture' in scene.mountains) file.mountains = { picture: SAME_PICTURE };
  // The triangles stay here. Claude only needs to know which models there are.
  if (file.models) file.models = modelsOf(scene.objects).map(({ name }) => ({ name }));
  return file;
}

/** Checks a scene from Claude like any other foreign scene. */
function understand(value: unknown, current: Scene): Scene {
  const file = { format: 'cybre3d-scene', version: 1, ...(value as object | null) } as Record<string, unknown>;
  const mountains = file.mountains as { picture?: unknown } | null | undefined;
  if (mountains?.picture === SAME_PICTURE) file.mountains = current.mountains;
  // What it leaves out stays as it is. Shaping belongs to the land it was made on.
  if (file.mountains === undefined) file.shaping ??= current.shaping;
  if (file.mountains === undefined) file.mountains = current.mountains;
  file.land ??= current.land;
  file.clouds ??= current.clouds;
  const models = modelsOf(current.objects);
  if (models.length > 0) file.models = models.map(({ name, data }) => ({ name, data }));
  return readScene(file);
}

/** Two ways to Claude: by copying and pasting, which works everywhere, and directly, in the editor that mcp/server.mjs opens. */
export function createClaude(host: ClaudeHost) {
  const element = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
  const dialog = element<HTMLDialogElement>('#claude');
  const wish = element<HTMLTextAreaElement>('#wish');
  const answer = element<HTMLTextAreaElement>('#answer');
  const note = element<HTMLElement>('#claude-note');

  const showAnswer = async () => {
    const text = answer.value;
    if (!text.trim()) return;
    // The answer may have words around the scene.
    const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
    let value: unknown;
    try {
      value = JSON.parse(json);
    } catch {
      note.textContent = 'There is no complete scene in this text. Copy the whole answer.';
      return;
    }
    try {
      await host.show(understand(value, host.scene));
      answer.value = '';
      dialog.close();
      host.say('Here is the scene from Claude. Change anything you like.');
    } catch (error) {
      note.textContent = `This scene does not work: ${error instanceof Error ? error.message : String(error)}. Tell Claude, and paste the new answer.`;
    }
  };

  element('#copy-wish').addEventListener('click', async () => {
    const request = wish.value.trim() || 'Surprise me with a new scene.';
    const text = [
      guide,
      format,
      `The scene that is open now:\n\n${JSON.stringify(describe(host.scene))}`,
      `What I want: ${request}`,
      'Answer with the whole new scene as one JSON code block and nothing else.',
    ].join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      note.textContent = 'Copied. Paste it into a chat with Claude, then paste the answer below.';
    } catch {
      note.textContent = 'The browser did not allow copying. Click the button once more.';
    }
  });
  answer.addEventListener('input', () => void showAnswer());
  element('#open-claude').addEventListener('click', () => {
    note.textContent = '';
    dialog.showModal();
  });
  // A click beside the dialog closes it.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  // The direct way. Only the server on this computer gives out a key.

  const run = async (command: { type?: unknown; scene?: unknown }) => {
    if (document.body.dataset.studio !== undefined) throw new Error('The person is just making a picture. Try again later');
    if (command.type === 'show') {
      await host.show(understand(command.scene, host.scene));
      dialog.close();
      host.say('Claude changed the scene. Undo brings the last one back.');
      return { picture: await host.takePicture() };
    }
    return { scene: describe(host.scene), picture: await host.takePicture() };
  };
  const listen = async (key: string) => {
    const post = (path: string, body?: unknown) =>
      fetch(path, { method: 'POST', headers: { 'x-cybre3d-key': key }, body: JSON.stringify(body ?? null) });
    document.body.dataset.claude = '';
    try {
      for (;;) {
        const response = await post('/claude/next');
        if (response.status === 204) continue;
        if (response.status === 409) throw new Error('Claude works in another tab now.');
        if (!response.ok) throw new Error('Claude is no longer connected.');
        const command = (await response.json()) as { id: number; type?: unknown; scene?: unknown };
        const result = await run(command).catch((error: unknown) => ({
          error: error instanceof Error ? error.message : String(error),
        }));
        await post('/claude/done', { id: command.id, ...result });
      }
    } catch (error) {
      delete document.body.dataset.claude;
      host.say(error instanceof TypeError ? 'Claude is no longer connected.' : (error as Error).message);
    }
  };

  return {
    /** Call when the editor is ready. */
    connect() {
      if (location.hostname !== '127.0.0.1') return;
      if (location.hash.startsWith(KEY_START)) {
        sessionStorage.setItem(KEY_NAME, location.hash.slice(KEY_START.length));
        history.replaceState(null, '', location.pathname);
      }
      const key = sessionStorage.getItem(KEY_NAME);
      if (!key) return;
      host.say('Claude is connected. Ask for a scene in your chat.');
      void listen(key);
    },
  };
}
