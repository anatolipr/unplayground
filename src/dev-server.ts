// `vite dev` inside the guest, previewed through the service worker, with HMR.
//
// HTTP: the preview iframe asks the service worker for /preview/*; the
// service worker asks this page; the page forwards the request to the
// guest's 127.0.0.1:PORT with vm.fetch() (over vsock, no network). Vite runs
// with base "/preview/", so its absolute URLs (/preview/@vite/client,
// /preview/src/main.ts, …) come back through the same path.
//
// HMR: a service worker cannot carry WebSockets. HTML from the guest gets
// HMR_SHIM injected, which makes the preview's `new WebSocket(url,
// "vite-hmr")` post a MessagePort to this page; the page opens the socket to
// the guest's Vite itself (ws-tunnel.ts over vm.connect()).
//
// File changes: the guest sees host writes on its 9p mount only after its
// metadata cache times out (about 1 s), and gets no inotify events for
// them. So after a project change the IDE drops the guest's dentry/inode
// caches (drop_caches=2; 1 is unsafe: it kept a stale size) and tells Vite's
// watcher which files changed (/__ide/changed), which runs Vite's normal
// HMR path. Vite's own watcher is told to ignore everything.
import type { Subprocess } from "unkernel/web";
import type { Linux } from "./linux";
import { POPOUT_RELOAD } from "./preview";
import { tunnelWebSocket } from "./ws-tunnel";

export const DEV_PORT = 5173;
const CONFIG = "/home/user/.unkernel-ide.vite.config.mjs";
const NOT_WATCHED = /^\/(node_modules|dist|\.git)\//;

// Loaded instead of the project's config (--config), merging it in.
const WRAPPER = `
const vite = await import("/work/node_modules/vite/dist/node/index.js");
const loaded = await vite.loadConfigFromFile({ command: "serve", mode: "development" }, undefined, "/work").catch(() => null);
const graphs = (server) => {
  const g = Object.values(server.environments ?? {}).map((e) => e.moduleGraph).filter(Boolean);
  return g.length ? g : [server.moduleGraph];
};
export default vite.mergeConfig(loaded?.config ?? {}, {
  root: "/work",
  base: "/preview/",
  server: {
    host: "127.0.0.1", port: ${DEV_PORT}, strictPort: true,
    // The IDE reports changes itself (see /__ide/changed).
    watch: { ignored: () => true },
  },
  plugins: [{
    name: "unkernel-ide",
    configureServer(server) {
      // ?file=/src/a.ts&type=change|add|unlink: run Vite's watcher handlers (HMR).
      server.middlewares.use("/__ide/changed", (req, res) => {
        const q = new URL(req.url, "http://x").searchParams;
        const files = q.getAll("file"), types = q.getAll("type");
        files.forEach((f, i) => server.watcher.emit(types[i] || "change", "/work" + f));
        res.end(String(files.length));
      });
      // ?file=…: invalidate modules for a full reload.
      server.middlewares.use("/__ide/invalidate", (req, res) => {
        let n = 0;
        for (const f of new URL(req.url, "http://x").searchParams.getAll("file"))
          for (const g of graphs(server)) for (const m of g.getModulesByFile("/work" + f) ?? []) { g.invalidateModule(m); n++; }
        res.end(String(n));
      });
    },
  }],
});
`;

/**
 * Injected first into every HTML page the guest's Vite serves: Vite's HMR
 * sockets (protocol "vite-hmr" or "vite-ping") become MessagePorts to the
 * IDE page, which tunnels them to the guest.
 */
