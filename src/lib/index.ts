// unplayground: the IDE's build engines as one ES module for the browser,
// served from a CDN. No Node, npm or bundler on the user's machine.
//
//   transform()    one file: TS/JSX to JS, imports kept as they are
//   bundle()       a file map to dist/ (esbuild-wasm; npm packages from esm.sh)
//   createLinux()  Alpine Linux in the page (unkernel): real npm install / vite build
//
// Everything else the module needs is loaded relative to its own URL:
// ./esbuild.wasm, ./vendor/unkernel/web.mjs (+ its wasm), ./distros/alpine.erofs.
// See README.md and SKILL.md next to this file.
import * as esbuild from "esbuild-wasm/esm/browser.js";
import { bundleProject, parseJsonc, resolveTsconfig, type BundleOptions, type Files } from "../bundler-core";
import { findEntry } from "../importers";

export type { BundleOptions, Files, ImportOptions } from "../bundler-core";
export { createLinux, type LinuxOptions, type LinuxSession, type RunResult } from "./linux";

export const VERSION = __UNPLAYGROUND_VERSION__;

/** Where this module was loaded from: its assets are next to it. */
export const BASE_URL = import.meta.url.replace(/[^/]*$/, "");
const asset = (name: string) => new URL(name, BASE_URL).href;

let ready: Promise<void> | undefined;

/**
 * Load esbuild's wasm (about 14 MB, 3.8 MB compressed), once. transform()
 * and bundle() call it themselves; call it early to start the download.
 * esbuild runs in its own Web Worker.
 */
export function init(opts: { wasmURL?: string } = {}): Promise<void> {
  ready ??= esbuild.initialize({ wasmURL: opts.wasmURL ?? asset("esbuild" + ".wasm"), worker: true });
  return ready;
}

export type Loader = "ts" | "tsx" | "js" | "jsx" | "css";

export type TransformOptions = {
  /** Default: from `path`'s extension, else "ts". */
  loader?: Loader;
  /** Used for the loader and in messages. */
  path?: string;
  /** esbuild target, default "es2022". */
  target?: string;
  minify?: boolean;
  /** false (default), "inline", or true for a separate map in the result. */
  sourcemap?: boolean | "inline";
  /** tsconfig.json text, or its compilerOptions (experimentalDecorators, jsx…). */
  tsconfig?: string | { compilerOptions?: Record<string, unknown> };
};

export type TransformResult = { code: string; map?: string; warnings: string[] };

/**
 * Transpile one file. Imports stay as they are, so a file that imports Lit
 * from a CDN URL keeps doing so. Throws an Error whose message lists the
 * errors with line and column.
 */
export async function transform(code: string, opts: TransformOptions = {}): Promise<TransformResult> {
  await init();
  const ext = opts.path?.split(".").pop() as Loader | undefined;
  const loader = opts.loader ?? (ext && ["ts", "tsx", "js", "jsx", "css"].includes(ext) ? ext : "ts");
  const tsconfig = typeof opts.tsconfig === "string" ? parseJsonc(opts.tsconfig) : opts.tsconfig;
  try {
    const r = await esbuild.transform(code, {
      loader,
      format: loader === "css" ? undefined : "esm",
      target: opts.target ?? "es2022",
      minify: opts.minify,
      sourcemap: opts.sourcemap === true ? "external" : opts.sourcemap || false,
      sourcefile: opts.path,
      tsconfigRaw: tsconfig?.compilerOptions ? { compilerOptions: tsconfig.compilerOptions } : undefined,
    });
    return { code: r.code, map: r.map || undefined, warnings: (await esbuild.formatMessages(r.warnings, { kind: "warning" })).map(String) };
  } catch (e) {
    const errors = (e as esbuild.TransformFailure).errors;
    throw new Error(errors ? (await esbuild.formatMessages(errors, { kind: "error" })).join("\n") : String(e));
  }
}

export type BundleInput = BundleOptions & {
  /**
   * The project: absolute paths ("/src/main.ts") to text or bytes. Include
   * package.json for npm version ranges and tsconfig.json for compiler
   * options. node_modules is not needed (bare imports come from esm.sh).
   */
  files: Files;
  /** Default: the first module script in /index.html, else /src/main.ts. */
  entry?: string;
};

export type BundleResult = {
  ok: boolean;
  ms: number;
  /** Output paths ("/dist/main.js", "/dist/index.html", "/dist/assets/…") to text (js, css, html, map) or bytes. */
  outputs: Record<string, string | Uint8Array>;
  /** Warnings, or the errors when ok is false, formatted with file:line:column. */
  messages: string[];
};

/**
 * Bundle a project in the page, like `vite build` without plugins:
 * TS/JSX, CSS (imported or linked from index.html), assets (png, svg,
 * fonts… to dist/assets/), ?raw/?url/?inline imports, public/ URLs, and
 * tsconfig (JSONC, relative "extends"). Writes nothing: returns the files.
 */
export async function bundle(input: BundleInput): Promise<BundleResult> {
  await init();
  const files = input.files;
  const view = { readText: (p: string) => (typeof files[p] === "string" ? (files[p] as string) : undefined), read: (p: string) => files[p] };
  const entry = input.entry ?? findEntry(view);
  const r = await bundleProject(esbuild, files, entry, input);
  if (r.ok) for (const [p, d] of Object.entries(files)) if (p.startsWith("/public/")) r.outputs[(input.outdir ?? "/dist") + p.slice(7)] ??= d;
  return r;
}

/** The project's compiler options as the bundler sees them (tsconfig.app.json / tsconfig.json, relative extends followed). */
export function compilerOptions(files: Files): Record<string, unknown> | undefined {
  return resolveTsconfig(files)?.compilerOptions;
}
