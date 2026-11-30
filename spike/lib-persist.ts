// createLinux({ persist: true }) twice in one browser profile: the second
// visit should find Node installed and node_modules kept.
import { chromium } from "playwright";
const CDN = "http://localhost:5280/unplayground.js";
const ctx = await chromium.launchPersistentContext("", { channel: "chrome" });
let lock: string | undefined;
for (const visit of [1, 2, 3]) {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await page.goto("http://localhost:5281/index.html");
  const r = await page.evaluate(async ([CDN, lock]) => {
    const up = await import(CDN);
    const t0 = performance.now();
    const linux = await up.createLinux({
      persist: true, projectId: "demo", wisp: "ws://localhost:8090/", log: () => {},
      files: {
        "/package.json": JSON.stringify({ type: "module", scripts: { build: "vite build" }, dependencies: { lit: "^3.3.0" }, devDependencies: { vite: "^8.0.0" } }),
        "/vite.config.js": 'export default { base: "./" };',
        "/index.html": '<!doctype html><script type="module" src="/main.js"></script>',
        "/main.js": 'import { html, render } from "lit"; render(html`<b>hi</b>`, document.body);',
        ...(lock ? { "/package-lock.json": lock } : {}),
      },
    });
    const out: Record<string, unknown> = { bootMs: Math.round(linux.bootMs), nodeInstalled: (await linux.vm.exec("apk", ["info", "-e", "nodejs"])).exitCode === 0 };
    let t = performance.now();
    out.install = (await linux.npmInstall()).exitCode;
    out.installS = Math.round((performance.now() - t) / 100) / 10;
    t = performance.now();
    out.build = (await linux.npmRun("build")).exitCode;
    out.buildS = Math.round((performance.now() - t) / 100) / 10;
    out.dist = Object.keys(linux.readFiles("/dist")).length;
    out.withLock = !!lock;
    out.lock = linux.fs.exists("/package-lock.json") ? linux.fs.readText("/package-lock.json") : undefined;
    await linux.close();
    out.totalS = Math.round((performance.now() - t0) / 100) / 10;
    return out;
  }, [CDN, lock] as const);
  if (visit === 2) lock = r.lock as string;
  delete r.lock;
  console.log(`visit ${visit}:`, JSON.stringify(r));
  await page.close();
}
await ctx.close();
