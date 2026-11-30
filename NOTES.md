# NOTES

Package checked: `unkernel@0.3.0-261129-61519ce` (published 2026-11-29). I read its README and `dist/{web,node}.d.mts` and `dist/_chunks/index.d.mts`.

## Where unkernel differs from the task brief

| Brief | Actual |
|---|---|
| User programs run on an emulated **riscv64** CPU | The user space is **aarch64 (arm64)**, on kwemu, which has a JIT. The README says the project started on riscv64; some older benchmark numbers come from that time. `uname -m` in the guest prints `aarch64`. |
| `createKernel({ net, mounts })` boots Alpine by default | Without `distro`, `createKernel()` boots the **base shell** (busybox and the kw tools). Alpine needs `distro`. In Node, `fetchDistro("alpine")` downloads the image once (about 4 MB, SHA-256 checked) to `~/.cache/unkernel`. In the browser, **you host the image yourself** and pass its URL. It must support HTTP Range. `scripts/fetch-distro.ts` copies it to `public/distros/alpine.erofs`. |
| `apk add nodejs npm` works | `nodejs` is in `main`, but **`npm` is in `community`**. The image ships with only `main` in `/etc/apk/repositories`. The README says the interactive page adds `community` on demand. The SDK does not. The spike and the IDE append the `community` line before `apk add`. |
| `vm.exec(cmd, args, opts)` resolves `{ stdout, stderr, exitCode, signal }` | Correct, also for a non-zero exit. Options: `cwd`, `env`, `user` (the default is `user`, uid 1000, which has passwordless sudo; use `user: "root"` for apk), `input`, `encoding`, `maxBuffer`, `signal`, `timeout`. **`exec()` buffers its output.** It does not stream. To stream build output, the IDE uses `vm.spawn(file, args, { pty: false, cwd })`. That returns `stdin`/`stdout`/`stderr` web streams and an `ended` promise. |
| `vm.spawn(...)` runs a program on a pty | Correct: `spawn(file?, args?, { cols, rows, cwd, user, env, term })` resolves a `Pty` with `output` (a ReadableStream), `write()`, `resize()`, `kill()`, `close()` and `ended`. You must keep reading `output`, or the guest program blocks. `spawn()` with no arguments gives a login shell. |
| `mounts` shape | `mounts: Record<guestPath, Fs | FsTree | { fs, readOnly?, timeout?, requestTimeout? }>`. An `FsTree` is a plain object of names to strings, bytes, functions or subdirectories. Mounts are served over 9p on vsock. `exec()`/`spawn()` wait until the mounts are up. |
| `mem.onChange(cb)` reports guest writes | Correct: `MemoryFs.onChange((c: { type, path, to? }) => …)` returns an unsubscribe function. Types are `create`, `write`, `truncate`, `setattr`, `mkdir`, `symlink`, `remove` and `rename`. Paths are relative to the mount root, with a leading `/`. It reports **only guest changes**. Host writes (`mem.writeFile`) do not trigger it, so two-way sync needs no loop guard on that side. |
| Networking: `directBackend()` (Node) or `wispBackend(url)` (browser) | Both exist, and `wispBackend` also works in Node. In **worker mode**, `net` must be a spec: `{ kind: "net", backend: { kind: "wisp", servers } }`. unkernel's Wisp client speaks **Wisp v1** and sends **host names** in CONNECT. Guest DNS returns placeholder addresses (198.18.0.0/15) that map back to names, so a proxy allowlist sees real host names. Wisp carries no UDP and no half-close. |
| Web Worker support | Yes: `createKernel({ worker: true, … })` returns a `WorkerKernel` with the same API ("experimental" in the docs). Disks and the network must be specs. **Mount handlers (`MemoryFs`) run on the calling thread**, so `onChange` works in worker mode. The IDE uses worker mode when `crossOriginIsolated` is true, and inline mode otherwise. |
| COOP/COEP needed? | **Not required.** One CPU, inline or in a worker, works without it. Cross-origin isolation enables the worker's shared-memory transport (input reaches the worker in about 1 ms instead of up to 20 ms) and SMP (`cpus > 1`). The IDE sets `COOP: same-origin` and `COEP: require-corp` in `vite.config.ts`. The preview service worker also sends COEP/CORP, because a framed document must match. **The hard requirement is JSPI** (`WebAssembly.Suspending`): Chrome or Edge 137+, Firefox 153+, Safari 27+. `checkSupport()` reports it. |
| — | Only one kernel can run per thread. `stop()` does not shut the guest down cleanly. Use `poweroff`. The Node types need `lib: ["dom"]` or `skipLibCheck`. |

