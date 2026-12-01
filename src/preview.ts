// The page's side of the preview service worker (sw.ts): answers
// /preview/* from dist/ in the project, or proxies to the guest's Vite.
import type { ProjectFs } from "./project-fs";
import type { SwRequest, SwResponse } from "./sw";

const TYPES: Record<string, string> = {
  html: "text/html", js: "text/javascript", mjs: "text/javascript", css: "text/css",
  json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", ico: "image/x-icon", wasm: "application/wasm", txt: "text/plain",
  map: "application/json", woff2: "font/woff2", woff: "font/woff",
};

/**
 * A popped-out preview (a top-level tab, not the iframe) reloads when the
 * IDE reloads its preview (BroadcastChannel "unkernel-ide-preview").
 */
export const POPOUT_RELOAD = `<script>if (top === self) new BroadcastChannel("unkernel-ide-preview").onmessage = (e) => e.data === "reload" && location.reload();</script>`;

/**
 * Inside the IDE's iframe, the preview reports to the IDE: its console
 * (log, info, warn, error, debug), uncaught errors and rejections, and its
 * address after each navigation (also pushState), for the Console tab and
 * the address bar. Messages: { __preview: "console" | "nav", level, text }.
 */
export const PREVIEW_HOOK = `<script>(() => {
  if (parent === self) return;
  const fmt = (a) => { try { return typeof a === "string" ? a : a instanceof Error ? (a.stack || String(a)) : JSON.stringify(a); } catch { return String(a); } };
  const send = (kind, level, args) => { try { parent.postMessage({ __preview: kind, level, text: args.map(fmt).join(" ") }, location.origin); } catch {} };
  for (const l of ["log", "info", "warn", "error", "debug"]) { const o = console[l]; console[l] = (...a) => { send("console", l, a); return o.apply(console, a); }; }
  addEventListener("error", (e) => send("console", "error", [e.message + (e.filename ? " (" + e.filename.replace(location.origin, "") + ":" + e.lineno + ")" : "")]));
  addEventListener("unhandledrejection", (e) => send("console", "error", ["Uncaught (in promise)", e.reason]));
  const nav = () => send("nav", "", [location.pathname + location.search + location.hash]);
  for (const m of ["pushState", "replaceState"]) { const o = history[m]; history[m] = function (...a) { const r = o.apply(this, a); nav(); return r; }; }
  addEventListener("popstate", nav);
  addEventListener("hashchange", nav);
  nav();
})();</script>`;

const atHead = (html: string, s: string) => (/<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + s) : s + html);

/** dist/ pages: the pop-out reload and the IDE hook, first thing in <head>. */
export function withPopOutReload(html: string): string {
  return atHead(html, POPOUT_RELOAD + PREVIEW_HOOK);
}

export type PreviewSource = { fetch(pathAndQuery: string, req: SwRequest): Promise<Response> } | undefined;

export function servePreview(project: ProjectFs, source: () => PreviewSource) {
  navigator.serviceWorker.addEventListener("message", async (e: MessageEvent<SwRequest>) => {
    if (e.data?.type !== "preview-fetch") return;
    const reply = (r: SwResponse, transfer: Transferable[] = []) => e.ports[0].postMessage(r, transfer);
    const dev = source();
    if (dev) {
      try {
        const res = await dev.fetch(e.data.path, e.data);
        let body = await res.arrayBuffer();
        const headers = [...res.headers];
        // The app's own pages get the IDE hook too (console, address bar).
        if (/text\/html/i.test(res.headers.get("content-type") ?? "") && res.status < 300) {
          body = new TextEncoder().encode(atHead(new TextDecoder().decode(body), PREVIEW_HOOK)).buffer as ArrayBuffer;
          for (const h of headers) if (h[0].toLowerCase() === "content-length") h[1] = String(body.byteLength);
        }
        reply({ status: res.status, headers, body }, [body]);
      } catch (err) {
        reply({ status: 502, headers: [["content-type", "text/plain"]], body: `guest dev server: ${(err as Error).message}` });
      }
      return;
    }
    let rel = decodeURIComponent(new URL(e.data.path, location.origin).pathname.slice("/preview/".length));
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    const data = project.read("/dist/" + rel);
    if (data === undefined) {
      reply({ status: 404, headers: [["content-type", "text/plain"]], body: `not in dist/: ${rel}\nRun "Bundle (fast)" or "npm run build", or start the app's server (Python, Java).` });
      return;
    }
    const type = TYPES[rel.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
    let body: string | ArrayBuffer = typeof data === "string" ? data : data.slice().buffer;
    if (type === "text/html" && typeof body === "string") body = withPopOutReload(body);
    reply({ status: 200, headers: [["content-type", type]], body }, typeof body === "string" ? [] : [body]);
  });
  navigator.serviceWorker.startMessages();
}

/** Visible text of a document, including open shadow roots (for get_preview_text). */
export function deepText(doc: Document | undefined | null): string {
  if (!doc?.body) return "";
  const out: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = n.textContent?.trim();
      if (t) out.push(t);
      return;
    }
    // No instanceof: the preview's nodes belong to the iframe's realm.
    if (n.nodeType === Node.ELEMENT_NODE) {
      const el = n as Element;
      if (/^(SCRIPT|STYLE|TEMPLATE)$/.test(el.tagName)) return;
      if (el.shadowRoot) el.shadowRoot.childNodes.forEach(walk);
    }
    n.childNodes.forEach(walk);
  };
  walk(doc.body);
  return out.join("\n");
}
