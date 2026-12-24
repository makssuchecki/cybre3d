# Contributing

Thank you for helping. Scenes, skies and materials are as welcome as code.

Before you start on something bigger, open an issue. Every idea has to answer one question: **does it improve the look or the presets?** [LATER.md](LATER.md) lists what is planned and what is not.

## Set up

You need Node.js 22.12 or newer and a browser with WebGPU.

```sh
npm install
npm run dev
```

`npm run build` checks the types and builds the page. It has to pass before a pull request can be merged.

## Add a scene

The easiest way is the community gallery. [community/README.md](community/README.md) shows how, and you need nothing but the page itself and a GitHub account.

To suggest a scene for the list of ready ones:

1. Build it in CYBRE3D and press Save.
2. Move the file to `src/presets/scenes/` and add a `"name"`. [docs/format.md](docs/format.md) explains the format.
3. List it in `src/scenes.ts`.
4. Run `npm run dev`, open http://localhost:5173/tools/pictures.html and save the small picture of your scene next to the file.

## Add a sky

Copy a file in `src/presets/skies/`, change the values and list it in `src/skies.ts`. The values are explained in `src/moods.ts`.

## Add a material

1. Add its name to `MATERIALS` and its number to `MATERIAL_INDEX` in `src/scene.ts`.
2. Describe it under the same number in `materialOf` in `src/shaders/trace.wgsl`. A pattern gets its own function next to `marble` and `wood`.
3. Give it a name for people in `src/editor.ts`.
4. Save its small pictures, one for every shape, from http://localhost:5173/tools/pictures.html to `src/thumbnails/`.

## Keep the look

- Hard shadows, perfect reflections and no random noise. No global illumination and no PBR.
- Colours are display values and are never converted to linear light.
- Editing happens in the picture, not in panels full of sliders.
- No names, logos or pictures from other programs.

By contributing you agree that your work is published under the [Mozilla Public License 2.0](LICENSE).
