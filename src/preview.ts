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

export function withPopOutReload(html: string): string {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + POPOUT_RELOAD) : POPOUT_RELOAD + html;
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
        const body = await res.arrayBuffer();
        reply({ status: res.status, headers: [...res.headers], body }, [body]);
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
