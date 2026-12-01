// A long-running server in the guest (Django, Spring Boot, any command on a
// port) shown in the preview. Like dev-server.ts, but for servers that know
// nothing about the IDE: the preview's /preview/<path> is forwarded to the
// guest's 127.0.0.1:PORT/<path> with vm.fetch() (over vsock, no network),
// and HTML gets the pop-out reload script. No HMR: the IDE reloads the
// preview, and the server's own reloader (Django's) picks up file changes.
//
// The app sees its pages at "/", the preview at "/preview/": links and
// fetch() calls in the app should be relative ("api/items", not "/api/items").
import type { Subprocess } from "unkernel/web";
import type { Linux } from "./linux";
import { POPOUT_RELOAD } from "./preview";
import type { AppSpec } from "./runtimes";

export class AppServer {
  proc: Subprocess | undefined;
  ready = false;
  /** Called when the server's process ends (crash, or stop()). */
  onExit: (() => void) | undefined;
  #stopped = false;

  constructor(readonly linux: Linux, readonly spec: AppSpec, readonly out: (text: string) => void) {}

  /** Start the command and wait until its port answers HTTP (or it exits). */
  async start(timeoutMs = 15 * 60_000): Promise<void> {
    const { vm } = this.linux;
    // The readable command (spec.show); spec.cmd has the venv/JDK setup around it.
    this.out(`$ ${this.spec.show ?? this.spec.cmd}\n`);
    const proc = await vm.spawn("/bin/sh", ["-lc", this.spec.cmd], { pty: false, cwd: "/work" });
    this.proc = proc;
    void proc.stdin.close();
    const pump = async (s: ReadableStream<Uint8Array>) => {
      const dec = new TextDecoder();
      const reader = s.getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) this.out(dec.decode(r.value, { stream: true }));
    };
    void Promise.all([pump(proc.stdout), pump(proc.stderr)]);
    let exited: string | undefined;
    void proc.ended.then((e) => {
      exited = JSON.stringify(e);
      this.out(`\n${this.spec.label} exited: ${exited}\n`);
      this.proc = undefined;
      this.ready = false;
      this.onExit?.();
    });
    const t0 = performance.now();
    while (!exited && !this.#stopped) {
      if (await this.#answers()) {
        this.ready = true;
        return;
      }
      if (performance.now() - t0 > timeoutMs) {
        await this.stop();
        throw new Error(`${this.spec.label} did not answer on port ${this.spec.port} in ${Math.round(timeoutMs / 1000)} s`);
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error(this.#stopped ? "stopped" : `${this.spec.label} exited before it answered (${exited})`);
  }

  async #answers(): Promise<boolean> {
    try {
      const r = await this.linux.vm.fetch(`http://localhost:${this.spec.port}/`);
      await r.arrayBuffer().catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  async stop() {
    this.#stopped = true;
    this.proc?.kill("SIGTERM");
    this.proc = undefined;
    this.ready = false;
  }

  /** Forward a preview request (/preview/<rest>) to the guest's server. */
  async fetch(pathAndQuery: string, init?: { method?: string; headers?: [string, string][]; body?: ArrayBuffer }): Promise<Response> {
    const rest = pathAndQuery.replace(/^\/preview/, "") || "/";
    const res = await this.linux.vm.fetch(`http://localhost:${this.spec.port}${rest}`, {
      method: init?.method ?? "GET",
      headers: (init?.headers ?? []).filter(([k]) => /^(accept|content-type|cookie|authorization|x-[\w-]+)$/i.test(k)),
      body: init?.body,
      redirect: "manual",
    });
    // Redirects to "/x" or to the guest's own address stay in the preview.
    const loc = res.headers.get("location");
    if (loc && res.status >= 300 && res.status < 400) {
      const to = loc.replace(new RegExp(`^https?://(localhost|127\\.0\\.0\\.1)(:${this.spec.port})?`), "");
      const headers = new Headers(res.headers);
      if (to.startsWith("/")) headers.set("location", "/preview" + to);
      return new Response(null, { status: res.status, headers });
    }
    if (!(res.headers.get("content-type") ?? "").includes("text/html")) return res;
    const html = await res.text();
    const out = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + POPOUT_RELOAD) : POPOUT_RELOAD + html;
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    return new Response(out, { status: res.status, headers });
  }
}