Workarounds in the code:

- **Streaming output**: `Linux.run()` uses `spawn(..., { pty: false })` instead of `exec()`.
- **npm**: `Linux.ensureNode()` enables `community`, then runs `apk add nodejs npm` as root.
- **Wisp allowlist**: the brief says to allow `registry.npmjs.org` and `github.com`. The guest also needs `dl-cdn.alpinelinux.org` for `apk add`. It is allowed by default, along with `codeload.github.com`, which git dependencies use. `WISP_ALLOW` overrides the list.
- **Vite in the guest**: `template/vite.config.ts` sets `base: "./"`, so the guest's `dist/` also works under the IDE's `/preview/` path.
- **`node_modules`**: it stays in the guest's MemoryFs and is not copied into the project. It would add about 7,300 files.
- **In-page diagnostics**: the TS worker has no `node_modules`, so bare imports are typed `any` (an ambient `declare module "*"`). Type errors against Lit's real types show only in the guest's `npx tsc --noEmit`.

## Step 1: speed spike

`spike/node.mjs` boots Alpine with `directBackend()`. It mounts `template/` (Vite 8, Lit 3, TypeScript 5.9) as a `MemoryFs` at `/work`, with `memoryMiB: 2048`, one CPU and the JIT on.

Host: Apple M4 Pro, 24 GB, macOS 15 (Darwin 24.6), Node 24.22.2. Measured on 2026-11-29.

| Step | unkernel (Node) | Native (macOS) | Slowdown |
|---|---:|---:|---:|
| `fetchDistro("alpine")` (cached) | 0.23 s | — | |
| `createKernel()` | 0.06 s | — | |
| First `exec` (`uname -m`, waits for kwtty and the mount) | 0.25 s | — | |
| `apk add nodejs npm` (after enabling `community`) | 7.8 s | — | |
| `node --version && npm --version` | 3.4 s | 0.12 s | ~28× |
| `npm install` (empty npm cache) | **76 s** | 8.4 s | 9× |
| `npm run build` (`vite build`) | **11.5 s** (10.4 s the second time) | 0.76 s | 14–15× |
| `npx tsc --noEmit` | **32.6 s** | 0.67 s | ~50× |

Variants:

- **node_modules on the guest's own disk** (`--local-nm`, a symlink out of the 9p mount): `npm install` took 76.1 s and `npm run build` 12.2 s, the same as on 9p. The mount is not the bottleneck. Emulated CPU time is.
- **Network through the local Wisp proxy** (`--wisp ws://localhost:8090/`): `apk add` took 7.4 s, `npm install` 74.8 s, `npm run build` 11.6 s and `tsc` 31.8 s, all about the same as host sockets. The proxy logged 1 connection to `dl-cdn.alpinelinux.org:443`, 15 to `registry.npmjs.org:443`, and none blocked. This is the same network path the browser uses.
- The MemoryFs saw 7,289 guest changes during install and build. `dist/` appeared on the host side (`index.html`, `assets/`).

What the numbers mean:

- Boot is effectively free (well under 1 s to a usable `exec`).
- Anything that starts Node pays about 3 s first. The README says large programs' startup code stays on the interpreter, because the JIT compiles only hot code.
- `tsc` is the worst case. It is a long, CPU-heavy, single-threaded JS run under V8, which itself runs on emulated aarch64.
- `vite build` is faster than `tsc` here, because Vite 8's bundler (Rolldown) is a native arm64 binary. It still runs about 15× slower than native.
- So the in-page fast path matters. In Node, esbuild-wasm bundles the same project in about 620 ms cold (fetching Lit from esm.sh) and **about 40 ms** warm (`spike/bundle-test.ts`). The real Linux path suits `npm install`, the occasional full build, and the shell, not the edit loop.

