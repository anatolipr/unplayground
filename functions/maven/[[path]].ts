// Cloudflare Pages Function: /maven/maven2/<path> serves Maven Central with
// CORS, for the Linux VM's Maven (repo.maven.apache.org sends no CORS
// headers). Cached at the edge. See src/package-proxy.ts.
import { proxyMaven } from "../../src/package-proxy";

export const onRequest = async (ctx: { request: Request; params: { path?: string | string[] }; waitUntil(p: Promise<unknown>): void }) => {
  if (ctx.request.method !== "GET") return new Response("GET only", { status: 405, headers: { "Access-Control-Allow-Origin": "*" } });
  const path = "/" + [ctx.params.path ?? []].flat().join("/");
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(new URL(ctx.request.url).origin + "/maven" + path);
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await proxyMaven(path);
  if (res.ok) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
};
