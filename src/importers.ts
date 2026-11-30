// Getting a project in: a zip file, or a public GitHub repository.
// Both return a flat map of absolute paths to contents, ready for
// ProjectFs.reset(). node_modules, .git and dist are skipped.
import { unzipSync } from "fflate";
import type { FileData } from "./project-fs";

const SKIP = /(^|\/)(node_modules|\.git|dist)(\/|$)/;
const MAX_FILES = 3000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function decode(b: Uint8Array): FileData {
  try {
    return utf8.decode(b);
  } catch {
    return b;
  }
}

/** Drop one leading directory when every path shares it ("repo-main/…"). */
function stripCommonRoot(paths: string[]): string {
  const first = paths[0]?.split("/")[0];
  if (!first || paths.some((p) => !p.startsWith(first + "/"))) return "";
  return first + "/";
}

export function importZip(bytes: Uint8Array): Record<string, FileData> {
  const entries = unzipSync(bytes, { filter: (f) => !f.name.endsWith("/") && !SKIP.test(f.name) && f.originalSize <= MAX_FILE_BYTES });
  const names = Object.keys(entries).filter((n) => !n.startsWith("__MACOSX/"));
  const root = stripCommonRoot(names);
  const out: Record<string, FileData> = {};
  for (const n of names.slice(0, MAX_FILES)) out["/" + n.slice(root.length)] = decode(entries[n]);
  if (!Object.keys(out).length) throw new Error("the zip has no files");
  return out;
}

export type GitHubRef = { owner: string; repo: string; ref?: string; dir: string };

/** "owner/repo", "owner/repo#ref", or a github.com URL (with /tree/REF/sub/dir). */
export function parseGitHub(spec: string): GitHubRef {
  const s = spec.trim().replace(/\.git$/, "");
  const url = /github\.com\/([^/]+)\/([^/#?]+)(?:\/tree\/([^/]+)(\/.*)?)?/.exec(s);
  if (url) return { owner: url[1], repo: url[2], ref: url[3], dir: (url[4] ?? "").replace(/^\/|\/$/g, "") };
  const short = /^([\w.-]+)\/([\w.-]+)(?:#(.+))?$/.exec(s);
  if (short) return { owner: short[1], repo: short[2], ref: short[3], dir: "" };
  throw new Error(`not a GitHub repository: ${spec}`);
}

/**
 * One API call for the file list, then the files. Without a token (public
 * repositories): the list counts against 60 API calls per hour per IP, and
 * files come from raw.githubusercontent.com. With a token (private
 * repositories, 5,000 calls per hour): every file comes through the API's
 * blob endpoint, which accepts an Authorization header from a page (CORS).
 */
export async function importGitHub(
  spec: string,
  onProgress?: (done: number, total: number) => void,
  token?: string,
): Promise<Record<string, FileData>> {
  const g = parseGitHub(spec);
  const api = `https://api.github.com/repos/${g.owner}/${g.repo}`;
  const auth: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const json = async (u: string) => {
    const r = await fetch(u, { headers: { Accept: "application/vnd.github+json", ...auth } });
    if (!r.ok) {
      const msg = (await r.json().catch(() => ({}))).message ?? "";
      const hint = r.status === 404 && !token ? " (private repository? sign in with GitHub or paste a token)" : "";
      throw new Error(`GET ${u}: ${r.status} ${msg}${hint}`);
    }
    return r.json();
  };
  const ref: string = g.ref ?? (await json(api)).default_branch;
  const tree = await json(`${api}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  const prefix = g.dir ? g.dir + "/" : "";
  const blobs = (tree.tree as { path: string; type: string; size?: number; sha: string }[]).filter(
    (t) => t.type === "blob" && t.path.startsWith(prefix) && !SKIP.test(t.path) && (t.size ?? 0) <= MAX_FILE_BYTES,
  );
  if (blobs.length > MAX_FILES) throw new Error(`${blobs.length} files: more than ${MAX_FILES}`);
  if (!blobs.length) throw new Error(`no files under ${prefix || "/"} at ${ref}`);

  const out: Record<string, FileData> = {};
  let done = 0;
  const queue = [...blobs];
  const worker = async () => {
    for (let b = queue.shift(); b; b = queue.shift()) {
      const u = token
        ? `${api}/git/blobs/${b.sha}`
        : `https://raw.githubusercontent.com/${g.owner}/${g.repo}/${encodeURIComponent(ref)}/${b.path.split("/").map(encodeURIComponent).join("/")}`;
      const r = await fetch(u, token ? { headers: { Accept: "application/vnd.github.raw+json", ...auth } } : {});
      if (!r.ok) throw new Error(`GET ${u}: ${r.status}`);
      out["/" + b.path.slice(prefix.length)] = decode(new Uint8Array(await r.arrayBuffer()));
      onProgress?.(++done, blobs.length);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
}

/** The fast bundler's entry: index.html's first module script, else src/main.ts. */
export function findEntry(files: { readText(p: string): string | undefined; read(p: string): unknown }): string {
  const html = files.readText("/index.html") ?? "";
  const m = /<script[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/.exec(html) ?? /<script[^>]*src=["']([^"']+)["'][^>]*type=["']module["']/.exec(html);
  if (m && !/^https?:/.test(m[1])) {
    const p = "/" + m[1].replace(/^\.?\//, "");
    if (files.read(p) !== undefined) return p;
  }
  for (const p of ["/src/main.ts", "/src/main.tsx", "/src/index.ts", "/src/main.js", "/src/index.js"]) if (files.read(p) !== undefined) return p;
  return "/src/main.ts";
}
