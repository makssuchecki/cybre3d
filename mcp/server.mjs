#!/usr/bin/env node
// Lets Claude work in an open CYBRE3D editor. It speaks MCP over stdin and
// stdout, and shows the editor on an address that only this computer can reach.
// It has no dependencies, reads no files except the editor, and never goes online.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { createInterface } from 'node:readline';

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const HOST = '127.0.0.1';
const MAX_BODY = 5_000_000;
const POLL_MS = 25_000;
const OPEN_MS = 45_000;
const WORK_MS = 120_000;

const here = import.meta.dirname;
const firstExisting = (...paths) => paths.find((path) => existsSync(path));
const editorFolder = firstExisting(join(here, 'editor'), join(here, '..', 'dist'));
const { version } = JSON.parse(
  readFileSync(firstExisting(join(here, 'manifest.json'), join(here, '..', 'package.json')), 'utf8'),
);
const guide = [join(here, 'guide.md'), firstExisting(join(here, 'format.md'), join(here, '..', 'docs', 'format.md'))]
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');

// The page and Claude

/** Only somebody who got the address from this program can talk to it. Other web pages cannot. */
const key = randomBytes(24).toString('base64url');
let port = 0;
let nextId = 1;
/** Commands that no page has fetched yet. */
const queue = [];
/** Commands that wait for their answer, by id. */
const running = new Map();
/** The request of the page that waits for a command. */
let poll;
let lastSeen = 0;
let openedAt = 0;

const address = () => `http://${HOST}:${port}/#claude=${key}`;

function openBrowser() {
  if (process.env.CYBRE3D_NO_BROWSER) return log(`Open ${address()}`);
  const [program, ...args] = {
    win32: ['rundll32', 'url.dll,FileProtocolHandler'],
    darwin: ['open'],
  }[process.platform] ?? ['xdg-open'];
  const child = spawn(program, [...args, address()], { stdio: 'ignore', detached: true });
  child.on('error', () => log(`Open ${address()} in a browser.`));
  child.unref();
}

const isPageThere = () => poll !== undefined || running.size > queue.length || Date.now() - lastSeen < 3000;

function sendNext() {
  if (!poll || queue.length === 0) return;
  const response = poll;
  poll = undefined;
  reply(response, 200, queue.shift());
}

/** Asks the page to do something. Opens the editor when no page is there. */
function ask(command) {
  if (!editorFolder) return Promise.reject(new Error('The editor is not built yet. Run "npm run build" in the CYBRE3D folder.'));
  if (!isPageThere() && Date.now() - openedAt > OPEN_MS) {
    openedAt = Date.now();
    openBrowser();
  }
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const entry = { id, ...command };
    const timer = setTimeout(
      () => {
        running.delete(id);
        const waiting = queue.indexOf(entry);
        if (waiting >= 0) queue.splice(waiting, 1);
        reject(new Error(waiting >= 0 ? `The editor did not open. Ask the person to open ${address()}` : 'The editor did not answer in time.'));
      },
      isPageThere() ? WORK_MS : OPEN_MS,
    );
    running.set(id, { resolve, reject, timer });
    queue.push(entry);
    sendNext();
  });
}

function finish({ id, error, scene, picture }) {
  const waiting = running.get(id);
  if (!waiting) return;
  running.delete(id);
  clearTimeout(waiting.timer);
  if (error) waiting.reject(new Error(String(error)));
  else waiting.resolve({ scene, picture });
}

// The web server

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
/** Everything that can be asked for, so no path can lead anywhere else. */
const files = new Map(
  (editorFolder ? readdirSync(editorFolder, { recursive: true, withFileTypes: true }) : [])
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => [path.slice(editorFolder.length).replaceAll('\\', '/'), path]),
);
const HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
};

function reply(response, status, value) {
  response.writeHead(status, { ...HEADERS, 'content-type': 'application/json' });
  response.end(value === undefined ? '' : JSON.stringify(value));
}

