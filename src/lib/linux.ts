// createLinux(): Alpine Linux (unkernel) in the page, with a file map
// mounted at /work, for the real npm install / npm run build / vite build.
// unkernel is loaded on first use from ./vendor/unkernel/web.mjs next to
// this module, so pages that only transform or bundle never download it.
import type * as Unkernel from "unkernel/web";
import type { Files } from "../bundler-core";
import { ENABLE_COMMUNITY, INSTALL_NODE_WRAPPER, NODE_WRAPPER, packageRoutes, USE_HTTP_SOURCES } from "../guest-scripts";
import { Events, type EventListener, type TerminalLike } from "./events";

const BASE = import.meta.url.replace(/[^/]*$/, "");

export type LinuxOptions = {
  /** The project, mounted at /work (absolute paths to text or bytes). */
  files?: Files;
  /**
   * npm works without any proxy: the page fetches registry.npmjs.org for the
   * VM (it sends CORS headers). Alpine's packages (to install Node once)
   * come from `mirror`, an Alpine mirror with CORS. Default: /mirror on the
   * origin this module is served from (playground.scaffoldify.com has one).
   */
  mirror?: string;
  /** Optional Wisp proxy (wss://…) for everything else: git dependencies, other registries, curl. */
  wisp?: string;
  /** Command output as text (stdout and stderr together). For more, use onEvent. */
  onOutput?: (text: string) => void;
  /** Everything that happens: boot stages, phases, each command's start/output/end, guest file changes, logs. */
  onEvent?: EventListener;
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

export type RunResult = { exitCode: number; output: string; stdout: string; stderr: string; ms: number; aborted: boolean };

export type RunOptions = {
  root?: boolean;
  timeoutMs?: number;
  /** Abort the command (it gets SIGKILL; the result has aborted: true). */
  signal?: AbortSignal;
  onOutput?: (text: string) => void;
  /** Extra environment variables. */
  env?: Record<string, string>;
};

export type LinuxSession = {
  /** The unkernel instance (vm.exec, vm.spawn, vm.fetch, vm.connect…). */
  vm: Unkernel.KernelHandle;
  /** The files at /work, live: the guest's writes show here, and writes here show in the guest. */
  fs: Unkernel.MemoryFs;
  bootMs: number;
  /** True when the VM's disk is kept between page loads (persist). */
  persistent: boolean;
  /** Subscribe to events (same as onEvent). Returns the unsubscribe function. */
  on(listener: EventListener): () => void;
  /** Run a shell command in /work (sh -lc). Output goes to onOutput, to events, and into the result (last 1 MB each). */
  run(command: string, opts?: RunOptions): Promise<RunResult>;
  /**
   * A login shell on a pty in /work, shown in an xterm.js Terminal (or
   * anything with write/onData/cols/rows). Keystrokes go to the shell,
   * output to the terminal, resizes to the pty. Returns detach().
   */
  attachTerminal(term: TerminalLike, opts?: { command?: string; args?: string[]; root?: boolean }): Promise<{ detach(): Promise<void>; ended: Promise<unknown> }>;
  /** apk add nodejs npm, once (about 10 s). npm/npx/node in run() also do this on first use. */
  ensureNode(): Promise<void>;
  /** npm install (about 80 s for a small Vite project on a fast machine). */
  npmInstall(args?: string, opts?: RunOptions): Promise<RunResult>;
  /** npm run <script>, e.g. "build". */
  npmRun(script: string, args?: string, opts?: RunOptions): Promise<RunResult>;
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
  const events = new Events(opts.onEvent);
  const log = opts.log ?? ((m: string) => console.debug(m));
  const fs = new uk.MemoryFs();
  for (const [p, d] of Object.entries(opts.files ?? {})) fs.writeFile(p, d);
  const sameOrigin = new URL(BASE).origin === location.origin;
  const worker = opts.worker ?? (crossOriginIsolated && sameOrigin);
  let vm: Unkernel.KernelHandle;
  try {
    vm = await uk.createKernel({
      worker,
      distro: opts.distroUrl ?? BASE + "distros/alpine.erofs",
      net: { kind: "net", backend: { kind: "wisp", servers: opts.wisp ? [opts.wisp] : [], routes: packageRoutes(opts.mirror ?? new URL("/mirror", BASE).href) } },
      mounts: { "/work": fs },
      disks: opts.persist ? [{ kind: "data", template: "bundled", name: "unplayground" }] : undefined,
      memoryMiB: opts.memoryMiB,
      log: (m: string) => (log(m), events.emit({ type: "log", message: m })),
      onProgress: (p: { stage: string; loaded?: number; total?: number }) =>
        events.emit(p.stage === "download" ? { type: "boot", stage: p.stage, loaded: p.loaded, total: p.total } : { type: "boot", stage: p.stage }),
    } as Unkernel.CreateKernelOptions & { worker: boolean });
  } catch (e) {
    booted = false;
    throw e;
  }
  await vm.exec("true");
  await vm.exec("sh", ["-c", `${INSTALL_NODE_WRAPPER} && ${USE_HTTP_SOURCES}`], { user: "root", input: NODE_WRAPPER });
  if (opts.persist) {
    // node_modules on the VM's persistent disk, bind-mounted (npm replaces a symlink).
    const id = (opts.projectId ?? "default").replace(/[^\w.-]/g, "_");
    const nm = `/home/user/.cache/unplayground/${id}/node_modules`;
    fs.rm("/node_modules", { recursive: true, force: true });
    fs.mkdirp("/node_modules");
    await vm.exec("sh", ["-c", `mkdir -p ${nm} && chown -R user:user /home/user/.cache/unplayground && mount --bind ${nm} /work/node_modules`], { user: "root" });
  }
  const bootMs = performance.now() - t0;
  fs.onChange((c) => events.emit({ type: "file", change: c.type, path: c.path, to: c.to }));
  events.emit({ type: "ready", bootMs, persistent: !!opts.persist });

  let nextId = 1;
  const run: LinuxSession["run"] = async (command, o = {}) => {
    const id = nextId++;
    const started = performance.now();
    events.emit({ type: "command-start", id, command, root: !!o.root });
    const p = await vm.spawn("/bin/sh", ["-lc", command], { pty: false, cwd: "/work", user: o.root ? "root" : undefined, env: o.env });
    void p.stdin.close();
    let output = "", stdout = "", stderr = "", aborted = false;
    const emit = o.onOutput ?? out;
    const kill = () => {
      aborted = true;
      p.kill("SIGKILL");
    };
    const timer = o.timeoutMs ? setTimeout(kill, o.timeoutMs) : undefined;
    if (o.signal?.aborted) kill();
    o.signal?.addEventListener("abort", kill, { once: true });
    const pump = async (s: ReadableStream<Uint8Array>, stream: "stdout" | "stderr") => {
      const dec = new TextDecoder();
      const reader = s.getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        const t = dec.decode(r.value, { stream: true });
        output = (output + t).slice(-1_000_000);
        if (stream === "stdout") stdout = (stdout + t).slice(-1_000_000);
        else stderr = (stderr + t).slice(-1_000_000);
        emit(t);
        events.emit({ type: "output", id, stream, text: t });
      }
    };
    await Promise.all([pump(p.stdout, "stdout"), pump(p.stderr, "stderr")]);
    const end = await p.ended;
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", kill);
    const exitCode = end.type === "exit" ? end.code : end.type === "signal" ? 128 + end.signal : 1;
    const ms = performance.now() - started;
    events.emit({ type: "command-end", id, command, exitCode, ms, aborted });
    return { exitCode, output, stdout, stderr, ms, aborted };
  };

  const phase = async <T>(name: "node-install" | "npm-install" | "npm-run", detail: string | undefined, fn: () => Promise<T>): Promise<T> => {
    events.emit({ type: "phase", phase: name, detail });
    try {
      return await fn();
    } finally {
      events.emit({ type: "phase", phase: "idle" });
    }
  };

  const ensureNode = async () => {
    if ((await vm.exec("apk", ["info", "-e", "nodejs", "npm"])).exitCode === 0) return;
    const r = await phase("node-install", "apk add nodejs npm", () => run(`${ENABLE_COMMUNITY}; apk add --no-progress nodejs npm`, { root: true }));
    if (r.exitCode !== 0) throw new Error(`apk add nodejs npm failed (exit ${r.exitCode}). Does the VM have a network (wisp)?`);
  };

  return {
    vm,
    fs,
    bootMs,
    on: (fn) => events.on(fn),
    run,
    ensureNode,
    async npmInstall(args = "", o = {}) {
      await ensureNode();
      return phase("npm-install", args || undefined, () => run(`npm install --no-audit --no-fund ${args}`, o));
    },
    async npmRun(script, args = "", o = {}) {
      await ensureNode();
      return phase("npm-run", script, () => run(`npm run ${script} ${args ? "-- " + args : ""}`, o));
    },
    async attachTerminal(term, t = {}) {
      const pty = await vm.spawn(t.command ?? "/bin/sh", t.args ?? (t.command ? [] : ["-l"]), {
        cols: term.cols, rows: term.rows, cwd: "/work", user: t.root ? "root" : undefined,
      });
      const subs = [term.onData((d) => void pty.write(d)), term.onResize?.(({ cols, rows }) => pty.resize(cols, rows))];
      void pty.output.pipeTo(new WritableStream({ write: (b) => term.write(b) })).catch(() => {});
      return {
        ended: pty.ended,
        async detach() {
          for (const s of subs) s?.dispose();
          await pty.close();
        },
      };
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
      events.emit({ type: "closed" });
    },
  };
}
