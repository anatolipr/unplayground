// Cloudflare Pages Function: /mirror/<path> serves dl-cdn.alpinelinux.org/<path>
// with CORS, for the Linux VM's apk (see src/guest-scripts.ts, USE_HTTP_SOURCES).
// Only Alpine package paths are allowed, GET only, cached at the edge.
const ALLOWED = /^\/alpine\/(v\d+\.\d+|edge)\/(main|community)\/(aarch64|noarch)\/[\w.+~-]+$/;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

export const onRequest = async (ctx: { request: Request; params: { path?: string | string[] }; waitUntil(p: Promise<unknown>): void }) => {
  const { request } = ctx;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, "Access-Control-Allow-Methods": "GET, HEAD" } });
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("GET only", { status: 405, headers: CORS });
  const path = "/" + [ctx.params.path ?? []].flat().join("/");
  if (!ALLOWED.test(path)) return new Response("not an Alpine package path", { status: 403, headers: CORS });

  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(new URL(request.url).origin + "/mirror" + path);
  let res = await cache.match(key);
  if (!res) {
    const up = await fetch("https://dl-cdn.alpinelinux.org" + path, { cf: { cacheTtl: 3600, cacheEverything: true } } as RequestInit);
    if (!up.ok) return new Response(`upstream ${up.status}`, { status: up.status, headers: CORS });
    res = new Response(up.body, {
      headers: {
        "Content-Type": up.headers.get("Content-Type") ?? "application/octet-stream",
        "Cache-Control": path.endsWith("APKINDEX.tar.gz") ? "public, max-age=600" : "public, max-age=86400",
      },
    });
    ctx.waitUntil(cache.put(key, res.clone()));
  }
  const out = new Response(request.method === "HEAD" ? null : res.body, res);
  for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
  return out;
};
