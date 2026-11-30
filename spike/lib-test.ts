// Tests dist-lib/ as a CDN module, from a page on another origin.
// Needs: node spike/static-cdn.ts dist-lib 5280; a page server on 5281; npm run wisp (for --linux).
//   node spike/lib-test.ts [--linux] [--browser firefox|webkit]
import { chromium, firefox, webkit } from "playwright";

const CDN = process.env.LIB_URL ?? "http://localhost:5280/unplayground.js";
const APP = "http://localhost:5281/index.html";
const which = process.argv.includes("--browser") ? process.argv[process.argv.indexOf("--browser") + 1] : "chrome";
const b = which === "firefox" ? await firefox.launch() : which === "webkit" ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
const page = await b.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", e.message));
await page.goto(APP);
console.log(`browser ${which}; page origin ${new URL(APP).origin}; module from ${new URL(CDN).origin}`);

const r = await page.evaluate(async (CDN) => {
  const out: Record<string, unknown> = {};
  let t = performance.now();
  const up = await import(CDN);
  await up.init();
  out.version = up.VERSION;
  out.initMs = Math.round(performance.now() - t);

  t = performance.now();
  const src = `import { LitElement, html } from "https://cdn.jsdelivr.net/npm/lit@3/+esm";
import { customElement, property } from "https://cdn.jsdelivr.net/npm/lit@3/decorators.js/+esm";
@customElement("row-card") export class RowCard extends LitElement { @property() name: string = "db"; render() { return html\`<b>\${this.name}</b>\`; } }`;
  const tr = await up.transform(src, { path: "row-card.ts", tsconfig: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } } });
  out.transformMs = Math.round(performance.now() - t);
  out.transformKeepsCdnImport = tr.code.includes("https://cdn.jsdelivr.net/npm/lit@3/+esm");
  out.transformDecorators = tr.code.includes("__decorateClass");
  // Run the transformed module in this page.
  const url = URL.createObjectURL(new Blob([tr.code], { type: "text/javascript" }));
  await import(url);
  const el = document.createElement("row-card");
  el.setAttribute("name", "from a table row");
  document.body.append(el);
  await (el as any).updateComplete;
  out.transformRuns = el.shadowRoot?.textContent;

  try { await up.transform("const x: = 1", { path: "bad.ts" }); } catch (e) { out.transformError = String((e as Error).message).split("\n")[0]; }

  t = performance.now();
  const files = {
    "/index.html": '<!doctype html><link rel="stylesheet" href="/src/app.css"><script type="module" src="/src/main.ts"></script><x-app></x-app>',
    "/package.json": JSON.stringify({ dependencies: { lit: "^3.3.0" } }),
    "/tsconfig.json": '{ // comments are fine\n "compilerOptions": { "experimentalDecorators": true, "useDefineForClassFields": false, } }',
    "/src/app.css": "body { margin: 0 }",
    "/src/main.ts": `import { LitElement, html } from "lit"; import { customElement } from "lit/decorators.js"; import logo from "./logo.svg";
@customElement("x-app") class App extends LitElement { render() { return html\`<img src=\${logo}>ok\`; } }`,
    "/src/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>',
  };
  const bu = await up.bundle({ files, minify: true, sourcemap: false });
  out.bundleMs = Math.round(performance.now() - t);
  out.bundleOk = bu.ok;
  out.bundleFiles = Object.keys(bu.outputs);
  const bad = await up.bundle({ files: { "/src/main.ts": "import './missing';" } });
  out.bundleError = bad.ok ? "(none)" : bad.messages[0].split("\n")[0];
  return out;
}, CDN);
console.log(r);

if (process.argv.includes("--linux")) {
  page.on("console", (m) => { if (/npm|vite|built|error/i.test(m.text())) console.log("  [guest]", m.text().trim().slice(0, 160)); });
  const lr = await page.evaluate(async (CDN) => {
    const up = await import(CDN);
    const t0 = performance.now();
    const linux = await up.createLinux({
      // No wisp: npm goes through the built-in routes, Alpine through the module origin's /mirror.
      log: () => {},
      onOutput: (t: string) => t.trim() && console.log(t.trim().split("\n").pop()),
      files: {
        "/package.json": JSON.stringify({ type: "module", scripts: { build: "vite build" }, dependencies: { lit: "^3.3.0" }, devDependencies: { vite: "^8.0.0" } }),
        "/vite.config.js": 'export default { base: "./" };',
        "/index.html": '<!doctype html><script type="module" src="/main.js"></script>',
        "/main.js": 'import { html, render } from "lit"; render(html`<b>built in the browser</b>`, document.body);',
      },
    });
    const out: Record<string, unknown> = { bootMs: Math.round(linux.bootMs) };
    out.node = (await linux.run("node -e 'console.log(process.version, process.arch)'")).output.trim().split("\n").pop();
    let t = performance.now();
    out.install = (await linux.npmInstall()).exitCode;
    out.installS = Math.round((performance.now() - t) / 100) / 10;
    t = performance.now();
    out.build = (await linux.npmRun("build")).exitCode;
    out.buildS = Math.round((performance.now() - t) / 100) / 10;
    out.dist = Object.keys(linux.readFiles("/dist"));
    await linux.close();
    out.totalS = Math.round((performance.now() - t0) / 100) / 10;
    return out;
  }, CDN);
  console.log(lr);
}
await b.close();
