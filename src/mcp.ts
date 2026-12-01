// The IDE as a js-bridge-mcp app: an MCP client (an agent) can read and
// write project files, bundle, boot Linux, run commands in the guest, and
// read the log, diagnostics and preview.
//
// js-bridge-mcp's browser client is imported by URL from the server
// (tool-bus.js, connect.js), so the IDE has no npm dependency on it. The
// server sends Access-Control-Allow-Origin: *, which the IDE's COEP
// (require-corp) needs for a cross-origin module.
import type { FileData } from "./project-fs";
import { RUNTIME_IDS, type RuntimeId } from "./runtimes";
import { TEMPLATES } from "./templates";
import { generatorOptions, type GenSource } from "./generators";

export const MCP_HOST = new URLSearchParams(location.search).get("mcp")?.replace(/\/+$/, "") || "http://localhost:8766";

/** What the tools need from the IDE (implemented by IdeApp). */
export interface IdeApi {
  project: {
    paths(): string[];
    readText(p: string): string | undefined;
    read(p: string): FileData | undefined;
    write(p: string, d: FileData, origin?: string): void;
    delete(p: string, origin?: string): void;
    rename(from: string, to: string, origin?: string): number;
  };
  openFile(path: string): void;
  bundleFast(): Promise<{ ok: boolean; ms: number; messages: string[]; outputs?: Record<string, unknown> }>;
  bootLinux(): Promise<void>;
  runInGuest(cmd: string, opts: { root?: boolean; timeoutMs?: number }): Promise<{ exitCode: number; output: string }>;
  npm(script: "install" | "build"): Promise<number>;
  startDevServer(): Promise<void>;
  stopDevServer(): Promise<void>;
  diagnostics(): Promise<{ file: string; line: number; message: string; severity: string }[]>;
  logText(): string;
  previewText(): string;
  reloadPreview(): Promise<void>;
  importProject(source: string): Promise<number>;
  newProject(opts: { template: string; name: string; mcp?: boolean }): Promise<number>;
  status(): Record<string, unknown>;
  // Generic (any language): the project's actions and its app server.
  listActions(): { runtime: RuntimeId; actions: { id: string; label: string; command: string }[]; app: { label: string; port: number; running: boolean } | null };
  runAction(id: string): Promise<{ exitCode: number; output: string }>;
  startApp(): Promise<void>;
  stopApp(): Promise<void>;
  setRuntime(rt: RuntimeId, ask?: boolean): Promise<void>;
  generateProject(source: GenSource, options: Record<string, unknown>): Promise<number>;
  run(): Promise<{ ok: boolean; step?: string; error?: string; hint?: string }>;
  stopAll(): Promise<void>;
}

type Bus = {
  registerTool(name: string, fn: (args: any) => unknown, opts?: {
    description?: string;
    params?: Record<string, { type: string; description?: string; optional?: boolean }>;
    annotations?: Record<string, unknown>;
  }): () => void;
};
type McpConnect = {
  init(): Promise<void>;
  handleConnectClick(): Promise<void>;
  onConnectionStateChange(cb: (state: string, channel: string, label: string) => void): () => void;
  getConnectionState(): { state: string; channel: string; appLabel: string };
};

const ro = { readOnlyHint: true };

