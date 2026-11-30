// The IDE as a js-bridge-mcp app: an MCP client (an agent) can read and
// write project files, bundle, boot Linux, run commands in the guest, and
// read the log, diagnostics and preview.
//
// js-bridge-mcp's browser client is imported by URL from the server
// (tool-bus.js, connect.js), so the IDE has no npm dependency on it. The
// server sends Access-Control-Allow-Origin: *, which the IDE's COEP
// (require-corp) needs for a cross-origin module.
import type { FileData } from "./project-fs";

export const MCP_HOST = new URLSearchParams(location.search).get("mcp")?.replace(/\/+$/, "") || "http://localhost:8766";

/** What the tools need from the IDE (implemented by IdeApp). */
export interface IdeApi {
  project: {
    paths(): string[];
    readText(p: string): string | undefined;
    read(p: string): FileData | undefined;
    write(p: string, d: FileData, origin?: string): void;
    delete(p: string, origin?: string): void;
  };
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
  t("status", () => ide.status(), { description: "IDE state: Linux, dev server, network, current file, file count.", annotations: ro });
  t("list_files", ({ prefix }: { prefix?: string }) => ide.project.paths().filter((p) => !prefix || p.startsWith(prefix)), {
    description: "List project file paths (absolute, e.g. /src/main.ts). node_modules is not part of the project.",
    params: { prefix: { type: "string", optional: true, description: "Only paths starting with this, e.g. /src/" } },
    annotations: ro,
  });
  t("read_file", ({ path }: { path: string }) => {
    const d = ide.project.read(path);
    if (d === undefined) throw new Error(`no such file: ${path}`);
    return typeof d === "string" ? d : `(binary, ${d.length} bytes)`;
  }, { description: "Read a project file as text.", params: { path: { type: "string" } }, annotations: ro });
  t("write_file", ({ path, content }: { path: string; content: string }) => {
    ide.project.write(path.startsWith("/") ? path : "/" + path, content, "mcp");
    return { ok: true, path };
  }, {
    description: "Create or replace a project file. The guest's /work sees it at once. Call bundle (or reload_preview with the dev server) to see the result.",
    params: { path: { type: "string" }, content: { type: "string" } },
  });
  t("delete_file", ({ path }: { path: string }) => (ide.project.delete(path, "mcp"), { ok: true }), {
    description: "Delete a project file or directory.",
    params: { path: { type: "string" } },
    annotations: { destructiveHint: true },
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
    description: "Run a shell command in /work in the Linux guest (boots it if needed). Returns exit code and output (last 20000 chars). The guest CPU is emulated: npm install takes about 80 s, vite build about 12 s.",
    params: {
      command: { type: "string", description: "sh -lc command line" },
      root: { type: "boolean", optional: true, description: "Run as root (for apk)" },
      timeoutSeconds: { type: "number", optional: true, description: "Default 600" },
    },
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
  t("new_project", async (a: { template: string; name: string; mcp?: boolean }) => ({ files: await ide.newProject(a) }), {
    description: 'Replace the project with a generated one. template: "lit-ts", "vanilla-ts" or "lit-js".',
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
  connect = mod.createMcpConnect({ appName: "unkernel-ide", serverUrl: MCP_HOST });
  connect.onConnectionStateChange((s, ch, label) => onState(s, ch === label ? label : `${ch}:${label}`));
  await connect.init();
  return connect;
}
