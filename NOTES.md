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

## Guest `vite dev`

- The preview service worker forwards `/preview/*` to the page. The page sends each request to the guest's `127.0.0.1:5173` with `vm.fetch()`, over vsock with no network.
- Vite runs from a wrapper config (`~/.unkernel-ide.vite.config.mjs`, loaded with `--configLoader native`). The wrapper merges the project's own config and sets `base: "/preview/"` and `server.hmr: false`. It also adds a `/__ide/invalidate?file=…` middleware that invalidates modules in every environment's module graph.
- **HMR is off.** Vite's HMR client would open its WebSocket to the IDE's own origin, and a service worker cannot carry WebSockets. Bridging HMR would mean shimming `WebSocket` in the preview and tunnelling it to the guest with `vm.connect()`. That is not built.
- A save invalidates the changed modules and reloads the preview. That takes about 0.7 s, against about 0.24 s for the fast path.

## js-bridge-mcp

- The IDE imports `tool-bus.js` and `connect.js` by URL from `http://localhost:8766` (`?mcp=URL` changes it). The page is COEP `require-corp`, so the import needs CORS. The server sends `Access-Control-Allow-Origin: *`, so the import works.
- Verified from a real MCP client (this Claude Code session, through the js-bridge-mcp proxy). The client called `unkernel_ide__status`, `list_files`, `write_file`, `bundle`, `get_preview_text` and `run`. `get_preview_text` returned the new heading, and `run` printed `aarch64` and the edited line from `/work`.
- A wizard project with "register MCP tools" connected from inside the preview iframe as its own app (`smoke-lit-ts`).
- Fixed after testing: `bundle` returned the whole bundle (about 85 KB). It now returns file names and timings.

## Not done

- Private GitHub repositories (no token support).
- Following `extends` in tsconfig.
- HMR in the guest.
- Testing in Firefox and Safari.
