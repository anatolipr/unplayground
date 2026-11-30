// The bundler worker: esbuild-wasm off the UI thread (see bundler-core.ts).
// The ESM browser build: the package's "browser" entry is UMD.
import * as esbuild from "esbuild-wasm/esm/browser.js";
import wasmURL from "esbuild-wasm/esbuild.wasm?url";
import { bundleProject, type BundleRequest, type BundleResult } from "./bundler-core";

const ready = esbuild.initialize({ wasmURL, worker: false });

self.onmessage = async (e: MessageEvent<BundleRequest>) => {
  const { id, files, entry } = e.data;
  await ready;
  const r: BundleResult = { id, ...(await bundleProject(esbuild, files, entry)) };
  (self as unknown as Worker).postMessage(r);
};
