// Runs the IDE's fast-path bundler (src/bundler-core.ts) in Node with
// esbuild-wasm on the template project, twice (cold, then with the esm.sh cache warm).
//   node spike/bundle-test.ts
import { readFileSync } from "node:fs";
import * as esbuild from "esbuild-wasm";
import { bundleProject } from "../src/bundler-core.ts";

const t = (p: string) => readFileSync(new URL("../template" + p, import.meta.url), "utf8");
const files: Record<string, string> = {};
for (const p of ["/index.html", "/package.json", "/tsconfig.json", "/src/main.ts", "/src/my-element.ts"]) files[p] = t(p);

await esbuild.initialize({});
for (const run of ["cold", "warm"]) {
  const r = await bundleProject(esbuild, files, "/src/main.ts");
  console.log(run, r.ok, `${r.ms.toFixed(0)} ms`, Object.keys(r.outputs), r.messages);
  if (run === "warm") console.log(r.outputs["/dist/index.html"]);
}
esbuild.stop();
