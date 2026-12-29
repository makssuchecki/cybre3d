# Scene and sky files

CYBRE3D keeps scenes and skies in JSON. Every file has a `format` and a `version`. This page describes version 1.

- Every length is in world units. One tile of the floor is 1 unit.
- `y` points up. The top of the floor is at 0 and the water at -0.25.
- Angles are in radians. Colours are `[red, green, blue]`, where 1 is full brightness on the screen. Light may be brighter than 1.

## Scene

```json
{
  "format": "cybre3d-scene",
  "version": 1,
  "camera": { "target": [0, 1.2, 0], "yaw": 0, "pitch": 0.1, "distance": 8 },
  "floor": "checker",
  "objects": [
    { "shape": "sphere", "material": "chrome", "center": [0, 1.01, 0], "size": 1, "angle": 0 }
  ],
  "sky": "day",
  "mountains": { "seed": 6 }
}
```

| Field | Meaning |
|---|---|
| `camera` | Looks at `target` from `distance` away. `yaw` turns around it, `pitch` goes up. |
| `floor` | A material, or `null` for open water. |
| `floorSize` | The side of the floor in tiles, an even number from 2 to 200, or `"endless"` for one up to the horizon. 6 when left out. |
| `objects` | Up to 32, see below. |
| `sky` | The name of a sky in [`src/presets/skies`](../src/presets/skies), or all of its values. Saved scenes always hold the values. |
| `land` | What the land is: `mountains` or `islands` in the sea, or `hills`, `dunes`, `canyon`, `craters` or `ice` up to the horizon. `mountains` when left out. |
| `mountains` | The shape of the land: `{ "seed": number }`, `{ "picture": "data:image/png;base64,..." }`, or `null` for open sea or a flat plain. |
| `shaping` | What the brush did: up to 1000 places as `[x, z, radius, height]`, with a radius from 1 to 12 and a height from -20 to 20. Nothing when left out. |
| `clouds` | `true` for clouds in the sky. None when left out. |
| `look` | How the picture is shown: `clean`, `vga`, `colors256`, `film` or `crt`. `clean` when left out. |
| `motion` | The loop of the animation: `{ "camera": "still", "sway" or "around", "seconds": 2 to 12 }`. Still when left out. |
| `models` | Up to 8 triangle models, each with a `name` and its `data`, see below. Left out when there are none. |

| Field of an object | Meaning |
|---|---|
| `size` | Radius of a sphere or ring, half the thickness of a bar, half the longest side of a model, half the height of the rest. |
| `angle` | Turns around the vertical axis. 0 when left out. |
| `tilt` | Leans to the side, before the turn. 0 when left out. |
| `halfLength` | Half the length of a bar, from tip to tip. |
| `color` | `"#c0ffee"`, or `null` for the colour of the material. Only for `chrome`, `gold`, `glass` and `red`. |
| `model` | Only for the shape `model`: which of the `models` it shows, counting from 0. |
| `cut` | `true` takes the shape of this object out of every object it touches, instead of showing it. |
| `group` | A number from 1 to 999. Objects with the same one are joined: they move together, a `cut` among them works only on them, and glass melts into one piece. |
| `motion` | What it does during the loop: `still`, `spin`, `float` or `circle` around the middle of the scene. |

Shapes: `sphere`, `cube`, `bar`, `cylinder`, `cone`, `pyramid`, `gem`, `ring`, and `model` for one of the `models` in the file.

Materials: `chrome`, `gold`, `glass`, `red`, `checker`, `marble`, `wood`, `alien`, `lava`.

The scenes in [`src/presets/scenes`](../src/presets/scenes) also have a `name`, which is shown in the list. Those in [`community`](../community) have an `author` as well.

### Models

`data` is base64 of little-endian numbers: the count of vertices and the count of triangles (32 bits each), then x, y and z of every vertex, then three vertices for every triangle (16 bits each). A position of 0 means -1 and 65534 means 1, so the longest side of a model fills the whole range. A model has at most 20,000 triangles. CYBRE3D makes this from OBJ, STL, GLB and SVG files when you open them, and from shapes that you draw. It keeps only the shape, without colours and textures. The filled areas of an SVG become a solid. Lines, text and pictures in it are left out.

## Sky

A file with `"format": "cybre3d-sky"`, a `name` and a `sky`. The values are explained next to the `Mood` type in [`src/moods.ts`](../src/moods.ts).

## Links

A link holds the same JSON after `#s=`, compressed with raw deflate and written as base64url. It is checked in the same way as a file. Mountains from a picture and models do not fit in it.

## What opening a file does

A scene file is treated as untrusted. Unknown values are refused, numbers are kept within limits, and nothing is ever loaded from the network: pictures must be inside the file.
