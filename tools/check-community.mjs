// Checks the scenes in community/ in the same way as the page does. Runs for every pull request.
import { readdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'vite';

const FOLDER = 'community';
const MAX_SCENE_BYTES = 400_000;
const MAX_PICTURE_BYTES = 60_000;
/** One line of 1 to 40 characters, without invisible ones. */
const NAME = /^(?! )[^\p{C}\p{Zl}\p{Zp}]{1,40}(?<! )$/u;

const vite = await createServer({ appType: 'custom', logLevel: 'error', server: { middlewareMode: true, ws: false } });
const problems = [];
let count = 0;
try {
  const { parseScene } = await vite.ssrLoadModule('/src/format.ts');
  const files = await readdir(FOLDER);
  for (const file of files) {
    if (file === 'README.md') continue;
    const problem = (text) => problems.push(`${FOLDER}/${file}: ${text}`);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*\.(json|jpg)$/.test(file)) {
      problem('the name of the file has to look like ring-gate.json');
      continue;
    }
    const { size } = await stat(`${FOLDER}/${file}`);
    if (file.endsWith('.jpg')) {
      if (size > MAX_PICTURE_BYTES) problem('the picture is too large');
      if (!files.includes(file.replace(/jpg$/, 'json'))) problem('there is no scene with this name');
      continue;
    }
    count++;
    if (size > MAX_SCENE_BYTES) {
      problem(`the file is larger than ${MAX_SCENE_BYTES / 1000} kB`);
      continue;
    }
    try {
      const text = await readFile(`${FOLDER}/${file}`, 'utf8');
      const { mountains } = parseScene(text);
      const { name, author } = JSON.parse(text);
      if (mountains && 'picture' in mountains) problem('mountains from a picture are not possible here');
      if (typeof name !== 'string' || !NAME.test(name)) problem('"name" has to be 1 to 40 characters');
      if (typeof author !== 'string' || !NAME.test(author)) problem('"author" has to be 1 to 40 characters');
    } catch (error) {
      problem(error.message);
    }
  }
} finally {
  await vite.close();
}

for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
console.log(`${count} community scenes are fine.`);
