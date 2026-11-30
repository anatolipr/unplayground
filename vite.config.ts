import { defineConfig, type Plugin } from "vite";
import { MIRROR_ALLOWED } from "./src/guest-scripts";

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
      res.end(Buffer.from(await up.arrayBuffer()));
    });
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
  plugins: [alpineMirror()],
  server: { headers },
  preview: { headers },
  // unkernel locates its .wasm files and workers with
  // new URL(..., import.meta.url), which pre-bundling would break.
  optimizeDeps: { exclude: ["unkernel"] },
  worker: { format: "es" },
  build: { target: "es2022" },
});
