CYBRE3D is a small 3D program with the look of ray traced pictures from the 1990s: chrome spheres, checkerboards, still water, fractal mountains, hard shadows and saturated skies. A scene is one JSON object.

How to make a good one:

- The camera at yaw 0 stands on the +z side and looks towards -z. x points right. The mountains start at z = -12 and lie behind the scene.
- The floor is 6 by 6, from -3 to 3 in x and z. Keep most objects on it, or use "floor": null and let them float over the water.
- An object that would sink into the floor is lifted onto it, so "center" with y = 0 means standing on the floor. Use a higher y to let it float.
- Choose one large object, about size 1, a little off the middle. Put three to six smaller ones around it, about size 0.2 to 0.5, without overlaps.
- Chrome and glass need something to reflect: a checkerboard, a colourful sky, other objects.
- "red" is plastic, and "color" gives it any colour. Few colours look better than many.
- A camera with target [0, 1.2, 0], pitch 0.1 to 0.3 and distance 7 to 9 shows the whole floor and the sky.
- Skies by name: day, sunset, night, fog, alien, dream.
- Several bars whose tips meet draw signs and letters.
- Use "motion" only when an animation is wanted.
