// TypeScript diagnostics for the editor, from a LanguageService over the
// project's .ts files. Bare module imports are typed `any` (an ambient
// `declare module "*"`): this worker has no node_modules. The guest's real
// `npx tsc --noEmit` checks against the real types.
import ts from "typescript";

export type DiagRequest = { id: number; files: Record<string, string>; tsconfig?: string };
export type Diag = { file: string; from: number; to: number; severity: "error" | "warning"; message: string };
export type DiagResult = { id: number; diags: Diag[]; ms: number };
/** Completions or quick info at `pos` in `path`, whose current text is `text` (the editor may be ahead of the last diagnostics run). */
export type InfoRequest = { id: number; kind: "complete" | "hover"; path: string; text: string; pos: number };
export type InfoResult = {
  id: number;
  completions?: { from: number; items: { label: string; kind: string; sortText?: string }[] };
  hover?: { from: number; to: number; text: string; doc?: string };
};

const libLoaders = import.meta.glob("../node_modules/typescript/lib/lib.*.d.ts", {
  query: "?raw",
  import: "default",
}) as Record<string, () => Promise<string>>;
const libs = new Map<string, string>();
const libsReady = Promise.all(
  Object.entries(libLoaders).map(async ([p, load]) => libs.set("/lib/" + p.split("/").pop(), await load())),
);

const AMBIENT = "/__ambient.d.ts";
let files: Record<string, string> = {};
const versions = new Map<string, number>();
let options: ts.CompilerOptions = {};

const host: ts.LanguageServiceHost = {
  getScriptFileNames: () => [...Object.keys(files).filter((f) => /\.tsx?$/.test(f)), AMBIENT],
  getScriptVersion: (f) => String(versions.get(f) ?? 0),
  getScriptSnapshot: (f) => {
    const text = f === AMBIENT ? 'declare module "*";' : (files[f] ?? libs.get(f));
    return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
  },
  getCurrentDirectory: () => "/",
  getCompilationSettings: () => options,
  getDefaultLibFileName: (o) => "/lib/" + ts.getDefaultLibFileName(o),
  fileExists: (f) => f in files || libs.has(f) || f === AMBIENT,
  readFile: (f) => files[f] ?? libs.get(f),
  readDirectory: () => [],
  directoryExists: () => true,
  getDirectories: () => [],
};
const service = ts.createLanguageService(host, ts.createDocumentRegistry());

function parseOptions(raw?: string): ts.CompilerOptions {
  // parseConfigFileTextToJson accepts comments and trailing commas.
  const json = raw ? ts.parseConfigFileTextToJson("/tsconfig.json", raw).config ?? {} : {};
  const { options } = ts.convertCompilerOptionsFromJson(json.compilerOptions ?? {}, "/");
  return { ...options, noEmit: true, types: [], skipLibCheck: true };
}

function info(r: InfoRequest): InfoResult {
  if (files[r.path] !== r.text) {
    files = { ...files, [r.path]: r.text };
    versions.set(r.path, (versions.get(r.path) ?? 0) + 1);
  }
  if (r.kind === "complete") {
    const c = service.getCompletionsAtPosition(r.path, r.pos, { includeCompletionsWithInsertText: true });
    if (!c) return { id: r.id };
    return { id: r.id, completions: { from: r.pos, items: c.entries.map((x) => ({ label: x.name, kind: x.kind, sortText: x.sortText })) } };
  }
  const q = service.getQuickInfoAtPosition(r.path, r.pos);
  if (!q) return { id: r.id };
  return {
    id: r.id,
    hover: {
      from: q.textSpan.start,
      to: q.textSpan.start + q.textSpan.length,
      text: ts.displayPartsToString(q.displayParts),
      doc: ts.displayPartsToString(q.documentation) || undefined,
    },
  };
}

self.onmessage = async (e: MessageEvent<DiagRequest | InfoRequest>) => {
  await libsReady;
  if ("kind" in e.data) {
    (self as unknown as Worker).postMessage(info(e.data));
    return;
  }
  const t0 = performance.now();
  const { id } = e.data;
  for (const [p, text] of Object.entries(e.data.files)) {
    if (files[p] !== text) versions.set(p, (versions.get(p) ?? 0) + 1);
  }
  files = e.data.files;
  options = parseOptions(e.data.tsconfig);
  const diags: Diag[] = [];
  for (const f of host.getScriptFileNames()) {
    if (f === AMBIENT) continue;
    const all = [...service.getSyntacticDiagnostics(f), ...service.getSemanticDiagnostics(f)];
    for (const d of all) {
      diags.push({
        file: f,
        from: d.start ?? 0,
        to: (d.start ?? 0) + (d.length ?? 0),
        severity: d.category === ts.DiagnosticCategory.Error ? "error" : "warning",
        message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
      });
    }
  }
  (self as unknown as Worker).postMessage({ id, diags, ms: performance.now() - t0 } satisfies DiagResult);
};