## Browser results

Measured on 2026-11-29 with `spike/smoke.ts` in headless Chrome (system Chrome, Playwright), against `npm run dev` and the local Wisp proxy.

| Step | Time |
|---|---:|
| First fast bundle (Lit fetched from esm.sh) | 400–550 ms |
| Edit `src/my-element.ts`, then Bundle (fast), until the preview shows the change | **about 240 ms** |
| In-page TypeScript diagnostics | about 145 ms |
| Boot Linux, until the shell is up (worker mode, cross-origin isolated) | **0.32 s** |
| `npm install` in the guest (including `apk add nodejs npm`) | 84–87 s |
| `npm run build` in the guest | 12 s |
| `vite dev` in the guest, until the first page is served (dependency pre-bundling included) | 57 s |
| Edit, then save, until the guest's Vite serves the change (invalidate and reload) | **about 700 ms** |
| Wizard: generate and bundle (Lit + TS, vanilla TS, Lit + JS) | 50–240 ms each |
| GitHub import of `vitejs/vite/tree/main/packages/create-vite/template-lit-ts` (11 files, with assets) | about 600 ms |

Found in the browser:

- **unkernel's kw layer puts shims on PATH** for `node`, `npm` and `npx` (also `claude`, `bun`, `uv` and others) at `/usr/lib/kw/bin`. On first use, the npm shim downloads Node from `unofficial-builds.nodejs.org`. The Wisp allowlist blocks that host, so `command -v npm` is not a valid test for npm. `Linux.ensureNode()` checks `apk info -e nodejs npm` instead. Node spike runs did not show this, because they ran `apk add` first.
- **Vite's templates use JSONC `tsconfig.json`** (comments), and some move the options into `tsconfig.app.json`. Without the project's `experimentalDecorators`, esbuild compiles TC39 decorators, and Lit fails with `Unsupported decorator location: field`. The fast bundler now reads JSONC and prefers `tsconfig.app.json`.
- **Nodes in the preview iframe belong to another realm.** `instanceof Element` is false for them, so `get_preview_text` uses `nodeType` checks.
- **`esbuild-wasm`'s `browser` entry is UMD.** The worker imports `esbuild-wasm/esm/browser.js`.

## Guest `vite dev`, with HMR

- **HTTP**: the preview service worker forwards `/preview/*` to the page. The page sends each request to the guest's `127.0.0.1:5173` with `vm.fetch()`, over vsock with no network. Vite runs from a wrapper config (`~/.unkernel-ide.vite.config.mjs`, loaded with `--configLoader native`) that merges the project's own config and sets `base: "/preview/"`.
- **The HMR socket**: a service worker cannot carry WebSockets. The page injects a small shim into the preview's HTML. The shim replaces `WebSocket` only for Vite's `vite-hmr` and `vite-ping` protocols, and posts a `MessagePort` to the IDE page. The page opens a raw TCP stream to the guest's Vite with `vm.connect(5173)`. Over that stream it runs a small RFC 6455 client (`src/ws-tunnel.ts`): the handshake, masked client frames, fragmentation, and ping/pong.
- **File changes**:
  - The guest sees a host write on its 9p mount only when its metadata cache expires. The mount has `metatimeout=1000`, and a measured write was invisible for 0 to 500 ms and visible at 1000 ms.
  - The guest gets no inotify events for host writes.
  - So the IDE first runs `echo 2 > /proc/sys/vm/drop_caches` as root (8 ms), which drops dentries and inodes. `echo 1` is unsafe: it returned a truncated file, because the stale size stayed cached.
  - The IDE then calls `/__ide/changed?file=…&type=change|add|unlink`, which emits the events on Vite's watcher, so Vite runs its normal HMR path.
  - Vite's own watcher ignores everything.
- **Measured in Chrome**: a CSS edit is hot-swapped in place in **about 0.2 s**, with no reload. A `.ts` edit to a Lit element takes about 1 s, because Vite sends `full-reload` over the HMR socket. Lit elements have no HMR boundary, so the same happens with Vite on a normal machine.

## js-bridge-mcp

