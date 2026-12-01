// File-type badges for the tree and the editor tabs: a short label in the
// language's colour (no icon font or images).
import { html } from "lit";

const ICONS: [RegExp, string, string][] = [
  [/\.(ts|mts|cts)$/, "TS", "#3178c6"],
  [/\.tsx$/, "TSX", "#3178c6"],
  [/\.(js|mjs|cjs)$/, "JS", "#c9a400"],
  [/\.jsx$/, "JSX", "#c9a400"],
  [/\.json$/, "{}", "#c9a400"],
  [/\.(css|scss|less)$/, "#", "#a259c4"],
  [/\.html?$/, "<>", "#e34c26"],
  [/\.(md|markdown)$/, "M↓", "#4f8fd6"],
  [/\.py$/, "PY", "#3572a5"],
  [/\.(java|kt)$/, "J", "#e76f00"],
  [/\.(gradle|kts)$/, "G", "#02a88a"],
  [/(^|\/)pom\.xml$/, "M", "#c71a36"],
  [/\.(xml|svg)$/, "<>", "#8a8f99"],
  [/\.(ya?ml|toml|properties|ini)$/, "⚙", "#8a8f99"],
  [/\.(png|jpe?g|gif|webp|ico)$/, "▣", "#2a9d8f"],
  [/(^|\/)(Dockerfile|Makefile)$/, "⚙", "#8a8f99"],
  [/\.(sh|bash)$/, "$", "#4eaa25"],
  [/\.txt$/, "≡", "#8a8f99"],
];

export function fileIcon(path: string) {
  const hit = ICONS.find(([re]) => re.test(path));
  const [label, color] = hit ? [hit[1], hit[2]] : ["·", "#8a8f99"];
  return html`<span class="ficon" style="--c:${color}" aria-hidden="true">${label}</span>`;
}
