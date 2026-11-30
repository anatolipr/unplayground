// Per-project caching across page loads, in the IDE:
// visit 1 auto-installs, a reload finds node_modules and Node cached,
// another project gets its own cache, and switching back is instant.
import { chromium } from "playwright";
const BASE = process.env.IDE_URL ?? "http://localhost:5173/";
const b = await chromium.launch({ channel: "chrome" });
const ctx = await b.newContext();
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", e.message));
await page.addInitScript(() => {
  if (!localStorage.getItem("cache-test")) {
    localStorage.clear();
    localStorage.setItem("cache-test", "1");
  }
});
const log = () => page.locator("#log").innerText();
const waitLog = (re: RegExp, timeout = 300_000) =>
  page.waitForFunction((src) => new RegExp(src).test(document.querySelector("#log")?.textContent ?? ""), re.source, { timeout });
const visit = async (label: string, url: string, expect: RegExp) => {
  const t0 = Date.now();
  await page.goto(url);
  await waitLog(expect);
  const l = await log();
  console.log(`${label}: ${((Date.now() - t0) / 1000).toFixed(1)} s |`, l.match(/Linux up in [^\n]*/)?.[0], "|", l.match(/(✓|✗) npm install[^\n]*|✓ node_modules: cached[^\n]*/)?.[0]);
};
await visit("starter, first visit", BASE + "?p=starter", /npm install: exit \d+|node_modules: cached/);
await visit("starter, reload     ", BASE + "?p=starter", /npm install: exit \d+|node_modules: cached/);
const t0 = Date.now();
await page.click("text=npm run build");
await waitLog(/npm build: exit \d+/);
console.log(`npm run build after reload: ${((Date.now() - t0) / 1000).toFixed(1)} s |`, (await log()).match(/. npm build[^\n]*/)?.[0]);
// A second project: its own node_modules.
await page.evaluate(() => (window as any).ide.newProject({ template: "vanilla-ts", name: "Cache Two" }));
await page.waitForURL(/p=new-cache-two/);
await waitLog(/npm install: exit \d+|node_modules: cached/);
console.log("second project, first visit:", (await log()).match(/(✓|✗) npm install[^\n]*|node_modules: cached[^\n]*/)?.[0]);
await visit("back to starter      ", BASE + "?p=starter", /npm install: exit \d+|node_modules: cached/);
console.log("projects:", await page.evaluate(() => JSON.parse(localStorage.getItem("unkernel-ide.projects")!).map((p: any) => p.id).join(", ")));
const est = await page.evaluate(async () => (await navigator.storage.estimate()).usage);
console.log(`browser storage used: ${Math.round(est! / 1024 / 1024)} MB`);
await b.close();