function sendFile(response, name) {
  const path = files.get(name);
  if (!path) return reply(response, 404);
  let content = readFileSync(path);
  if (name === '/index.html') {
    // Unlike the public page, this one may talk to the server it came from.
    content = content.toString('utf8').replace(/default-src (?:'|&#39;)none(?:'|&#39;);/, "$& connect-src 'self';");
  }
  response.writeHead(200, { ...HEADERS, 'content-type': TYPES[extname(name)] ?? 'application/octet-stream' });
  response.end(content);
}

async function readBody(request) {
  let size = 0;
  const parts = [];
  for await (const part of request) {
    size += part.length;
    if (size > MAX_BODY) throw new Error('too large');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

const server = createServer(async (request, response) => {
  // A foreign domain that points to this computer sends its own name here.
  if (request.headers.host !== `${HOST}:${port}`) return reply(response, 403);
  const path = new URL(request.url, `http://${HOST}`).pathname;
  if (request.method === 'GET') return sendFile(response, path === '/' ? '/index.html' : path);
  if (request.method !== 'POST' || request.headers['x-cybre3d-key'] !== key) return reply(response, 403);

  lastSeen = Date.now();
  if (path === '/claude/next') {
    if (poll) reply(poll, 409); // the newest tab wins
    poll = response;
    const timer = setTimeout(() => {
      if (poll !== response) return;
      poll = undefined;
      lastSeen = Date.now();
      reply(response, 204);
    }, POLL_MS);
    response.on('close', () => {
      clearTimeout(timer);
      if (poll === response) poll = undefined;
    });
    sendNext();
  } else if (path === '/claude/done') {
    try {
      finish(await readBody(request));
      reply(response, 204);
    } catch {
      reply(response, 400);
    }
  } else {
    reply(response, 404);
  }
});

// MCP

const TOOLS = [
  {
    name: 'read_scene',
    title: 'Look at the scene',
    description:
      'Returns the scene that is open in the CYBRE3D editor, as JSON and as a picture. Call it before changing something that the person made. Opens the editor when it is closed.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'show_scene',
    title: 'Show a scene',
    description: `Replaces the scene in the CYBRE3D editor and returns a picture of the result. Look at the picture and improve the scene when something is hidden, cut off or too dark. The person sees every step and can undo it. Always send the whole scene.\n\n${guide}`,
    inputSchema: {
      type: 'object',
      properties: { scene: { type: 'object', description: 'The whole scene, in the format described above.' } },
      required: ['scene'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

async function callTool(name, args) {
  try {
    const { scene, picture } = await ask(
      name === 'read_scene' ? { type: 'read' } : { type: 'show', scene: args?.scene ?? null },
    );
    const content = [];
    if (scene) content.push({ type: 'text', text: JSON.stringify(scene) });
    else content.push({ type: 'text', text: 'The editor shows the scene now.' });
    if (picture) content.push({ type: 'image', data: picture, mimeType: 'image/jpeg' });
    return { content };
  } catch (error) {
    return { content: [{ type: 'text', text: error.message }], isError: true };
  }
}

const log = (text) => process.stderr.write(`${text}\n`);
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

async function answer(method, params) {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'cybre3d', title: 'CYBRE3D', version },
      };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: TOOLS };
    case 'tools/call':
      if (!TOOLS.some(({ name }) => name === params?.name)) throw { code: -32602, message: 'Unknown tool' };
      return callTool(params.name, params.arguments);
    default:
      // Newer clients try server/discover first and go on with initialize after this.
      throw { code: -32601, message: 'Method not found' };
  }
}

server.listen(0, HOST, () => {
  port = server.address().port;
  const lines = createInterface({ input: process.stdin });
  lines.on('line', async (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    if (message?.id === undefined || typeof message.method !== 'string') return; // a notification
    try {
      send({ id: message.id, result: await answer(message.method, message.params) });
    } catch (error) {
      send({ id: message.id, error: { code: error.code ?? -32603, message: error.message ?? 'Internal error' } });
    }
  });
  lines.on('close', () => process.exit(0));
});
