// `vite dev` inside the guest, previewed through the service worker.
//
// The preview iframe asks the service worker for /preview/*; the service
// worker asks this page; the page forwards the request to the guest's
// 127.0.0.1:PORT with vm.fetch() (over vsock, no network). Vite runs with
// base "/preview/", so its absolute URLs (/preview/@vite/client,
// /preview/src/main.ts, …) come back through the same path.
//
// HMR is off: its WebSocket would go to the IDE's own origin, and a service
// worker cannot carry WebSockets. Instead the IDE tells Vite which files
// changed (a small middleware invalidates them in the module graph) and
// reloads the preview.
import type { Subprocess } from "unkernel/web";
import type { Linux } from "./linux";

export const DEV_PORT = 5173;
const CONFIG = "/home/user/.unkernel-ide.vite.config.mjs";

// Loaded instead of the project's config (--config), merging it in.
const WRAPPER = `
const vite = await import("/work/node_modules/vite/dist/node/index.js");
const loaded = await vite.loadConfigFromFile({ command: "serve", mode: "development" }, undefined, "/work").catch(() => null);
export default vite.mergeConfig(loaded?.config ?? {}, {
  root: "/work",
  base: "/preview/",
  server: { host: "127.0.0.1", port: ${DEV_PORT}, strictPort: true, hmr: false },
  plugins: [{
    name: "unkernel-ide-invalidate",
    configureServer(server) {
      server.middlewares.use("/__ide/invalidate", (req, res) => {
        const files = new URL(req.url, "http://x").searchParams.getAll("file");
        let n = 0;
        for (const f of files) {
          const graphs = Object.values(server.environments ?? {}).map((e) => e.moduleGraph).filter(Boolean);
          if (!graphs.length) graphs.push(server.moduleGraph);
          for (const g of graphs) for (const m of g.getModulesByFile("/work" + f) ?? []) { g.invalidateModule(m); n++; }
        }
        res.end(String(n));
      });
    },
  }],
});
`;

export class DevServer {
  proc: Subprocess | undefined;
  ready = false;
  #changed = new Set<string>();

  constructor(readonly linux: Linux, readonly out: (text: string) => void) {}

  get running() {
    return !!this.proc;
  }

  async start(): Promise<void> {
    if (this.proc) return;
    const { vm } = this.linux;
    await vm.exec("sh", ["-c", `cat > ${CONFIG}`], { input: WRAPPER });
    this.out(`$ vite --config ${CONFIG}\n`);
    const proc = await vm.spawn("/bin/sh", ["-lc", `cd /work && exec node node_modules/vite/bin/vite.js --config ${CONFIG} --configLoader native --clearScreen false`], { pty: false, cwd: "/work" });
    this.proc = proc;
    void proc.stdin.close();
    const ready = new Promise<void>((resolve, reject) => {
      const pump = async (s: ReadableStream<Uint8Array>) => {
        const dec = new TextDecoder();
        const reader = s.getReader();
        for (let r = await reader.read(); !r.done; r = await reader.read()) {
          const text = dec.decode(r.value, { stream: true });
          this.out(text);
          if (/Local:|ready in/.test(text)) resolve();
        }
      };
      void Promise.all([pump(proc.stdout), pump(proc.stderr)]);
      void proc.ended.then((e) => {
        this.out(`vite exited: ${JSON.stringify(e)}\n`);
        this.proc = undefined;
        this.ready = false;
        reject(new Error("vite exited"));
      });
    });
    await ready;
    this.ready = true;
  }

  async stop() {
    this.proc?.kill("SIGTERM");
    this.proc = undefined;
    this.ready = false;
  }

  /** Forward a preview request to the guest's Vite. */
  async fetch(pathAndQuery: string): Promise<Response> {
    return this.linux.vm.fetch(`http://localhost:${DEV_PORT}${pathAndQuery}`);
  }

  /** A project file changed: remember it for the next invalidate(). */
  changed(path: string) {
    if (this.ready) this.#changed.add(path);
  }

  /** Invalidate the changed files in Vite's module graph (call before reloading the preview). */
  async invalidate(): Promise<number> {
    if (!this.ready || !this.#changed.size) return 0;
    const q = [...this.#changed].map((f) => "file=" + encodeURIComponent(f)).join("&");
    this.#changed.clear();
    this.linux.flush();
    const r = await this.fetch(`/__ide/invalidate?${q}`);
    return Number(await r.text()) || 0;
  }
}
