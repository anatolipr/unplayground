// TypeScript diagnostics for the editor, from a LanguageService over the
// project's .ts files. Bare module imports are typed `any` (an ambient
// `declare module "*"`): this worker has no node_modules. The guest's real
// `npx tsc --noEmit` checks against the real types.
import ts from "typescript";

export type DiagRequest = { id: number; files: Record<string, string>; tsconfig?: string };
export type Diag = { file: string; from: number; to: number; severity: "error" | "warning"; message: string };
export type DiagResult = { id: number; diags: Diag[]; ms: number };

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

self.onmessage = async (e: MessageEvent<DiagRequest>) => {
  await libsReady;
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
