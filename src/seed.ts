// The starter project: the files of template/ (the same ones spike/node.mjs uses).
import indexHtml from "../template/index.html?raw";
import packageJson from "../template/package.json?raw";
import tsconfig from "../template/tsconfig.json?raw";
import viteConfig from "../template/vite.config.ts?raw";
import main from "../template/src/main.ts?raw";
import myElement from "../template/src/my-element.ts?raw";

export const seed: Record<string, string> = {
  "/index.html": indexHtml,
  "/package.json": packageJson,
  "/tsconfig.json": tsconfig,
  "/vite.config.ts": viteConfig,
  "/src/main.ts": main,
  "/src/my-element.ts": myElement,
};
