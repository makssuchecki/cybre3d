# Working with Claude

Describe a scene in words and let [Claude](https://claude.ai) build it. CYBRE3D has no account, no key and no server for this. You use your own Claude.

## By copying, on any device

1. In CYBRE3D, click **Ask Claude** (top right, or above the scenes on a phone), describe the scene and click **Copy for Claude**.
2. Paste it into a chat with Claude.
3. Copy the answer and paste it into the lower box. The scene appears, and **Undo** brings the old one back.

## Directly, on a computer

Claude opens the editor in your browser, changes the scene there and looks at the result. This needs [Node.js](https://nodejs.org) 20.19 or newer.

```sh
git clone https://github.com/makssuchecki/cybre3d.git
cd cybre3d
npm ci --ignore-scripts
npm run build
```

**Claude Code:** run this in the `cybre3d` folder, with the full path to it:

```sh
claude mcp add --scope user --transport stdio cybre3d -- node /full/path/to/cybre3d/mcp/server.mjs
```

**Claude desktop app:** run `npm run bundle`, then open the new file `cybre3d.mcpb`.

Then ask for something like “Show a sunset with a chrome ball in CYBRE3D”.

## Is it safe?

- The editor that Claude opens runs on `127.0.0.1`, which other computers cannot reach.
- Its address holds a random key that changes every time. Other web pages do not have it, so they cannot change your scene.
- Scenes from Claude are checked in the same way as [scene files](format.md) from strangers.
- The public page at [makssuchecki.github.io/cybre3d](https://makssuchecki.github.io/cybre3d/) never connects to anything. There, only copying works.
