// Markdown preview (README.md and friends): marked renders the file, and the
// result goes into a sandboxed iframe (no scripts), so HTML inside an
// imported README cannot reach the IDE. Links open in a new tab.
import { marked } from "marked";
import { isDark } from "./theme";

export const isMarkdown = (path: string | undefined) => !!path && /\.(md|markdown)$/i.test(path);

export function markdownDoc(text: string): string {
  const body = marked.parse(text, { async: false, gfm: true }) as string;
  const dark = isDark();
  return `<!doctype html><meta charset="utf-8"><base target="_blank"><style>
    :root { color-scheme: ${dark ? "dark" : "light"}; }
    body { font: 15px/1.6 system-ui, sans-serif; margin: 0; padding: 20px 28px; max-width: 860px;
      background: ${dark ? "#282c34" : "#fff"}; color: ${dark ? "#dcdfe4" : "#1f2328"}; }
    a { color: ${dark ? "#61afef" : "#2f6feb"}; }
    code { font: 13px ui-monospace, Menlo, monospace; background: ${dark ? "#353a43" : "#eff1f3"}; padding: 1px 4px; border-radius: 4px; }
    pre { background: ${dark ? "#21252b" : "#f6f8fa"}; padding: 12px; border-radius: 6px; overflow: auto; }
    pre code { background: none; padding: 0; }
    table { border-collapse: collapse; } td, th { border: 1px solid ${dark ? "#353a43" : "#d4d7de"}; padding: 4px 10px; }
    img { max-width: 100%; } h1, h2 { border-bottom: 1px solid ${dark ? "#353a43" : "#d4d7de"}; padding-bottom: 4px; }
    blockquote { margin: 0; padding-left: 14px; border-left: 3px solid ${dark ? "#4b5263" : "#d0d7de"}; color: ${dark ? "#9aa1ad" : "#5b616e"}; }
  </style>${body}`;
}
