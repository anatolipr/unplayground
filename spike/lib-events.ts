// Events, attachTerminal() and cancel in dist-lib/unplayground.js, from another origin.
// Needs static-cdn.ts on 5280 (dist-lib) and 5281 (any page), and npm run wisp.
import { chromium } from "playwright";
const CDN = "http://localhost:5280/unplayground.js";
const b = await chromium.launch({ channel: "chrome" });
const page = await b.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", e.message));
await page.goto("http://localhost:5281/index.html");
const r = await page.evaluate(async (CDN) => {
  const up = await import(CDN);
  const out: Record<string, unknown> = {};
  const bev: any[] = [];
  await up.bundle({ files: { "/package.json": '{"dependencies":{"lit":"^3.3.0"}}', "/src/main.ts": 'import { html } from "lit"; console.log(html);' }, onEvent: (e: any) => bev.push(e) });
  out.bundleEvents = bev.map((e) => e.type + (e.type === "fetch" ? (e.cached ? ":cached" : ":net") : "")).join(" ");

  const ev: any[] = [];
  const linux = await up.createLinux({ wisp: "ws://localhost:8090/", onEvent: (e: any) => ev.push(e), log: () => {}, files: { "/a.txt": "x" } });
  out.bootEvents = [...new Set(ev.map((e) => e.type))].join(",");
  const boots = ev.filter((e) => e.type === "boot").map((e) => e.stage);
  out.bootStages = [...new Set(boots)].join(">");
  const dl = ev.filter((e) => e.stage === "download");
  out.download = `${dl.length} events, last ${dl.at(-1)?.loaded}/${dl.at(-1)?.total} bytes`;

  const r1 = await linux.run("echo out; echo err >&2; exit 3");
  out.run = { exitCode: r1.exitCode, stdout: r1.stdout.trim(), stderr: r1.stderr.trim() };
  out.outputEvents = ev.filter((e) => e.type === "output").map((e) => `${e.stream}:${e.text.trim()}`).join(" | ");

  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 800);
  const r2 = await linux.run("sleep 30", { signal: ctrl.signal });
  out.abort = { aborted: r2.aborted, exitCode: r2.exitCode, ms: Math.round(r2.ms) };

  await linux.run("echo hello > /work/made-by-guest.txt");
  await new Promise((r) => setTimeout(r, 300));
  out.fileEvents = ev.filter((e) => e.type === "file").map((e) => `${e.change} ${e.path}`).join(", ");

  // A fake xterm: records what the shell prints, lets us type.
  let screen = "", type: (d: string) => void = () => {};
  const term = {
    cols: 80, rows: 24,
    write: (d: string | Uint8Array) => (screen += typeof d === "string" ? d : new TextDecoder().decode(d)),
    onData: (cb: (d: string) => void) => ((type = cb), { dispose() {} }),
  };
  const t = await linux.attachTerminal(term);
  await new Promise((r) => setTimeout(r, 500));
  type("echo TERM=$TERM; pwd; cat a.txt\r");
  await new Promise((r) => setTimeout(r, 800));
  out.terminal = screen.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").split(/\r?\n/).filter((l) => /TERM=|\/work$|^x$/.test(l.trim())).join(" | ");
  await t.detach();
  await linux.close();
  out.closed = ev.some((e) => e.type === "closed");
  return out;
}, CDN);
console.log(r);
await b.close();