function registerTools(bus: Bus, ide: IdeApi) {
  const t = bus.registerTool.bind(bus);
  t("status", () => ide.status(), { description: "IDE state: runtime (language), its actions, app server, Linux, network, current file, file count.", annotations: ro });
  // Files. Paths are absolute ("/src/main.ts"); a missing leading "/" is added.
  // node_modules is not part of the project (it lives in the guest).
  const norm = (p: string) => (p.startsWith("/") ? p : "/" + p);
  const text = (path: string) => {
    const d = ide.project.read(norm(path));
    if (d === undefined) throw new Error(`no such file: ${path}`);
    if (typeof d !== "string") throw new Error(`${path} is binary (${d.length} bytes)`);
    return d;
  };
  t("list_files", ({ prefix, sizes }: { prefix?: string; sizes?: boolean }) => {
    const paths = ide.project.paths().filter((p) => !prefix || p.startsWith(norm(prefix)));
    if (!sizes) return paths.join("\n");
    return paths.map((p) => `${p}\t${ide.project.read(p)!.length}`).join("\n");
  }, {
    description: "Project file paths, one per line.",
    params: {
      prefix: { type: "string", optional: true, description: "e.g. /src/" },
      sizes: { type: "boolean", optional: true, description: "Append a tab and the size" },
    },
    annotations: ro,
  });
  t("read_file", ({ path, from, to }: { path: string; from?: number; to?: number }) => {
    const all = text(path);
    if (from === undefined && to === undefined) return all;
    const lines = all.split("\n");
    const a = Math.max(1, from ?? 1), b = Math.min(lines.length, to ?? lines.length);
    return lines.slice(a - 1, b).map((l, i) => `${a + i}\t${l}`).join("\n");
  }, {
    description: "Read a text file. With from/to: only those lines (1-based), numbered.",
    params: {
      path: { type: "string" },
      from: { type: "number", optional: true },
      to: { type: "number", optional: true },
    },
    annotations: ro,
  });
  t("write_file", ({ path, content }: { path: string; content: string }) => {
    const existed = ide.project.read(norm(path)) !== undefined;
    ide.project.write(norm(path), content, "mcp");
    return existed ? "replaced" : "created";
  }, {
    description: "Create or replace a file (directories are implicit). The guest's /work sees it at once.",
    params: { path: { type: "string" }, content: { type: "string" } },
  });
  t("edit_file", ({ path, old, new: replacement, all }: { path: string; old: string; new: string; all?: boolean }) => {
    const src = text(path);
    const count = src.split(old).length - 1;
    if (!count) throw new Error("old text not found");
    if (count > 1 && !all) throw new Error(`old text found ${count} times: make it unique, or pass all: true`);
    ide.project.write(norm(path), all ? src.split(old).join(replacement) : src.replace(old, () => replacement), "mcp");
    return `replaced ${all ? count : 1}`;
  }, {
    description: "Replace exact text in a file (cheaper than write_file). Fails unless old is unique, or all is true.",
    params: {
      path: { type: "string" },
      old: { type: "string", description: "Exact text, whitespace included" },
      new: { type: "string" },
      all: { type: "boolean", optional: true },
    },
  });
  t("move_file", ({ from, to }: { from: string; to: string }) => `moved ${ide.project.rename(norm(from), norm(to), "mcp")} file(s)`, {
    description: "Rename or move a file or directory.",
    params: { from: { type: "string" }, to: { type: "string" } },
  });
  t("delete_file", ({ path }: { path: string }) => {
    const n = ide.project.paths().filter((p) => p === norm(path) || p.startsWith(norm(path) + "/")).length;
    if (!n) throw new Error(`no such file or directory: ${path}`);
    ide.project.delete(norm(path), "mcp");
    return `deleted ${n} file(s)`;
  }, {
    description: "Delete a file or directory.",
    params: { path: { type: "string" } },
    annotations: { destructiveHint: true },
  });
  t("search_files", ({ query, regex, prefix }: { query: string; regex?: boolean; prefix?: string }) => {
    const re = regex ? new RegExp(query) : undefined;
    const out: string[] = [];
    for (const p of ide.project.paths()) {
      if (prefix && !p.startsWith(norm(prefix))) continue;
      if (p.startsWith("/dist/")) continue;
      const d = ide.project.read(p);
      if (typeof d !== "string") continue;
      d.split("\n").forEach((l, i) => {
        if (out.length < 100 && (re ? re.test(l) : l.includes(query))) out.push(`${p}:${i + 1}: ${l.trim().slice(0, 200)}`);
      });
    }
    return out.length ? out.join("\n") + (out.length === 100 ? "\n(first 100 matches)" : "") : "no matches";
  }, {
    description: "Find text in project files (dist/ skipped). Returns path:line: text, at most 100.",
    params: {
      query: { type: "string" },
      regex: { type: "boolean", optional: true },
      prefix: { type: "string", optional: true },
    },
    annotations: ro,
  });
  t("open_file", ({ path }: { path: string }) => (ide.openFile(norm(path)), "opened"), {
    description: "Show a file in the IDE's editor (for the user).",
    params: { path: { type: "string" } },
  });
  t("bundle", async () => {
    const r = await ide.bundleFast();
    return { ok: r.ok, ms: Math.round(r.ms), files: Object.keys(r.outputs ?? {}), messages: r.messages };
  }, {
    description: "Fast in-page build: esbuild-wasm bundles the entry from index.html into dist/ and reloads the preview. About 50-500 ms.",
  });
  t("diagnostics", () => ide.diagnostics(), {
    description: "TypeScript diagnostics from the in-page checker (bare npm imports are typed any).",
    annotations: ro,
  });
  t("boot_linux", async () => (await ide.bootLinux(), ide.status()), {
    description: "Boot Alpine Linux (unkernel) with the project at /work. Idempotent.",
  });
  t("run", ({ command, root, timeoutSeconds }: { command: string; root?: boolean; timeoutSeconds?: number }) =>
    ide.runInGuest(command, { root, timeoutMs: (timeoutSeconds ?? 600) * 1000 }), {
    description: "Run any shell command in /work in the Linux guest (Alpine; boots it if needed). Returns exit code and output (last 20000 chars). Packages: apk add <pkg> with root: true. The guest CPU is emulated: CPU-heavy work is slower than native.",
    params: {
      command: { type: "string", description: "sh -lc command line" },
      root: { type: "boolean", optional: true, description: "Run as root (for apk)" },
      timeoutSeconds: { type: "number", optional: true, description: "Default 600" },
    },
  });
  // Generic tools: the same for every language. The runtime decides what an action does.
  t("run_project", () => ide.run(), {
    description: "The IDE's ▶ Run: boot Linux, install the language and dependencies, build, then start the server (the preview shows it) or run the program (output in get_log). Steps with nothing to do pass quickly. Returns ok, or the failed step with the decisive error line and a hint. Start here.",
  });
  t("stop", async () => (await ide.stopAll(), ide.status()), { description: "The IDE's ■ Stop: stop what Run is doing and the server." });
  t("list_actions", () => ide.listActions(), {
    description: "What this project can do: its runtime (node, python, java), its actions (id, label, shell command) and its app server (the preview's). Call before run_action.",
    annotations: ro,
  });
  t("run_action", ({ id }: { id: string }) => ide.runAction(id), {
    description: "Run one of the project's actions by id (from list_actions: e.g. install, build, run, test). Installs the language's packages in the guest first if needed. Returns exit code and output.",
    params: { id: { type: "string", description: "An action id from list_actions" } },
  });
  t("start_app", async () => (await ide.startApp(), ide.status()), {
    description: "Start the project's server in the guest and show it in the preview (whatever list_actions reports as app). Waits until it answers HTTP. Then use reload_preview and get_preview_text.",
  });
  t("stop_app", async () => (await ide.stopApp(), ide.status()), { description: "Stop the project's server; the preview shows dist/ again." });
  t("set_runtime", async ({ runtime }: { runtime: RuntimeId }) => {
    if (!RUNTIME_IDS.includes(runtime)) throw new Error(`runtime is one of ${RUNTIME_IDS.join(", ")}`);
    await ide.setRuntime(runtime, false);
    return ide.listActions();
  }, {
    description: `Set the project's runtime (${RUNTIME_IDS.join(", ")}) when detection from the files is wrong. Changes the actions and the app server.`,
    params: { runtime: { type: "string" } },
  });
  t("npm", async ({ script }: { script: "install" | "build" }) => ({ exitCode: await ide.npm(script) }), {
    description: "npm install or npm run build in the guest (installs Node with apk first). Needs the Wisp network. Output goes to the build log (get_log).",
    params: { script: { type: "string", description: '"install" or "build"' } },
  });
  t("start_dev_server", async () => (await ide.startDevServer(), ide.status()), {
    description: "Run `vite dev` in the guest and switch the preview to it (needs npm install first). No HMR: write_file then reload_preview.",
  });
  t("stop_dev_server", async () => (await ide.stopDevServer(), ide.status()), { description: "Stop the guest's vite dev and preview dist/ again." });
  t("reload_preview", async () => (await ide.reloadPreview(), { ok: true }), { description: "Reload the preview iframe." });
  t("get_preview_text", () => ide.previewText(), {
    description: "The preview's visible text (document.body.innerText, including open shadow roots).",
    annotations: ro,
  });
  t("get_log", ({ tail }: { tail?: number }) => ide.logText().slice(-(tail ?? 8000)), {
    description: "The build log (bundle, npm, dev server output).",
    params: { tail: { type: "number", optional: true, description: "Last N characters, default 8000" } },
    annotations: ro,
  });
  t("import_project", async ({ source }: { source: string }) => ({ files: await ide.importProject(source) }), {
    description: "Replace the project with a public GitHub repository: owner/repo, owner/repo#ref, or a github.com URL (with /tree/REF/subdir).",
    params: { source: { type: "string" } },
    annotations: { destructiveHint: true },
  });
  t("generator_options", ({ source }: { source: GenSource }) => generatorOptions(source), {
    description: 'Options of a project generator, for generate_project. source: "vite" (create-vite templates), "spring" (Spring Initializr: Boot and Java versions, dependency ids), "micronaut" (Micronaut Launch: types, languages, JDKs, feature names).',
    params: { source: { type: "string" } },
    annotations: ro,
  });
  t("generate_project", async ({ source, options }: { source: GenSource; options?: Record<string, unknown> }) => ({ files: await ide.generateProject(source, options ?? {}) }), {
    description: [
      "Replace the project with one from an ecosystem's generator (the runtime is set from it).",
      'source "vite": options { template: "lit-ts" | "react-ts" | … (generator_options), name }.',
      'source "spring": options { name, bootVersion?, javaVersion? ("17" | "21" | "25"), groupId?, dependencies?: ["web", "data-jpa", …] }. Maven.',
      'source "micronaut": options { name, type? ("default"), lang? ("JAVA" | "KOTLIN" | "GROOVY"), jdk? ("JDK_25"), basePackage?, features?: [names] }. Maven.',
    ].join(" "),
    params: {
      source: { type: "string", description: '"vite", "spring" or "micronaut"' },
      options: { type: "object", optional: true },
    },
    annotations: { destructiveHint: true },
  });
  t("new_project", async (a: { template: string; name: string; mcp?: boolean }) => ({ files: await ide.newProject(a) }), {
    description: `Replace the project with a generated one. template: ${TEMPLATES.map((x) => `"${x.id}" (${x.label})`).join(", ")}.`,
    params: {
      template: { type: "string" },
      name: { type: "string" },
      mcp: { type: "boolean", optional: true, description: "Have the generated app register its own MCP tools" },
    },
    annotations: { destructiveHint: true },
  });
}

let connect: McpConnect | undefined;

/** Load js-bridge-mcp's client, register the tools, connect. Rejects when the server is not running. */
export async function connectMcp(ide: IdeApi, onState: (state: string, label: string) => void): Promise<McpConnect> {
  if (connect) {
    await connect.handleConnectClick();
    return connect;
  }
  await import(/* @vite-ignore */ `${MCP_HOST}/tool-bus.js`);
  const bus = (window as unknown as { __mcpToolBus?: Bus }).__mcpToolBus;
  if (!bus) throw new Error(`${MCP_HOST}/tool-bus.js did not install window.__mcpToolBus`);
  registerTools(bus, ide);
  const mod = (await import(/* @vite-ignore */ `${MCP_HOST}/connect.js`)) as { createMcpConnect(o: object): McpConnect };
  connect = mod.createMcpConnect({ appName: "playground", serverUrl: MCP_HOST });
  connect.onConnectionStateChange((s, ch, label) => onState(s, ch === label ? label : `${ch}:${label}`));
  await connect.init();
  return connect;
}
