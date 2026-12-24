# Community scenes

Every file here shows up in CYBRE3D under **Community**.

## Add yours

1. Build a scene in [CYBRE3D](https://makssuchecki.github.io/cybre3d/) and open **Community**.
2. Under **Add your scene**, type a name for it and for yourself, and save the file.
3. Click **Open GitHub** there and drop the file on the page. GitHub makes a copy of the project for you. You need a free GitHub account.
4. Click **Propose changes**, then **Create pull request**.

A check looks at the file within a few minutes. If it finds a mistake, it says what to change. Once the scene is accepted, it gets a small picture and appears on the page.

## Rules

- One `.json` file per scene, up to 400 kB, with a file name like `ring-gate.json`.
- `name` and `author` are up to 40 characters each. A nickname is fine, and it will be public.
- No land from a picture. The kinds of land and the brush are fine.
- Only models that you made yourself or that are free to share under the license.
- By adding a scene you publish it under the [Mozilla Public License 2.0](../LICENSE), like the rest of the project.

The format is described in [docs/format.md](../docs/format.md).

## For maintainers

`npm run check` tests all files. After merging, run `npm run dev`, open http://localhost:5173/tools/pictures.html?only=community and save the new pictures here.
