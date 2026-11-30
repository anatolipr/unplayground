// A WebSocket client (RFC 6455) over a raw byte stream to the guest
// (vm.connect(port)), bridged to a MessagePort. This is how the preview's
// Vite HMR socket reaches the guest's Vite: a service worker cannot carry
// WebSockets, so the preview's `new WebSocket(..., "vite-hmr")` is shimmed
// (see HMR_SHIM in dev-server.ts) to post to this page instead.
//
// Port protocol, both ways: { t: "open" } | { t: "msg", d } | { t: "send", d }
// | { t: "close", code? } | { t: "error", message }.

export type ByteSocket = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): void | Promise<void>;
};

const enc = new TextEncoder();
const dec = new TextDecoder();

function frame(opcode: number, payload: Uint8Array): Uint8Array {
  // Client frames are always masked.
  const n = payload.length;
  const head = n < 126 ? 2 : n < 65536 ? 4 : 10;
  const out = new Uint8Array(head + 4 + n);
  out[0] = 0x80 | opcode;
  if (n < 126) out[1] = 0x80 | n;
  else if (n < 65536) {
    out[1] = 0x80 | 126;
    new DataView(out.buffer).setUint16(2, n);
  } else {
    out[1] = 0x80 | 127;
    new DataView(out.buffer).setBigUint64(2, BigInt(n));
  }
  const mask = crypto.getRandomValues(new Uint8Array(4));
  out.set(mask, head);
  for (let i = 0; i < n; i++) out[head + 4 + i] = payload[i] ^ mask[i & 3];
  return out;
}

export async function tunnelWebSocket(
  connect: () => Promise<ByteSocket>,
  pathAndQuery: string,
  protocols: string[],
  port: MessagePort,
  host = "localhost",
) {
  const post = (m: object) => port.postMessage(m);
  let sock: ByteSocket;
  try {
    sock = await connect();
  } catch (e) {
    post({ t: "error", message: String(e) });
    post({ t: "close", code: 1006 });
    return;
  }
  const writer = sock.writable.getWriter();
  const reader = sock.readable.getReader();
  let closed = false;
  const shut = (code = 1000) => {
    if (closed) return;
    closed = true;
    post({ t: "close", code });
    void sock.close();
    port.close();
  };

  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  await writer.write(enc.encode(
    `GET ${pathAndQuery} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
    `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n` +
    (protocols.length ? `Sec-WebSocket-Protocol: ${protocols.join(", ")}\r\n` : "") + "\r\n",
  ));

  // Bytes not yet parsed.
  let buf = new Uint8Array(0);
  const more = async () => {
    const r = await reader.read();
    if (r.done) return false;
    const b = new Uint8Array(buf.length + r.value.length);
    b.set(buf);
    b.set(r.value, buf.length);
    buf = b;
    return true;
  };

  // The handshake response.
  let end = -1;
  while ((end = findCrlfCrlf(buf)) < 0) if (!(await more())) return shut(1006);
  const status = dec.decode(buf.subarray(0, end)).split("\r\n")[0];
  buf = buf.subarray(end + 4);
  if (!/^HTTP\/1\.1 101/.test(status)) {
    post({ t: "error", message: `handshake: ${status}` });
    return shut(1006);
  }
  post({ t: "open" });

  port.onmessage = (e: MessageEvent<{ t: string; d?: string; code?: number }>) => {
    if (closed) return;
    if (e.data.t === "send") void writer.write(frame(0x1, enc.encode(e.data.d ?? "")));
    else if (e.data.t === "close") {
      void writer.write(frame(0x8, new Uint8Array([0x03, 0xe8]))).catch(() => {});
      shut(e.data.code ?? 1000);
    }
  };

  // Frames from the server (unmasked).
  let message: Uint8Array[] = [];
  let messageOp = 0;
  for (;;) {
    while (buf.length < 2) if (!(await more())) return shut(1006);
    const op = buf[0] & 0x0f, fin = (buf[0] & 0x80) !== 0;
    let len = buf[1] & 0x7f, off = 2;
    if (len === 126) {
      while (buf.length < 4) if (!(await more())) return shut(1006);
      len = (buf[2] << 8) | buf[3];
      off = 4;
    } else if (len === 127) {
      while (buf.length < 10) if (!(await more())) return shut(1006);
      len = Number(new DataView(buf.buffer, buf.byteOffset + 2, 8).getBigUint64(0));
      off = 10;
    }
    while (buf.length < off + len) if (!(await more())) return shut(1006);
    const payload = buf.slice(off, off + len);
    buf = buf.subarray(off + len);
    if (op === 0x8) return shut(payload.length >= 2 ? (payload[0] << 8) | payload[1] : 1000);
    if (op === 0x9) { await writer.write(frame(0xa, payload)); continue; }
    if (op === 0xa) continue;
    if (op !== 0) messageOp = op;
    message.push(payload);
    if (!fin) continue;
    const all = new Uint8Array(message.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of message) { all.set(p, o); o += p.length; }
    message = [];
    post({ t: "msg", d: messageOp === 0x1 ? dec.decode(all) : all });
  }
}

function findCrlfCrlf(b: Uint8Array): number {
  for (let i = 0; i + 3 < b.length; i++) if (b[i] === 13 && b[i + 1] === 10 && b[i + 2] === 13 && b[i + 3] === 10) return i;
  return -1;
}
