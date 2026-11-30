// The real Linux path: unkernel (Alpine, aarch64 user space) with the
// project mounted at /work as a MemoryFs, kept in sync with the ProjectFs.
import { checkSupport, createKernel, MemoryFs, type KernelHandle, type MemoryFsChange, type Pty } from "unkernel/web";
import type { ProjectFs } from "./project-fs";

/**
 * /usr/local/bin/{node,npm,npx}: Node and npm from Alpine (apk), installed on
 * first use. Without these, a shell finds unkernel's kw shim
 * (/usr/lib/kw/bin, last on PATH), which downloads Node from
 * unofficial-builds.nodejs.org, a host the IDE's proxy does not allow.
 */
const NODE_WRAPPER = `#!/bin/sh
# unkernel IDE: node, npm and npx come from Alpine's packages.
name=\$(basename "\$0")
if [ ! -x "/usr/bin/\$name" ]; then
  echo "[\$name] first use: installing nodejs and npm with apk (about 10 s)..." >&2
  grep -q community /etc/apk/repositories || sed 's#/main\$#/community#' /etc/apk/repositories | head -1 | sudo tee -a /etc/apk/repositories >/dev/null
  if ! sudo apk add --no-progress -q nodejs npm >&2; then
    echo "[\$name] apk add failed: the VM has no network. Turn it on with the Network button in the IDE toolbar." >&2
    exit 127
  fi
fi
exec "/usr/bin/\$name" "\$@"
`;

/** Guest paths that never go back into the project (too many files). */
const NO_SYNC = /^\/(node_modules|\.npm|\.cache)(\/|$)/;

export type LinuxOptions = {
  project: ProjectFs;
  wisp?: string;
  log: (line: string) => void;
};

export class Linux {
  vm!: KernelHandle;
  mem!: MemoryFs;
  bootMs = 0;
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

    // Worker mode keeps the kernel off the UI thread; it needs specs, not objects.
    const worker = crossOriginIsolated;
    this.vm = await createKernel({
      worker,
      distro: new URL("/distros/alpine.erofs", location.href).href,
      net: wisp ? { kind: "net", backend: { kind: "wisp", servers: wisp } } : undefined,
      mounts: { "/work": this.mem },
      onProgress: (p) => onProgress?.(p.stage),
      log: (m) => this.opts.log(m),
    });
    // exec() waits for kwtty and the /work mount: that is "booted" for us.
    await this.vm.exec("true");
    this.bootMs = performance.now() - t0;
    await this.vm.exec("sh", ["-c", "cat > /usr/local/bin/node && chmod 755 /usr/local/bin/node && ln -sf node /usr/local/bin/npm && ln -sf node /usr/local/bin/npx"], {
      user: "root",
      input: NODE_WRAPPER,
    });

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
      "grep -q community /etc/apk/repositories || sed 's#/main$#/community#' /etc/apk/repositories | head -1 >> /etc/apk/repositories; apk add --no-progress nodejs npm",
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
