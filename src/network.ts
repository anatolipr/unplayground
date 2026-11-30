// The Linux VM's network: a Wisp proxy (services/wisp) on the user's
// machine, because a page cannot open raw TCP connections. Chosen in this
// order: ?wisp=URL, the one saved in the Network dialog, or the default
// local proxy if it answers.

export const DEFAULT_WISP = "ws://localhost:8090/";
const KEY = "unkernel-ide.wisp";

/** True if a Wisp server answers at `url` (it sends CONTINUE, packet type 3, first). */
export function probeWisp(url: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      return resolve(false);
    }
    ws.binaryType = "arraybuffer";
    const done = (ok: boolean) => {
      clearTimeout(timer);
      ws.onmessage = ws.onerror = ws.onclose = null;
      ws.close();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    ws.onmessage = (e) => done(e.data instanceof ArrayBuffer && new Uint8Array(e.data)[0] === 3);
    ws.onerror = () => done(false);
    ws.onclose = () => done(false);
  });
}

export function savedWisp(): string | undefined {
  return localStorage.getItem(KEY) ?? undefined;
}

export function saveWisp(url: string | undefined) {
  if (url) localStorage.setItem(KEY, url);
  else localStorage.removeItem(KEY);
}

/** The proxy to use at startup, or undefined for no network. */
export async function resolveWisp(): Promise<{ url?: string; source: "url" | "saved" | "detected" | "none" }> {
  const param = new URLSearchParams(location.search).get("wisp");
  if (param) return { url: param, source: "url" };
  const saved = savedWisp();
  if (saved) return { url: saved, source: "saved" };
  if (await probeWisp(DEFAULT_WISP, 800)) return { url: DEFAULT_WISP, source: "detected" };
  return { source: "none" };
}
