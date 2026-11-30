// createLinux(): Alpine Linux (unkernel) in the page, with a file map
// mounted at /work, for the real npm install / npm run build / vite build.
// unkernel is loaded on first use from ./vendor/unkernel/web.mjs next to
// this module, so pages that only transform or bundle never download it.
import type * as Unkernel from "unkernel/web";
import type { Files } from "../bundler-core";
import { ENABLE_COMMUNITY, INSTALL_NODE_WRAPPER, NODE_WRAPPER } from "../guest-scripts";

const BASE = import.meta.url.replace(/[^/]*$/, "");

export type LinuxOptions = {
  /** The project, mounted at /work (absolute paths to text or bytes). */
  files?: Files;
  /**
   * A Wisp proxy (wss://… or ws://localhost:…) for the VM's network. npm and
   * apk need one; without it the VM has no network. See README: "Network".
   */
  wisp?: string;
  /** Console and command output, as text. */
  onOutput?: (text: string) => void;
  /** Host diagnostics ("[net] …"). Default: console.debug. */
  log?: (msg: string) => void;
  /** Guest memory in MiB. Default: unkernel's choice for this browser. */
  memoryMiB?: number;
  /**
   * Run the kernel in a Web Worker. Default: true when the page is cross-origin
   * isolated and this module is same-origin, else false (inline, which works anywhere).
   */
  worker?: boolean;
  /**
   * Keep the VM's own disk between page loads (IndexedDB, about 50-300 MB):
   * Node and npm stay installed, npm's cache stays warm, and node_modules is
   * kept per `projectId`, so a repeat `npm install` only checks. One tab at a
   * time can open a persistent disk. Default false (a fresh VM every time).
   */
  persist?: boolean;
  /** With persist: which node_modules to keep (one per project). Default "default". */
  projectId?: string;
  /** Override where unkernel and the Alpine image are loaded from. */
  unkernelUrl?: string;
  distroUrl?: string;
};

export type RunResult = { exitCode: number; output: string };

export type LinuxSession = {
  /** The unkernel instance (vm.exec, vm.spawn, vm.fetch, vm.connect…). */
  vm: Unkernel.KernelHandle;
  /** The files at /work, live: the guest's writes show here, and writes here show in the guest. */
  fs: Unkernel.MemoryFs;
  bootMs: number;
  /** True when the VM's disk is kept between page loads (persist). */
  persistent: boolean;
  /** Run a shell command in /work (sh -lc). Output goes to onOutput and into the result (last 1 MB). */
  run(command: string, opts?: { root?: boolean; timeoutMs?: number; onOutput?: (text: string) => void }): Promise<RunResult>;
  /** apk add nodejs npm, once (about 10 s). npm/npx/node in run() also do this on first use. */
  ensureNode(): Promise<void>;
  /** npm install (about 80 s for a small Vite project on a fast machine). */
  npmInstall(args?: string): Promise<RunResult>;
  /** npm run <script>, e.g. "build". */
  npmRun(script: string, args?: string): Promise<RunResult>;
  /** Write files into /work (absolute project paths). */
  writeFiles(files: Files): void;
  /** Files under a project directory (default "/dist"), as absolute paths to text or bytes. */
  readFiles(dir?: string): Files;
  /** Power the VM off. */
  close(): Promise<void>;
};

const utf8 = new TextDecoder("utf-8", { fatal: true });
const decode = (b: Uint8Array): string | Uint8Array => {
  try {
    return utf8.decode(b);
  } catch {
    return b;
  }
};

let booted = false;

