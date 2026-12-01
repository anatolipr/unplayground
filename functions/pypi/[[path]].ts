// Cloudflare Pages Function: /pypi/simple/<name>/ serves pypi.org's simple
// index with CORS and with file links rewritten to http:// (the Linux VM's
// pip reaches files.pythonhosted.org through the page). See src/package-proxy.ts.
import { proxyPypi } from "../../src/package-proxy";

export const onRequest = async (ctx: { request: Request; params: { path?: string | string[] } }) => {
  if (ctx.request.method !== "GET") return new Response("GET only", { status: 405, headers: { "Access-Control-Allow-Origin": "*" } });
  return proxyPypi("/" + [ctx.params.path ?? []].flat().join("/") + (new URL(ctx.request.url).pathname.endsWith("/") ? "/" : ""), ctx.request.headers.get("Accept"));
};
