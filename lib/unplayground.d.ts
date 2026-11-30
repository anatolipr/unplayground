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

export type RunResult = { exitCode: number; output: string };

export type LinuxOptions = {
  files?: Files;
  /** Wisp proxy URL for the VM's network (npm, apk). */
  wisp?: string;
  onOutput?: (text: string) => void;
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
  run(command: string, opts?: { root?: boolean; timeoutMs?: number; onOutput?: (text: string) => void }): Promise<RunResult>;
  ensureNode(): Promise<void>;
  npmInstall(args?: string): Promise<RunResult>;
  npmRun(script: string, args?: string): Promise<RunResult>;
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
