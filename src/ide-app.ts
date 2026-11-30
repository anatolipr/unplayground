// The IDE shell: toolbar, file tree, editor, preview, terminal and build log,
// plus the project dialog (new / GitHub / zip) and the MCP connection.
// Light DOM (no shadow root), so CodeMirror and xterm.js use the global CSS.
import { LitElement, html, nothing } from "lit";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { Pty } from "unkernel/web";
import { DevServer } from "./dev-server";
import { Editor } from "./editor";
import { findEntry, importGitHub, importZip } from "./importers";
import { Linux } from "./linux";
import { connectMcp, MCP_HOST, type IdeApi } from "./mcp";
import { deepText, type PreviewSource } from "./preview";
import type { FileData, ProjectFs } from "./project-fs";
import { seed } from "./seed";
import { generate, TEMPLATES, type TemplateId } from "./templates";
import { bundle, diagnose } from "./workers";

type LinuxState = "off" | "booting" | "ready" | "busy";
type TreeNode = { name: string; path: string; dir: boolean; children: TreeNode[] };

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const NOT_SOURCE = /^\/(dist|node_modules)\//;

// No decorators here: reactive state is declared with `static properties`
// and `declare`, which works with any class-field semantics.
export class IdeApp extends LitElement implements IdeApi {
  static properties = {
    paths: { state: true },
    current: { state: true },
    collapsed: { state: true },
    linuxState: { state: true },
    statusText: { state: true },
    diagSummary: { state: true },
    bundling: { state: true },
    devState: { state: true },
    mcpState: { state: true },
    dialog: { state: true },
    busyMsg: { state: true },
  };
  declare private paths: string[];
  declare private current: string | undefined;
  declare private collapsed: Set<string>;
  declare private linuxState: LinuxState;
  declare private statusText: string;
  declare private diagSummary: string;
  declare private bundling: boolean;
  declare private devState: "off" | "starting" | "on";
  declare private mcpState: string;
  declare private dialog: boolean;
  declare private busyMsg: string;

  /** Set (and loaded) by main.ts before the element is connected. */
  project!: ProjectFs;
  readonly wisp = new URLSearchParams(location.search).get("wisp") ?? undefined;

