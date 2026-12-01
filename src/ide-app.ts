// The IDE shell: toolbar, file tree, editor, preview, terminal and build log,
// plus the project dialog (new / GitHub / zip) and the MCP connection.
// Light DOM (no shadow root), so CodeMirror and xterm.js use the global CSS.
import { LitElement, html, nothing } from "lit";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { Pty } from "unkernel/web";
import { AppServer } from "./app-server";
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
import { actionsFor, appFor, detectRuntime, explainFailure, runPlan, RUNTIME_IDS, RUNTIMES, type Action, type ProjectView, type RunStep, type RuntimeId } from "./runtimes";
import { Splitter } from "./ui/splitter";
import { generate as runGenerator, generatorOptions, type GenSource, type MicronautOptions, type SpringOptions } from "./generators";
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
/** Java build output stays in the guest (jars are large). */
const JAVA_OUTPUT = /^\/(target|out)(\/|$)/;
const secs = (t0: number) => `${((performance.now() - t0) / 1000).toFixed(1)} s`;
/** "8 s", "2 min 05 s". */
const fmtMs = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")} s`);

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
    runtime: { state: true },
    appState: { state: true },
    actionBusy: { state: true },
    wizardRuntime: { state: true },
    genSource: { state: true },
    genOptions: { state: true },
    genPicked: { state: true },
    genFilter: { state: true },
    genStatus: { state: true },
    runSteps: { state: true },
    runError: { state: true },
    running: { state: true },
  };
  /** Run (the toolbar's main button): its steps and how far it got; the last failure, explained. */
  declare private runSteps: { id: string; label: string; state: "todo" | "run" | "ok" | "fail"; hint?: string; ms?: number; show?: string }[];
  declare private runError: { step: string; line: string; hint: string } | undefined;
  declare private running: boolean;
  #runAbort: AbortController | undefined;
  /** The project dialog's "Generate" section: source, its options (fetched), picked dependencies/features. */
  declare private genSource: GenSource;
  declare private genOptions: Partial<Record<GenSource, unknown>>;
  declare private genPicked: Set<string>;
  declare private genFilter: string;
  declare private genStatus: string;
  /** The project's runtime (toolbar toggle): Node keeps the original npm/vite path. */
  declare runtime: RuntimeId;
  /** The Python/Java app server the preview shows (Node uses devState). */
  declare private appState: "off" | "starting" | "on";
  /** The action running in the guest, if any (Python/Java). */
  declare private actionBusy: string | undefined;
  declare private wizardRuntime: RuntimeId;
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
  #app: AppServer | undefined;
  #splits: Record<"tree" | "preview" | "bottom" | "term", Splitter> | undefined;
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
    this.runtime = "node";
    this.appState = "off";
    this.wizardRuntime = "node";
    this.genSource = "vite";
    this.genOptions = {};
    this.genPicked = new Set();
    this.genFilter = "";
    this.genStatus = "";
    this.runSteps = [];
    this.running = false;
  }

  protected createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.paths = this.project.paths();
    this.runtime = getProject(this.project.id)?.runtime ?? detectRuntime(this.#view());
    this.wizardRuntime = this.runtime;
    this.project.onChange((e) => {
      clearTimeout(this.#treeTimer);
      this.#treeTimer = setTimeout(() => {
        this.paths = this.project.paths();
        // Without a choice on the toggle, the runtime follows the files (e.g. an agent adds pom.xml).
        if (!getProject(this.project.id)?.runtime) this.#applyRuntime(detectRuntime(this.#view()));
      }, 50);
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
    this.#initSplitters();
    this.#openDefault();
    // The fast path is Node's; Python and Java projects go straight to Linux.
    void (this.runtime === "node" ? this.bundleFast() : Promise.resolve()).then(() => this.#autoStart());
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

  /** Draggable dividers between the panes; sizes are kept in localStorage. */
  #initSplitters() {
    const tree = new Splitter(this, { name: "tree-w", axis: "x", from: "start", container: () => this, unit: "px", initial: 220, min: 140, max: (w) => Math.max(160, w * 0.4) });
    this.#splits = {
      tree,
      preview: new Splitter(this, { name: "preview-w", axis: "x", from: "end", container: () => this, unit: "px",
        initial: Math.round(innerWidth * 0.36), min: 220, max: (w) => Math.max(240, w - tree.value - 260) }),
      bottom: new Splitter(this, { name: "bottom-h", axis: "y", from: "end", container: () => this, unit: "px", initial: 260, min: 60, max: (h) => Math.max(80, h - 160) }),
      term: new Splitter(this, { name: "term-w", axis: "x", from: "start", container: () => this.querySelector("footer"), unit: "%", initial: 50, min: 10, max: 90 }),
    };
  }

  #split(which: "tree" | "preview" | "bottom" | "term", cls: string) {
    return html`<div class="split ${cls}" data-tip="Drag to resize; double-click to reset"
      @pointerdown=${(e: PointerEvent) => this.#splits?.[which].start(e)} @dblclick=${() => this.#splits?.[which].reset()}></div>`;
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
    if (this.runtime !== "node") {
      const prefer = [/^\/main\.py$/, /\/views\.py$/, /\.py$/, /\/Main\.java$/, /Controller\.java$/, /\.java$/];
      for (const re of prefer) {
        const hit = this.paths.find((p) => re.test(p));
        if (hit) return this.open(hit);
      }
    }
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
      cmd("run", "▶ Run (install, build, start)", () => void this.run(), "main"),
      cmd("stop", "■ Stop", () => this.stopAll(), "main"),
      ...(this.runtime === "node"
        ? [
            cmd("bundle", "Bundle (fast)", () => this.bundleFast(), `${MOD}+S`),
            cmd("npm-install", "npm install", () => this.npm("install").catch((e) => this.log(String(e))), "Linux"),
            cmd("npm-build", "npm run build", () => this.npm("build").catch((e) => this.log(String(e))), "Linux"),
            cmd("vite-dev", this.devState === "on" ? "Stop vite dev" : "Start vite dev", () => (this.devState === "on" ? this.stopDevServer() : this.startDevServer().catch(() => {})), "Linux"),
          ]
        : [
            ...this.actions().map((a) => cmd("action:" + a.id, a.label, () => this.runAction(a.id).catch((e) => this.log(String(e))), RUNTIMES[this.runtime].label)),
            ...(appFor(this.runtime, this.#view())
              ? [cmd("app", `${this.#appRunning() ? "Stop" : "Start"} ${appFor(this.runtime, this.#view())!.label}`, () => this.#toggleApp(), "preview")]
              : []),
          ]),
      cmd("boot", booted ? "Linux is running" : "Boot Linux", () => this.bootLinux().catch(() => {})),
      ...RUNTIME_IDS.filter((r) => r !== this.runtime).map((r) => cmd("runtime:" + r, `Switch to ${RUNTIMES[r].label}`, () => this.setRuntime(r), "runtime")),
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
  async replaceProject(files: Record<string, FileData>, meta: { source: ProjectSource; detail?: string; title: string; runtime?: RuntimeId }): Promise<number> {
    const id = projectIdFor(meta.source, meta.detail ?? meta.title);
    const store = new ProjectStore(id);
    for (const [p, d] of Object.entries(files)) store.files.set(p, d);
    await store.save();
    saveProjectMeta({ id, title: meta.title, source: meta.source, detail: meta.detail, runtime: meta.runtime });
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
    if (this.runtime !== "node") {
      // Django reloads itself on file changes; give it a moment, then refresh the preview.
      if (this.appState === "on") setTimeout(() => void this.reloadPreview(), 1500);
      return;
    }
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

  // --- runtimes (Node / Python / Java) ---------------------------------------------

  #view(): ProjectView {
    return { id: this.project.id, paths: this.project.paths(), readText: (p) => this.project.readText(p) };
  }

  /** Switch the runtime in place: the toolbar, the palette and MCP follow it. */
  #applyRuntime(rt: RuntimeId) {
    if (rt === this.runtime) return;
    if (this.appState !== "off") void this.stopApp();
    this.runtime = rt;
    if (this.#linux) this.#linux.opts.noSync = rt === "java" ? JAVA_OUTPUT : undefined;
  }

  /** The toolbar toggle: remember the choice for this project; offer a template when it has no such files. */
  async setRuntime(rt: RuntimeId, ask = true) {
    const meta = getProject(this.project.id);
    saveProjectMeta({ id: this.project.id, title: meta?.title ?? this.project.id, source: meta?.source ?? "starter", detail: meta?.detail, runtime: rt });
    this.#applyRuntime(rt);
    const label = RUNTIMES[rt].label;
    if (ask && !RUNTIMES[rt].detect(this.#view())) {
      const ok = await confirmDialog({
        title: `No ${label} files in this project`,
        message: `Start a new ${label} project from a template? (Cancel keeps this project and shows the ${label} commands.)`,
        ok: "Choose a template",
      });
      if (ok) {
        this.wizardRuntime = rt;
        this.dialog = true;
      }
    }
  }

  /** What the current runtime can do: the toolbar's buttons, the palette's commands, MCP's run_action. */
  actions(): Action[] {
    return actionsFor(this.runtime, this.#view());
  }

  listActions() {
    const app = appFor(this.runtime, this.#view());
    return {
      runtime: this.runtime,
      actions: this.actions().map((a) => ({ id: a.id, label: a.label, command: a.tip })),
      app: app ? { label: app.label, port: app.port, running: this.#appRunning() } : null,
    };
  }

  #appRunning() {
    return this.runtime === "node" ? this.devState === "on" : this.appState === "on";
  }

  #ensureRuntime(out: (t: string) => void): Promise<number> {
    const rt = RUNTIMES[this.runtime];
    return this.#linux!.ensurePackages(rt.packages(this.#view()), rt.community, out);
  }

  /** Run one of the runtime's actions (by id) in the guest; resolves with its exit code and output. */
  runAction(id: string): Promise<{ exitCode: number; output: string }> {
    const a = this.actions().find((x) => x.id === id);
    return this.#shown(a?.label ?? id, a && this.runtime !== "node" ? a.tip : undefined, () => this.#runAction(id));
  }

  async #runAction(id: string): Promise<{ exitCode: number; output: string }> {
    if (this.runtime === "node") {
      if (id === "bundle") {
        const r = await this.bundleFast();
        return { exitCode: r.ok ? 0 : 1, output: r.messages.join("\n") };
      }
      if (id === "install" || id === "build") {
        const before = this.logText().length;
        const exitCode = await this.npm(id);
        return { exitCode, output: this.logText().slice(before).slice(-20000) };
      }
      throw new Error(`no action "${id}" for Node: bundle, install, build`);
    }
    const action = this.actions().find((a) => a.id === id);
    if (!action) throw new Error(`no action "${id}" for this ${RUNTIMES[this.runtime].label} project: ${this.actions().map((a) => a.id).join(", ")}`);
    await this.bootLinux();
    if (this.actionBusy) throw new Error(`"${this.actionBusy}" is still running`);
    this.actionBusy = action.label;
    const linux = this.#linux!;
    let output = "";
    const out = (t: string) => {
      output += t;
      this.log(t, false);
    };
    const t0 = performance.now();
    try {
      let code = await this.#ensureRuntime(out);
      if (code === 0) {
        out(`▶ ${action.label}\n`);
        code = await linux.run(action.cmd, out);
      }
      await linux.sync();
      this.log(`${code === 0 ? "✓" : "✗"} ${action.label}: exit ${code} in ${secs(t0)}`);
      return { exitCode: code, output: output.replace(ANSI, "").slice(-20000) };
    } finally {
      this.actionBusy = undefined;
    }
  }

  /** Start the project's server and show it in the preview (Node: vite dev; Python/Java: the app's server). */
  startApp(): Promise<void> {
    if (this.runtime === "node") return this.startDevServer();
    const app = appFor(this.runtime, this.#view());
    return this.#shown(`Start ${app?.label ?? "the app"}`, app?.show, () => this.#startApp());
  }

  async #startApp() {
    if (this.appState !== "off") return;
    const spec = appFor(this.runtime, this.#view());
    if (!spec) throw new Error(`this ${RUNTIMES[this.runtime].label} project has no server to start (add "app": { "cmd", "port" } to /unplayground.json)`);
    await this.bootLinux();
    const linux = this.#linux!;
    this.appState = "starting";
    const out = (t: string) => this.log(t, false);
    const t0 = performance.now();
    try {
      if ((await this.#ensureRuntime(out)) !== 0) throw new Error("cannot install the packages (apk)");
      const app = new AppServer(linux, spec, out);
      this.#app = app;
      app.onExit = () => {
        if (this.#app !== app) return;
        this.#app = undefined;
        this.appState = "off";
      };
      await app.start();
      void linux.sync();
      this.appState = "on";
      this.log(`✓ ${spec.label} answers on port ${spec.port} after ${secs(t0)}; the preview shows it`);
      await this.reloadPreview();
    } catch (e) {
      this.log(`✗ ${spec.label}: ${(e as Error).message}`);
      await this.#app?.stop();
      this.#app = undefined;
      this.appState = "off";
      throw e;
    }
  }

  async stopApp() {
    if (this.runtime === "node") return this.stopDevServer();
    const label = this.#app?.spec.label ?? "app";
    await this.#app?.stop();
    this.#app = undefined;
    this.appState = "off";
    this.log(`${label} stopped`);
    await this.reloadPreview();
  }

  #toggleApp() {
    return this.#appRunning() || this.appState === "starting" ? this.stopApp() : this.startApp().catch(() => {});
  }

  // --- Run: every step in order ------------------------------------------------------

  /** A short fingerprint of package.json, to know when node_modules needs npm install again. */
  #pkgStamp() {
    const s = this.project.readText("/package.json") ?? "";
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return `${s.length}-${h}`;
  }

  /**
   * The toolbar's ▶ Run: boot Linux, install the language and the
   * dependencies, build, then start the server (preview) or run the
   * program (log). Steps with nothing to do pass quickly. Resolves with
   * where it stopped; the error box explains a failure.
   */
  async run(): Promise<{ ok: boolean; step?: string; error?: string; hint?: string }> {
    if (this.running) return { ok: false, error: "Run is already going" };
    this.running = true;
    this.runError = undefined;
    const abort = (this.#runAbort = new AbortController());
    const rt = this.runtime;
    const view = this.#view();
    const plan = rt === "node" ? undefined : runPlan(rt, view);
    const label = RUNTIMES[rt].label;
    type Step = RunStep & { exec: () => Promise<{ code: number; output: string }> };
    let output = "";
    const out = (t: string) => {
      output += t;
      this.log(t, false);
    };
    const ok = { code: 0, output: "" };
    const guest = (cmd: string) => async () => ({ code: await this.#linux!.run(cmd, out, { signal: abort.signal }), output });
    const steps: Step[] = [
      { id: "linux", label: "Linux", show: "boot Alpine Linux (unkernel)", exec: async () => (await this.bootLinux(), ok) },
    ];
    if (rt === "node") {
      steps.push(
        { id: "install", label: "npm install", show: "npm install", hint: "Installs package.json's dependencies (about 1.5 min the first time; kept in this browser).", exec: async () => {
          const key = `unkernel-ide.npm-stamp.${this.project.id}`;
          if ((await this.#linux!.hasNodeModules()) && localStorage.getItem(key) === this.#pkgStamp()) return (out("node_modules is up to date.\n"), ok);
          const code = await this.npm("install");
          if (code === 0) localStorage.setItem(key, this.#pkgStamp());
          return { code, output: this.logText().slice(-4000) };
        } },
        { id: "app", label: "vite dev", show: "vite dev", hint: "Vite's dev server in Linux; the preview shows it, with hot reload.", exec: async () => {
          if (this.devState === "on") return (await this.reloadPreview(), ok);
          await this.startDevServer();
          return ok;
        } },
      );
    } else {
      steps.push({ id: "packages", label: label, show: `apk add ${RUNTIMES[rt].packages(view).join(" ")}`, hint: `Installs ${RUNTIMES[rt].packages(view).join(" ")} with apk the first time; this browser keeps it.`,
        exec: async () => ({ code: await this.#linux!.ensurePackages(RUNTIMES[rt].packages(view), RUNTIMES[rt].community, out, abort.signal), output }) });
      for (const s of plan!.steps) steps.push({ ...s, exec: guest(s.cmd!) });
      if (plan!.app) {
        const app = plan!.app;
        steps.push({ id: "app", label: `Start ${app.label}`, show: app.show, hint: `Runs ${app.label} on port ${app.port}; the preview shows it.`, exec: async () => {
          if (this.appState !== "off") await this.stopApp();
          await this.startApp();
          return ok;
        } });
      } else if (plan!.finalCmd) {
        steps.push({ ...plan!.finalCmd, hint: "Runs the program; its output is in the build log.", exec: guest(plan!.finalCmd.cmd!) });
      }
    }
    this.runSteps = steps.map((s) => ({ id: s.id, label: s.label, state: "todo", hint: s.hint, show: s.show }));
    let started = 0;
    const mark = (id: string, state: "run" | "ok" | "fail") => {
      if (state === "run") started = performance.now();
      const ms = state === "run" ? undefined : performance.now() - started;
      this.runSteps = this.runSteps.map((s) => (s.id === id ? { ...s, state, ms } : s));
    };
    if (rt !== "node") void this.reloadPreview(); // the "Starting…" page
    this.log(`▶ Run (${label}): ${steps.map((s) => s.label).join(" → ")}`);
    const t0 = performance.now();
    try {
      for (const s of steps) {
        if (abort.signal.aborted) throw new Error("stopped");
        mark(s.id, "run");
        this.#termEcho(`\r\n\x1b[1;36m▶ ${s.label}\x1b[0m${s.show ? `  \x1b[2m$ ${s.show}\x1b[0m` : ""}\r\n`);
        output = "";
        let r: { code: number; output: string };
        try {
          r = await s.exec();
        } catch (e) {
          r = { code: 1, output: `${output}\n${(e as Error).message}` };
        }
        if (abort.signal.aborted) {
          mark(s.id, "fail");
          this.runError = { step: s.label, line: "Stopped.", hint: "Press ▶ Run to start again; finished steps are kept." };
          return { ok: false, step: s.id, error: "stopped" };
        }
        if (r.code !== 0) {
          mark(s.id, "fail");
          const why = explainFailure(r.output, r.code);
          this.runError = { step: s.label, ...why };
          this.log(`✗ ${s.label} failed (exit ${r.code}): ${why.line}`);
          this.#termEcho(`\x1b[1;31m✗ ${s.label} failed (exit ${r.code}): ${why.line}\x1b[0m\r\n`);
          return { ok: false, step: s.id, error: why.line, hint: why.hint };
        }
        mark(s.id, "ok");
      }
      this.log(`✓ Run done in ${secs(t0)}`);
      this.#termEcho(`\x1b[1;32m✓ Run done in ${secs(t0)}\x1b[0m\r\n`);
      return { ok: true };
    } finally {
      this.running = false;
      this.#runAbort = undefined;
      // A fresh prompt under Run's output in the terminal.
      void this.#pty?.write("\n");
      // The status page shows the result (done or failed) unless the app's server took over the preview.
      if (rt !== "node" && this.appState !== "on") void this.reloadPreview();
    }
  }

  /** ■ Stop: the step that is running, and the server. */
  async stopAll() {
    this.#runAbort?.abort();
    if (this.appState !== "off") await this.stopApp().catch(() => {});
    if (this.devState !== "off") await this.stopDevServer().catch(() => {});
  }

  /**
   * What the preview shows for Python/Java while nothing serves it: what to
   * press, Run's progress, the error, or Done. The page fetches its body
   * (__status) once a second and swaps it in place: no reload, no flashing.
   */
  #statusPage(fragment = false): Response {
    const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
    const app = appFor(this.runtime, this.#view());
    const what = app ? `${app.label} (port ${app.port})` : "the program (its output goes to the build log)";
    const icon = { todo: "○", run: "◌", ok: "✓", fail: "✗" } as const;
    const steps = this.runSteps.length
      ? `<ol>${this.runSteps.map((s) => `<li class="${s.state}"><b>${icon[s.state]}</b> ${esc(s.label)}${s.ms !== undefined && s.ms >= 1000 ? ` <span class="t">${fmtMs(s.ms)}</span>` : ""}${s.show ? `<code>$ ${esc(s.show)}</code>` : ""}${s.state === "run" && s.hint ? `<div class="h">${esc(s.hint)}</div>` : ""}</li>`).join("")}</ol>`
      : "";
    const body = this.runError
      ? `<h1>✗ ${esc(this.runError.step)} failed</h1><pre>${esc(this.runError.line)}</pre><p>${esc(this.runError.hint)}</p>${steps}`
      : this.running
        ? `<h1>Starting ${esc(what)}…</h1>${steps}<p class="h">The build log (bottom right) shows the details.</p>`
        : this.runSteps.length && this.runSteps.every((s) => s.state === "ok")
          ? `<h1>✓ Done</h1>${steps}<p>The program's output is in the build log (bottom right). Press <b>▶ Run</b> to run it again.</p>`
        : `<h1>${esc(RUNTIMES[this.runtime].label)} project</h1><p>Press <b>▶ Run</b> in the toolbar to start ${esc(what)}.</p><p class="h">Run installs what is needed and builds first. The first run takes longest; later runs reuse everything.</p>`;
    if (fragment) return new Response(body, { headers: { "content-type": "text/html" } });
    const html = `<!doctype html><meta charset="utf-8"><style>
      body{font:15px system-ui,sans-serif;margin:32px;color:#333;max-width:620px}h1{font-size:20px}ol{list-style:none;padding:0}li{padding:4px 0}
      li.ok b{color:#2a7}li.fail b{color:#c33}li.run{font-weight:600}li.run b{display:inline-block;animation:s 1s linear infinite}.h{color:#777;font-weight:normal;font-size:13px;margin:2px 0 0 22px}
      pre{background:#f4f4f4;padding:10px;white-space:pre-wrap}@keyframes s{to{transform:rotate(360deg)}}
      li code{display:block;margin:2px 0 0 22px;font:12px ui-monospace,Menlo,monospace;color:#555;font-weight:normal}.t{color:#999;font-weight:normal;font-size:12px}
      @media(prefers-color-scheme:dark){body{background:#1e2127;color:#ddd}pre{background:#2c313a}li code{color:#aab}}</style>
      <div id="s">${body}</div>
      <script>let last=document.getElementById("s").innerHTML;setInterval(async()=>{try{const t=await (await fetch("__status",{cache:"no-store"})).text();if(t&&t!==last){last=t;document.getElementById("s").innerHTML=t;}}catch{}},1000);</script>`;
    return new Response(html, { headers: { "content-type": "text/html" } });
  }

  // --- Linux path ------------------------------------------------------------------

  /** Like StackBlitz: Linux boots by itself, and a project with package.json and no cached node_modules gets npm install. */
  async #autoStart() {
    if (!setting("autoboot")) return this.#term.writeln("Auto-boot is off: click \x1b[1mBoot Linux\x1b[0m (Shift Shift, \"Auto-boot\" turns it on).");
    await this.bootLinux().catch(() => {});
    const linux = this.#linux;
    if (linux && this.runtime !== "node") {
      const app = appFor(this.runtime, this.#view());
      return this.log(`${RUNTIMES[this.runtime].label} project: use the toolbar (${this.actions().map((a) => a.label).join(", ")}${app ? `, Start ${app.label}` : ""}). The first run installs ${RUNTIMES[this.runtime].packages(this.#view()).join(" ")} with apk; this browser keeps it.`);
    }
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
    const linux = new Linux({ project: this.project, projectId: this.project.id, wisp: this.wisp, log: (m) => this.log(m),
      noSync: this.runtime === "java" ? JAVA_OUTPUT : undefined });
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

  npm(script: "install" | "build"): Promise<number> {
    return this.#shown(`npm ${script === "install" ? "install" : "run build"}`, script === "install" ? "npm install" : "npm run build", () => this.#npm(script));
  }

  async #npm(script: "install" | "build"): Promise<number> {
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

  startDevServer(): Promise<void> {
    return this.#shown("vite dev", "vite dev", () => this.#startDevServer());
  }

  async #startDevServer() {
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
    if (this.appState === "on" && this.#app) return { fetch: (p, req) => this.#app!.fetch(p, req) };
    // Python/Java with no server yet: what to do, or Run's progress (not a 404).
    if (this.runtime !== "node" && this.devState !== "on") {
      const rel = (p: string) => p.replace(/^\/preview\/?/, "").split("?")[0];
      return { fetch: async (p) => (rel(p) === "__status" ? this.#statusPage(true) : rel(p) === "" || rel(p) === "index.html" ? this.#statusPage() : new Response("", { status: 404 })) };
    }
    return this.devState === "on" && this.#dev ? { fetch: (p) => this.#dev!.fetch(p) } : undefined;
  }

  #previewLabel() {
    if (this.appState === "on" && this.#app) return `${this.#app.spec.label} :${this.#app.spec.port}`;
    if (this.appState === "starting") return "starting the app…";
    return this.devState === "on" ? "guest vite dev" : "dist/";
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

  /** Run's commands and their output also go to the terminal (bottom left), so the real commands are visible. */
  #termEcho(text: string) {
    this.#term?.write(text);
  }

  /** How many guest commands are sending their output to the terminal (they can nest: Run calls npm). */
  #mirror = 0;

  /**
   * Run a guest command with its output also in the terminal, under a
   * "▶ title  $ command" line: npm install after a new project, More ▾'s
   * single steps, Test. Inside ▶ Run, Run prints the headers itself.
   */
  async #shown<T>(title: string, show: string | undefined, fn: () => Promise<T>): Promise<T> {
    const top = !this.running && this.#mirror === 0;
    if (top) this.#termEcho(`\r\n\x1b[1;36m▶ ${title}\x1b[0m${show ? `  \x1b[2m$ ${show}\x1b[0m` : ""}\r\n`);
    this.#mirror++;
    try {
      return await fn();
    } finally {
      this.#mirror--;
      // A fresh shell prompt under the output.
      if (top) void this.#pty?.write("\n");
    }
  }

  log(text: string, newline = true) {
    if (this.running || this.#mirror > 0) this.#termEcho((text + (newline ? "\n" : "")).replace(/\r?\n/g, "\r\n"));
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
      runtime: this.runtime,
      actions: this.actions().map((a) => a.id),
      app: this.runtime === "node" ? this.devState : this.appState,
      devServer: this.devState,
      preview: this.#previewLabel(),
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
    const t = TEMPLATES.find((x) => x.id === o.template);
    if (!t) throw new Error(`unknown template: ${o.template} (${TEMPLATES.map((x) => x.id).join(", ")})`);
    const files = generate({ template: o.template as TemplateId, name: o.name || "my-app", mcp: !!o.mcp, strict: o.strict ?? true });
    return this.replaceProject(files, { source: "new", detail: o.name || "my-app", title: o.name || "my-app", runtime: t.runtime });
  }

  /** A project from create-vite, Spring Initializr or Micronaut Launch (src/generators.ts). */
  async generateProject(source: GenSource, options: Record<string, unknown>): Promise<number> {
    const g = await runGenerator(source, options);
    return this.replaceProject(g.files, { source: "new", detail: g.detail, title: g.title, runtime: g.runtime });
  }

  async #loadGenOptions(source: GenSource, force = false) {
    if (this.genOptions[source] && !force) return;
    this.genStatus = "Loading options…";
    try {
      this.genOptions = { ...this.genOptions, [source]: await generatorOptions(source) };
      this.genStatus = "";
    } catch (e) {
      this.genStatus = `✗ ${(e as Error).message}`;
    }
  }

  #pickGenSource(source: GenSource) {
    this.genSource = source;
    this.genPicked = new Set(source === "spring" ? ["web"] : []);
    this.genFilter = "";
    void this.#loadGenOptions(source);
  }

  async #onGenerate(e: SubmitEvent) {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target as HTMLFormElement)) as Record<string, string>;
    const picked = [...this.genPicked];
    const options: Record<string, unknown> =
      this.genSource === "vite" ? { template: fd.template, name: fd.name }
      : this.genSource === "spring" ? { name: fd.name, bootVersion: fd.bootVersion, javaVersion: fd.javaVersion, groupId: fd.groupId, dependencies: picked }
      : { name: fd.name, type: fd.type, lang: fd.lang, jdk: fd.jdk, basePackage: fd.groupId, features: picked };
    this.genStatus = "Generating…";
    try {
      await this.generateProject(this.genSource, options);
      this.genStatus = "";
      this.dialog = false;
    } catch (err) {
      this.genStatus = `✗ ${(err as Error).message}`;
    }
  }

  /** A filterable checkbox list (Spring dependencies, Micronaut features). */
  #renderPickList(groups: { group: string; items: { id: string; name: string; description: string }[] }[]) {
    const f = this.genFilter.toLowerCase();
    const toggle = (id: string) => {
      const s = new Set(this.genPicked);
      s.has(id) ? s.delete(id) : s.add(id);
      this.genPicked = s;
    };
    const shown = groups
      .map((g) => ({ ...g, items: g.items.filter((i) => !f || `${i.id} ${i.name} ${i.description} ${g.group}`.toLowerCase().includes(f)) }))
      .filter((g) => g.items.length);
    return html`
      <div class="picked">${this.genPicked.size
        ? [...this.genPicked].map((id) => html`<button type="button" class="chip" @click=${() => toggle(id)} title="Remove">${id} ×</button>`)
        : html`<span class="dim">None picked</span>`}</div>
      <input type="search" placeholder="Filter (e.g. web, jpa, security)" .value=${this.genFilter} @input=${(e: Event) => (this.genFilter = (e.target as HTMLInputElement).value)} />
      <div class="pick-list">${shown.map((g) => html`<div class="pick-group">${g.group}</div>${g.items.map((i) => html`
        <label class="check" title=${i.description}><input type="checkbox" .checked=${this.genPicked.has(i.id)} @change=${() => toggle(i.id)} />
          <span><strong>${i.name}</strong> <span class="dim">${i.description}</span></span></label>`)}`)}</div>`;
  }

  #renderGenerate() {
    const src = this.genSource;
    const opts = this.genOptions[src];
    // First view of a source: fetch its options (once; Retry after an error).
    if (!opts && !this.genStatus) queueMicrotask(() => void this.#loadGenOptions(src));
    const tab =(s: GenSource, label: string) => html`<button type="button" class=${s === src ? "on" : ""} @click=${() => this.#pickGenSource(s)}>${label}</button>`;
    let fields: unknown = html`<p class="dim">Loading…</p>`;
    if (src === "vite" && opts) {
      const v = opts as { version: string; templates: string[] };
      fields = html`<label>Template <select name="template">${v.templates.map((t) => html`<option value=${t} ?selected=${t === "lit-ts"}>${t}</option>`)}</select></label>
        <p class="dim">From create-vite ${v.version} on npm. Lit, vanilla and the other TS/JS templates build with Bundle (fast); Vue and Svelte need npm install and vite dev.</p>`;
    } else if (src === "spring" && opts) {
      const s = opts as SpringOptions;
      fields = html`<div class="row">
          <label>Spring Boot <select name="bootVersion">${s.bootVersions.map((v) => html`<option value=${v.id} ?selected=${v.id === s.bootDefault}>${v.name}</option>`)}</select></label>
          <label>Java <select name="javaVersion">${s.javaVersions.map((v) => html`<option ?selected=${v === s.javaDefault}>${v}</option>`)}</select></label>
          <label>Group <input name="groupId" value="com.example" /></label>
        </div>
        ${this.#renderPickList(s.dependencies)}
        <p class="dim">Maven project from start.spring.io. The first build downloads its dependencies from Maven Central (minutes; kept in this browser).</p>`;
    } else if (src === "micronaut" && opts) {
      const m = opts as MicronautOptions;
      const cats = [...new Set(m.features.map((x) => x.category))].sort();
      fields = html`<div class="row">
          <label>Type <select name="type">${m.types.map((t) => html`<option ?selected=${t === "default"}>${t}</option>`)}</select></label>
          <label>Language <select name="lang">${m.langs.map((l) => html`<option>${l}</option>`)}</select></label>
          <label>JDK <select name="jdk">${m.jdks.map((j) => html`<option>${j}</option>`)}</select></label>
          <label>Package <input name="groupId" value="com.example" /></label>
        </div>
        ${this.#renderPickList(cats.map((c) => ({ group: c, items: m.features.filter((x) => x.category === c).map((x) => ({ id: x.name, name: x.title, description: x.description })) })))}
        <p class="dim">Maven project from launch.micronaut.io (OpenJDK ${m.jdks[0]?.replace("JDK_", "") ?? "25"} in the VM). The feature list is for the "default" type.</p>`;
    }
    return html`<form @submit=${(e: SubmitEvent) => this.#onGenerate(e)}>
      <h3>Generate</h3>
      <div class="runtimes gen-tabs">${tab("vite", "Vite (create-vite)")}${tab("spring", "Spring Initializr")}${tab("micronaut", "Micronaut Launch")}</div>
      <label>Name <input name="name" value=${src === "vite" ? "vite-app" : "demo"} required /></label>
      ${fields}
      <div class="row"><button type="submit" ?disabled=${!opts || this.genStatus === "Generating…"}>Generate</button>
        ${this.genStatus ? html`<span class=${this.genStatus.startsWith("✗") ? "hint" : "dim"}>${this.genStatus}</span>` : nothing}
        ${this.genStatus.startsWith("✗") ? html`<button type="button" @click=${() => this.#loadGenOptions(src, true)}>Retry</button>` : nothing}</div>
    </form>`;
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
        <p><strong>npm, pip, Maven and Alpine packages work out of the box.</strong> The page answers the VM's requests to the npm registry
          and PyPI's files itself; Alpine's packages, PyPI's index and Maven Central come through this site's <code>/mirror/</code>,
          <code>/pypi/</code> and <code>/maven/</code>. You need nothing else for <strong>npm install</strong>, <strong>vite dev</strong>,
          <strong>pip install</strong>, Django, <strong>mvn</strong> and Spring Boot.</p>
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
      case "on": return "Network: packages + proxy";
      case "unreachable": return "Network: packages (proxy down)";
      default: return "Network: packages";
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
            <span class="dim">${p.runtime ? RUNTIMES[p.runtime].label + " · " : ""}${p.source}${p.id === this.project.id ? " · open" : ""} · ${new Date(p.opened).toLocaleString()}</span>
            <span class="spacer"></span>
            ${p.id === this.project.id ? nothing : html`<button class="x2" data-tip="Remove from this browser" @click=${() => this.forgetProjectById(p.id)}>×</button>`}
          </div>`)}</div>
          <p class="dim">Each project keeps its own files and its own dependencies (node_modules, the Python venv) in this browser, so reopening one skips the slow install.</p>
        </div>
        <form @submit=${(e: SubmitEvent) => this.#onWizard(e)}>
          <h3>New project</h3>
          <div class="row">${this.#renderRuntimeToggle(this.wizardRuntime, (r) => (this.wizardRuntime = r))}</div>
          <label>Template
            <select name="template">${TEMPLATES.filter((t) => t.runtime === this.wizardRuntime).map((t) => html`<option value=${t.id}>${t.label}</option>`)}</select>
          </label>
          <label>Name <input name="name" value="my-app" required /></label>
          ${this.wizardRuntime === "node"
            ? html`<label class="check"><input type="checkbox" name="strict" checked /> strict TypeScript</label>
                <label class="check"><input type="checkbox" name="mcp" /> register MCP tools with js-bridge-mcp</label>`
            : html`<p class="dim">${this.wizardRuntime === "python"
                ? "Python 3 and pip come from Alpine; packages go into a venv per project, kept in this browser."
                : "OpenJDK 21 (and Maven for Spring Boot) come from Alpine the first time (a few minutes), then stay in this browser."}</p>`}
          <button type="submit">Create</button>
        </form>
        ${this.#renderGenerate()}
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

  /** Node / Python / Java: a segmented toggle (the header's, and the wizard's). */
  #renderRuntimeToggle(current: RuntimeId, pick: (r: RuntimeId) => void, detect = false) {
    const view = detect ? this.#view() : undefined;
    return html`<span class="runtimes" role="radiogroup">${RUNTIME_IDS.map((r) => html`<button type="button" role="radio"
      aria-checked=${r === current} class=${r === current ? "on" : ""} @click=${() => r !== current && pick(r)}
      >${RUNTIMES[r].label}${view && r !== current && RUNTIMES[r].detect(view) ? html`<span class="detected" title="This project has ${RUNTIMES[r].label} files">●</span>` : nothing}</button>`)}</span>`;
  }

  /** Single steps for the "More" menu: everything Run does, one at a time. */
  #moreItems(): MenuItem[] {
    const booted = this.linuxState === "ready" || this.linuxState === "busy";
    const busy = this.running || !!this.actionBusy || this.linuxState === "busy";
    const report = (p: Promise<unknown>) => void p.catch((e) => this.log(String(e)));
    const items: MenuItem[] = [];
    if (this.runtime === "node") {
      items.push(
        { label: "Bundle (fast, in the page)", shortcut: `${MOD}+S`, action: () => this.bundleFast(), hint: "esbuild in this tab: an instant preview without Linux" },
        "-",
        { label: "npm install", action: () => report(this.npm("install")), disabled: busy, hint: "Install dependencies in Linux" },
        { label: "npm run build", action: () => report(this.npm("build")), disabled: busy || !booted, hint: "vite build into dist/" },
        { label: this.devState === "on" ? "Stop vite dev" : "Start vite dev", action: () => (this.devState === "on" ? this.stopDevServer() : report(this.startDevServer())), disabled: busy && this.devState !== "on" },
      );
    } else {
      for (const a of this.actions()) items.push({ label: a.label, action: () => report(this.runAction(a.id)), disabled: busy, hint: a.tip });
      const app = appFor(this.runtime, this.#view());
      if (app) items.push("-", { label: this.appState === "off" ? `Start ${app.label} only` : `Stop ${app.label}`, action: () => this.#toggleApp(), disabled: busy && this.appState === "off", hint: "Without the install and build steps" });
    }
    items.push("-", { label: booted ? "Linux is running" : "Boot Linux", action: () => report(this.bootLinux()), disabled: this.linuxState !== "off" },
      { label: "Focus the terminal", action: () => this.#term.focus(), hint: "A shell in /work" });
    return items;
  }

  /** The main controls: ▶ Run (or ■ Stop), Test, More ▾, Run's steps, and the error box. */
  #renderRunTools() {
    const serving = this.appState !== "off" || this.devState !== "off";
    const app = appFor(this.runtime, this.#view());
    const test = this.runtime === "node" ? undefined : this.actions().find((a) => a.id === "test");
    const runTip = this.runtime === "node"
      ? "Boot Linux, npm install (when needed) and start vite dev: the preview shows it with hot reload"
      : `Install ${RUNTIMES[this.runtime].label} and the dependencies, build, then ${app ? `start ${app.label} in the preview` : "run the program (output in the log)"}`;
    const icon = { todo: "○", run: "◌", ok: "✓", fail: "✗" } as const;
    return html`
      ${this.running || serving
        ? tip(this.running ? "Stop what Run is doing" : `Stop ${this.runtime === "node" ? "vite dev" : app?.label ?? "the server"}`,
          html`<button class="danger" @click=${() => this.stopAll()}>■ Stop</button>`)
        : tip(runTip, html`<button class="primary run-btn" @click=${() => void this.run()}>▶ Run</button>`)}
      ${this.running && serving ? nothing : serving ? tip("Rebuild and restart", html`<button @click=${() => void this.run()}>↻ Restart</button>`) : nothing}
      ${test ? tip(test.tip, html`<button @click=${() => this.runAction("test").catch((e) => this.log(String(e)))} ?disabled=${this.running || !!this.actionBusy}>${this.actionBusy === test.label ? "Testing…" : "Test"}</button>`) : nothing}
      ${tip("Single steps: install, build, the fast in-page bundle, start or stop the server",
        html`<button @click=${(e: MouseEvent) => { const b = (e.currentTarget as HTMLElement).getBoundingClientRect(); showContextMenu(b.left, b.bottom + 4, this.#moreItems()); }}>More ▾</button>`)}
      ${this.runSteps.length
        ? html`<span class="run-steps">${this.runSteps.map((s, i) => html`${i ? html`<span class="dim">›</span>` : nothing}<span class="step ${s.state}" title=${s.hint ?? ""}>${icon[s.state]} ${s.label}${s.ms !== undefined && s.ms >= 1000 ? html` <span class="dim">${fmtMs(s.ms)}</span>` : nothing}</span>`)}</span>`
        : nothing}
      ${this.runError
        ? html`<div class="run-error" role="alert">
            <div class="row"><strong>✗ ${this.runError.step} failed</strong><span class="spacer"></span><button class="x2" @click=${() => (this.runError = undefined)}>×</button></div>
            <code>${this.runError.line}</code>
            <p>${this.runError.hint}</p>
            <div class="row"><button class="primary" @click=${() => void this.run()}>▶ Run again</button>
              <button @click=${() => this.querySelector("#log")?.scrollTo({ top: 1e9 })}>Show the log</button></div>
          </div>`
        : nothing}`;
  }

  render() {
    return html`
      <header>
        <strong>unplayground</strong>
        ${tip("Switch projects, create one, or import from GitHub or a zip", html`<button class="project-name" @click=${() => (this.dialog = true)}>${getProject(this.project.id)?.title ?? this.project.id} ▾</button>`)}
        ${tip("The project's language: the toolbar shows its commands", this.#renderRuntimeToggle(this.runtime, (r) => void this.setRuntime(r), true))}
        <span class="sep"></span>
        ${this.#renderRunTools()}
        <span class="status">${this.statusText}</span>
        <span class="spacer"></span>
        <span class="status">${this.runtime === "node" ? this.diagSummary : ""}</span>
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
      ${this.#split("tree", "x s-tree")}
      <main>
        <div class="pane-title">${this.current ?? ""}</div>
        <div id="editor"></div>
      </main>
      ${this.#split("preview", "x s-preview")}
      <section class="preview">
        <div class="pane-title">Preview <span class="dim">${this.#previewLabel()}</span>
          <span class="spacer"></span>
          <button data-tip="Reload the preview" @click=${() => this.reloadPreview()}>⟳</button>
          <button data-tip="Pop out: open the preview in a new tab" @click=${() => this.popOutPreview()}>⧉</button>
          ${helpLink("preview", "About the preview")}</div>
        <iframe id="preview"></iframe>
      </section>
      ${this.#split("bottom", "y s-bottom")}
      <footer>
        <div id="term"></div>
        ${this.#split("term", "x")}
        <pre id="log"></pre>
      </footer>
      ${this.#renderDialog()}
      ${this.#renderNetDialog()}
    `;
  }
}

customElements.define("ide-app", IdeApp);
