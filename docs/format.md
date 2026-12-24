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
| `objects` | Up to 16. `size` is the radius of a sphere or half the edge of a cube. `angle` turns around the vertical axis. |
| `sky` | The name of a sky in [`src/presets/skies`](../src/presets/skies), or all of its values. Saved scenes always hold the values. |
| `mountains` | `{ "seed": number }`, `{ "picture": "data:image/png;base64,..." }`, or `null` for open sea. |

Shapes: `sphere`, `cube`.
Materials: `chrome`, `gold`, `glass`, `red`, `checker`, `marble`, `wood`, `alien`, `lava`.

The scenes in [`src/presets/scenes`](../src/presets/scenes) also have a `name`, which is shown in the list.

## Sky

A file with `"format": "cybre3d-sky"`, a `name` and a `sky`. The values are explained next to the `Mood` type in [`src/moods.ts`](../src/moods.ts).

## What opening a file does

A scene file is treated as untrusted. Unknown values are refused, numbers are kept within limits, and nothing is ever loaded from the network: pictures must be inside the file.
