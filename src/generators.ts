// Project generators: new projects from the ecosystems' own scaffolders.
//
// - Vite (create-vite): its npm tarball has a template-<name>/ folder per
//   template (vanilla, lit, react, vue, svelte, solid, preact, qwik; each
//   also -ts). registry.npmjs.org sends CORS headers, so the page fetches it.
// - Spring Initializr (start.spring.io): metadata and starter.zip. It sends
//   no CORS headers, so they come through this site's /initializr/
//   (src/package-proxy.ts).
// - Micronaut Launch (launch.micronaut.io): sends CORS headers; called directly.
//
// Every generator resolves with a flat file map for replaceProject(). Java
// projects use Maven: the Gradle wrapper and plugin portal are hosts the
// VM's package routes do not cover.
import { gunzipSync } from "fflate";
import { importZip } from "./importers";
import type { FileData } from "./project-fs";
import type { RuntimeId } from "./runtimes";

export type GenSource = "vite" | "spring" | "micronaut";
export type Generated = { files: Record<string, FileData>; title: string; runtime: RuntimeId; detail: string };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "app";
const utf8 = new TextDecoder("utf-8", { fatal: true });
const decode = (b: Uint8Array): FileData => {
  try {
    return utf8.decode(b);
  } catch {
    return b;
  }
};

async function getJson<T>(url: string, accept = "application/json"): Promise<T> {
  const r = await fetch(url, { headers: { Accept: accept } });
  if (!r.ok) throw new Error(`GET ${url}: ${r.status} ${(await r.text().catch(() => "")).slice(0, 300)}`);
  return r.json() as Promise<T>;
}

async function getBytes(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`GET ${url}: ${r.status} ${(await r.text().catch(() => "")).slice(0, 300)}`);
  return new Uint8Array(await r.arrayBuffer());
}

// --- Vite (create-vite) ---------------------------------------------------------------

/** Files of a tar archive (ustar, with pax and GNU long names). */
export function untar(tar: Uint8Array): { name: string; data: Uint8Array }[] {
  const out: { name: string; data: Uint8Array }[] = [];
  const str = (a: number, b: number) => new TextDecoder().decode(tar.subarray(a, b)).replace(/\0.*$/s, "");
  let longName: string | undefined;
  for (let off = 0; off + 512 <= tar.length; ) {
    const name = str(off, off + 100);
    if (!name) break;
    const size = parseInt(str(off + 124, off + 136).trim() || "0", 8);
    const type = String.fromCharCode(tar[off + 156] || 48);
    const prefix = str(off + 345, off + 500);
    const data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      longName = /\d+ path=([^\n]*)\n/.exec(new TextDecoder().decode(data))?.[1] ?? longName;
      continue;
    }
    if (type === "L") {
      longName = new TextDecoder().decode(data).replace(/\0.*$/s, "");
      continue;
    }
    const full = longName ?? (prefix ? `${prefix}/${name}` : name);
    longName = undefined;
    if (type === "0" || type === "\0") out.push({ name: full, data });
  }
  return out;
}

let viteCache: Promise<{ version: string; templates: Map<string, Record<string, Uint8Array>> }> | undefined;

/** create-vite's latest tarball, unpacked once per page. */
function loadCreateVite() {
  viteCache ??= (async () => {
    const meta = await getJson<{ version: string; dist: { tarball: string } }>("https://registry.npmjs.org/create-vite/latest");
    const files = untar(gunzipSync(await getBytes(meta.dist.tarball)));
    const templates = new Map<string, Record<string, Uint8Array>>();
    for (const f of files) {
      const m = /^package\/template-([\w-]+)\/(.+)$/.exec(f.name);
      if (!m) continue;
      if (!templates.has(m[1])) templates.set(m[1], {});
      templates.get(m[1])![m[2]] = f.data;
    }
    return { version: meta.version, templates };
  })().catch((e) => {
    viteCache = undefined;
    throw e;
  });
  return viteCache;
}

export async function viteOptions(): Promise<{ version: string; templates: string[] }> {
  const { version, templates } = await loadCreateVite();
  return { version, templates: [...templates.keys()].sort() };
}

/**
 * Relative asset URLs in `vite build` output, so dist/ also works under the
 * preview's /preview/ path: a vite.config with base "./" (added, or the
 * template's own config gets base).
 */
