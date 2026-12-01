// Cloudflare Pages Function: /initializr/<path> serves start.spring.io's
// project metadata and starter.zip with CORS, for the IDE's "Generate"
// dialog (start.spring.io sends no CORS headers). See src/package-proxy.ts.
import { proxyInitializr } from "../../src/package-proxy";

export const onRequest = async (ctx: { request: Request; params: { path?: string | string[] } }) => {
  if (ctx.request.method !== "GET") return new Response("GET only", { status: 405, headers: { "Access-Control-Allow-Origin": "*" } });
  const u = new URL(ctx.request.url);
  return proxyInitializr("/" + [ctx.params.path ?? []].flat().join("/") + u.search, ctx.request.headers.get("Accept"));
};
