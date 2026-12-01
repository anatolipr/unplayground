// Search across the project's text files (the Search panel, Cmd/Ctrl-Shift-F).
import type { FileData } from "./project-fs";

export type SearchOptions = { regex: boolean; caseSensitive: boolean; wholeWord: boolean };
/** One match: 1-based line, 0-based column, the line's text. */
export type SearchHit = { path: string; line: number; col: number; len: number; text: string };

/** Build output and caches: not searched. */
const SKIP = /^\/(dist|node_modules|target|build|out|\.git|\.gradle)\//;

/** The query as a global RegExp, or an error message. */
export function searchPattern(q: string, o: SearchOptions): RegExp | string {
  if (!q) return "";
  let src = o.regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (o.wholeWord) src = `\\b${src}\\b`;
  try {
    return new RegExp(src, o.caseSensitive ? "g" : "gi");
  } catch (e) {
    return (e as Error).message;
  }
}

export function searchFiles(files: Iterable<[string, FileData]>, re: RegExp, limit = 1000): { hits: SearchHit[]; truncated: boolean } {
  const hits: SearchHit[] = [];
  const sorted = [...files].filter(([p, d]) => typeof d === "string" && !SKIP.test(p)).sort(([a], [b]) => a.localeCompare(b));
  for (const [path, data] of sorted) {
    const lines = (data as string).split("\n");
    for (let i = 0; i < lines.length; i++) {
      re.lastIndex = 0;
      for (let m = re.exec(lines[i]); m; m = re.exec(lines[i])) {
        hits.push({ path, line: i + 1, col: m.index, len: m[0].length, text: lines[i] });
        if (hits.length >= limit) return { hits, truncated: true };
        if (!m[0].length) re.lastIndex++;
      }
    }
  }
  return { hits, truncated: false };
}
