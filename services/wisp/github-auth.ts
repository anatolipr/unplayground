// GitHub OAuth device-flow relay for the IDE's "Sign in with GitHub".
//
//   GET  /github/config         -> { enabled, scope }
//   POST /github/device/code    -> GitHub's device code response (user_code, verification_uri, ...)
//   POST /github/device/token   { device_code } -> GitHub's token response (access_token or error)
//
// Only the client ID is used (the device flow has no secret). The token goes
// straight back to the page and is not stored or logged here. Browser calls
// are accepted from loopback origins only, unless AUTH_ALLOW_ORIGINS lists more.
import type { IncomingMessage, ServerResponse } from "node:http";

const CLIENT_ID = process.env.GITHUB_CLIENT_ID ?? "";
const SCOPE = process.env.GITHUB_SCOPE ?? "repo";
const EXTRA_ORIGINS = (process.env.AUTH_ALLOW_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

function originAllowed(origin: string | undefined): origin is string {
  if (!origin) return false;
  if (EXTRA_ORIGINS.includes(origin)) return true;
  try {
    const h = new URL(origin).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  } catch {
    return false;
  }
}

async function body(req: IncomingMessage): Promise<Record<string, string>> {
  let s = "";
  for await (const c of req) s += c;
  try {
    return s ? JSON.parse(s) : {};
  } catch {
    return {};
  }
}

async function github(path: string, params: Record<string, string>) {
  const r = await fetch(`https://github.com${path}`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return { status: r.status, json: await r.json().catch(() => ({ error: `github answered ${r.status}` })) };
}

/** Handles /github/* and returns true, or returns false for other paths. */
export function handleGitHubAuth(req: IncomingMessage, res: ServerResponse): boolean {
  const url = new URL(req.url ?? "/", "http://x");
  if (!url.pathname.startsWith("/github/")) return false;
  const origin = req.headers.origin;
  if (!originAllowed(origin)) {
    res.writeHead(403, { "content-type": "text/plain" }).end("origin not allowed\n");
    return true;
  }
  const headers = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST",
    "Access-Control-Allow-Headers": "content-type",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  const send = (status: number, json: unknown) =>
    res.writeHead(status, { ...headers, "content-type": "application/json" }).end(JSON.stringify(json));
  if (req.method === "OPTIONS") {
    res.writeHead(204, headers).end();
    return true;
  }
  void (async () => {
    try {
      if (url.pathname === "/github/config") return send(200, { enabled: !!CLIENT_ID, scope: SCOPE });
      if (!CLIENT_ID) return send(501, { error: "GITHUB_CLIENT_ID is not set on the server" });
      if (req.method !== "POST") return send(405, { error: "POST only" });
      if (url.pathname === "/github/device/code") {
        const r = await github("/login/device/code", { client_id: CLIENT_ID, scope: SCOPE });
        return send(r.status, r.json);
      }
      if (url.pathname === "/github/device/token") {
        const { device_code } = await body(req);
        if (!device_code) return send(400, { error: "device_code missing" });
        const r = await github("/login/oauth/access_token", {
          client_id: CLIENT_ID,
          device_code,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        });
        return send(r.status, r.json);
      }
      send(404, { error: "unknown route" });
    } catch (e) {
      send(502, { error: String(e) });
    }
  })();
  return true;
}
