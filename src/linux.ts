// The real Linux path: unkernel (Alpine, aarch64 user space) with the
// project mounted at /work as a MemoryFs, kept in sync with the ProjectFs.
import { checkSupport, createKernel, MemoryFs, type KernelHandle, type MemoryFsChange, type Pty } from "unkernel/web";
import { ENABLE_COMMUNITY, INSTALL_NODE_WRAPPER, NODE_WRAPPER, packageRoutes, USE_HTTP_SOURCES } from "./guest-scripts";
import type { ProjectFs } from "./project-fs";


/** Guest paths that never go back into the project (too many files). */
const NO_SYNC = /^\/(node_modules|\.npm|\.cache)(\/|$)/;

export type LinuxOptions = {
  project: ProjectFs;
  /** The project's id: its node_modules lives on the VM's disk under this name. */
  projectId: string;
  /** An optional Wisp proxy for hosts other than npm and Alpine (GitHub git deps, other registries). */
  wisp?: string;
  log: (line: string) => void;
};

/** The VM's persistent disk (IndexedDB): Node, npm's cache, and node_modules per project. */
const DATA_DISK = "unplayground-ide";
const DATA_DISK_SIZE = 8 * 1024 ** 3;

/**
 * Hold the one-tab lock for the persistent disk (Web Locks): true if this
 * tab got it (and keeps it until the page closes). Another tab gets false
 * and runs with a memory copy instead.
 */
function lockDataDisk(): Promise<boolean> {
  if (!navigator.locks) return Promise.resolve(false);
  return new Promise((resolve) => {
    void navigator.locks.request(`${DATA_DISK}-lock`, { ifAvailable: true }, (lock) => {
      resolve(!!lock);
      return lock ? new Promise<void>(() => {}) : undefined;
    });
  });
}

/** Where a project's node_modules lives in the guest. */
export const nodeModulesDir = (projectId: string) => `/home/user/.cache/unplayground/${projectId.replace(/[^\w.-]/g, "_")}/node_modules`;

export class Linux {
  vm!: KernelHandle;
  mem!: MemoryFs;
  bootMs = 0;
  /** True when the VM's disk is kept between visits (this tab holds the lock). */
  persistent = false;
  #pending = new Map<string, MemoryFsChange["type"]>();
  #flushTimer: ReturnType<typeof setTimeout> | undefined;
  #unsub: (() => void)[] = [];

  constructor(readonly opts: LinuxOptions) {}

