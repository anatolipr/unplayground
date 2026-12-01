// Format document: Prettier in the page (its standalone build). The parser
// follows the file name; only that parser's plugins are loaded, on first use.
// A project's .prettierrc / .prettierrc.json (JSON) applies.
import type { Plugin } from "prettier";

type Parser = { parser: string; plugins: () => Promise<Plugin[]> };

const estree = () => import("prettier/plugins/estree").then((m) => m.default as Plugin);
const PARSERS: [RegExp, Parser][] = [
  [/\.(ts|tsx|mts|cts)$/, { parser: "typescript", plugins: async () => [await import("prettier/plugins/typescript").then((m) => m.default as Plugin), await estree()] }],
  [/\.(js|jsx|mjs|cjs)$/, { parser: "babel", plugins: async () => [await import("prettier/plugins/babel").then((m) => m.default as Plugin), await estree()] }],
  [/\.(json|jsonc)$/, { parser: "json", plugins: async () => [await import("prettier/plugins/babel").then((m) => m.default as Plugin), await estree()] }],
  [/\.(css|scss|less)$/, { parser: "css", plugins: async () => [await import("prettier/plugins/postcss").then((m) => m.default as Plugin)] }],
  [/\.html?$/, { parser: "html", plugins: async () => [
    await import("prettier/plugins/html").then((m) => m.default as Plugin),
    await import("prettier/plugins/postcss").then((m) => m.default as Plugin),
    await import("prettier/plugins/babel").then((m) => m.default as Plugin),
    await estree(),
  ] }],
  [/\.(md|markdown)$/, { parser: "markdown", plugins: async () => [await import("prettier/plugins/markdown").then((m) => m.default as Plugin)] }],
  [/\.ya?ml$/, { parser: "yaml", plugins: async () => [await import("prettier/plugins/yaml").then((m) => m.default as Plugin)] }],
];

const parserFor = (path: string) => PARSERS.find(([re]) => re.test(path))?.[1];

/** Can Prettier format this file? (Not Java or Python: no formatter in the page for them.) */
export function canFormat(path: string | undefined): boolean {
  return !!path && !!parserFor(path);
}

/** The formatted text. Throws Prettier's syntax error when the file does not parse. */
export async function formatText(path: string, text: string, prettierrc?: string): Promise<string> {
  const p = parserFor(path);
  if (!p) throw new Error(`no formatter for ${path}`);
  const [prettier, plugins] = await Promise.all([import("prettier/standalone"), p.plugins()]);
  let config: Record<string, unknown> = {};
  try {
    config = prettierrc ? JSON.parse(prettierrc) : {};
  } catch {
    // Not JSON (YAML or JS config): Prettier's defaults.
  }
  return prettier.format(text, { ...config, parser: p.parser, plugins, filepath: path });
}