- The IDE imports `tool-bus.js` and `connect.js` by URL from `http://localhost:8766` (`?mcp=URL` changes it). The page is COEP `require-corp`, so the import needs CORS. The server sends `Access-Control-Allow-Origin: *`, so the import works.
- Verified from a real MCP client (this Claude Code session, through the js-bridge-mcp proxy). The client called `unkernel_ide__status`, `list_files`, `write_file`, `bundle`, `get_preview_text` and `run`. `get_preview_text` returned the new heading, and `run` printed `aarch64` and the edited line from `/work`.
- A wizard project with "register MCP tools" connected from inside the preview iframe as its own app (`smoke-lit-ts`).
- Fixed after testing: `bundle` returned the whole bundle (about 85 KB). It now returns file names and timings.

## Browsers

Results of `spike/smoke.ts --linux` (load, bundle, preview, diagnostics, boot, shell):

| Browser | Boot Linux | Edit to preview (fast path) |
|---|---:|---:|
| Chrome (system) | 0.32 s | 0.24 s |
| Firefox 153 (Playwright) | 1.0–1.1 s | 0.87 s |
| WebKit 26.5 (Playwright) | 0.46 s | 0.28 s |

- WebKit 26.5 already has JSPI.
- Headless WebKit throws `UnknownError` from OPFS, because its storage is ephemeral. Safari's private windows are similar. The project store falls back to IndexedDB.
- Only Chrome has run the full suite (npm, guest `vite dev`, projects, MCP). Firefox and WebKit have run the `--linux` level.

## Private GitHub repositories and sign-in

- A token (pasted, or from the device flow) makes the importer fetch through `api.github.com`. It uses the tree call, then `git/blobs/{sha}` with `Accept: application/vnd.github.raw+json`. The API allows `Authorization` from any origin (checked with a CORS preflight).
- Checked: the anonymous path on a public repository (11 files, a PNG intact); the blob endpoint, which answered 200; and the relay, which reaches GitHub (with a dummy client ID GitHub answered `Not Found`) and refuses non-loopback origins with 403.
- **Not tested end to end**: a real device-flow sign-in and a private-repository import. They need a registered OAuth App and a GitHub login. I did not use the local `gh` credentials for testing.

## Round 3: files, palette, help, pop-out (2026-11-29)

- `spike/smoke.ts --ui` passes in Chrome and WebKit 26.5. It covers context-menu duplicate, rename/move and delete, new folder, the palette (Shift Shift), and the pop-out tab reloading after a bundle.
- In Firefox 153 (Playwright), everything except the pop-out passes. Playwright's Firefox leaves a popup opened by the COOP page at `about:blank`, so the pop-out in Firefox is not verified.
- The new MCP file tools (`search_files`, `edit_file`, `move_file`, `list_files`) were called from a real MCP client and worked. The edits were reverted afterwards.
- Terminal `npm --version` before any install used to hit unkernel's kw shim (`npm: cannot reach https://unofficial-builds.nodejs.org/download`). The wrappers in `/usr/local/bin` now install with apk: 10 s with the network, and a clear message without it.

## The library (dist-lib/unplayground.js)

Tested from a page on another origin (`localhost:5281`), with the module served by a CORS static server on `localhost:5280`, in Chrome:

| Check | Result |
|---|---|
| Import and `init()` (esbuild wasm) | 59 ms (local) |
| `transform()` of a Lit TS element that imports Lit from jsDelivr | 148 ms (first call). The CDN imports are kept, the decorators are compiled, and the element runs on the page. |
| `transform()` syntax error | It throws `✘ [ERROR] Unexpected "="`. |
| `bundle()` with a linked CSS file, an SVG import and a JSONC tsconfig | 470 ms. It wrote `dist/main.js`, `main.css`, `index.html` and `assets/logo-HASH.svg`. |
| `bundle()` with a missing import | `{ ok: false }` and `not found in project: /src/missing` |
| `createLinux()`, cross-origin, so inline mode | Boot 264 ms. `node`: v24.22.3 arm64. `npm install` 66 s, `vite build` 11 s, and `dist/` came back. |
| `persist: true`, three visits | `npm install` took 75 s, 41 s, then 22 s (with the stored lockfile). The whole run took 86 s, 53 s, then 35 s. |

