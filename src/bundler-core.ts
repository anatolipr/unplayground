// Fast path: esbuild bundles src/main.ts from the project files.
// Bare imports ("lit", "lit/decorators.js") are fetched from esm.sh, at the
// version range in package.json, and cached (memory and Cache Storage).
// No Vite-only imports here, so `node spike/bundle-test.ts` can run it.
import type * as esbuild from "esbuild-wasm";

export type Files = Record<string, string | Uint8Array>;
export type BundleRequest = { id: number; files: Files; entry: string };
export type BundleResult = {
  id: number;
  ok: boolean;
  ms: number;
  outputs: Record<string, string | Uint8Array>;
  messages: string[];
};

const memCache = new Map<string, string>();
const EXTS = ["", ".ts", ".tsx", ".js", ".mjs", ".jsx", ".css", "/index.ts", "/index.js"];
const CODE = new Set(["ts", "tsx", "mts", "js", "jsx", "mjs", "css", "json"]);
// Imported assets are emitted to dist/assets/ and imported as their URL, as Vite does.
const ASSET = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|woff2?|ttf|otf|eot|mp3|mp4|webm|ogg|wav|wasm|pdf)$/i;

/** A fetched import: whether it came from a cache (memory or Cache Storage), how long, how big. */
export type FetchEvent = { url: string; cached: boolean; ms: number; bytes: number };

async function fetchCached(url: string, onFetch?: (e: FetchEvent) => void): Promise<string> {
  const t0 = performance.now();
  const hit = memCache.get(url);
  if (hit !== undefined) {
    onFetch?.({ url, cached: true, ms: performance.now() - t0, bytes: hit.length });
    return hit;
  }
  const cache = globalThis.caches ? await caches.open("esm.sh-v1") : undefined;
  let res = await cache?.match(url);
  const cached = !!res;
  if (!res) {
    res = await fetch(url);
    if (!res.ok) throw new Error(`GET ${url}: ${res.status}`);
    // Versioned esm.sh paths never change; ranges may, but this is a prototype.
    await cache?.put(url, res.clone());
  }
  const text = await res.text();
  memCache.set(url, text);
  onFetch?.({ url, cached, ms: performance.now() - t0, bytes: text.length });
  return text;
}

function dirname(p: string) {
  return p.slice(0, p.lastIndexOf("/")) || "/";
}
function join(dir: string, rel: string) {
  const parts = (dir + "/" + rel).split("/");
  const out: string[] = [];
  for (const s of parts) {
    if (s === "..") out.pop();
    else if (s && s !== ".") out.push(s);
  }
  return "/" + out.join("/");
}

/** Where imports outside the project go. */
export type ImportOptions = {
  /**
   * Bare imports ("lit", "lit/decorators.js"): "esm.sh" (default) fetches
   * and bundles them from esm.sh at the version range in package.json;
   * "external" leaves them as they are (an import map or the browser
   * resolves them); a function returns a URL to fetch and bundle, or false
   * to leave that import as it is.
   */
  bareImports?: "esm.sh" | "external" | ((spec: string, versionRange: string | undefined) => string | false);
  /** URL imports ("https://cdn…/lit.js"): "bundle" (default) fetches and inlines them; "external" leaves them. */
  urlImports?: "bundle" | "external";
  /** Called for every npm/URL import the bundler loads (cached or downloaded). */
  onFetch?: (e: FetchEvent) => void;
};

