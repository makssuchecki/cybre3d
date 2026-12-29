# Optional: connect Claude

CYBRE3D is made for building scenes by hand, and the editor has no button for this. If you still want help, [Claude](https://claude.ai) can work in the editor with you. There is no account, no key and no server of ours. You use your own Claude.

## On a computer

Claude opens the editor in your browser, changes the scene there and looks at the result. You see every step, and **Undo** brings the last scene back. This needs [Node.js](https://nodejs.org) 22.12 or newer.

First get CYBRE3D and build it:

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

Then start a new chat and ask for something like “Show a sunset with a chrome ball in CYBRE3D”.

## On a phone, or without installing anything

1. Give Claude the text of [the scene format](format.md) and [these tips](../mcp/guide.md), describe the scene, and ask for the whole scene as one JSON file.
2. Save the answer as a file that ends in `.json`.
3. In CYBRE3D, click **Open** and choose the file.

## Is it safe?

- The editor that Claude opens runs on `127.0.0.1`, which other computers cannot reach.
- Its address holds a random key that changes every time. Other web pages do not have it, so they cannot change your scene.
- Scenes from Claude are checked in the same way as [scene files](format.md) from strangers.
- The public page at [makssuchecki.github.io/cybre3d](https://makssuchecki.github.io/cybre3d/) never connects to anything.
