// Request/response wrappers around the bundler and TypeScript workers.
import BundlerWorker from "./bundler.worker.ts?worker";
import TsWorker from "./ts.worker.ts?worker";
import type { BundleResult, Files } from "./bundler-core";
import type { DiagResult, InfoRequest, InfoResult } from "./ts.worker";

/** One id counter and one onmessage per worker: requests of any kind share them. */
function rpc(w: Worker) {
  let next = 1;
  const waiting = new Map<number, (r: unknown) => void>();
  w.onmessage = (e: MessageEvent<{ id: number }>) => {
    waiting.get(e.data.id)?.(e.data);
    waiting.delete(e.data.id);
  };
  return <Res>(req: object) =>
    new Promise<Res>((resolve) => {
      const id = next++;
      waiting.set(id, resolve as (r: unknown) => void);
      w.postMessage({ ...req, id });
    });
}

const bundler = rpc(new BundlerWorker());
const ts = rpc(new TsWorker());

export const bundle = (req: { files: Files; entry: string }) => bundler<BundleResult>(req);
export const diagnose = (req: { files: Record<string, string>; tsconfig?: string }) => ts<DiagResult>(req);
/** Completions or quick info from the same LanguageService as the diagnostics. */
export const tsInfo = (req: Omit<InfoRequest, "id">) => ts<InfoResult>(req);
