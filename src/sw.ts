/// <reference lib="webworker" />
// Preview service worker: answers /preview/* by asking the IDE page.
// It keeps no state: for every request it posts the path to the IDE page (a
// window client that is not the preview itself) over a MessageChannel, and
// the page answers from dist/ in the project, or from the guest's Vite dev
// server. So the worker always sees the current project and survives being
// restarted.
declare const self: ServiceWorkerGlobalScope;

export type SwRequest = { type: "preview-fetch"; path: string; method: string; headers: [string, string][]; body?: ArrayBuffer };
export type SwResponse = { status: number; headers: [string, string][]; body: ArrayBuffer | string | null };

const PREFIX = "/preview/";

self.addEventListener("install", () => void self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

async function ask(req: SwRequest): Promise<SwResponse> {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const ide = all.find((c) => !new URL(c.url).pathname.startsWith(PREFIX));
  if (!ide) return { status: 503, headers: [["content-type", "text/plain"]], body: "the IDE page is not open" };
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    // The guest's Vite can take a while on a first request (dependency pre-bundling).
    const timer = setTimeout(() => resolve({ status: 504, headers: [["content-type", "text/plain"]], body: "the IDE page did not answer" }), 120_000);
    ch.port1.onmessage = (e: MessageEvent<SwResponse>) => {
      clearTimeout(timer);
      resolve(e.data);
    };
    ide.postMessage(req, [ch.port2]);
  });
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(PREFIX)) return;
  e.respondWith((async () => {
    const body = e.request.method === "GET" || e.request.method === "HEAD" ? undefined : await e.request.arrayBuffer();
    const r = await ask({ type: "preview-fetch", path: url.pathname + url.search, method: e.request.method, headers: [...e.request.headers], body });
    const headers = new Headers(r.headers);
    // The IDE page is cross-origin isolated, so the framed preview must be too.
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    headers.set("Cache-Control", "no-store");
    headers.delete("content-encoding");
    headers.delete("content-length");
    const nullBody = r.status === 204 || r.status === 304 || (r.status >= 300 && r.status < 400 && headers.has("location"));
    return new Response(nullBody ? null : r.body, { status: r.status, headers });
  })());
});
