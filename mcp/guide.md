CYBRE3D is a small 3D program with the look of ray traced pictures from the 1990s: chrome spheres, checkerboards, still water, fractal mountains, hard shadows and saturated skies. A scene is one JSON object.

How to make a good one:

- The camera at yaw 0 stands on the +z side and looks towards -z. x points right. The mountains start at z = -12 and lie behind the scene.
- The floor is 6 by 6, from -3 to 3 in x and z. "floorSize" changes that: an even number from 2 to 200, or "endless" for a floor up to the horizon, which covers the water. Keep most objects on it, or use "floor": null and let them float over the water.
- An object that would sink into the floor is lifted onto it, so "center" with y = 0 means standing on the floor. Use a higher y to let it float.
- Choose one large object, about size 1, a little off the middle. Put three to six smaller ones around it, about size 0.2 to 0.5, without overlaps.
- Chrome and glass need something to reflect: a checkerboard, a colourful sky, other objects.
- "red" is plastic, and "color" gives it any colour. Few colours look better than many.
- A camera with target [0, 1.2, 0], pitch 0.1 to 0.3 and distance 7 to 9 shows the whole floor and the sky.
- Skies by name: day, sunset, night, fog, alien, dream.
- Several bars whose tips meet draw signs and letters.
- "land" changes the whole place: mountains and islands stand in water, hills, dunes, canyon, craters and ice reach up to the horizon. "mountains": null makes it flat. Dunes go well with sunset, craters with night.
- "shaping" raises the land at a place, for example [0, -45, 8, 10] for one peak behind the scene. It works for z from -80 to -24 and x from -30 to 30.
- "clouds": true suits day, sunset and dream.
- An object with "cut": true is invisible and takes its shape out of all it touches: a cube with a sphere cut out, a wall with a round window. Give both the same "group" when it should cut only that one.
- Use "motion" only when an animation is wanted.