const HMR_SHIM = `<script>(() => {
  const Real = window.WebSocket;
  class Tunnel extends EventTarget {
    constructor(url, protocols) {
      super();
      this.url = String(url); this.protocol = protocols[0] || ""; this.readyState = 0;
      this.binaryType = "blob"; this.extensions = ""; this.bufferedAmount = 0;
      const ch = new MessageChannel();
      this.port = ch.port1;
      this.port.onmessage = (e) => {
        const m = e.data;
        if (m.t === "open") { this.readyState = 1; this.fire(new Event("open")); }
        else if (m.t === "msg") this.fire(new MessageEvent("message", { data: m.d }));
        else if (m.t === "error") this.fire(new Event("error"));
        else if (m.t === "close") { this.readyState = 3; this.fire(new CloseEvent("close", { code: m.code || 1000, wasClean: m.code === 1000 })); }
      };
      // The IDE is the parent of the preview iframe, or the opener of a popped-out preview tab.
      const ide = parent !== self ? parent : opener;
      if (!ide) { setTimeout(() => { this.readyState = 3; this.fire(new CloseEvent("close", { code: 1006 })); }); return; }
      ide.postMessage({ type: "ide-ws-open", url: this.url, protocols }, location.origin, [ch.port2]);
    }
    fire(e) { this.dispatchEvent(e); const h = this["on" + e.type]; if (h) h.call(this, e); }
    send(d) { if (this.readyState === 1) this.port.postMessage({ t: "send", d: String(d) }); }
    close(code) { if (this.readyState < 2) { this.readyState = 2; this.port.postMessage({ t: "close", code }); } }
  }
  function WebSocket(url, protocols) {
    const p = protocols == null ? [] : [].concat(protocols);
    return p.some((x) => x === "vite-hmr" || x === "vite-ping") ? new Tunnel(url, p) : new Real(url, protocols);
  }
  Object.assign(WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, prototype: Real.prototype });
  Object.assign(Tunnel, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  window.WebSocket = WebSocket;
})();</script>`;

let current: DevServer | undefined;

// The preview's HMR sockets (from HMR_SHIM).
addEventListener("message", (e: MessageEvent) => {
  if (e.data?.type !== "ide-ws-open" || e.origin !== location.origin || !e.ports[0]) return;
  const dev = current;
  if (!dev?.ready) {
    e.ports[0].postMessage({ t: "close", code: 1006 });
    return;
  }
  const u = new URL(e.data.url);
  void tunnelWebSocket(() => dev.linux.vm.connect(DEV_PORT), u.pathname + u.search, e.data.protocols, e.ports[0], `localhost:${DEV_PORT}`);
});

export class DevServer {
  proc: Subprocess | undefined;
  ready = false;
  #changed = new Map<string, "change" | "add" | "unlink">();
  #pendingReload = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;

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
        if (current === this) current = undefined;
        reject(new Error("vite exited"));
      });
    });
    await ready;
    this.ready = true;
    current = this;
  }

  async stop() {
    this.proc?.kill("SIGTERM");
    this.proc = undefined;
    this.ready = false;
    if (current === this) current = undefined;
  }

  /** Forward a preview request to the guest's Vite; HTML gets the HMR shim. */
  async fetch(pathAndQuery: string): Promise<Response> {
    const res = await this.linux.vm.fetch(`http://localhost:${DEV_PORT}${pathAndQuery}`);
    if (!(res.headers.get("content-type") ?? "").includes("text/html")) return res;
    const html = await res.text();
    const at = html.search(/<head[^>]*>/i);
    const out = at < 0 ? HMR_SHIM + POPOUT_RELOAD + html : html.replace(/<head[^>]*>/i, (m) => m + HMR_SHIM + POPOUT_RELOAD);
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    return new Response(out, { status: res.status, headers });
  }

  /** A project file changed (not from the guest): tell Vite shortly (HMR). */
  changed(path: string, type: "write" | "delete", existed: boolean) {
    if (!this.ready || NOT_WATCHED.test(path)) return;
    this.#changed.set(path, type === "delete" ? "unlink" : existed ? "change" : "add");
    this.#pendingReload.add(path);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.notify(), 120);
  }

  /** Make the guest see the new files, then run Vite's watcher handlers for them. */
  async notify(): Promise<number> {
    if (!this.ready || !this.#changed.size) return 0;
    const batch = [...this.#changed];
    this.#changed.clear();
    await this.linux.vm.exec("sh", ["-c", "echo 2 > /proc/sys/vm/drop_caches"], { user: "root" });
    const q = batch.map(([f, t]) => `file=${encodeURIComponent(f)}&type=${t}`).join("&");
    const r = await this.linux.vm.fetch(`http://localhost:${DEV_PORT}/__ide/changed?${q}`);
    return Number(await r.text()) || 0;
  }

  /** Before a full reload: flush pending changes and invalidate everything changed since the last one. */
  async invalidate(): Promise<number> {
    if (!this.ready) return 0;
    clearTimeout(this.#timer);
    await this.notify();
    if (!this.#pendingReload.size) return 0;
    const q = [...this.#pendingReload].map((f) => "file=" + encodeURIComponent(f)).join("&");
    this.#pendingReload.clear();
    const r = await this.linux.vm.fetch(`http://localhost:${DEV_PORT}/__ide/invalidate?${q}`);
    return Number(await r.text()) || 0;
  }
}
