# unplayground: build JavaScript and TypeScript in the browser, from a CDN

`unplayground.js` is one ES module that turns source files into servable JavaScript inside a web page. The user installs nothing: no Node, no npm, no bundler. It comes from the [unplayground](https://github.com/anatolipr/unplayground) browser IDE. It has three levels:

| Function | What it does | Typical time | Downloads on first use |
|---|---|---|---|
| `transform(code, opts)` | One file: TypeScript, JSX or modern JS in, plain JS out. Imports stay exactly as written. | 1–20 ms | `esbuild.wasm`, about 3.8 MB compressed |
| `bundle({ files })` | A whole project (a file map) in, a `dist/` file map out, like `vite build` without plugins. npm packages come from esm.sh. | 50–500 ms | the same |
| `createLinux({ files, wisp })` | A real Alpine Linux VM in the page ([unkernel](https://github.com/pithings/unkernel)) that runs the real `npm install` and `npm run build`. | boot under 1 s; npm install about 80 s | unkernel, about 5 MB compressed, plus a 4 MB Alpine image |

The module only computes files. It never reads or writes your database, and it never uploads anything. You pass file contents in, and you get file contents back.

## Load it

```js
const UP = "https://YOUR-CDN/unplayground/0.1.0/unplayground.js";
const { transform, bundle, createLinux, init } = await import(UP);
```

- Every other file (`esbuild.wasm`, `vendor/unkernel/…`, `distros/alpine.erofs`) is loaded **relative to `unplayground.js`**, so upload the folder as it is.
- The CDN must send `Access-Control-Allow-Origin: *`, because the page fetches the wasm cross-origin. For Cloudflare Pages, the included `_headers` file does this. For R2, add a CORS rule.
- If the page using it sends `Cross-Origin-Embedder-Policy: require-corp`, the CDN must also send `Cross-Origin-Resource-Policy: cross-origin`. `_headers` does that too.
- Call `init()` early (for example on page load) to start the esbuild download. `transform()` and `bundle()` call it themselves.

## 1. `transform()`: one file at a time

Use it when each resource (for example one row in a table) is served as its own module, and it imports its libraries by URL or through an import map.

```js
const { code, warnings } = await transform(source, {
  path: "components/my-card.ts",   // picks the loader from the extension: ts, tsx, js, jsx, css
  target: "es2022",                // default
  minify: false,                   // default
  sourcemap: "inline",             // false (default) | "inline" | true (returns `map`)
  tsconfig: {                      // or tsconfig.json text (comments allowed)
    compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false },
  },
});
```

- **Lit with decorators** (`@customElement`, `@property`) needs `experimentalDecorators: true` and `useDefineForClassFields: false`, as above. Without them, esbuild emits standard (TC39) decorators, and Lit fails at run time with `Unsupported decorator location: field`.
- Imports are **not** rewritten. `import { LitElement } from "https://cdn.jsdelivr.net/npm/lit@3/+esm"` stays as it is, and so does `import { LitElement } from "lit"` (which then needs an import map in the page).
- On a syntax error, it throws an `Error` whose message lists each error as `file:line:column: message`.

## 2. `bundle()`: a project to a `dist/` folder

```js
const result = await bundle({
  files: {
    "/index.html": "<!doctype html><script type=module src=/src/main.ts></script><my-app></my-app>",
    "/package.json": JSON.stringify({ dependencies: { lit: "^3.3.0" } }),
    "/tsconfig.json": "{ \"compilerOptions\": { \"experimentalDecorators\": true, \"useDefineForClassFields\": false } }",
    "/src/main.ts": "import './my-app';",
    "/src/my-app.ts": "import { LitElement, html } from 'lit'; …",
    "/src/logo.png": pngBytes,            // Uint8Array for binary files
  },
  // entry: "/src/main.ts",               // default: the first <script type=module> in /index.html, else /src/main.ts
  // bareImports: "esm.sh",               // default; or "external", or (spec, versionRange) => url | false
  // urlImports: "bundle",                // default; or "external" to keep https:// imports as they are
  // minify: true, sourcemap: false, target: "es2022", outdir: "/dist",
});

if (!result.ok) throw new Error(result.messages.join("\n"));
for (const [path, content] of Object.entries(result.outputs)) {
  // "/dist/index.html", "/dist/main.js", "/dist/main.css", "/dist/assets/logo-HASH.png", files from /public …
  await saveToYourStore(path, content);   // a string for js/css/html/map, a Uint8Array for anything else
}
```

### Rules for the file map

- Keys are **absolute paths that start with `/`**, relative to the project root. Values are `string` (text) or `Uint8Array` (binary).
- `bundle()` handles:
  - TS, TSX, JSX and CSS, imported from code, or linked from `index.html` with `<link rel=stylesheet>`;
  - imported assets (`.png`, `.svg`, fonts, …), which become `dist/assets/name-HASH.ext` and are imported as their URL;
  - `?raw`, `?url` and `?inline` imports;
  - `public/` files, copied to `dist/` as they are;
  - root-absolute URLs in `index.html`, rewritten to relative ones.
- `tsconfig.json` and `tsconfig.app.json` may contain comments. Relative `"extends"` is followed. An `"extends"` to an npm package is reported in `messages` and not applied.
- **Bare imports** (`"lit"`, `"lit/decorators.js"`, `"@scope/pkg/sub"`) are fetched from `https://esm.sh/<name>@<range from package.json>/<sub>?target=es2022` and bundled in. They are cached in memory and in Cache Storage (`esm.sh-v1`). Without `/package.json`, the latest version is used. Pin versions in `package.json`.
- `node_modules` is never needed and never read.
- **Vite plugins are not run** (they are Node code). For a project that needs them, use `createLinux()`.
- The output works under any base path: `index.html` refers to `./main.js`, `./main.css` and `./assets/…`.

### The table-of-resources case

Each row is one file. Turn the rows into a file map, bundle, and store the outputs as rows again:

```js
const files = Object.fromEntries(rows.map((r) => ["/" + r.path.replace(/^\/+/, ""), r.content]));
const { ok, outputs, messages } = await bundle({ files, minify: true, sourcemap: false });
```

To keep each resource as its own module instead (no bundling), use `transform()` per row, and keep the CDN imports as they are.

## 3. `createLinux()`: a virtual Node environment

`createLinux()` gives the page a whole Linux machine with real Node.js and npm. There is no server, and it emulates the CPU, so nothing runs natively.

```js
const linux = await createLinux({ wisp, files: { "/hello.mjs": "console.log(process.version, process.arch)" } });
await linux.run("node hello.mjs");          // { exitCode: 0, output: "v24.x arm64\n" }
await linux.run("npx --yes cowsay hi");      // any npm CLI (needs the network)
```

`node`, `npm` and `npx` install Alpine's Node package on first use (about 10 s, or 0 s with `persist`).

### Real npm for real Vite projects

Use it when `bundle()` is not enough: the project uses Vite plugins, needs packages that esm.sh cannot serve, or needs other npm scripts. It needs a **Wisp proxy** for its network (see below).

```js
const linux = await createLinux({
  files,                                     // the same kind of file map, mounted at /work
  wisp: "wss://your-wisp-proxy.example/",    // without it, the VM has no network and npm cannot install
  onOutput: (text) => console.log(text),     // npm's output as it runs
});
const install = await linux.npmInstall();    // { exitCode, output }: about 80 s the first time
if (install.exitCode !== 0) throw new Error(install.output);
const build = await linux.npmRun("build");   // vite build: about 12 s
const dist = linux.readFiles("/dist");       // { "/dist/index.html": "...", "/dist/assets/index-HASH.js": "..." }
await linux.close();
```

- Use a Vite config with `base: "./"`, so the built `index.html` works under any path.
- **`persist: true`** keeps the VM's own disk in IndexedDB between page loads. Node and npm stay installed, npm's cache stays warm, and `node_modules` is kept per `projectId`. Only one tab at a time can open it.
- **Store `package-lock.json`** with the project (`linux.fs.readText("/package-lock.json")` after an install) and pass it back in `files` next time.

  Measured in Chrome on an Apple M4 Pro, for Vite and Lit:

  | Visit | `npm install` | Total with build |
  |---|---:|---:|
  | First | 75 s | 86 s |
  | `persist` | 41 s | 53 s |
  | `persist` and the lockfile | 22 s | 35 s |
- `linux.run(cmd, { root?, timeoutMs?, onOutput? })` runs any shell command in `/work`.
- `linux.fs` is the live `/work`: `fs.readText(p)`, `fs.writeFile(p, data)`, `fs.list(dir)`, `fs.onChange(cb)`.
- `linux.vm` is the unkernel instance, for anything else: `vm.spawn()` for a terminal, `vm.fetch()` to a server in the guest.
- There is **one VM per page**. Call `close()` before you create another.
- `node_modules` and the installed packages live in memory and are gone when the page closes.
- The guest is aarch64 Linux on an emulated CPU, roughly 10 to 15 times slower than native for npm and Vite. Boot takes under a second.
- It needs a browser with **JSPI**: Chrome or Edge 137+, Firefox 153+, Safari 26.5+. On other browsers, `createLinux()` throws and says what is missing.
- The kernel runs in a Web Worker only when the page is cross-origin isolated *and* the module is same-origin. Otherwise it runs on the page's thread, which works but can make the page less responsive during `npm install`. Pass `worker: false` to force that.

### Network: the Wisp proxy

A web page cannot open TCP connections, so the VM's traffic goes through a [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) proxy, a WebSocket server. Use a public one you trust, or run the small one in the unplayground repository: `npm run wisp` gives `ws://localhost:8090/`. That one only lets the VM reach `registry.npmjs.org`, `github.com` and `dl-cdn.alpinelinux.org`. If you host a proxy, restrict its outbound hosts the same way: anyone who can reach the proxy can use it.

## Errors and edge cases

| Situation | What happens |
|---|---|
| A syntax error in `transform()` | It throws `Error`, with `file:line:column` in the message. |
| A syntax error or unresolved import in `bundle()` | It returns `{ ok: false, messages }`. It does not throw. |
| A relative import missing from the file map | `not found in project: /src/x` in `messages`. |
| A package that does not exist on esm.sh | `GET https://esm.sh/…: 404` in `messages`. |
| The CDN without CORS | `init()` rejects (the wasm fetch fails). |
| `createLinux()` with no `wisp` | The VM boots. `npmInstall()` fails with a message about the network. |

## TypeScript

`unplayground.d.ts` sits next to the module. To get types for a CDN import:

```ts
// unplayground.d.ts copied into your project, then:
const up: typeof import("./unplayground") = await import(/* @vite-ignore */ UP);
```

## Versions and licenses

- Pin a versioned folder on the CDN, such as `/unplayground/0.1.0/`, and never overwrite it.
- It bundles esbuild-wasm (MIT).
- It ships unkernel (MIT for the SDK; the Linux kernel is GPL-2.0, see `vendor/unkernel/LICENSE` and `THIRD-PARTY.md`).
- The Alpine image's packages keep their own licenses.
