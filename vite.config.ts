import { Readable } from "node:stream";
import type { ReadableStream as WebStream } from "node:stream/web";
import { defineConfig, type Plugin } from "vite";
import { MIRROR_ALLOWED } from "./src/guest-scripts";
import { proxyInitializr, proxyMaven, proxyPypi, proxyPypiFiles } from "./src/package-proxy";

/** Dev twin of functions/mirror/[[path]].ts: /mirror/<path> from dl-cdn.alpinelinux.org. */
const alpineMirror = (): Plugin => ({
  name: "alpine-mirror",
  configureServer(server) {
    server.middlewares.use("/mirror", async (req, res) => {
      const path = (req.url ?? "/").split("?")[0];
      if (!MIRROR_ALLOWED.test(path)) return void res.writeHead(403).end("not an Alpine package path");
      const up = await fetch("https://dl-cdn.alpinelinux.org" + path).catch(() => undefined);
      if (!up?.ok) return void res.writeHead(up?.status ?? 502).end("upstream failed");
      res.writeHead(200, { "Content-Type": up.headers.get("Content-Type") ?? "application/octet-stream", "Cross-Origin-Resource-Policy": "cross-origin" });
      // Streamed, not buffered: apk gives up on a large package (gradle, 137 MB) that shows no progress.
      if (up.body) Readable.fromWeb(up.body as WebStream).pipe(res);
      else res.end();
    });
  },
});

/** Dev twins of functions/pypi and functions/maven: pip's and Maven's packages for the VM. */
const packageProxies = (): Plugin => ({
  name: "package-proxies",
  configureServer(server) {
    const send = async (res: import("node:http").ServerResponse, r: Response) => {
      const headers = Object.fromEntries(r.headers);
      delete headers["content-length"];
      delete headers["content-encoding"];
      res.writeHead(r.status, headers);
      if (r.body) Readable.fromWeb(r.body as WebStream).pipe(res);
      else res.end();
    };
    server.middlewares.use("/pypi-files", async (req, res) => send(res, await proxyPypiFiles((req.url ?? "/").split("?")[0])));
    server.middlewares.use("/pypi", async (req, res) => send(res, await proxyPypi((req.url ?? "/").split("?")[0], req.headers.accept)));
    server.middlewares.use("/maven", async (req, res) => send(res, await proxyMaven((req.url ?? "/").split("?")[0])));
    server.middlewares.use("/initializr", async (req, res) => send(res, await proxyInitializr(req.url ?? "/", req.headers.accept)));
  },
});

// Cross-origin isolation gives unkernel SharedArrayBuffer (its worker's
// shared transport). Service-Worker-Allowed lets the preview worker, served
// from /src/ in dev and /assets/ in a build, control "/".
const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Service-Worker-Allowed": "/",
};

export default defineConfig({
  plugins: [alpineMirror(), packageProxies()],
  server: { headers },
  preview: { headers },
  // unkernel locates its .wasm files and workers with
  // new URL(..., import.meta.url), which pre-bundling would break.
  optimizeDeps: { exclude: ["unkernel"] },
  worker: { format: "es" },
  build: { target: "es2022" },
});
