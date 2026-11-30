---
name: unplayground-build
description: Transpile or bundle JavaScript/TypeScript (Lit, Vite-style projects) inside a web page with the unplayground ES module from a CDN, without Node or npm on the user's machine. Use it when a web app stores source files (for example rows in a database table) and needs servable JS, a dist/ folder, or a real npm install / vite build in the browser.
---

# Using unplayground in a web app

`unplayground.js` is an ES module served from a CDN. Read `README.md` next to it for the full reference. This file is the decision guide.

## Pick the function

1. **Each source file is served as its own module**, and its imports are URLs or covered by an import map: use `transform(code, { path, tsconfig })` per file. Imports are kept as they are.
2. **You want one servable `dist/`** (`index.html`, `main.js`, `main.css`, assets) from a set of files: use `bundle({ files })`. npm packages come from esm.sh, at the versions in `/package.json`.
3. **The project needs Vite plugins, npm scripts or packages esm.sh cannot serve**: use `createLinux({ files, persist: true, projectId })`, then `npmInstall()`, `npmRun("build")` and `readFiles("/dist")`. npm needs no proxy. It is slow the first time (about 70 s to install, about 12 s to build) and about 1 s on later visits with `persist`.

Start with 1 or 2. Move to 3 only when 2 fails, or when the project depends on plugins.

## Steps for an existing app that serves plain JS from a table

1. Load the module once: `const up = await import(CDN_URL)`. Call `up.init()` early to start the wasm download.
2. Build a file map from the rows. Keys are absolute paths (`"/src/app.ts"`), values are strings, or `Uint8Array` for binary files.
3. For per-file output: call `up.transform(row.content, { path: row.path, tsconfig: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } } })`. Store `code` under the same path with a `.js` extension, and serve that instead of the source.
4. For a dist: call `up.bundle({ files, minify: true, sourcemap: false })`. If `ok` is false, show `messages` to the user. Otherwise store every entry of `outputs`. Keys start with `/dist/`. Values are strings, or `Uint8Array` for binary assets.
5. Serve `/dist/index.html` and its siblings from wherever you store them. All URLs inside are relative.

## Rules that prevent the usual failures

- **Lit decorators**: always pass `experimentalDecorators: true` and `useDefineForClassFields: false`, or put them in `/tsconfig.json`. Without them, Lit throws `Unsupported decorator location: field` at run time.
- **Pin npm versions** in `/package.json` (`"lit": "^3.3.0"`). Without it, `bundle()` takes the latest version from esm.sh.
- Imports that start with `http` are fetched and bundled by `bundle()`. Pass `urlImports: "external"` to keep them as they are. `transform()` never touches imports.
- `bundle()` never throws on build errors. Check `result.ok`. `transform()` throws on syntax errors.
- Do not send `node_modules`. It is never needed and never read.
- `createLinux()`: one VM per page; call `close()` when done. The VM runs as user `user`; pass `root: true` to `run()` for `apk`.
- For repeat builds, pass `persist: true` and a `projectId`, and store `/package-lock.json` (read it from `linux.fs` after an install) with the project. Pass it back in `files` next time. A repeat install then takes about 22 s instead of 75 s.
- The CDN must send CORS headers (`Access-Control-Allow-Origin: *`) for `esbuild.wasm`, `vendor/**` and `distros/**`.

## Showing progress to the user

- Pass `onEvent` to `createLinux()` and `bundle()`. It reports boot stages, phases (`node-install`, `npm-install`, `npm-run`), every command's `command-start`, `output` (with stdout and stderr apart) and `command-end`, guest file changes, and every npm package `bundle()` fetches.
- For a terminal, call `linux.attachTerminal(xtermTerminal)`. It opens an interactive shell in `/work`.
- To let the user cancel, pass `{ signal }` to `run()`, `npmInstall()` and `npmRun()`.
- See README.md, "Showing what it is doing".

## Minimal example

```js
const up = await import("https://playground.scaffoldify.com/lib/0.1.0/unplayground.js");
const res = await up.bundle({
  files: {
    "/index.html": '<script type="module" src="/src/main.ts"></script><hello-x></hello-x>',
    "/package.json": '{"dependencies":{"lit":"^3.3.0"}}',
    "/tsconfig.json": '{"compilerOptions":{"experimentalDecorators":true,"useDefineForClassFields":false}}',
    "/src/main.ts": `import { LitElement, html } from "lit";
import { customElement } from "lit/decorators.js";
@customElement("hello-x") class X extends LitElement { render() { return html\`<b>hi</b>\`; } }`,
  },
});
console.log(res.ok, Object.keys(res.outputs)); // true [ "/dist/main.js", "/dist/index.html" ]
```
