// A minimal Wisp v1 server for local development (TCP streams only).
//
//   node services/wisp/server.ts            # ws://localhost:8090/
//   PORT=9000 WISP_ALLOW=example.com,foo.org node services/wisp/server.ts
//
// Protocol (https://github.com/MercuryWorkshop/wisp-protocol, v1): every
// WebSocket message is one packet: type (u8), stream id (u32 LE), payload.
//   0x01 CONNECT  payload: stream type (u8, 1 = TCP), port (u16 LE), hostname
//   0x02 DATA     payload: bytes
//   0x03 CONTINUE payload: buffer remaining (u32 LE), in packets
//   0x04 CLOSE    payload: reason (u8)
// The server sends CONTINUE on stream 0 right after the handshake: that is
// the initial per-stream buffer the client may fill before waiting.
//
// Outbound connections are limited to an allowlist of hosts (exact names or
// subdomains of them). unkernel's wispBackend() sends host names, not
// addresses, so the check sees the real name.
import net from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

const PORT = Number(process.env.PORT ?? 8090);
const ALLOW = (process.env.WISP_ALLOW ?? "registry.npmjs.org,github.com,codeload.github.com,dl-cdn.alpinelinux.org")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const ALLOWED_PORTS = new Set([80, 443]);
const BUFFER = 128; // packets per stream

const CONNECT = 1, DATA = 2, CONTINUE = 3, CLOSE = 4;
const R_VOLUNTARY = 2, R_NETERR = 3, R_UNREACHABLE = 66, R_REFUSED = 68, R_BLOCKED = 72;

const allowed = (host: string) => {
  const h = host.toLowerCase().replace(/\.$/, "");
  return ALLOW.some((a) => h === a || h.endsWith("." + a));
};

function packet(type: number, id: number, payload?: Uint8Array): Buffer {
  const b = Buffer.alloc(5 + (payload?.length ?? 0));
  b[0] = type;
  b.writeUInt32LE(id, 1);
  if (payload) b.set(payload, 5);
  return b;
}
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

function serve(ws: WebSocket, remote: string) {
  const streams = new Map<number, { sock: net.Socket; received: number }>();
  const send = (b: Buffer) => ws.readyState === ws.OPEN && ws.send(b);
  const close = (id: number, reason: number) => {
    const st = streams.get(id);
    if (!st) return;
    streams.delete(id);
    st.sock.destroy();
    send(packet(CLOSE, id, Uint8Array.of(reason)));
  };

  send(packet(CONTINUE, 0, u32(BUFFER)));

  ws.on("message", (raw: Buffer) => {
    if (raw.length < 5) return;
    const type = raw[0], id = raw.readUInt32LE(1), body = raw.subarray(5);
    if (type === CONNECT) {
      const kind = body[0], port = body.readUInt16LE(1), host = body.subarray(3).toString();
      if (kind !== 1 || !allowed(host) || !ALLOWED_PORTS.has(port)) {
        console.log(`[wisp] ${remote} BLOCK ${kind === 1 ? "tcp" : "udp"} ${host}:${port}`);
        send(packet(CLOSE, id, Uint8Array.of(R_BLOCKED)));
        return;
      }
      console.log(`[wisp] ${remote} connect ${host}:${port} (#${id})`);
      const sock = net.connect({ host, port });
      streams.set(id, { sock, received: 0 });
      sock.on("data", (d) => {
        send(packet(DATA, id, d));
        // Respect the WebSocket's own buffer: pause the socket while it is full.
        if (ws.bufferedAmount > 1 << 22) {
          sock.pause();
          const wait = setInterval(() => {
            if (ws.bufferedAmount < 1 << 20 || ws.readyState !== ws.OPEN) { clearInterval(wait); sock.resume(); }
          }, 10);
        }
      });
      sock.on("end", () => close(id, R_VOLUNTARY));
      sock.on("error", (e: NodeJS.ErrnoException) =>
        close(id, e.code === "ECONNREFUSED" ? R_REFUSED : e.code === "ENOTFOUND" ? R_UNREACHABLE : R_NETERR));
      return;
    }
    const st = streams.get(id);
    if (!st) return;
    if (type === DATA) {
      st.sock.write(body);
      // Hand the client a fresh buffer every half buffer's worth of packets.
      if (++st.received >= BUFFER / 2) {
        st.received = 0;
        const ack = () => send(packet(CONTINUE, id, u32(BUFFER)));
        st.sock.writableNeedDrain ? st.sock.once("drain", ack) : ack();
      }
    } else if (type === CLOSE) {
      streams.delete(id);
      st.sock.end();
    }
  });
  ws.on("close", () => { for (const st of streams.values()) st.sock.destroy(); streams.clear(); });
}

const wss = new WebSocketServer({ port: PORT });
wss.on("connection", (ws, req) => serve(ws, req.socket.remoteAddress ?? "?"));
console.log(`[wisp] listening on ws://localhost:${PORT}/  allow: ${ALLOW.join(", ")}`);