- unkernel is imported at run time from `./vendor/unkernel/web.mjs` (its `dist/`, copied unchanged), so its wasm files resolve next to it, and pages that never call `createLinux()` never download it.
- esbuild runs in its own worker (`worker: true`), made from a Blob, so it works cross-origin.
- The kernel runs in a worker only on a same-origin, cross-origin-isolated page. Elsewhere it runs inline.

## Library: progress for a host app

Tested from another origin with `spike/lib-events.ts` and in `example.html`:

- `bundle({ onEvent })` gives `bundle-start`, one `fetch` per esm.sh module (11 for Lit, with `cached` and the byte count), then `bundle-end`.
- `createLinux({ onEvent })`:
  - `boot` stages: compile, download (126 events with loaded/total, up to 13.5 MB), compiled, memory, instantiate, start; then `ready`.
  - `phase` for node-install, npm-install, npm-run and idle.
  - `command-start`, `output` and `command-end`, with stdout and stderr apart.
  - `file` events for guest writes (`create` and `write /made-by-guest.txt`), and `closed`.
- `run()` returns `stdout` and `stderr` separately.
- An `AbortSignal` killed `sleep 30` after 805 ms (exit 137, `aborted: true`).
- `attachTerminal(term)` runs an interactive login shell in `/work` (`TERM=xterm-256color`). It worked in `example.html` with xterm.js from esm.sh, while `npm install` ran next to it.
- Fixed: `example.html` had a literal `</script>` inside its inline script, which ended the script early.

## Round 5: StackBlitz-style start, per-project caching, no proxy for npm, hosting (2026-11-30)

- **npm needs no proxy.**
  - `registry.npmjs.org` sends `access-control-allow-origin: *` on metadata and tarballs.
  - The guest's npm uses `http://registry.npmjs.org/`, and unkernel's net `routes` answer those requests with the page's `fetch()`. npm's `replace-registry-host` rewrites tarball URLs, and the lockfile keeps `https://`.
  - Alpine's mirror sends no CORS headers, so `dl-cdn.alpinelinux.org` is routed to a same-origin `/mirror/` (a Vite middleware or a Pages Function).
  - Measured in Node: `apk add nodejs npm` took 6.6 s and `npm install lit` 19 s, with no Wisp at all.
- **A Cloudflare-hosted Wisp would not work for npm**: Workers cannot open TCP sockets to Cloudflare-proxied hosts, and `registry.npmjs.org` is one.
- **Persistent VM disk.**
  - unkernel's data disk (`{ kind: "data", template: "bundled", name, size: 8 GiB }`) keeps the root overlay (`/data/distros/alpine/upper`) in IndexedDB, behind a Web Locks lock.
  - A first attempt symlinked `/work/node_modules` (on the 9p mount) to the disk. npm replaced the symlink, so `node_modules` went to page memory, and a reload reinstalled (48 s).
  - A bind mount fixed it: reloads were then cached in **1.0 s** locally and **2.4 s** on Cloudflare.
- **Cloudflare Pages serves static files without Range support** (it answers 200 with the whole file). unkernel needs Range for the distro image, so `/distros/*` and `/lib/<v>/distros/*` are Pages Functions that slice the image from memory.
- Deployed to the preview `preview.unplayground.pages.dev`:
  - the IDE passes `smoke.ts --linux --ui`;
  - the starter's first `npm install` took 81 s, a reload 2.4 s, and `npm run build` 12.7 s;
  - the library, imported from another origin with no proxy, booted in 1.1 s, installed in 67 s and built in 11 s.

## Still open

- `extends` pointing to an npm package (for example `@tsconfig/strictest`) in the fast path: it is reported, not applied. The guest's `tsc` applies it.
- Vite plugins in the fast path: they cannot run in a page. The IDE detects them and points to the guest.
- The VM's network is chosen at boot. Changing it needs a page reload, because unkernel runs one kernel per thread.
- A full VM snapshot (running processes, such as a dev server) is not saved. Only the disk is kept. unkernel has `snapshot()`/`restore`, but its size is the guest's memory (hundreds of MB) per project.
