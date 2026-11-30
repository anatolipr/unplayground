// Types for unplayground.js. Copy this file next to your code and use
// `typeof import("./unplayground")` for a module loaded from a CDN.

/** Absolute project paths ("/src/main.ts") to text or bytes. */
export type Files = Record<string, string | Uint8Array>;

export type ImportOptions = {
  /** Bare imports ("lit"): "esm.sh" (default, bundled), "external" (kept), or a URL per import (false keeps it). */
  bareImports?: "esm.sh" | "external" | ((spec: string, versionRange: string | undefined) => string | false);
  /** https:// imports: "bundle" (default, fetched and inlined) or "external" (kept). */
  urlImports?: "bundle" | "external";
};

export type BundleOptions = ImportOptions & {
  minify?: boolean;
  /** Default "inline". */
  sourcemap?: boolean | "inline" | "external";
  /** Default "es2022". */
  target?: string;
  /** Default "/dist". */
  outdir?: string;
};

export type BundleInput = BundleOptions & {
  files: Files;
  /** Default: the first module script in /index.html, else /src/main.ts. */
  entry?: string;
  /** bundle-start, a fetch event per npm/URL import, bundle-end. */
  onEvent?: EventListener;
};

export type BundleResult = {
  ok: boolean;
  ms: number;
  /** "/dist/…" to text (js, css, html, map) or bytes (assets). */
  outputs: Record<string, string | Uint8Array>;
  /** Warnings, or the errors when ok is false. */
  messages: string[];
};

export type Loader = "ts" | "tsx" | "js" | "jsx" | "css";

export type TransformOptions = {
  loader?: Loader;
  path?: string;
  target?: string;
  minify?: boolean;
  sourcemap?: boolean | "inline";
  tsconfig?: string | { compilerOptions?: Record<string, unknown> };
};

export type TransformResult = { code: string; map?: string; warnings: string[] };

export type RunResult = { exitCode: number; output: string; stdout: string; stderr: string; ms: number; aborted: boolean };

export type RunOptions = {
  root?: boolean;
  timeoutMs?: number;
  /** Abort the command: it gets SIGKILL and the result has aborted: true. */
  signal?: AbortSignal;
  onOutput?: (text: string) => void;
  env?: Record<string, string>;
};

/** Everything the library reports while it works. */
export type UnplaygroundEvent =
  | { type: "boot"; stage: string; loaded?: number; total?: number } // stages: compile, download (loaded/total bytes of the kernel), compiled, memory, instantiate, start
  | { type: "ready"; bootMs: number; persistent: boolean }
  | { type: "phase"; phase: "node-install" | "npm-install" | "npm-run" | "idle"; detail?: string }
  | { type: "command-start"; id: number; command: string; root: boolean }
  | { type: "output"; id: number; stream: "stdout" | "stderr"; text: string }
  | { type: "command-end"; id: number; command: string; exitCode: number; ms: number; aborted: boolean }
  | { type: "file"; change: string; path: string; to?: string }
  | { type: "log"; message: string }
  | { type: "closed" }
  | { type: "bundle-start"; entry: string; files: number }
  | { type: "fetch"; url: string; cached: boolean; ms: number; bytes: number }
  | { type: "bundle-end"; ok: boolean; ms: number; outputs: number; messages: string[] };

export type EventListener = (e: UnplaygroundEvent) => void;

/** What attachTerminal() needs: an xterm.js Terminal fits. */
export interface TerminalLike {
  readonly cols: number;
  readonly rows: number;
  write(data: string | Uint8Array): void;
  onData(cb: (data: string) => void): { dispose(): void };
  onResize?(cb: (size: { cols: number; rows: number }) => void): { dispose(): void };
}

export type LinuxOptions = {
  files?: Files;
  /** Alpine mirror with CORS (installs Node once). Default: /mirror on the module's origin. npm needs nothing. */
  mirror?: string;
  /** Optional Wisp proxy for other hosts (git deps, other registries, curl). */
  wisp?: string;
  onOutput?: (text: string) => void;
  /** Boot stages, phases, each command's start/output/end, guest file changes, logs. */
  onEvent?: EventListener;
  log?: (msg: string) => void;
  memoryMiB?: number;
  worker?: boolean;
  /** Keep the VM's disk (Node, npm cache, node_modules per projectId) in IndexedDB between page loads. */
  persist?: boolean;
  projectId?: string;
  unkernelUrl?: string;
  distroUrl?: string;
};

/** A minimal view of unkernel's MemoryFs (the live /work). */
export interface WorkFs {
  writeFile(path: string, content: string | Uint8Array): void;
  readFile(path: string): Uint8Array;
  readText(path: string): string;
  list(path?: string): string[];
  exists(path: string): boolean;
  rm(path: string, opts?: { recursive?: boolean; force?: boolean }): void;
  onChange(listener: (change: { type: string; path: string; to?: string }) => void): () => void;
}

export type LinuxSession = {
  /** The unkernel instance: exec, spawn, fetch, connect, … (see unkernel's docs). */
  vm: any;
  fs: WorkFs;
  bootMs: number;
  persistent: boolean;
  /** Subscribe to events; returns the unsubscribe function. */
  on(listener: EventListener): () => void;
  run(command: string, opts?: RunOptions): Promise<RunResult>;
  /** A login shell (or `command`) on a pty in /work, shown in an xterm.js-like terminal. */
  attachTerminal(term: TerminalLike, opts?: { command?: string; args?: string[]; root?: boolean }): Promise<{ detach(): Promise<void>; ended: Promise<unknown> }>;
  ensureNode(): Promise<void>;
  npmInstall(args?: string, opts?: RunOptions): Promise<RunResult>;
  npmRun(script: string, args?: string, opts?: RunOptions): Promise<RunResult>;
  writeFiles(files: Files): void;
  readFiles(dir?: string): Files;
  close(): Promise<void>;
};

export const VERSION: string;
export const BASE_URL: string;
export function init(opts?: { wasmURL?: string }): Promise<void>;
export function transform(code: string, opts?: TransformOptions): Promise<TransformResult>;
export function bundle(input: BundleInput): Promise<BundleResult>;
export function compilerOptions(files: Files): Record<string, unknown> | undefined;
export function createLinux(opts?: LinuxOptions): Promise<LinuxSession>;
