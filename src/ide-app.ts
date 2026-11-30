// The IDE shell: toolbar, file tree, editor, preview, terminal and build log,
// plus the project dialog (new / GitHub / zip) and the MCP connection.
// Light DOM (no shadow root), so CodeMirror and xterm.js use the global CSS.
import { LitElement, html, nothing } from "lit";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { Pty } from "unkernel/web";
import { DevServer } from "./dev-server";
import { Editor } from "./editor";
import { deviceFlowAvailable, getToken, relayUrl, setToken, signInWithDeviceFlow, whoAmI, type DeviceCode } from "./github-auth";
import { findEntry, importGitHub, importZip } from "./importers";
import { DEFAULT_WISP, probeWisp, resolveWisp, saveWisp } from "./network";
import { forgetProject, getProject, listProjects, openProject, projectIdFor, saveProjectMeta, type ProjectSource } from "./projects";
import { ProjectFs as ProjectStore } from "./project-fs";
import { baseName, checkName, copyName, dirName, downloadFile, downloadZip, joinName, pickFiles, readUpload } from "./file-ops";
import { helpLink, MOD, showHelp } from "./ui/help";
import { askText, confirmDialog, onShiftShift, showContextMenu, showPalette, type MenuItem, type PaletteItem } from "./ui/overlays";
import { Linux, nodeModulesDir } from "./linux";
import { connectMcp, MCP_HOST, type IdeApi } from "./mcp";
import { deepText, type PreviewSource } from "./preview";
import type { FileData, ProjectFs } from "./project-fs";
import { seed } from "./seed";
import { generate, TEMPLATES, type TemplateId } from "./templates";
import { resolveTsconfig } from "./bundler-core";
import { bundle, diagnose } from "./workers";

type LinuxState = "off" | "booting" | "ready" | "busy";
type TreeNode = { name: string; path: string; dir: boolean; children: TreeNode[] };

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

// xterm.js colours for the OS light/dark setting (One Dark / One Light).
const darkScheme = matchMedia("(prefers-color-scheme: dark)");
const TERM_THEMES = {
  dark: {
    background: "#1e2127", foreground: "#dcdfe4", cursor: "#61afef", selectionBackground: "#3e4451",
    black: "#1e2127", red: "#e06c75", green: "#98c379", yellow: "#e5c07b", blue: "#61afef", magenta: "#c678dd", cyan: "#56b6c2", white: "#dcdfe4",
    brightBlack: "#5c6370", brightRed: "#e06c75", brightGreen: "#98c379", brightYellow: "#e5c07b", brightBlue: "#61afef", brightMagenta: "#c678dd", brightCyan: "#56b6c2", brightWhite: "#ffffff",
  },
  light: {
    background: "#ffffff", foreground: "#383a42", cursor: "#526fff", selectionBackground: "#d6e2fb",
    black: "#383a42", red: "#e45649", green: "#50a14f", yellow: "#986801", blue: "#4078f2", magenta: "#a626a4", cyan: "#0184bc", white: "#a0a1a7",
    brightBlack: "#696c77", brightRed: "#e45649", brightGreen: "#50a14f", brightYellow: "#986801", brightBlue: "#4078f2", brightMagenta: "#a626a4", brightCyan: "#0184bc", brightWhite: "#383a42",
  },
};
/** A hover tooltip that also works on disabled buttons. */
const tip = (text: string, content: unknown, side: "" | "left" = "") => html`<span class="tip ${side}" data-tip=${text}>${content}</span>`;

/** On/off settings, kept in localStorage; on by default. */
const setting = (name: "autoboot" | "autoinstall") => localStorage.getItem(`unkernel-ide.${name}`) !== "off";
const toggleSetting = (name: "autoboot" | "autoinstall") => localStorage.setItem(`unkernel-ide.${name}`, setting(name) ? "off" : "on");