  async boot(onProgress?: (msg: string) => void): Promise<void> {
    const support = await checkSupport();
    if (!support.ok) throw new Error("unkernel cannot run here:\n" + support.problems.join("\n"));
    const t0 = performance.now();
    const { project, wisp } = this.opts;

    this.mem = new MemoryFs();
    for (const [p, d] of project.files) this.mem.writeFile(p, d);
    // node_modules on the VM's own disk, one per project (kept with the persistent disk).
    const nm = nodeModulesDir(this.opts.projectId);
    // An empty directory, bind-mounted over by the guest after boot (npm replaces a symlink).
    this.mem.rm("/node_modules", { recursive: true, force: true });
    this.mem.mkdirp("/node_modules");

    this.persistent = await lockDataDisk();
    // Worker mode keeps the kernel off the UI thread; it needs specs, not objects.
    const worker = crossOriginIsolated;
    this.vm = await createKernel({
      worker,
      distro: new URL("/distros/alpine.erofs", location.href).href,
      // npm (CORS) and Alpine (via /mirror/) are answered by the page itself; a Wisp proxy, if any, carries the rest.
      net: { kind: "net", backend: { kind: "wisp", servers: wisp ? [wisp] : [], routes: packageRoutes(new URL("/mirror", location.href).href) } },
      disks: [{ kind: "data", template: "bundled", name: DATA_DISK, size: DATA_DISK_SIZE, mode: this.persistent ? "persistent" : "snapshot" }],
      mounts: { "/work": this.mem },
      onProgress: (p) => onProgress?.(p.stage),
      log: (m) => this.opts.log(m),
    });
    // exec() waits for kwtty and the /work mount: that is "booted" for us.
    await this.vm.exec("true");
    this.bootMs = performance.now() - t0;
    await this.vm.exec("sh", ["-c", `${INSTALL_NODE_WRAPPER} && ${USE_HTTP_SOURCES}`], { user: "root", input: NODE_WRAPPER });
    await this.vm.exec("sh", ["-c", `mkdir -p ${nm} && chown -R user:user ${nm.replace(/\/node_modules$/, "")} && mount --bind ${nm} /work/node_modules`], { user: "root" });

    this.#unsub.push(this.mem.onChange((c) => this.#fromGuest(c)));
    this.#unsub.push(project.onChange((e) => {
      if (e.origin === "guest") return;
      if (e.type === "write") this.mem.writeFile(e.path, project.read(e.path)!);
      else this.mem.rm(e.path, { force: true, recursive: true });
    }));
  }

  /** A login shell on a pty, in /work. */
  shell(cols: number, rows: number): Promise<Pty> {
    return this.vm.spawn("/bin/sh", ["-l"], { cols, rows, cwd: "/work" });
  }

  /** Run a shell command in /work on pipes, streaming its output. Resolves with the exit code. */
  async run(cmd: string, onOut: (text: string) => void, opts: { user?: string; timeoutMs?: number } = {}): Promise<number> {
    const p = await this.vm.spawn("/bin/sh", ["-lc", cmd], { pty: false, cwd: "/work", user: opts.user });
    void p.stdin.close();
    const timer = opts.timeoutMs ? setTimeout(() => { onOut(`\n[timed out after ${opts.timeoutMs} ms: SIGKILL]\n`); p.kill("SIGKILL"); }, opts.timeoutMs) : undefined;
    const pump = async (s: ReadableStream<Uint8Array>) => {
      const dec = new TextDecoder();
      const reader = s.getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) onOut(dec.decode(r.value, { stream: true }));
    };
    await Promise.all([pump(p.stdout), pump(p.stderr)]);
    const end = await p.ended;
    clearTimeout(timer);
    this.flush();
    return end.type === "exit" ? end.code : 128 + (end.type === "signal" ? end.signal : 0);
  }

  /**
   * Install Node and npm once with apk (npm is in Alpine's community
   * repository, which the image leaves off). `command -v npm` is no test:
   * unkernel's kw layer puts an npm shim on PATH that downloads Node from
   * unofficial-builds.nodejs.org on first use.
   */
  async ensureNode(onOut: (text: string) => void): Promise<number> {
    const check = await this.vm.exec("apk", ["info", "-e", "nodejs", "npm"]);
    if (check.exitCode === 0) return 0;
    onOut("$ apk add nodejs npm\n");
    return this.run(
      `${ENABLE_COMMUNITY}; apk add --no-progress nodejs npm`,
      onOut,
      { user: "root" },
    );
  }

  // --- guest to project sync ---------------------------------------------

  #fromGuest(c: MemoryFsChange) {
    if (NO_SYNC.test(c.path)) return;
    if (c.type === "rename" && c.to) {
      this.#pending.set(c.path, "remove");
      if (!NO_SYNC.test(c.to)) this.#pending.set(c.to, "write");
    } else if (c.type !== "mkdir") {
      this.#pending.set(c.path, c.type);
    }
    clearTimeout(this.#flushTimer);
    this.#flushTimer = setTimeout(() => this.flush(), 150);
  }

  /** Copy what the guest changed into the project. */
  flush() {
    const { project } = this.opts;
    for (const [path, type] of this.#pending) {
      const st = this.mem.stat(path);
      if (type === "remove" || !st) {
        project.delete(path, "guest");
      } else if (this.mem.list !== undefined && st.type === "dir") {
        // A renamed directory: copy what is under it.
        const walk = (dir: string) => {
          for (const name of this.mem.list(dir)) {
            const p = dir + "/" + name;
            if (this.mem.stat(p)?.type === "dir") walk(p);
            else project.write(p, decode(this.mem.readFile(p)), "guest");
          }
        };
        walk(path);
      } else if (st.type === "file") {
        project.write(path, decode(this.mem.readFile(path)), "guest");
      }
    }
    this.#pending.clear();
  }

  /** True if this project's node_modules has packages (from an earlier install). */
  async hasNodeModules(): Promise<boolean> {
    return (await this.vm.exec("sh", ["-c", `[ -n "$(ls -A ${nodeModulesDir(this.opts.projectId)} 2>/dev/null)" ]`])).exitCode === 0;
  }

  /** Flush the VM's disk to IndexedDB. */
  async sync() {
    await this.vm.exec("sync").catch(() => {});
    await this.vm.sync().catch(() => {});
  }

  dispose() {
    for (const u of this.#unsub) u();
    void this.vm?.exec("poweroff", [], { user: "root" }).catch(() => {});
  }
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
function decode(b: Uint8Array): string | Uint8Array {
  try {
    return utf8.decode(b);
  } catch {
    return b;
  }
}
