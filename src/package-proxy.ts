// Same-origin package proxies for the Linux VM's pip and Maven, shared by
// the Vite dev server (vite.config.ts) and the Cloudflare Pages Functions
// (functions/pypi, functions/maven). No imports, so both can use it.
//
// The guest asks plain-HTTP hosts (http://pypi.org, http://repo.maven.apache.org)
// and the page answers with fetch() (unkernel net "routes", see
// guest-scripts.ts). That needs CORS:
// - files.pythonhosted.org sends CORS headers, so the page fetches it directly.
// - pypi.org/simple sends CORS too, but its pages link to https:// files,
//   which the guest cannot reach without a proxy. /pypi/ rewrites those
//   links to http://, so they come back through the route.
// - repo.maven.apache.org sends no CORS headers: /maven/ fetches it.

/** PyPI simple-index pages (PEP 503 HTML and PEP 691 JSON). */
export const PYPI_ALLOWED = /^\/simple\/([\w.-]+\/?)?$/;
/** Maven Central artifact and metadata paths. */
export const MAVEN_ALLOWED = /^\/maven2\/(?!.*\.\.)[\w.+~/-]+$/;

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

function plain(status: number, text: string): Response {
  return new Response(text, { status, headers: { ...CORS, "Content-Type": "text/plain" } });
}

/** GET /pypi/simple/<name>/ from pypi.org, with file links rewritten to http://. */
export async function proxyPypi(path: string, accept?: string | null): Promise<Response> {
  if (!PYPI_ALLOWED.test(path)) return plain(403, "not a PyPI simple-index path");
  const up = await fetch("https://pypi.org" + path, { headers: accept ? { Accept: accept } : {} }).catch(() => undefined);
  if (!up) return plain(502, "pypi.org did not answer");
  if (!up.ok) return plain(up.status, `pypi.org: ${up.status}`);
  const body = (await up.text()).replaceAll("https://files.pythonhosted.org/", "http://files.pythonhosted.org/");
  return new Response(body, {
    headers: { ...CORS, "Content-Type": up.headers.get("Content-Type") ?? "text/html", "Cache-Control": "public, max-age=600" },
  });
}

/** GET /maven/maven2/<path> from repo.maven.apache.org. */
export async function proxyMaven(path: string): Promise<Response> {
  if (!MAVEN_ALLOWED.test(path)) return plain(403, "not a Maven Central path");
  const up = await fetch("https://repo.maven.apache.org" + path).catch(() => undefined);
  if (!up) return plain(502, "repo.maven.apache.org did not answer");
  if (!up.ok) return plain(up.status, `repo.maven.apache.org: ${up.status}`);
  const meta = /maven-metadata\.xml(\.\w+)?$/.test(path);
  return new Response(up.body, {
    headers: {
      ...CORS,
      "Content-Type": up.headers.get("Content-Type") ?? "application/octet-stream",
      "Cache-Control": meta ? "public, max-age=600" : "public, max-age=86400",
    },
  });
}

/**
 * Spring Initializr (start.spring.io) sends no CORS headers: /initializr/
 * fetches its project metadata and generated zips for the IDE's
 * "Generate" dialog (src/generators.ts).
 */
export const INITIALIZR_ALLOWED = /^\/(metadata\/client|starter\.zip)$/;

/** GET /initializr/<path>?<query> from start.spring.io. */
export async function proxyInitializr(pathAndQuery: string, accept?: string | null): Promise<Response> {
  const u = new URL(pathAndQuery, "https://start.spring.io");
  if (!INITIALIZR_ALLOWED.test(u.pathname)) return plain(403, "not a Spring Initializr path");
  const up = await fetch("https://start.spring.io" + u.pathname + u.search, { headers: accept ? { Accept: accept } : {} }).catch(() => undefined);
  if (!up) return plain(502, "start.spring.io did not answer");
  if (!up.ok) return plain(up.status, `start.spring.io: ${up.status} ${(await up.text().catch(() => "")).slice(0, 500)}`);
  return new Response(up.body, {
    headers: { ...CORS, "Content-Type": up.headers.get("Content-Type") ?? "application/octet-stream", "Cache-Control": "no-store" },
  });
}