const termTheme = () => (darkScheme.matches ? TERM_THEMES.dark : TERM_THEMES.light);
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
    ghUser: { state: true },
    ghDevice: { state: true },
    ghFlow: { state: true },
    wisp: { state: true },
    selected: { state: true },
    emptyDirs: { state: true },
    dropTarget: { state: true },
    netState: { state: true },
    netDialog: { state: true },
    netTest: { state: true },
  };
  declare private paths: string[];
  declare private current: string | undefined;
  declare private collapsed: Set<string>;
  /** The tree's selection (a file or a directory), for F2/Delete and the menu. */
  declare private selected: string | undefined;
  /** Directories made with "New folder" that have no files yet (not saved). */
  declare private emptyDirs: Set<string>;
  declare private dropTarget: string | undefined;
  declare private linuxState: LinuxState;
  declare private statusText: string;
  declare private diagSummary: string;
  declare private bundling: boolean;
  declare private devState: "off" | "starting" | "on";
  declare private mcpState: string;
  declare private dialog: boolean;
  declare private busyMsg: string;
  /** GitHub: the signed-in user, the device code being shown, whether the relay offers sign-in. */
  declare private ghUser: string | undefined;
  declare private ghDevice: DeviceCode | undefined;
  declare private ghFlow: boolean;
  #ghAbort: AbortController | undefined;

  /** Set (and loaded) by main.ts before the element is connected. */
  project!: ProjectFs;
  /** The Wisp proxy the VM uses (see network.ts), its state, and the Network dialog. */
  declare wisp: string | undefined;
  declare private netState: "checking" | "on" | "unreachable" | "off";
  declare private netDialog: boolean;
  declare private netTest: string;
  /** The proxy Linux booted with: the VM's network is fixed at boot. */
  #bootedWisp: string | undefined | null = null;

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
    this.emptyDirs = new Set();
    this.linuxState = "off";
    this.statusText = "";
    this.diagSummary = "";
    this.bundling = false;
    this.devState = "off";
    this.mcpState = "off";
    this.dialog = false;
    this.busyMsg = "";
    this.ghFlow = false;
    this.netState = "checking";
    this.netDialog = false;
    this.netTest = "";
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
      if (e.origin !== "guest") this.#dev?.changed(e.path, e.type, !e.created);
      if (e.origin === "editor") return;
      if (e.type === "delete") {
        this.#editor?.close(e.path);
        if (this.current === e.path) this.current = undefined;
      }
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
    this.#term = new Terminal({ fontSize: 13, fontFamily: "ui-monospace, Menlo, monospace", theme: termTheme() });
    darkScheme.addEventListener("change", () => (this.#term.options.theme = termTheme()));
    this.#fit = new FitAddon();
    this.#term.loadAddon(this.#fit);
    this.#term.open(this.querySelector<HTMLElement>("#term")!);
    this.#fit.fit();
    new ResizeObserver(() => {
      this.#fit.fit();
      this.#pty?.resize(this.#term.cols, this.#term.rows);
    }).observe(this.querySelector("#term")!);
    this.#term.writeln("Starting Linux (Alpine on unkernel). The project is at /work…");
    this.#term.onData((d) => void this.#pty?.write(d));
    this.#openDefault();
    void this.bundleFast().then(() => this.#autoStart());
    if (new URLSearchParams(location.search).has("mcp")) void this.toggleMcp();
    void whoAmI().then((u) => (this.ghUser = u?.login), () => setToken(undefined));
    void this.#initNetwork();
    // Drop a .zip anywhere on the IDE to import it.
    this.addEventListener("dragover", (e) => e.preventDefault());
    this.addEventListener("drop", (e) => {
      const f = e.dataTransfer?.files[0];
      if (!f?.name.endsWith(".zip")) return;
      e.preventDefault();
      void this.#importZipFile(f);
    });
    onShiftShift(() => this.palette());
    addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "F1") {
        e.preventDefault();
        showHelp();
      }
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

  openFile(path: string) {
    this.open(path);
  }

  #openDefault() {
    const entry = findEntry(this.project);
    const candidates = this.paths.filter((p) => /^\/src\/.*\.(ts|tsx|js|jsx)$/.test(p) && p !== entry);
    this.open(candidates[0] ?? (this.project.read(entry) !== undefined ? entry : this.paths.find((p) => !NOT_SOURCE.test(p))));
  }

  // --- file tree actions ---------------------------------------------------------

  /** The directory a new item goes in: the selection's, or the root (""). */
  #targetDir(path = this.selected): string {
    if (!path) return "";
    return this.project.isDir(path) || this.emptyDirs.has(path) ? path : dirName(path);
  }

  async newFile(dir = this.#targetDir()) {
    const name = await askText({ title: "New file", label: `In ${dir || "/"}`, value: "new-file.ts", ok: "Create", validate: checkName,
      hint: "A path such as components/button.ts creates the folders too." });
    if (!name) return;
    const path = joinName(dir, name);
    if (this.project.read(path) === undefined) this.project.write(path, "");
    this.#dropEmptyDirs(path);
    this.#reveal(path);
    this.open(path);
  }

  async newFolder(dir = this.#targetDir()) {
    const name = await askText({ title: "New folder", label: `In ${dir || "/"}`, value: "", ok: "Create", validate: checkName });
    if (!name) return;
    const path = joinName(dir, name);
    this.emptyDirs = new Set([...this.emptyDirs, path]);
    this.#reveal(path);
    this.selected = path;
  }

  async renamePath(path: string) {
    const isDir = this.project.isDir(path) || this.emptyDirs.has(path);
    const to = await askText({ title: `Rename ${isDir ? "folder" : "file"}`, value: path, ok: "Rename", validate: checkName,
      hint: "Change the folder part to move it." });
    if (!to || to === path) return;
    const target = to.startsWith("/") ? to : "/" + to;
    try {
      if (this.emptyDirs.has(path)) this.emptyDirs = new Set([...this.emptyDirs].map((d) => (d === path ? target : d)));
      else this.project.rename(path, target);
      this.#afterMove(path, target);
    } catch (e) {
      await confirmDialog({ title: "Cannot rename", message: (e as Error).message, ok: "OK" });
    }
  }

  async movePath(path: string, toDir: string) {
    const target = `${toDir}/${baseName(path)}`;
    if (target === path || toDir === path || toDir.startsWith(path + "/")) return;
    try {
      this.project.rename(path, target);
      this.#dropEmptyDirs(target);
      this.#afterMove(path, target);
      this.log(`moved ${path} to ${target}`);
    } catch (e) {
      await confirmDialog({ title: "Cannot move", message: (e as Error).message, ok: "OK" });
    }
  }

  #afterMove(from: string, to: string) {
    if (this.current === from || this.current?.startsWith(from + "/")) this.open(to + this.current.slice(from.length));
    this.selected = to;
    this.#reveal(to);
  }

  duplicate(path: string) {
    const to = copyName(this.project, path);
    this.project.write(to, this.project.read(path)!);
    this.selected = to;
    this.open(to);
  }

  async deleteFile(path: string) {
    const files = this.project.paths().filter((p) => p === path || p.startsWith(path + "/"));
    const isDir = files.length > 1 || files[0] !== path;
    const ok = await confirmDialog({
      title: `Delete ${isDir ? "folder" : "file"}`,
      message: isDir ? `Delete ${path} and the ${files.length} file${files.length === 1 ? "" : "s"} in it?` : `Delete ${path}?`,
      ok: "Delete",
      danger: true,
    });
    if (!ok) return;
    this.emptyDirs = new Set([...this.emptyDirs].filter((d) => d !== path && !d.startsWith(path + "/")));
    this.project.delete(path);
    if (this.selected === path) this.selected = undefined;
  }

  async uploadInto(dir: string, files?: File[]) {
    files ??= await pickFiles();
    for (const f of files) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      this.project.write(`${dir}/${rel}`, await readUpload(f));
    }
    if (files.length) {
      this.#dropEmptyDirs(`${dir}/x`);
      this.log(`✓ added ${files.length} file${files.length === 1 ? "" : "s"} to ${dir || "/"}`);
    }
  }

  #dropEmptyDirs(path: string) {
    const keep = [...this.emptyDirs].filter((d) => !path.startsWith(d + "/"));
    if (keep.length !== this.emptyDirs.size) this.emptyDirs = new Set(keep);
  }

  /** Expand the folders above `path`. */
  #reveal(path: string) {
    const s = new Set(this.collapsed);
    for (let d = dirName(path); d; d = dirName(d)) s.delete(d);
    this.collapsed = s;
  }

  #setCollapsed(all: boolean) {
    const dirs = new Set<string>();
    for (const p of [...this.paths, ...this.emptyDirs]) for (let d = dirName(p); d; d = dirName(d)) dirs.add(d);
    for (const d of this.emptyDirs) dirs.add(d);
    this.collapsed = all ? dirs : new Set();
  }

  #menuFor(path: string | undefined, e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    this.selected = path;
    const copy = (t: string) => void navigator.clipboard.writeText(t);
    const items: MenuItem[] = !path
      ? [
          { label: "New file…", action: () => this.newFile("") },
          { label: "New folder…", action: () => this.newFolder("") },
          { label: "Upload files…", action: () => this.uploadInto("") },
          "-",
          { label: "New project / import…", action: () => (this.dialog = true), hint: "Template, GitHub or zip: replaces the project" },
          { label: "Download project (.zip)", action: () => downloadZip(this.project, "", "project"), hint: "Without dist/" },
          "-",
          { label: "Collapse all", action: () => this.#setCollapsed(true) },
          { label: "Expand all", action: () => this.#setCollapsed(false) },
        ]
      : this.project.isDir(path) || this.emptyDirs.has(path)
        ? [
            { label: "New file…", action: () => this.newFile(path) },
            { label: "New folder…", action: () => this.newFolder(path) },
            { label: "Upload files here…", action: () => this.uploadInto(path) },
            "-",
            { label: "Rename…", shortcut: "F2", action: () => this.renamePath(path) },
            { label: "Copy path", action: () => copy(path) },
            { label: "Download folder (.zip)", action: () => downloadZip(this.project, path, baseName(path)), disabled: !this.project.isDir(path) },
            { label: this.collapsed.has(path) ? "Expand" : "Collapse", action: () => this.#toggleDir(path) },
            "-",
            { label: "Delete folder", shortcut: "Del", danger: true, action: () => this.deleteFile(path) },
          ]
        : [
            { label: "Open", action: () => this.open(path), disabled: this.project.readText(path) === undefined || typeof this.project.read(path) !== "string" },
            ...(path.endsWith(".html") && path.startsWith("/dist/")
              ? [{ label: "Open in preview", action: () => this.showInPreview(path) } as MenuItem]
              : []),
            "-",
            { label: "Rename / move…", shortcut: "F2", action: () => this.renamePath(path) },
            { label: "Duplicate", action: () => this.duplicate(path) },
            { label: "Copy path", action: () => copy(path) },
            { label: "Copy guest path", action: () => copy("/work" + path), hint: "The path in the Linux terminal" },
            { label: "Download", action: () => downloadFile(this.project, path) },
            "-",
            { label: "New file next to it…", action: () => this.newFile(dirName(path)) },
            "-",
            { label: "Delete", shortcut: "Del", danger: true, action: () => this.deleteFile(path) },
          ];
    showContextMenu(e.clientX, e.clientY, items);
  }

  #toggleDir(path: string) {
    const s = new Set(this.collapsed);
    s.has(path) ? s.delete(path) : s.add(path);
    this.collapsed = s;
  }

  #treeKey(e: KeyboardEvent) {
    const p = this.selected;
    if (!p) return;
    if (e.key === "F2") void this.renamePath(p);
    else if (e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) void this.deleteFile(p);
    else if (e.key === "Enter" && !this.project.isDir(p)) this.open(p);
    else return;
    e.preventDefault();
  }

  // --- drag and drop in the tree ----------------------------------------------------

  #dragOver(dir: string, e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = e.dataTransfer!.types.includes("Files") ? "copy" : "move";
    this.dropTarget = dir;
  }

  async #drop(dir: string, e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    this.dropTarget = undefined;
    const moving = e.dataTransfer?.getData("application/x-ide-path");
    if (moving) return this.movePath(moving, dir);
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length === 1 && files[0].name.endsWith(".zip") && !dir) {
      const asProject = await confirmDialog({ title: "Import zip?", message: `Replace the project with the contents of ${files[0].name}? (Cancel adds the zip as a file.)`, ok: "Replace project" });
      if (asProject) return this.#importZipFile(files[0]);
    }
    await this.uploadInto(dir, files);
  }

  // --- palette, preview pop-out --------------------------------------------------------

  palette() {
    const booted = this.linuxState === "ready" || this.linuxState === "busy";
    const cmd = (id: string, label: string, run: () => unknown, detail?: string): PaletteItem => ({ id, label, run, detail, group: "Command" });
    const items: PaletteItem[] = [
      cmd("bundle", "Bundle (fast)", () => this.bundleFast(), `${MOD}+S`),
      cmd("boot", booted ? "Linux is running" : "Boot Linux", () => this.bootLinux().catch(() => {})),
      cmd("npm-install", "npm install", () => this.npm("install").catch((e) => this.log(String(e))), "Linux"),
      cmd("npm-build", "npm run build", () => this.npm("build").catch((e) => this.log(String(e))), "Linux"),
      cmd("vite-dev", this.devState === "on" ? "Stop vite dev" : "Start vite dev", () => (this.devState === "on" ? this.stopDevServer() : this.startDevServer().catch(() => {})), "Linux"),
      cmd("reload", "Reload preview", () => this.reloadPreview()),
      cmd("popout", "Pop out preview (new tab)", () => this.popOutPreview()),
      cmd("new-file", "New file…", () => this.newFile()),
      cmd("new-folder", "New folder…", () => this.newFolder()),
      cmd("upload", "Upload files…", () => this.uploadInto(this.#targetDir())),
      cmd("download", "Download project (.zip)", () => downloadZip(this.project, "", "project")),
      cmd("project", "New project / import (GitHub, zip)…", () => (this.dialog = true)),
      cmd("network", "Network settings…", () => ((this.netTest = ""), (this.netDialog = true))),
      cmd("mcp", "Connect MCP (js-bridge-mcp)", () => this.toggleMcp()),
      cmd("terminal", "Focus terminal", () => this.#term.focus()),
      cmd("clear-log", "Clear build log", () => (this.querySelector("#log")!.textContent = "")),
      cmd("collapse", "Collapse all folders", () => this.#setCollapsed(true)),
      cmd("autoboot", `Auto-boot Linux on page load: ${setting("autoboot") ? "on" : "off"}`, () => toggleSetting("autoboot"), "toggle"),
      cmd("autoinstall", `Auto npm install for new projects: ${setting("autoinstall") ? "on" : "off"}`, () => toggleSetting("autoinstall"), "toggle"),
      cmd("projects", "Switch project…", () => (this.dialog = true)),
      ...listProjects().filter((p) => p.id !== this.project.id).map((p) => cmd("open:" + p.id, `Open project: ${p.title}`, () => this.switchProject(p.id), p.source)),
      cmd("help", "Help", () => showHelp(), "F1"),
      cmd("keys", "Keyboard shortcuts", () => showHelp("keys")),
      ...this.paths
        .filter((p) => !p.startsWith("/dist/") && typeof this.project.read(p) === "string")
        .map((p): PaletteItem => ({ id: "file:" + p, label: baseName(p), detail: dirName(p) || "/", group: "File", run: () => (this.#reveal(p), (this.selected = p), this.open(p)) })),
    ];
    showPalette(items);
  }

  #channel = new BroadcastChannel("unkernel-ide-preview");

  /** The preview in its own tab. It gets files (and HMR) through this tab. */
  popOutPreview(path = "/preview/") {
    window.open(path, "unkernel-ide-preview");
  }

  showInPreview(distPath: string) {
    const f = this.querySelector<HTMLIFrameElement>("#preview")!;
    f.src = "/preview/" + distPath.slice("/dist/".length);
  }

  /**
   * Open files as a project of their own (wizard, GitHub, zip): saved under
   * a project id, then the page switches to it. The same GitHub repo or zip
   * name gets the same id, so its Linux cache (node_modules) is reused.
   */
  async replaceProject(files: Record<string, FileData>, meta: { source: ProjectSource; detail?: string; title: string }): Promise<number> {
    const id = projectIdFor(meta.source, meta.detail ?? meta.title);
    const store = new ProjectStore(id);
    for (const [p, d] of Object.entries(files)) store.files.set(p, d);
    await store.save();
    saveProjectMeta({ id, title: meta.title, source: meta.source, detail: meta.detail });
    this.log(`✓ project ${meta.title}: ${Object.keys(files).length} files; opening it…`);
    await this.#linux?.sync();
    // Let an MCP call answer before the page switches.
    setTimeout(() => openProject(id), 300);
    return Object.keys(files).length;
  }

  /** Switch to a saved project (from the recent list). */
  async switchProject(id: string) {
    if (id === this.project.id) return void (this.dialog = false);
    await this.#linux?.sync();
    openProject(id);
  }

  async forgetProjectById(id: string) {
    const meta = getProject(id);
    const ok = await confirmDialog({ title: "Remove project", message: `Remove "${meta?.title ?? id}" from this browser: its files and its cached node_modules?`, ok: "Remove", danger: true });
    if (!ok) return;
    await ProjectStore.remove(id);
    forgetProject(id);
    await this.#linux?.run(`rm -rf "${dirName(nodeModulesDir(id))}"`, () => {}).catch(() => {});
    this.requestUpdate();
  }

  // --- fast path -----------------------------------------------------------------

  /** Cmd/Ctrl-S: bundle; with the guest's Vite running, push the changes now (HMR runs on its own too). */
  async save() {
    if (this.devState === "on") await this.#dev?.notify();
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
    this.#pluginHint();
    this.log(`✓ esbuild ${entry}: ${Object.keys(r.outputs).length} files, ${kb.toFixed(0)} KiB in ${r.ms.toFixed(0)} ms`);
    if (this.devState === "off") void this.reloadPreview();
    return r;
  }

  #hinted = "";
  /** The fast path cannot run Vite plugins: say so once per vite.config. */
  #pluginHint() {
    const cfgPath = ["/vite.config.ts", "/vite.config.js", "/vite.config.mts", "/vite.config.mjs"].find((p) => this.project.read(p) !== undefined);
    const cfg = cfgPath ? this.project.readText(cfgPath) ?? "" : "";
    const m = /plugins\s*:\s*\[([^\]]*)\]/.exec(cfg);
    const used = m?.[1].match(/[A-Za-z_$][\w$]*\s*\(/g)?.map((x) => x.replace(/\s*\($/, "")) ?? [];
    if (!used.length || this.#hinted === cfg) return;
    this.#hinted = cfg;
    this.log(`⚠ ${cfgPath} uses Vite plugins (${used.join(", ")}): Bundle (fast) cannot run them, so the preview may differ. For the real result, use "vite dev" or "npm run build" (Linux).`);
  }

  async diagnostics() {
    const files: Record<string, string> = {};
    for (const p of this.project.paths()) if (/\.(tsx?|mts)$/.test(p) && !NOT_SOURCE.test(p)) files[p] = this.project.readText(p) ?? "";
    const tsconfig = resolveTsconfig(Object.fromEntries(this.project.files));
    const r = await diagnose({ files, tsconfig: tsconfig ? JSON.stringify(tsconfig) : undefined });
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

  /** Like StackBlitz: Linux boots by itself, and a project with package.json and no cached node_modules gets npm install. */
  async #autoStart() {
    if (!setting("autoboot")) return this.#term.writeln("Auto-boot is off: click \x1b[1mBoot Linux\x1b[0m (Shift Shift, \"Auto-boot\" turns it on).");
    await this.bootLinux().catch(() => {});
    const linux = this.#linux;
    if (!linux || !setting("autoinstall") || this.project.read("/package.json") === undefined) return;
    if (await linux.hasNodeModules()) return this.log("✓ node_modules: cached in this browser for this project");
    this.log("package.json and no node_modules yet: running npm install (once per project; it is kept in this browser)");
    await this.npm("install").catch((e) => this.log(String(e)));
  }

  bootLinux(): Promise<void> {
    this.#booting ??= this.#boot();
    return this.#booting;
  }

  async #boot() {
    this.linuxState = "booting";
    this.statusText = "booting…";
    this.#term.clear();
    await this.#netReady;
    this.#bootedWisp = this.wisp;
    const linux = new Linux({ project: this.project, projectId: this.project.id, wisp: this.wisp, log: (m) => this.log(m) });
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
    this.log(`✓ ${this.statusText}; disk ${linux.persistent ? "kept in this browser" : "in memory only (another tab has the saved disk)"}${this.wisp ? `; extra network via ${this.wisp}` : ""}`);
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
      // Write the VM's disk (node_modules, npm's cache) through to IndexedDB now.
      await linux.sync();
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
      this.log(`✓ guest vite dev up in ${((performance.now() - t0) / 1000).toFixed(1)} s; preview now comes from it, with HMR`);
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
    this.#channel.postMessage("reload");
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
      const files = await importGitHub(source, (d, n) => (this.busyMsg = `Importing ${source}: ${d}/${n}`), getToken());
      const g = source.replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "");
      return await this.replaceProject(files, { source: "github", detail: g, title: g });
    } finally {
      this.busyMsg = "";
    }
  }

  async newProject(o: { template: string; name: string; mcp?: boolean; strict?: boolean }): Promise<number> {
    if (!TEMPLATES.some((t) => t.id === o.template)) throw new Error(`unknown template: ${o.template}`);
    const files = generate({ template: o.template as TemplateId, name: o.name || "my-app", mcp: !!o.mcp, strict: o.strict ?? true });
    return this.replaceProject(files, { source: "new", detail: o.name || "my-app", title: o.name || "my-app" });
  }

  async #importZipFile(f: File) {
    this.busyMsg = `Unzipping ${f.name}…`;
    try {
      await this.replaceProject(importZip(new Uint8Array(await f.arrayBuffer())), { source: "zip", detail: f.name.replace(/\.zip$/i, ""), title: f.name.replace(/\.zip$/i, "") });
      this.dialog = false;
    } catch (e) {
      await confirmDialog({ title: "Import failed", message: (e as Error).message, ok: "OK" });
    } finally {
      this.busyMsg = "";
    }
  }

  async #onWizard(e: SubmitEvent) {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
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
    if (!src) return;
    try {
      await this.importProject(src);
      this.dialog = false;
    } catch (err) {
      await confirmDialog({ title: "Import failed", message: (err as Error).message, ok: "OK" });
    }
  }

  async #githubSignIn() {
    const relay = relayUrl(this.wisp);
    if (!relay) return;
    this.#ghAbort = new AbortController();
    try {
      const token = await signInWithDeviceFlow(relay, (c) => {
        this.ghDevice = c;
        window.open(c.verification_uri, "_blank", "noopener");
      }, this.#ghAbort.signal);
      setToken(token);
      this.ghUser = (await whoAmI(token))?.login;
    } catch (e) {
      if (!this.#ghAbort.signal.aborted) await confirmDialog({ title: "GitHub sign-in failed", message: (e as Error).message, ok: "OK" });
    } finally {
      this.ghDevice = undefined;
    }
  }

  async #githubToken(e: SubmitEvent) {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    const token = String(fd.get("token")).trim();
    try {
      const user = await whoAmI(token);
      setToken(token, fd.get("remember") === "on");
      this.ghUser = user?.login;
    } catch (err) {
      await confirmDialog({ title: "Token not accepted", message: (err as Error).message, ok: "OK" });
    }
  }

  #githubSignOut() {
    setToken(undefined);
    this.ghUser = undefined;
  }

  #renderGitHubAuth() {
    if (this.ghUser)
      return html`<p class="dim">Signed in to GitHub as <strong>${this.ghUser}</strong>: private repositories work.
        <button type="button" @click=${() => this.#githubSignOut()}>Sign out</button></p>`;
    if (this.ghDevice)
      return html`<p>Enter <code class="code">${this.ghDevice.user_code}</code> at
        <a href=${this.ghDevice.verification_uri} target="_blank" rel="noopener">${this.ghDevice.verification_uri}</a>, then come back.
        <button type="button" @click=${() => this.#ghAbort?.abort()}>Cancel</button></p>`;
    return html`<details>
      <summary class="dim">Private repository? Sign in to GitHub</summary>
      ${this.ghFlow
        ? html`<p><button type="button" @click=${() => this.#githubSignIn()}>Sign in with GitHub</button>
            <span class="dim">(device flow, relayed by the Wisp server)</span></p>`
        : html`<p class="dim">"Sign in with GitHub" needs the Wisp server started with <code>GITHUB_CLIENT_ID</code> (see README).</p>`}
      <form class="inline" @submit=${(e: SubmitEvent) => this.#githubToken(e)}>
        <input name="token" type="password" placeholder="or paste a token (fine-grained, Contents: read)" autocomplete="off" />
        <label class="check"><input type="checkbox" name="remember" /> remember on this device</label>
        <button type="submit">Use token</button>
      </form>
    </details>`;
  }

  // --- network --------------------------------------------------------------------

  #netReady: Promise<void> = Promise.resolve();

  #initNetwork() {
    this.#netReady = (async () => {
      const r = await resolveWisp();
      this.wisp = r.url;
      this.netState = !r.url ? "off" : r.source === "detected" || (await probeWisp(r.url)) ? "on" : "unreachable";
      if (r.source === "detected") this.log(`✓ network: also using the local proxy at ${r.url}`);
      if (this.netState === "unreachable") this.log(`⚠ network: the extra proxy at ${r.url} does not answer; npm and apk still work`);
    })();
    void this.#netReady.then(async () => (this.ghFlow = (await deviceFlowAvailable(location.origin)) || (await deviceFlowAvailable(relayUrl(this.wisp)))));
    return this.#netReady;
  }

  async #testProxy(url: string) {
    this.netTest = `Testing ${url}…`;
    this.netTest = (await probeWisp(url, 2500)) ? `✓ The proxy at ${url} answers.` : `✗ No proxy answers at ${url}. Is "npm run wisp" running?`;
  }

  async #useProxy(e: SubmitEvent) {
    e.preventDefault();
    const url = String(new FormData(e.target as HTMLFormElement).get("url")).trim();
    if (!/^wss?:\/\//.test(url)) {
      this.netTest = "The address starts with ws:// (or wss:// for a remote proxy).";
      return;
    }
    await this.#testProxy(url);
    saveWisp(url);
    this.wisp = url;
    this.netState = this.netTest.startsWith("✓") ? "on" : "unreachable";
    void deviceFlowAvailable(relayUrl(url)).then((ok) => (this.ghFlow = ok));
  }

  #noProxy() {
    saveWisp(undefined);
    this.wisp = undefined;
    this.netState = "off";
    this.netTest = "";
  }

  /** Linux booted with another network setting than the current one: a reload applies it. */
  get #needsReboot() {
    return this.#bootedWisp !== null && this.#bootedWisp !== this.wisp;
  }

  #renderNetDialog() {
    if (!this.netDialog) return nothing;
    const copy = (t: string) => void navigator.clipboard.writeText(t);
    return html`<div class="backdrop" @click=${(e: Event) => e.target === e.currentTarget && (this.netDialog = false)}>
      <div class="dialog">
        <div class="row"><h2>Network for Linux</h2><span class="spacer"></span>${helpLink("network", "More about the network")}</div>
        <p><strong>npm and Alpine packages work out of the box.</strong> The page answers the VM's requests to the npm registry
          itself, and Alpine's packages come through this site's <code>/mirror/</code>. You need nothing else for
          <strong>npm install</strong>, <strong>npm run build</strong> and <strong>vite dev</strong>.</p>
        <p>For anything else (git dependencies from GitHub, other registries, <code>curl</code> to any site), the VM's traffic needs a
          relay on your computer: a <em>Wisp proxy</em>. A browser page cannot open raw network connections itself.</p>
        <div>
          <h3>Optional: 1. Start the proxy</h3>
          <p>In a terminal, in this project's folder:</p>
          <div class="cmd"><code>npm run wisp</code><button type="button" @click=${() => copy("npm run wisp")}>Copy</button></div>
          <p class="dim">It listens on <code>${DEFAULT_WISP}</code>. The IDE finds it there by itself when the page loads.</p>
        </div>
        <form @submit=${(e: SubmitEvent) => this.#useProxy(e)}>
          <h3>Optional: 2. Connect</h3>
          <label>Proxy address <input name="url" .value=${this.wisp ?? DEFAULT_WISP} /></label>
          <div class="row">
            <button type="submit">Test and use</button>
            ${this.wisp ? html`<button type="button" @click=${() => this.#noProxy()}>Stop using the proxy</button>` : nothing}
          </div>
          ${this.netTest ? html`<p>${this.netTest}</p>` : nothing}
        </form>
        ${this.#needsReboot
          ? html`<p class="hint">Linux is already running with ${this.#bootedWisp ? "another proxy setting" : "no proxy"}.
              Reload the page to restart it with the new one (your files are kept).
              <button type="button" @click=${() => location.reload()}>Reload now</button></p>`
          : nothing}
        <div class="row"><span class="spacer"></span><button @click=${() => (this.netDialog = false)}>Close</button></div>
      </div>
    </div>`;
  }

  #netLabel() {
    switch (this.netState) {
      case "checking": return "Network: …";
      case "on": return "Network: npm + proxy";
      case "unreachable": return "Network: npm (proxy down)";
      default: return "Network: npm";
    }
  }

  /** Put the starter project's files back (its id stays "starter"). */
  async resetProject() {
    if (!(await confirmDialog({ title: "Reset the starter project", message: "Replace the starter project's files with the original ones? Its changes are lost.", ok: "Reset", danger: true }))) return;
    const store = new ProjectStore("starter");
    for (const [p, d] of Object.entries(seed)) store.files.set(p, d);
    await store.save();
    saveProjectMeta({ id: "starter", title: "Starter (Lit + TypeScript)", source: "starter" });
    this.project.id === "starter" ? location.reload() : openProject("starter");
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
    for (const p of [...this.paths, ...[...this.emptyDirs].map((d) => d + "/")]) {
      let node = root;
      const parts = p.slice(1).split("/");
      parts.forEach((name, i) => {
        if (!name) return;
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
    const drag = (e: DragEvent) => {
      e.dataTransfer!.setData("application/x-ide-path", n.path);
      e.dataTransfer!.effectAllowed = "move";
    };
    const sel = n.path === this.selected;
    if (n.dir) {
      const open = !this.collapsed.has(n.path);
      return html`<div data-path=${n.path} class="node dir ${sel ? "selected" : ""} ${this.dropTarget === n.path ? "drop" : ""}" style=${pad} draggable="true"
          @dragstart=${drag} @dragover=${(e: DragEvent) => this.#dragOver(n.path, e)} @dragleave=${() => (this.dropTarget = undefined)}
          @drop=${(e: DragEvent) => this.#drop(n.path, e)}
          @click=${() => ((this.selected = n.path), this.#toggleDir(n.path))} @contextmenu=${(e: MouseEvent) => this.#menuFor(n.path, e)}>
          <span class="twisty">${open ? "▾" : "▸"}</span><span>${n.name}</span></div>
        ${open ? n.children.map((c) => this.#renderNode(c, depth + 1)) : nothing}`;
    }
    return html`<div data-path=${n.path} class="node file ${n.path === this.current ? "active" : ""} ${sel ? "selected" : ""}" style=${pad} draggable="true"
      @dragstart=${drag} @dragover=${(e: DragEvent) => this.#dragOver(dirName(n.path), e)} @drop=${(e: DragEvent) => this.#drop(dirName(n.path), e)}
      @click=${() => ((this.selected = n.path), this.open(n.path))} @contextmenu=${(e: MouseEvent) => this.#menuFor(n.path, e)} title=${n.path}>
      <span>${n.name}</span><button class="x" data-tip="Delete" @click=${(e: Event) => (e.stopPropagation(), this.deleteFile(n.path))}>×</button>
    </div>`;
  }

  #renderDialog() {
    if (!this.dialog) return nothing;
    return html`<div class="backdrop" @click=${(e: Event) => e.target === e.currentTarget && (this.dialog = false)}>
      <div class="dialog">
        <div class="row"><h2>Projects</h2><span class="spacer"></span>${helpLink("projects", "More about projects")}</div>
        <div>
          <h3>Recent</h3>
          <div class="recent">${listProjects().map((p) => html`<div class="recent-item ${p.id === this.project.id ? "on" : ""}">
            <button class="link" @click=${() => this.switchProject(p.id)}>${p.title}</button>
            <span class="dim">${p.source}${p.id === this.project.id ? " · open" : ""} · ${new Date(p.opened).toLocaleString()}</span>
            <span class="spacer"></span>
            ${p.id === this.project.id ? nothing : html`<button class="x2" data-tip="Remove from this browser" @click=${() => this.forgetProjectById(p.id)}>×</button>`}
          </div>`)}</div>
          <p class="dim">Each project keeps its own files and its own node_modules in this browser, so reopening one skips the slow install.</p>
        </div>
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
        <div class="gh-auth">${this.#renderGitHubAuth()}</div>
        <div>
          <h3>Zip file</h3>
          <p class="dim">A zip of a project directory (a single top folder is stripped; node_modules, .git and dist are skipped). You can also drop a .zip onto the IDE.</p>
          <input type="file" accept=".zip" @change=${(e: Event) => {
            const f = (e.target as HTMLInputElement).files?.[0];
            if (f) void this.#importZipFile(f);
          }} />
        </div>
        ${this.busyMsg ? html`<p class="hint">${this.busyMsg}</p>` : nothing}
        <div class="row"><button @click=${() => this.resetProject()}>Reset the starter project</button><span class="spacer"></span><button @click=${() => (this.dialog = false)}>Close</button></div>
      </div>
    </div>`;
  }

  render() {
    const booted = this.linuxState === "ready" || this.linuxState === "busy";
    const npmOff = !booted || this.linuxState === "busy";
    const npmTitle = !booted ? (this.linuxState === "booting" ? "Linux is starting…" : "Boot Linux first") : "";
    return html`
      <header>
        <strong>unplayground</strong>
        ${tip("Switch projects, create one, or import from GitHub or a zip", html`<button class="project-name" @click=${() => (this.dialog = true)}>${getProject(this.project.id)?.title ?? this.project.id} ▾</button>`)}
        ${tip(`Build in the page with esbuild, in well under a second (${MOD}+S)`, html`<button @click=${() => this.bundleFast()} ?disabled=${this.bundling}>Bundle (fast)</button>`)}
        ${tip(this.linuxState === "off" ? "Start Alpine Linux in this tab, with a shell in the terminal" : "Linux is running",
          html`<button @click=${() => this.bootLinux().catch(() => {})} ?disabled=${this.linuxState !== "off"}>Boot Linux</button>`)}
        ${tip(npmTitle || "Install dependencies in Linux (the first time about 1.5 min)",
          html`<button @click=${() => this.npm("install").catch((e) => this.log(String(e)))} ?disabled=${npmOff}>npm install</button>`)}
        ${tip(npmTitle || "Run the build script in Linux (vite build)",
          html`<button @click=${() => this.npm("build").catch((e) => this.log(String(e)))} ?disabled=${npmOff}>npm run build</button>`)}
        ${tip(!booted ? npmTitle : "Run Vite's dev server in Linux and preview it, with hot reload",
          html`<button
            @click=${() => (this.devState === "on" ? this.stopDevServer() : this.startDevServer().catch(() => {}))}
            ?disabled=${!booted || this.devState === "starting"}
          >${this.devState === "on" ? "Stop vite dev" : this.devState === "starting" ? "Starting vite…" : "vite dev"}</button>`)}
        <span class="status">${this.statusText}</span>
        <span class="spacer"></span>
        <span class="status">${this.diagSummary}</span>
        ${tip("Let AI agents use this IDE through a local js-bridge-mcp server",
          html`<button @click=${() => this.toggleMcp()}>MCP: ${this.mcpState}</button>`)}
        ${tip("Linux's network: npm and Alpine packages work out of the box; an optional proxy adds the rest",
          html`<button class="net ${this.netState}" @click=${() => ((this.netTest = ""), (this.netDialog = true))}>${this.#netLabel()}${this.#needsReboot ? " (reload to apply)" : ""}</button>`)}
        ${tip("Command palette (Shift Shift)", html`<button class="icon" @click=${() => this.palette()}>⌕</button>`)}
        ${tip("Help (F1)", html`<button class="icon help-btn" @click=${() => showHelp()}>?</button>`, "left")}
      </header>
      <aside tabindex="0" class=${this.dropTarget === "" ? "drop" : ""} @keydown=${(e: KeyboardEvent) => this.#treeKey(e)}
        @contextmenu=${(e: MouseEvent) => this.#menuFor(undefined, e)}
        @dragover=${(e: DragEvent) => this.#dragOver("", e)} @dragleave=${(e: DragEvent) => e.target === e.currentTarget && (this.dropTarget = undefined)}
        @drop=${(e: DragEvent) => this.#drop("", e)}>
        <div class="tree-tools">
          <span>Files</span>
          <button data-tip="New file" @click=${() => this.newFile()}>+</button>
          <button data-tip="New folder" @click=${() => this.newFolder()}>⊞</button>
          <button data-tip="More: right-click the file area" @click=${(e: MouseEvent) => this.#menuFor(undefined, e)}>⋯</button>
        </div>
        ${this.#tree().children.map((c) => this.#renderNode(c, 0))}
        <div class="tree-hint dim">Right-click for more. Drop files here to add them.</div>
      </aside>
      <main>
        <div class="pane-title">${this.current ?? ""}</div>
        <div id="editor"></div>
      </main>
      <section class="preview">
        <div class="pane-title">Preview <span class="dim">${this.devState === "on" ? "guest vite dev" : "dist/"}</span>
          <span class="spacer"></span>
          <button data-tip="Reload the preview" @click=${() => this.reloadPreview()}>⟳</button>
          <button data-tip="Pop out: open the preview in a new tab" @click=${() => this.popOutPreview()}>⧉</button>
          ${helpLink("preview", "About the preview")}</div>
        <iframe id="preview"></iframe>
      </section>
      <footer>
        <div id="term"></div>
        <pre id="log"></pre>
      </footer>
      ${this.#renderDialog()}
      ${this.#renderNetDialog()}
    `;
  }
}

customElements.define("ide-app", IdeApp);
