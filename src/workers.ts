// Request/response wrappers around the bundler and TypeScript workers.
import BundlerWorker from "./bundler.worker.ts?worker";
import TsWorker from "./ts.worker.ts?worker";
import type { BundleResult, Files } from "./bundler-core";
import type { DiagResult } from "./ts.worker";

function rpc<Req extends object, Res extends { id: number }>(w: Worker) {
  let next = 1;
  const waiting = new Map<number, (r: Res) => void>();
  w.onmessage = (e: MessageEvent<Res>) => {
    waiting.get(e.data.id)?.(e.data);
    waiting.delete(e.data.id);
  };
  return (req: Req) =>
    new Promise<Res>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      w.postMessage({ ...req, id });
    });
}

export const bundle = rpc<{ files: Files; entry: string }, BundleResult>(new BundlerWorker());
export const diagnose = rpc<{ files: Record<string, string>; tsconfig?: string }, DiagResult>(new TsWorker());
