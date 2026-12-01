// Cloudflare Pages Function: /pypi-files/packages/<path> serves
// files.pythonhosted.org same-origin, so the page sees every header (a
// cross-origin response hides Content-Encoding). See src/package-proxy.ts.
import { proxyPypiFiles } from "../../src/package-proxy";

export const onRequest = async (ctx: { request: Request; params: { path?: string | string[] }; waitUntil(p: Promise<unknown>): void }) => {
  if (ctx.request.method !== "GET") return new Response("GET only", { status: 405 });
  const path = "/" + [ctx.params.path ?? []].flat().join("/");
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(new URL(ctx.request.url).origin + "/pypi-files" + path);
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await proxyPypiFiles(path);
  if (res.ok) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
};
