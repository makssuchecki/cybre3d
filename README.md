<!-- Week 1+: replace this comment with a hero render or GIF, and put the demo link right under it. -->

# CYBRE3D

**Chrome spheres, fractal mountains and impossible skies, in your browser.**

CYBRE3D is a small open-source 3D program that makes pictures the way they looked in the 1990s. It keeps the look of early consumer raytracers and pairs it with a modern interface. Nothing to install, no mesh modelling to learn, no prompt to write: you place the objects, pick the sky and press render.

> **Status: week 5 of 8.** You can build a small scene right in the picture: drag in spheres and cubes, move them, drag the sun, fly around and grow new fractal mountains. It has controls for phones too. There is no online demo yet. Next up: materials and presets.

## The look

The look came from technical limits, so CYBRE3D rebuilds the limits instead of putting a retro filter on a modern renderer:

- Whitted-style raytracing: hard shadows, perfect reflections and refractions, no global illumination
- Procedural materials: chrome, glass, checkerboard, marble, "alien"
- Fractal terrain from heightmaps
- Infinite ground and water planes
- Gradient skies, sun and moon, distance fog and haze

## What the first version will do

In about ten minutes, in a browser tab, you will be able to:

1. Build a scene from terrain, sky, ground, water, spheres and cubes
2. Give the objects chrome, glass, checkerboard or procedural materials, or start from a preset
3. Watch it render progressively
4. Export a PNG

## What it will not do

- **Mesh modelling.** No polygons, no NURBS. Blender already exists.
- **Realism.** No PBR, no global illumination.
- **Animation**, at least not in the first version.

Good ideas that don't fit go to [LATER.md](LATER.md).

## Roadmap

| Week | Goal | Done when |
|---|---|---|
| 0 | Foundations | License and names are settled |
| 1 | Renderer spike | A sphere on a plane with a hard shadow renders progressively |
| 2 | Full Whitted | A chrome sphere sits on a checkerboard |
| 3 | Sky Lab | One scene works in four moods: day, sunset, night, fog |
| 4 | Terrain | Fractal mountains stand over water in fog |
| 5 | Scene editor | A stranger can build a scene without instructions |
| 6 | Materials and presets | One click on a preset gives you the look |
| 7 | Export and polish | Preset, edit and PNG work end to end |
| 8 | Launch | v0.1.0 is live |

The stack is TypeScript and WebGPU, with the raytracer in WGSL compute shaders. It runs in Chrome; Safari 26 is not tested yet.

## Run it locally

You need Node.js 22.12 or newer and a browser with WebGPU, such as a current Chrome.

```sh
npm install
npm run dev
```

Then open the address it prints, usually http://localhost:5173.

## License

[Mozilla Public License 2.0](LICENSE). You can use CYBRE3D in anything, including closed products. If you distribute changed versions of its files, those files stay open.

## Credits

Inspired by Bryce, the landscape program first released in 1994. CYBRE3D is an independent project and is not affiliated with or endorsed by its owners.
