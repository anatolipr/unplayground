// Shared by the Pages Functions that serve distro images (/distros/*, /lib/<version>/distros/*) with HTTP Range support.
// unkernel reads the Alpine image lazily with Range requests, and Pages'
// static asset serving answers them with the whole file (200). This reads
// the asset once per isolate (4 MB) and answers ranges from memory.
export type Ctx = { request: Request; env: { ASSETS: { fetch(r: Request | string): Promise<Response> } } };

const images = new Map<string, Promise<ArrayBuffer>>();

export const serveImage = async ({ request, env }: Ctx) => {
  const url = new URL(request.url);
  if (!/\/distros\/[\w.-]+\.(erofs|ext4)$/.test(url.pathname)) return env.ASSETS.fetch(request);
  let image = images.get(url.pathname);
  if (!image) {
    image = env.ASSETS.fetch(url.origin + url.pathname).then((r) => {
      if (!r.ok) throw new Error(`asset ${r.status}`);
      return r.arrayBuffer();
    });
    images.set(url.pathname, image);
    image.catch(() => images.delete(url.pathname));
  }
  let buf: ArrayBuffer;
  try {
    buf = await image;
  } catch {
    return new Response("not found", { status: 404 });
  }
  const headers = {
    "Content-Type": "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=86400",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
  };
  const m = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("Range") ?? "");
  if (!m) return new Response(buf, { headers: { ...headers, "Content-Length": String(buf.byteLength) } });
  const start = Number(m[1]);
  const end = Math.min(m[2] ? Number(m[2]) : buf.byteLength - 1, buf.byteLength - 1);
  if (start > end || start >= buf.byteLength) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${buf.byteLength}` } });
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${buf.byteLength}`, "Content-Length": String(end - start + 1) },
  });
};

export const serveImageHead = async (ctx: Ctx) => {
  const r = await serveImage({ ...ctx, request: new Request(ctx.request.url) });
  return new Response(null, { status: r.status, headers: r.headers });
};

export const imageOptions = () =>
  new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Range", "Access-Control-Allow-Methods": "GET, HEAD" } });