function relativeBase(files: Record<string, FileData>, ts: boolean) {
  const cfg = ["/vite.config.ts", "/vite.config.js", "/vite.config.mts", "/vite.config.mjs"].find((p) => p in files);
  if (!cfg) {
    files[ts ? "/vite.config.ts" : "/vite.config.js"] = `import { defineConfig } from "vite";

// Relative asset URLs, so dist/ also works under the IDE's /preview/ path.
export default defineConfig({ base: "./" });
`;
    return;
  }
  const src = files[cfg];
  if (typeof src === "string" && !/\bbase\s*:/.test(src)) files[cfg] = src.replace(/defineConfig\(\{/, `defineConfig({\n  // Relative asset URLs, so dist/ also works under the IDE's /preview/ path.\n  base: "./",`);
}

export async function generateVite(o: { template: string; name: string }): Promise<Generated> {
  const { version, templates } = await loadCreateVite();
  const t = templates.get(o.template);
  if (!t) throw new Error(`no create-vite template "${o.template}": ${[...templates.keys()].join(", ")}`);
  const name = slug(o.name || "vite-app");
  const files: Record<string, FileData> = {};
  for (const [p, data] of Object.entries(t)) files["/" + (p === "_gitignore" ? ".gitignore" : p)] = decode(data);
  const pkg = files["/package.json"];
  if (typeof pkg === "string") files["/package.json"] = pkg.replace(/"name"\s*:\s*"[^"]*"/, `"name": ${JSON.stringify(name)}`);
  relativeBase(files, o.template.endsWith("-ts"));
  return { files, title: o.name || name, runtime: "node", detail: `vite-${o.template}-${name}` };
}

// --- Spring Initializr ---------------------------------------------------------------------

export type SpringOptions = {
  bootVersions: { id: string; name: string }[];
  bootDefault: string;
  javaVersions: string[];
  javaDefault: string;
  dependencies: { group: string; items: { id: string; name: string; description: string }[] }[];
};

type InitializrMeta = {
  bootVersion: { default: string; values: { id: string; name: string }[] };
  javaVersion: { default: string; values: { id: string }[] };
  dependencies: { values: { name: string; values: { id: string; name: string; description?: string }[] }[] };
};

/** The Java versions the VM has a JDK for (Alpine 3.24: 17, 21, 25). */
export const JDKS = ["25", "21", "17"];

export async function springOptions(): Promise<SpringOptions> {
  const m = await getJson<InitializrMeta>("/initializr/metadata/client", "application/vnd.initializr.v2.3+json");
  const java = m.javaVersion.values.map((v) => v.id).filter((v) => JDKS.includes(v));
  return {
    // Snapshots and milestones are not on Maven Central.
    bootVersions: m.bootVersion.values.filter((v) => !/SNAPSHOT|-M\d|-RC\d/.test(v.id)),
    bootDefault: m.bootVersion.default,
    javaVersions: java,
    javaDefault: java.includes("21") ? "21" : java[0],
    dependencies: m.dependencies.values.map((g) => ({ group: g.name, items: g.values.map((d) => ({ id: d.id, name: d.name, description: d.description ?? "" })) })),
  };
}

export async function generateSpring(o: {
  name: string; bootVersion?: string; javaVersion?: string; groupId?: string; dependencies?: string[];
}): Promise<Generated> {
  const artifact = slug(o.name || "demo");
  const group = o.groupId || "com.example";
  const q = new URLSearchParams({
    type: "maven-project", language: "java", packaging: "jar",
    javaVersion: o.javaVersion || "21", groupId: group, artifactId: artifact, name: artifact,
    packageName: `${group}.${artifact.replace(/-/g, "")}`,
  });
  if (o.bootVersion) q.set("bootVersion", o.bootVersion);
  if (o.dependencies?.length) q.set("dependencies", o.dependencies.join(","));
  const files = importZip(await getBytes(`/initializr/starter.zip?${q}`));
  return { files, title: o.name || artifact, runtime: "java", detail: `spring-${artifact}` };
}

// --- Micronaut Launch ----------------------------------------------------------------------

const MICRONAUT = "https://launch.micronaut.io";

export type MicronautOptions = {
  types: string[];
  langs: string[];
  jdks: string[];
  features: { name: string; title: string; category: string; description: string }[];
};

type SelectOption = { options: { value: string }[]; defaultOption?: { value: string } };

export async function micronautOptions(type = "default"): Promise<MicronautOptions> {
  const [sel, feats] = await Promise.all([
    getJson<Record<string, SelectOption | unknown>>(`${MICRONAUT}/select-options`),
    getJson<{ features: MicronautOptions["features"] }>(`${MICRONAUT}/application-types/${encodeURIComponent(type)}/features`),
  ]);
  const vals = (k: string) => ((sel[k] as SelectOption | undefined)?.options ?? []).map((x) => x.value);
  return {
    types: vals("type").map((t) => t.toLowerCase()),
    // Groovy and Kotlin build with Maven too; Python (Pyronaut) is not a JVM project.
    langs: vals("lang").filter((l) => l !== "PYTHON"),
    jdks: vals("jdkVersion").filter((j) => JDKS.includes(j.replace("JDK_", ""))),
    features: feats.features.map((f) => ({ name: f.name, title: f.title, category: f.category, description: f.description })),
  };
}

export async function generateMicronaut(o: {
  name: string; type?: string; lang?: string; jdk?: string; basePackage?: string; features?: string[];
}): Promise<Generated> {
  const artifact = slug(o.name || "demo");
  const q = new URLSearchParams({ lang: o.lang || "JAVA", build: "MAVEN", test: "JUNIT", javaVersion: o.jdk || "JDK_25" });
  // An empty features= is a 400: only send it with values.
  for (const f of o.features ?? []) q.append("features", f);
  const files = importZip(await getBytes(`${MICRONAUT}/create/${encodeURIComponent(o.type || "default")}/${encodeURIComponent(`${o.basePackage || "com.example"}.${artifact.replace(/-/g, "")}`)}?${q}`));
  return { files, title: o.name || artifact, runtime: "java", detail: `micronaut-${artifact}` };
}

// --- one entry point (UI and MCP) ---------------------------------------------------------

export async function generatorOptions(source: GenSource, arg?: string): Promise<unknown> {
  switch (source) {
    case "vite": return viteOptions();
    case "spring": return springOptions();
    case "micronaut": return micronautOptions(arg);
    default: throw new Error(`unknown generator: ${source} (vite, spring, micronaut)`);
  }
}

export async function generate(source: GenSource, options: Record<string, unknown>): Promise<Generated> {
  const o = options as never;
  switch (source) {
    case "vite": return generateVite(o);
    case "spring": return generateSpring(o);
    case "micronaut": return generateMicronaut(o);
    default: throw new Error(`unknown generator: ${source} (vite, spring, micronaut)`);
  }
}