function plugin(files: Files, opts: ImportOptions = {}): esbuild.Plugin {
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {};
  try {
    pkg = JSON.parse(String(files["/package.json"] ?? "{}"));
  } catch {}
  const deps: Record<string, string> = { ...pkg.devDependencies, ...pkg.dependencies };
  const esmUrl = (spec: string) => {
    const m = /^(@[^/]+\/[^/]+|[^/]+)(\/.*)?$/.exec(spec)!;
    const [, name, sub = ""] = m;
    const v = deps[name] ? "@" + deps[name] : "";
    return `https://esm.sh/${name}${v}${sub}?target=es2022`;
  };
  const bare = (spec: string): string | false => {
    const b = opts.bareImports ?? "esm.sh";
    if (b === "external") return false;
    if (b === "esm.sh") return esmUrl(spec);
    const name = /^(@[^/]+\/[^/]+|[^/]+)/.exec(spec)![1];
    return b(spec, deps[name]);
  };
  const urlExternal = opts.urlImports === "external";
  return {
    name: "project-fs+esm.sh",
    setup(b) {
      // Imports inside fetched modules: relative to their URL.
      b.onResolve({ filter: /.*/, namespace: "http" }, (a) => ({
        path: new URL(a.path, a.importer).href,
        namespace: "http",
      }));
      b.onResolve({ filter: /^https?:\/\// }, (a) => (urlExternal ? { path: a.path, external: true } : { path: a.path, namespace: "http" }));
      // Project files.
      b.onResolve({ filter: /^\.{0,2}\// }, (a) => {
        const [spec, query = ""] = a.path.split("?");
        const base = spec.startsWith("/") ? spec : join(a.importer ? dirname(a.importer) : "/", spec);
        const hit = (p: string) => ({ path: p, namespace: "proj", suffix: query ? "?" + query : undefined });
        for (const e of EXTS) if (files[base + e] !== undefined) return hit(base + e);
        // TS style: "./x.js" written for "./x.ts".
        const ts = base.replace(/\.js$/, ".ts");
        if (files[ts] !== undefined) return hit(ts);
        // Vite's public/: "/vite.svg" is served as is from the output root.
        if (spec.startsWith("/") && files["/public" + spec] !== undefined) return { path: "." + spec, external: true };
        return { errors: [{ text: `not found in project: ${base}` }] };
      });
      // Bare imports: esm.sh.
      b.onResolve({ filter: /^[^./]/ }, (a) => {
        const url = bare(a.path);
        return url === false ? { path: a.path, external: true } : { path: url, namespace: "http" };
      });

      b.onLoad({ filter: /.*/, namespace: "proj" }, (a) => {
        const ext = a.path.split(".").pop()!.toLowerCase();
        const q = a.suffix ?? "";
        let loader: esbuild.Loader;
        if (q.includes("raw")) loader = "text";
        else if (q.includes("inline")) loader = "dataurl";
        else if (q.includes("url") || ASSET.test(a.path)) loader = "file";
        else if (CODE.has(ext)) loader = (ext === "mts" ? "ts" : ext === "mjs" ? "js" : ext) as esbuild.Loader;
        else loader = "text";
        return { contents: files[a.path], loader, resolveDir: dirname(a.path) };
      });
      b.onLoad({ filter: /.*/, namespace: "http" }, async (a) => ({
        contents: await fetchCached(a.path, opts.onFetch),
        loader: a.path.includes(".css") ? "css" : "js",
      }));
    },
  };
}

const LINK_CSS = /<link\b[^>]*rel=["']stylesheet["'][^>]*>/g;
const hrefOf = (tag: string) => /href=["']([^"']+)["']/.exec(tag)?.[1];
const projectPath = (url: string) => (/^(https?:)?\/\//.test(url) ? undefined : "/" + url.replace(/^\.?\//, "").split(/[?#]/)[0]);

/** Stylesheets that index.html links from the project: Vite bundles them, so we do too. */
function linkedCss(html: string, files: Files): string[] {
  return [...html.matchAll(LINK_CSS)].map((m) => projectPath(hrefOf(m[0]) ?? "")).filter((p): p is string => !!p && files[p] !== undefined);
}

/**
 * The project's index.html for dist/: the entry script points at main.js,
 * linked project stylesheets become main.css, and root-absolute URLs
 * ("/favicon.svg", from public/) become relative, as dist/ is served under
 * /preview/.
 */
function rewriteHtml(html: string, entry: string, css: boolean, files: Files) {
  const re = new RegExp(`<script([^>]*?)src=["'](?:\\./|/)?${entry.replace(/^\//, "").replace(/\./g, "\\.")}["']([^>]*)>`);
  let out = html.replace(re, `<script$1src="./main.js"$2>`);
  out = out.replace(LINK_CSS, (tag) => {
    const p = projectPath(hrefOf(tag) ?? "");
    return p && files[p] !== undefined ? "" : tag;
  });
  out = out.replace(/\b(src|href)=(["'])\/(?!\/)/g, "$1=$2./");
  if (css) out = out.replace("</head>", `  <link rel="stylesheet" href="./main.css" />\n  </head>`);
  return out;
}

/** tsconfig.json is JSONC (comments, trailing commas). */
export function parseJsonc(text: string): any {
  const noComments = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? "");
  return JSON.parse(noComments.replace(/,(\s*[}\]])/g, "$1"));
}

/**
 * The project's compiler options, as tsc would see them. Vite's templates
 * split them: tsconfig.json only has "references", the app's options are in
 * tsconfig.app.json. "extends" is followed within the project (relative
 * paths, also arrays of them); a package ("@tsconfig/strictest") is not.
 */
export function resolveTsconfig(files: Files, warn: (msg: string) => void = () => {}): { compilerOptions: Record<string, unknown> } | undefined {
  const load = (path: string, depth: number): Record<string, unknown> | undefined => {
    const text = files[path];
    if (typeof text !== "string" || depth > 8) return undefined;
    let json: { extends?: string | string[]; compilerOptions?: Record<string, unknown> };
    try {
      json = parseJsonc(text);
    } catch {
      warn(`${path}: not valid JSON`);
      return undefined;
    }
    let merged: Record<string, unknown> = {};
    for (const ext of [json.extends ?? []].flat()) {
      if (!ext.startsWith(".")) {
        warn(`${path}: "extends": "${ext}" is a package; its options are not applied in the fast path`);
        continue;
      }
      let target = join(dirname(path), ext);
      if (files[target] === undefined && files[target + ".json"] !== undefined) target += ".json";
      const base = load(target, depth + 1);
      if (base) merged = { ...merged, ...base };
      else warn(`${path}: "extends": "${ext}" not found in the project`);
    }
    return json.compilerOptions || Object.keys(merged).length ? { ...merged, ...json.compilerOptions } : undefined;
  };
  for (const p of ["/tsconfig.app.json", "/tsconfig.json"]) {
    const opts = load(p, 0);
    if (opts) return { compilerOptions: opts };
  }
  return undefined;
}

function pickTsconfig(files: Files, warn: (m: string) => void): esbuild.TsconfigRaw | undefined {
  return resolveTsconfig(files, warn) as esbuild.TsconfigRaw | undefined;
}

export type BundleOptions = ImportOptions & {
  minify?: boolean;
  /** Default "inline". */
  sourcemap?: boolean | "inline" | "external";
  /** esbuild target, default "es2022". */
  target?: string;
  /** Output directory in the returned paths, default "/dist". */
  outdir?: string;
};

export async function bundleProject(
  build: typeof esbuild,
  files: Files,
  entry: string,
  opts: BundleOptions = {},
): Promise<Omit<BundleResult, "id">> {
  const t0 = performance.now();
  const warnings: string[] = [];
  const tsconfigRaw = pickTsconfig(files, (m) => warnings.push(m));
  const html = typeof files["/index.html"] === "string" ? (files["/index.html"] as string) : undefined;
  // A virtual entry that also pulls in the stylesheets index.html links.
  const css = html ? linkedCss(html, files) : [];
  const ENTRY = "/__ide_entry__.js";
  files = { ...files, [ENTRY]: [...css, entry].map((p) => `import ${JSON.stringify(p)};`).join("\n") };
  try {
    const r = await build.build({
      entryPoints: [ENTRY],
      bundle: true,
      format: "esm",
      target: opts.target ?? "es2022",
      write: false,
      outdir: opts.outdir ?? "/dist",
      minify: opts.minify,
      entryNames: "main",
      assetNames: "assets/[name]-[hash]",
      sourcemap: opts.sourcemap ?? "inline",
      tsconfigRaw,
      plugins: [plugin(files, opts)],
      logLevel: "silent",
    });
    const outputs: Record<string, string | Uint8Array> = {};
    for (const f of r.outputFiles) outputs[f.path] = /\.(js|css|map)$/.test(f.path) ? f.text : f.contents;
    const out = opts.outdir ?? "/dist";
    if (html) outputs[`${out}/index.html`] = rewriteHtml(html, entry, `${out}/main.css` in outputs, files);
    const messages = [...warnings, ...(await build.formatMessages(r.warnings, { kind: "warning" })).map(String)];
    return { ok: true, ms: performance.now() - t0, outputs, messages };
  } catch (err) {
    const errors = (err as esbuild.BuildFailure).errors;
    const messages = errors ? await build.formatMessages(errors, { kind: "error" }) : [String(err)];
    return { ok: false, ms: performance.now() - t0, outputs: {}, messages };
  }
}
