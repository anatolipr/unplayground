import { defineConfig } from "vite";

// Cross-origin isolation gives unkernel SharedArrayBuffer (its worker's
// shared transport). Service-Worker-Allowed lets the preview worker, served
// from /src/ in dev and /assets/ in a build, control "/".
const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Service-Worker-Allowed": "/",
};

export default defineConfig({
  server: { headers },
  preview: { headers },
  // unkernel locates its .wasm files and workers with
  // new URL(..., import.meta.url), which pre-bundling would break.
  optimizeDeps: { exclude: ["unkernel"] },
  worker: { format: "es" },
  build: { target: "es2022" },
});
