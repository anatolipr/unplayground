// Builds the library (src/lib) into dist-lib/ for a CDN:
//
//   dist-lib/
//     unplayground.js           the ES module (esbuild-wasm's JS bundled in)
//     unplayground.d.ts         types
//     esbuild.wasm              loaded by init()
//     vendor/unkernel/…         loaded by createLinux() (unkernel's dist, unchanged)
//     distros/alpine.erofs      the Alpine image, read with range requests
//     README.md, SKILL.md       docs for people and for LLMs
//     example.html              a page that uses all three APIs
//
// Upload the whole folder. Every file is found relative to unplayground.js.
import { cpSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const OUT = "dist-lib";

const copyAssets = (): Plugin => ({
  name: "unplayground-assets",
  apply: "build",
  closeBundle() {
    copyFileSync("node_modules/esbuild-wasm/esbuild.wasm", `${OUT}/esbuild.wasm`);
    cpSync("node_modules/unkernel/dist", `${OUT}/vendor/unkernel`, { recursive: true });
    copyFileSync("node_modules/unkernel/LICENSE", `${OUT}/vendor/unkernel/LICENSE`);
    copyFileSync("node_modules/unkernel/THIRD-PARTY.md", `${OUT}/vendor/unkernel/THIRD-PARTY.md`);
    mkdirSync(`${OUT}/distros`, { recursive: true });
    copyFileSync("public/distros/alpine.erofs", `${OUT}/distros/alpine.erofs`);
    for (const f of ["README.md", "SKILL.md", "example.html", "unplayground.d.ts", "_headers"]) copyFileSync(`lib/${f}`, `${OUT}/${f}`);
  },
});

export default defineConfig({
  publicDir: false,
  define: { __UNPLAYGROUND_VERSION__: JSON.stringify(pkg.version) },
  plugins: [copyAssets()],
  build: {
    outDir: OUT,
    emptyOutDir: true,
    target: "es2022",
    minify: true,
    lib: { entry: "src/lib/index.ts", formats: ["es"], fileName: () => "unplayground.js" },
  },
});