  #editor!: Editor;
  #term!: Terminal;
  #fit!: FitAddon;
  #linux: Linux | undefined;
  #booting: Promise<void> | undefined;
  #dev: DevServer | undefined;
  #pty: Pty | undefined;
  #diagTimer: ReturnType<typeof setTimeout> | undefined;
  #treeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    super();
    this.paths = [];
    this.collapsed = new Set();
    this.linuxState = "off";
    this.statusText = "";
    this.diagSummary = "";
    this.bundling = false;
    this.devState = "off";
    this.mcpState = "off";
    this.dialog = false;
    this.busyMsg = "";
  }

  protected createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.paths = this.project.paths();
    this.project.onChange((e) => {
      clearTimeout(this.#treeTimer);
      this.#treeTimer = setTimeout(() => (this.paths = this.project.paths()), 50);
      if (e.origin !== "guest") this.#dev?.changed(e.path);
      if (e.origin === "editor") return;
      if (e.type === "delete") this.#editor?.close(e.path);
      else this.#editor?.replace(e.path, this.project.readText(e.path) ?? "");
    });
  }

  protected firstUpdated() {
    this.#editor = new Editor(this.querySelector<HTMLElement>("#editor")!, {
      onChange: (path, text) => {
        this.project.write(path, text, "editor");
        this.#scheduleDiagnostics();
      },
      onSave: () => void this.save(),
    });
    this.#term = new Terminal({ fontSize: 13, fontFamily: "ui-monospace, Menlo, monospace" });
    this.#fit = new FitAddon();
    this.#term.loadAddon(this.#fit);
    this.#term.open(this.querySelector<HTMLElement>("#term")!);
    this.#fit.fit();
    new ResizeObserver(() => {
      this.#fit.fit();
      this.#pty?.resize(this.#term.cols, this.#term.rows);
    }).observe(this.querySelector("#term")!);
    this.#term.writeln("Click \x1b[1mBoot Linux\x1b[0m for a shell (Alpine on unkernel). The project is at /work.");
    this.#term.onData((d) => void this.#pty?.write(d));
    this.#openDefault();
    void this.bundleFast();
    if (new URLSearchParams(location.search).has("mcp")) void this.toggleMcp();
    // Drop a .zip anywhere on the IDE to import it.
    this.addEventListener("dragover", (e) => e.preventDefault());
    this.addEventListener("drop", (e) => {
      const f = e.dataTransfer?.files[0];
      if (!f?.name.endsWith(".zip")) return;
      e.preventDefault();
      void this.#importZipFile(f);
    });
  }

  // --- files -------------------------------------------------------------------

  open(path: string | undefined) {
    if (!path) return;
    const text = this.project.readText(path);
    if (text === undefined) return;
    this.current = path;
    this.#editor.open(path, text);
    this.#scheduleDiagnostics(0);
  }

  #openDefault() {
    const entry = findEntry(this.project);
    const candidates = this.paths.filter((p) => /^\/src\/.*\.(ts|tsx|js|jsx)$/.test(p) && p !== entry);
    this.open(candidates[0] ?? (this.project.read(entry) !== undefined ? entry : this.paths.find((p) => !NOT_SOURCE.test(p))));
  }

  async newFile() {
    const p = prompt("New file path", "/src/new-file.ts");
    if (!p) return;
    const path = p.startsWith("/") ? p : "/" + p;
    if (this.project.read(path) === undefined) this.project.write(path, "");
    this.open(path);
  }

  async deleteFile(path: string) {
    if (!confirm(`Delete ${path}?`)) return;
    this.project.delete(path);
  }

  /** Replace the whole project (import, wizard, reset). */
  async replaceProject(files: Record<string, FileData>, label: string): Promise<number> {
    if (this.devState !== "off") await this.stopDevServer();
    this.#linux?.mem.rm("/node_modules", { recursive: true, force: true });
    await this.project.reset(files);
    this.current = undefined;
    this.paths = this.project.paths();
    this.log(`✓ project: ${label} (${Object.keys(files).length} files)`);
    this.#openDefault();
    this.#scheduleDiagnostics(0);
    void this.bundleFast();
    return Object.keys(files).length;
  }

  // --- fast path -----------------------------------------------------------------

  /** Cmd/Ctrl-S: bundle, or with the guest's Vite running, invalidate and reload. */
  async save() {
    if (this.devState === "on") await this.reloadPreview();
    else await this.bundleFast();
  }

  async bundleFast() {
    if (this.bundling) return { ok: false, ms: 0, messages: ["a bundle is already running"] };
    this.bundling = true;
    const files: Record<string, FileData> = {};
    for (const [p, d] of this.project.files) if (!NOT_SOURCE.test(p)) files[p] = d;
    const entry = findEntry(this.project);
    const r = await bundle({ files, entry });
    this.bundling = false;
    for (const m of r.messages) this.log(m);
    if (!r.ok) {
      this.log(`✗ bundle of ${entry} failed (${r.ms.toFixed(0)} ms)`);
      return r;
    }
    this.project.delete("/dist", "bundler");
    // Vite copies public/ to dist/ as is; so does the fast path.
    for (const [p, d] of this.project.files) if (p.startsWith("/public/")) this.project.write("/dist/" + p.slice(8), d, "bundler");
    for (const [p, data] of Object.entries(r.outputs)) this.project.write(p, data, "bundler");
    const kb = Object.values(r.outputs).reduce((n, t) => n + t.length, 0) / 1024;
    this.log(`✓ esbuild ${entry}: ${Object.keys(r.outputs).length} files, ${kb.toFixed(0)} KiB in ${r.ms.toFixed(0)} ms`);
    if (this.devState === "off") void this.reloadPreview();
    return r;
  }

  async diagnostics() {
    const files: Record<string, string> = {};
    for (const p of this.project.paths()) if (/\.(tsx?|mts)$/.test(p) && !NOT_SOURCE.test(p)) files[p] = this.project.readText(p) ?? "";
    const r = await diagnose({ files, tsconfig: this.project.readText("/tsconfig.app.json") ?? this.project.readText("/tsconfig.json") });
    const errors = r.diags.filter((d) => d.severity === "error").length;
    this.diagSummary = `TS: ${errors} error${errors === 1 ? "" : "s"} (${r.ms.toFixed(0)} ms)`;
    if (this.#editor.path) this.#editor.setDiagnostics(r.diags.filter((d) => d.file === this.#editor.path));
    return r.diags.map((d) => ({
      file: d.file,
      line: (files[d.file] ?? "").slice(0, d.from).split("\n").length,
      message: d.message,
      severity: d.severity,
    }));
  }

  #scheduleDiagnostics(delay = 300) {
    clearTimeout(this.#diagTimer);
    this.#diagTimer = setTimeout(() => void this.diagnostics(), delay);
  }

  // --- Linux path ------------------------------------------------------------------

  bootLinux(): Promise<void> {
    this.#booting ??= this.#boot();
    return this.#booting;
  }

  async #boot() {
    this.linuxState = "booting";
    this.statusText = "booting…";
    this.#term.clear();
    const linux = new Linux({ project: this.project, wisp: this.wisp, log: (m) => this.log(m) });
    try {
      await linux.boot((stage) => (this.statusText = `booting: ${stage}`));
    } catch (e) {
      this.log(`✗ boot failed: ${(e as Error).message}`);
      this.linuxState = "off";
      this.statusText = "";
      this.#booting = undefined;
      throw e;
    }
    this.#linux = linux;
    this.linuxState = "ready";
    this.statusText = `Linux up in ${(linux.bootMs / 1000).toFixed(2)} s (${crossOriginIsolated ? "worker" : "inline"})`;
    this.log(`✓ ${this.statusText}${this.wisp ? `, network via ${this.wisp}` : ", no network"}`);
    void linux.vm.exited.then((x) => this.log(`kernel exited: ${x.kind} ${x.code}`));
    await this.#startShell();
  }

  async #startShell() {
    const pty = await this.#linux!.shell(this.#term.cols, this.#term.rows);
    this.#pty = pty;
    void pty.output.pipeTo(new WritableStream({ write: (b) => this.#term.write(b) }));
    void pty.ended.then(() => {
      if (this.#pty !== pty) return;
      this.#pty = undefined;
      this.#term.writeln("\r\n[shell ended: starting a new one]");
      void this.#startShell();
    });
    this.#term.focus();
  }

  /** Run a command in /work (for MCP). Output also goes to the build log. */
  async runInGuest(cmd: string, opts: { root?: boolean; timeoutMs?: number } = {}) {
    await this.bootLinux();
    let output = "";
    this.log(`$ ${cmd}`);
    const exitCode = await this.#linux!.run(cmd, (t) => {
      output += t;
      this.log(t, false);
    }, { user: opts.root ? "root" : undefined, timeoutMs: opts.timeoutMs });
    this.log(`(exit ${exitCode})`);
    return { exitCode, output: output.replace(ANSI, "").slice(-20000) };
  }

  async npm(script: "install" | "build"): Promise<number> {
    await this.bootLinux();
    const linux = this.#linux!;
    if (this.linuxState === "busy") throw new Error("another npm command is running");
    this.linuxState = "busy";
    const out = (t: string) => this.log(t, false);
    const t0 = performance.now();
    try {
      let code = await linux.ensureNode(out);
      if (code === 0) {
        const cmd = script === "install" ? "npm install --no-audit --no-fund" : "npm run build";
        out(`$ ${cmd}\n`);
        code = await linux.run(cmd, out);
      }
      this.log(`${code === 0 ? "✓" : "✗"} npm ${script}: exit ${code} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      if (code === 0 && script === "build" && this.devState === "off") void this.reloadPreview();
      return code;
    } finally {
      this.linuxState = "ready";
    }
  }

  async startDevServer() {
    if (this.devState !== "off") return;
    await this.bootLinux();
    const linux = this.#linux!;
    this.devState = "starting";
    const out = (t: string) => this.log(t, false);
    try {
      if ((await linux.vm.exec("test", ["-e", "/work/node_modules/vite/package.json"])).exitCode !== 0) {
        this.log("node_modules/vite is missing: running npm install first");
        if ((await this.npm("install")) !== 0) throw new Error("npm install failed");
      }
      if ((await linux.ensureNode(out)) !== 0) throw new Error("cannot install Node");
      const t0 = performance.now();
      this.#dev = new DevServer(linux, out);
      await this.#dev.start();
      this.devState = "on";
      this.log(`✓ guest vite dev up in ${((performance.now() - t0) / 1000).toFixed(1)} s; preview now comes from it (Cmd/Ctrl-S reloads)`);
      await this.reloadPreview();
    } catch (e) {
      this.log(`✗ dev server: ${(e as Error).message}`);
      await this.#dev?.stop();
      this.#dev = undefined;
      this.devState = "off";
      throw e;
    }
  }

  async stopDevServer() {
    await this.#dev?.stop();
    this.#dev = undefined;
    this.devState = "off";
    this.log("guest vite dev stopped; preview shows dist/");
    await this.reloadPreview();
  }

  /** Where /preview/* comes from: the guest's Vite while it runs, else dist/ (undefined). */
  previewSource(): PreviewSource {
    return this.devState === "on" && this.#dev ? { fetch: (p) => this.#dev!.fetch(p) } : undefined;
  }

  // --- preview, log, status -----------------------------------------------------------

  async reloadPreview() {
    if (this.#dev?.ready) {
      const n = await this.#dev.invalidate().catch(() => 0);
      if (n) this.log(`vite: invalidated ${n} module${n === 1 ? "" : "s"}`);
    }
    const f = this.querySelector<HTMLIFrameElement>("#preview")!;
    await new Promise<void>((resolve) => {
      f.addEventListener("load", () => resolve(), { once: true });
      f.src = `/preview/?t=${Date.now()}`;
      setTimeout(resolve, 15_000);
    });
  }

  previewText(): string {
    return deepText(this.querySelector<HTMLIFrameElement>("#preview")?.contentDocument);
  }

  log(text: string, newline = true) {
    const el = this.querySelector<HTMLPreElement>("#log");
    if (!el) return;
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    el.append(text.replace(ANSI, "") + (newline ? "\n" : ""));
    if (atEnd) el.scrollTop = el.scrollHeight;
  }

  logText(): string {
    return this.querySelector("#log")?.textContent ?? "";
  }

  status() {
    return {
      linux: this.linuxState,
      bootMs: this.#linux ? Math.round(this.#linux.bootMs) : undefined,
      network: this.wisp ?? null,
      devServer: this.devState,
      preview: this.devState === "on" ? "guest vite dev" : "dist/",
      entry: findEntry(this.project),
      currentFile: this.current,
      files: this.project.files.size,
      mcp: this.mcpState,
    };
  }

  // --- project dialog ----------------------------------------------------------------

  async importProject(source: string): Promise<number> {
    this.busyMsg = `Importing ${source}…`;
    try {
      const files = await importGitHub(source, (d, n) => (this.busyMsg = `Importing ${source}: ${d}/${n}`));
      return await this.replaceProject(files, `github ${source}`);
    } finally {
      this.busyMsg = "";
    }
  }

  async newProject(o: { template: string; name: string; mcp?: boolean; strict?: boolean }): Promise<number> {
    if (!TEMPLATES.some((t) => t.id === o.template)) throw new Error(`unknown template: ${o.template}`);
    const files = generate({ template: o.template as TemplateId, name: o.name || "my-app", mcp: !!o.mcp, strict: o.strict ?? true });
    return this.replaceProject(files, `new ${o.template} "${o.name}"`);
  }

  async #importZipFile(f: File) {
    this.busyMsg = `Unzipping ${f.name}…`;
    try {
      await this.replaceProject(importZip(new Uint8Array(await f.arrayBuffer())), `zip ${f.name}`);
      this.dialog = false;
    } catch (e) {
      alert(`Import failed: ${(e as Error).message}`);
    } finally {
      this.busyMsg = "";
    }
  }

  async #onWizard(e: SubmitEvent) {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    if (!confirm("Replace the current project?")) return;
    await this.newProject({
      template: String(fd.get("template")),
      name: String(fd.get("name")),
      strict: fd.get("strict") === "on",
      mcp: fd.get("mcp") === "on",
    });
    this.dialog = false;
  }

  async #onGitHub(e: SubmitEvent) {
    e.preventDefault();
    const src = String(new FormData(e.target as HTMLFormElement).get("repo")).trim();
    if (!src || !confirm(`Replace the current project with ${src}?`)) return;
    try {
      await this.importProject(src);
      this.dialog = false;
    } catch (err) {
      alert(`Import failed: ${(err as Error).message}`);
    }
  }

  async resetProject() {
    if (!confirm("Replace the project with the starter files? Your changes are lost.")) return;
    await this.replaceProject(seed, "starter");
    this.dialog = false;
  }

  // --- MCP ------------------------------------------------------------------------------

  async toggleMcp() {
    try {
      this.mcpState = "connecting";
      await connectMcp(this, (s, label) => (this.mcpState = s === "connected" ? `connected as ${label}` : s));
    } catch (e) {
      this.mcpState = "off";
      this.log(`✗ MCP: cannot load js-bridge-mcp from ${MCP_HOST} (${(e as Error).message}). Start it with: npx js-bridge-mcp`);
    }
  }

  // --- view ------------------------------------------------------------------------------

  #tree(): TreeNode {
    const root: TreeNode = { name: "", path: "", dir: true, children: [] };
    for (const p of this.paths) {
      let node = root;
      const parts = p.slice(1).split("/");
      parts.forEach((name, i) => {
        const path = node.path + "/" + name;
        const dir = i < parts.length - 1;
        let child = node.children.find((c) => c.name === name);
        if (!child) node.children.push((child = { name, path, dir, children: [] }));
        node = child;
      });
    }
    const sort = (n: TreeNode) => {
      n.children.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      n.children.forEach(sort);
    };
    sort(root);
    return root;
  }

  #renderNode(n: TreeNode, depth: number): unknown {
    const pad = `padding-left:${8 + depth * 12}px`;
    if (n.dir) {
      const open = !this.collapsed.has(n.path);
      const toggle = () => {
        const s = new Set(this.collapsed);
        open ? s.add(n.path) : s.delete(n.path);
        this.collapsed = s;
      };
      return html`<div class="node dir" style=${pad} @click=${toggle}>${open ? "▾" : "▸"} ${n.name}</div>
        ${open ? n.children.map((c) => this.#renderNode(c, depth + 1)) : nothing}`;
    }
    return html`<div class="node file ${n.path === this.current ? "active" : ""}" style=${pad} @click=${() => this.open(n.path)}>
      <span>${n.name}</span><button class="x" title="Delete" @click=${(e: Event) => (e.stopPropagation(), this.deleteFile(n.path))}>×</button>
    </div>`;
  }

  #renderDialog() {
    if (!this.dialog) return nothing;
    return html`<div class="backdrop" @click=${(e: Event) => e.target === e.currentTarget && (this.dialog = false)}>
      <div class="dialog">
        <h2>Project</h2>
        <form @submit=${(e: SubmitEvent) => this.#onWizard(e)}>
          <h3>New project</h3>
          <label>Template
            <select name="template">${TEMPLATES.map((t) => html`<option value=${t.id}>${t.label}</option>`)}</select>
          </label>
          <label>Name <input name="name" value="my-app" required /></label>
          <label class="check"><input type="checkbox" name="strict" checked /> strict TypeScript</label>
          <label class="check"><input type="checkbox" name="mcp" /> register MCP tools with js-bridge-mcp</label>
          <button type="submit">Create</button>
        </form>
        <form @submit=${(e: SubmitEvent) => this.#onGitHub(e)}>
          <h3>Public GitHub repository</h3>
          <label>Repository <input name="repo" placeholder="owner/repo, owner/repo#branch, or a github.com/…/tree/… URL" /></label>
          <button type="submit">Import</button>
        </form>
        <div>
          <h3>Zip file</h3>
          <p class="dim">A zip of a project directory (a single top folder is stripped; node_modules, .git and dist are skipped). You can also drop a .zip onto the IDE.</p>
          <input type="file" accept=".zip" @change=${(e: Event) => {
            const f = (e.target as HTMLInputElement).files?.[0];
            if (f) void this.#importZipFile(f);
          }} />
        </div>
        ${this.busyMsg ? html`<p class="hint">${this.busyMsg}</p>` : nothing}
        <div class="row"><button @click=${() => this.resetProject()}>Reset to starter</button><span class="spacer"></span><button @click=${() => (this.dialog = false)}>Close</button></div>
      </div>
    </div>`;
  }

  render() {
    const booted = this.linuxState === "ready" || this.linuxState === "busy";
    const npmOff = !booted || this.linuxState === "busy" || !this.wisp;
    return html`
      <header>
        <strong>unkernel IDE</strong>
        <button @click=${() => (this.dialog = true)}>Project…</button>
        <button @click=${() => this.bundleFast()} ?disabled=${this.bundling}>Bundle (fast)</button>
        <button @click=${() => this.bootLinux().catch(() => {})} ?disabled=${this.linuxState !== "off"}>Boot Linux</button>
        <button @click=${() => this.npm("install").catch((e) => this.log(String(e)))} ?disabled=${npmOff}>npm install</button>
        <button @click=${() => this.npm("build").catch((e) => this.log(String(e)))} ?disabled=${npmOff}>npm run build</button>
        <button
          @click=${() => (this.devState === "on" ? this.stopDevServer() : this.startDevServer().catch(() => {}))}
          ?disabled=${!booted || this.devState === "starting" || (!this.wisp && this.devState === "off")}
          title="Run vite dev in the guest and preview it"
        >${this.devState === "on" ? "Stop vite dev" : this.devState === "starting" ? "Starting vite…" : "vite dev"}</button>
        <button @click=${() => this.toggleMcp()} title="Expose the IDE as MCP tools through js-bridge-mcp (${MCP_HOST})">MCP: ${this.mcpState}</button>
        <span class="status">${this.statusText}</span>
        ${this.wisp
          ? nothing
          : html`<span class="hint">No network: add <code>?wisp=ws://localhost:8090/</code> (run <code>npm run wisp</code>) to enable npm.</span>`}
        <span class="spacer"></span>
        <span class="status">${this.diagSummary}</span>
      </header>
      <aside>
        <div class="tree-tools">
          <span>Files</span>
          <button title="New file" @click=${() => this.newFile()}>+</button>
        </div>
        ${this.#tree().children.map((c) => this.#renderNode(c, 0))}
      </aside>
      <main>
        <div class="pane-title">${this.current ?? ""}</div>
        <div id="editor"></div>
      </main>
      <section class="preview">
        <div class="pane-title">Preview <span class="dim">${this.devState === "on" ? "guest vite dev" : "dist/"}</span>
          <button @click=${() => this.reloadPreview()}>⟳</button></div>
        <iframe id="preview"></iframe>
      </section>
      <footer>
        <div id="term"></div>
        <pre id="log"></pre>
      </footer>
      ${this.#renderDialog()}
    `;
  }
}

customElements.define("ide-app", IdeApp);