export async function createLinux(opts: LinuxOptions = {}): Promise<LinuxSession> {
  if (booted) throw new Error("createLinux: one VM per page (unkernel runs one kernel per thread); close() the first one");
  const uk = (await import(/* @vite-ignore */ opts.unkernelUrl ?? BASE + "vendor/unkernel/web.mjs")) as typeof Unkernel;
  const support = await uk.checkSupport();
  if (!support.ok) throw new Error("This browser cannot run unkernel: " + support.problems.join("; "));
  booted = true;
  const t0 = performance.now();
  const out = opts.onOutput ?? (() => {});
  const fs = new uk.MemoryFs();
  for (const [p, d] of Object.entries(opts.files ?? {})) fs.writeFile(p, d);
  const sameOrigin = new URL(BASE).origin === location.origin;
  const worker = opts.worker ?? (crossOriginIsolated && sameOrigin);
  let vm: Unkernel.KernelHandle;
  try {
    vm = await uk.createKernel({
      worker,
      distro: opts.distroUrl ?? BASE + "distros/alpine.erofs",
      net: opts.wisp ? { kind: "net", backend: { kind: "wisp", servers: opts.wisp } } : undefined,
      mounts: { "/work": fs },
      disks: opts.persist ? [{ kind: "data", template: "bundled", name: "unplayground" }] : undefined,
      memoryMiB: opts.memoryMiB,
      log: opts.log ?? ((m) => console.debug(m)),
    } as Unkernel.CreateKernelOptions & { worker: boolean });
  } catch (e) {
    booted = false;
    throw e;
  }
  await vm.exec("true");
  await vm.exec("sh", ["-c", INSTALL_NODE_WRAPPER], { user: "root", input: NODE_WRAPPER });
  if (opts.persist) {
    // node_modules on the VM's persistent disk, not in the page's memory.
    const id = (opts.projectId ?? "default").replace(/[^\w.-]/g, "_");
    const nm = `/home/user/.cache/unplayground/${id}/node_modules`;
    await vm.exec("sh", ["-c", `mkdir -p ${nm} && rm -rf /work/node_modules && ln -sfn ${nm} /work/node_modules`]);
  }
  const bootMs = performance.now() - t0;

  const run: LinuxSession["run"] = async (command, o = {}) => {
    const p = await vm.spawn("/bin/sh", ["-lc", command], { pty: false, cwd: "/work", user: o.root ? "root" : undefined });
    void p.stdin.close();
    let output = "";
    const emit = o.onOutput ?? out;
    const timer = o.timeoutMs ? setTimeout(() => p.kill("SIGKILL"), o.timeoutMs) : undefined;
    const pump = async (s: ReadableStream<Uint8Array>) => {
      const dec = new TextDecoder();
      const reader = s.getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        const t = dec.decode(r.value, { stream: true });
        output = (output + t).slice(-1_000_000);
        emit(t);
      }
    };
    await Promise.all([pump(p.stdout), pump(p.stderr)]);
    const end = await p.ended;
    clearTimeout(timer);
    return { exitCode: end.type === "exit" ? end.code : end.type === "signal" ? 128 + end.signal : 1, output };
  };

  const ensureNode = async () => {
    if ((await vm.exec("apk", ["info", "-e", "nodejs", "npm"])).exitCode === 0) return;
    const r = await run(`${ENABLE_COMMUNITY}; apk add --no-progress nodejs npm`, { root: true });
    if (r.exitCode !== 0) throw new Error(`apk add nodejs npm failed (exit ${r.exitCode}). Does the VM have a network (wisp)?`);
  };

  return {
    vm,
    fs,
    bootMs,
    run,
    ensureNode,
    async npmInstall(args = "") {
      await ensureNode();
      return run(`npm install --no-audit --no-fund ${args}`);
    },
    async npmRun(script, args = "") {
      await ensureNode();
      return run(`npm run ${script} ${args ? "-- " + args : ""}`);
    },
    writeFiles(files) {
      for (const [p, d] of Object.entries(files)) fs.writeFile(p, d);
    },
    readFiles(dir = "/dist") {
      const res: Files = {};
      const walk = (d: string) => {
        if (!fs.exists(d)) return;
        for (const name of fs.list(d)) {
          const p = `${d === "/" ? "" : d}/${name}`;
          if (fs.stat(p)?.type === "dir") walk(p);
          else res[p] = decode(fs.readFile(p));
        }
      };
      walk(dir);
      return res;
    },
    persistent: !!opts.persist,
    async close() {
      if (opts.persist) {
        await vm.exec("sync").catch(() => {});
        await vm.sync().catch(() => {});
      }
      await vm.exec("poweroff", [], { user: "root" }).catch(() => {});
      booted = false;
    },
  };
}
