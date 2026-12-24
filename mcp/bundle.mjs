// Gathers what the Claude desktop app needs into bundle/. Run by `npm run bundle`.

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));

rmSync('bundle', { recursive: true, force: true });
mkdirSync('bundle');
cpSync('dist', 'bundle/editor', { recursive: true });
cpSync('mcp/server.mjs', 'bundle/server.mjs');
cpSync('mcp/guide.md', 'bundle/guide.md');
cpSync('docs/format.md', 'bundle/format.md');
cpSync('LICENSE', 'bundle/LICENSE');
writeFileSync(
  'bundle/manifest.json',
  JSON.stringify(
    {
      manifest_version: '0.3',
      name: 'cybre3d',
      display_name: 'CYBRE3D',
      version,
      description: 'Ask Claude for scenes with the look of 1990s ray tracing, and see them appear in the editor.',
      author: { name: 'CYBRE3D', url: 'https://github.com/makssuchecki/cybre3d' },
      repository: { type: 'git', url: 'https://github.com/makssuchecki/cybre3d' },
      license: 'MPL-2.0',
      server: {
        type: 'node',
        entry_point: 'server.mjs',
        mcp_config: { command: 'node', args: ['${__dirname}/server.mjs'] },
      },
      tools: [
        { name: 'read_scene', description: 'Look at the open scene' },
        { name: 'show_scene', description: 'Show a new or changed scene' },
      ],
      compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=20.11.0' } },
    },
    null,
    2,
  ),
);
