# CYBRE3D

**Chrome spheres, fractal mountains and impossible skies, in your browser.**

[![Five scenes rendered with CYBRE3D](docs/pictures/scenes.gif)](https://makssuchecki.github.io/cybre3d/)

**[Try it now](https://makssuchecki.github.io/cybre3d/)**. It needs a browser with WebGPU, such as a current Chrome or Edge. Safari 26 should work but is not tested yet.

CYBRE3D is a small open-source 3D program that makes pictures the way they looked in the 1990s. It keeps the look of early consumer raytracers and pairs it with a modern interface. Nothing to install, no mesh modelling to learn, no prompt to write: you place the objects, pick the sky and press render.

![The editor, with a chrome sphere on a checkerboard](docs/pictures/editor.jpg)

## The look

The look came from technical limits, so CYBRE3D rebuilds the limits instead of putting a retro filter on a modern renderer:

- Whitted-style raytracing: hard shadows, perfect reflections and refractions, no global illumination
- Procedural materials: chrome, glass, checkerboard, marble, "alien"
- Fractal terrain from heightmaps
- Infinite ground and water planes
- Gradient skies, sun and moon, distance fog and haze

## What you can do

1. Start from a ready scene, a random one, or your own
2. Drag in spheres, cubes, cones, rings and other shapes made of chrome, gold, glass, marble, lava and more
3. Pick a sky, then grab the sun and move it
4. Grow new fractal mountains, or make them from any picture
5. Render an album cover, a wallpaper or a story, and save it as a PNG
6. Let objects spin, float or circle, and save a looping video
7. Show it all in 256 colours, on film or on an old tube screen
8. Share the scene as a link, or save it to a file and go on later

Everything happens on your own device. Nothing is uploaded, and there is no account and no tracking.

### Getting around

| | Mouse | Touch |
|---|---|---|
| Look around | Hold the wheel, or drag the sky | One finger |
| Travel | Shift and the wheel button, or the right button | Two fingers |
| Zoom | Turn the wheel | Pinch |
| Move an object | Drag it | Tap it, then drag |

With an object selected, `G` moves it, `R` turns it and `S` scales it with the mouse, as in Blender. Press `X`, `Y` or `Z` meanwhile to keep to one axis, or `Shift` with one of them to keep to the other two. This also works while you drag. Type a number for an exact amount, click to place the object, or press `Esc` to cancel.

`F` looks at the selected object, `Shift+D` copies it, `M` changes its motion, `X` removes it. `W A S D` flies, and 1, 3 and 7 on the number pad show the front, the side and the top.

## What it will not do

- **Mesh modelling.** No polygons, no NURBS. Blender already exists.
- **Realism.** No PBR, no global illumination.
- **A timeline.** Animations are simple loops, without keyframes.

Good ideas that don't fit go to [LATER.md](LATER.md).

## How it works

TypeScript and WebGPU, without a 3D library. The raytracer is one [WGSL compute shader](src/shaders/trace.wgsl) that adds one sample per pixel at a time. While you edit, it renders a light preview and then stops. Only an exported picture gets the full quality.

## Run it locally

You need Node.js 22.12 or newer and a browser with WebGPU, such as a current Chrome.

```sh
npm install
npm run dev
```

Then open the address it prints, usually http://localhost:5173.

## Contributing

Scenes, skies, materials and code are all welcome. [CONTRIBUTING.md](CONTRIBUTING.md) shows how to add each of them, and [SECURITY.md](SECURITY.md) how to report a security problem.

## License

[Mozilla Public License 2.0](LICENSE). You can use CYBRE3D in anything, including closed products. If you distribute changed versions of its files, those files stay open.

## Credits

Inspired by Bryce, the landscape program first released in 1994. CYBRE3D is an independent project and is not affiliated with or endorsed by its owners.
