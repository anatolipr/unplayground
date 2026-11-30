// A tiny static server that behaves like the CDN (CORS, CORP, Range), for testing dist-lib/.
//   node spike/static-cdn.ts [dir] [port]
import { createReadStream, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";

const dir = path.resolve(process.argv[2] ?? "dist-lib");
const port = Number(process.argv[3] ?? 5280);
const TYPES: Record<string, string> = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".html": "text/html", ".md": "text/markdown", ".ts": "text/plain" };
http.createServer((req, res) => {
  const p = path.join(dir, decodeURIComponent(new URL(req.url!, "http://x").pathname));
  if (!p.startsWith(dir)) return res.writeHead(403).end();
  let st;
  try { st = statSync(p); } catch { return res.writeHead(404, { "Access-Control-Allow-Origin": "*" }).end("not found"); }
  if (st.isDirectory()) return res.writeHead(404).end();
  const h: Record<string, string> = {
    "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin", "Accept-Ranges": "bytes",
    "Access-Control-Allow-Headers": "range", "Access-Control-Expose-Headers": "content-length, content-range",
    "Content-Type": TYPES[path.extname(p)] ?? "application/octet-stream",
  };
  if (req.method === "OPTIONS") return res.writeHead(204, h).end();
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
  if (m) {
    const start = +m[1], end = m[2] ? +m[2] : st.size - 1;
    res.writeHead(206, { ...h, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": String(end - start + 1) });
    return createReadStream(p, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...h, "Content-Length": String(st.size) });
  createReadStream(p).pipe(res);
}).listen(port, () => console.log(`[cdn] ${dir} on http://localhost:${port}/`));
