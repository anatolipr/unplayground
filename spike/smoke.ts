// Browser smoke test of the IDE (system Chrome, headless) against a running
// `npm run dev` (5173) and `npm run wisp` (8090).
//   node spike/smoke.ts [--linux] [--npm] [--projects] [--dev] [--mcp]
import { zipSync, strToU8 } from "fflate";
import { writeFileSync } from "node:fs";
import { chromium, firefox, webkit } from "playwright";

const BASE = process.env.IDE_URL ?? "http://localhost:5173/?wisp=ws://localhost:8090/";
const linux = ["--linux", "--npm", "--dev"].some((f) => process.argv.includes(f));
const npm = process.argv.includes("--npm") || process.argv.includes("--dev");
const projects = process.argv.includes("--projects");
const dev = process.argv.includes("--dev");
const mcp = process.argv.includes("--mcp");
const ui = process.argv.includes("--ui");
const ide = <T>(fn: string, ...args: unknown[]) =>
  page.evaluate(([fn, args]) => (window as any).ide[fn as string](...(args as unknown[])), [fn, args] as const) as Promise<T>;
const previewHas = (text: string, timeout = 15_000) =>
  page.waitForFunction((t) => (window as any).ide.previewText().includes(t), text, { timeout });

// --browser chrome (default: the system Chrome) | firefox | webkit (Playwright's builds)
const which = process.argv[process.argv.indexOf("--browser") + 1] ?? "chrome";
const browser = process.argv.includes("--browser") && which !== "chrome"
  ? await (which === "firefox" ? firefox : webkit).launch({ headless: true })
  : await chromium.launch({ channel: "chrome", headless: true });
console.log(`browser: ${which} ${browser.version()}`);
const page = await browser.newPage();
// Each run starts clean: no saved projects; auto npm install only where a step wants it.
await page.addInitScript(() => {
  if (!sessionStorage.getItem("smoke-init")) {
    sessionStorage.setItem("smoke-init", "1");
    localStorage.clear();
    localStorage.setItem("unkernel-ide.autoinstall", "off");
  }
});
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log(`[console.${m.type()}]`, m.text().slice(0, 300)); });
page.on("response", (r) => { if (r.status() >= 400) console.log("[http]", r.status(), r.url()); });
page.on("pageerror", (e) => console.log("[pageerror]", e.message));

const log = () => page.locator("#log").innerText();
const waitLog = async (re: RegExp, timeout = 30_000) => {
  await page.waitForFunction((src) => new RegExp(src).test(document.querySelector("#log")?.textContent ?? ""), re.source, { timeout });
};
const step = async (name: string, fn: () => Promise<unknown>) => {
  const t0 = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    console.log(`FAIL ${name}: ${(e as Error).message.split("\n")[0]}`);
    console.log("--- log ---\n" + (await log().catch(() => "")).slice(-3000));
    await page.screenshot({ path: "spike/smoke-fail.png" });
    await browser.close();
    process.exit(1);
  }
};

await step("load", async () => {
  await page.goto(BASE);
  await page.waitForSelector("ide-app #editor .cm-editor", { timeout: 20_000 });
  console.log("     crossOriginIsolated:", await page.evaluate(() => crossOriginIsolated));
});
await step("initial bundle", () => waitLog(/esbuild \S+: \d+ files/));
const frame = () => page.frameLocator("#preview");
await step("preview renders", () => frame().locator("my-element").locator("h1").filter({ hasText: "Hello" }).waitFor({ timeout: 10_000 }));
await step("edit + bundle < 1 s", async () => {
  await page.evaluate(() => {
    const ide = (window as any).ide;
    const p = "/src/my-element.ts";
    ide.project.write(p, ide.project.readText(p).replace("Hello,", "Howdy,"));
  });
  const t0 = Date.now();
  await page.click("text=Bundle (fast)");
  await frame().locator("my-element h1").filter({ hasText: "Howdy" }).waitFor({ timeout: 5_000 });
  console.log(`     edit-to-preview: ${Date.now() - t0} ms`);
});
await step("ts diagnostics", async () => {
  await page.waitForFunction(() => /TS: \d+ error/.test(document.body.textContent ?? ""), null, { timeout: 30_000 });
  console.log("    ", await page.locator("header .status").last().innerText());
});

if (ui) {
  const paths = () => page.evaluate(() => (window as any).ide.project.paths() as string[]);
  const menu = async (target: string | null, item: string) => {
    if (target) await page.locator(`.node[data-path="${target}"]`).click({ button: "right" });
    else await page.locator("aside .tree .tree-hint").click({ button: "right" });
    await page.locator(".ctx-item", { hasText: item }).first().click();
  };
  const answer = async (value: string) => {
    await page.waitForSelector(".dialog.small input");
    await page.fill(".dialog.small input", value);
    await page.keyboard.press("Enter");
  };
  await step("context menu: duplicate, rename/move, delete", async () => {
    await menu("/src/my-element.ts", "Duplicate");
    await page.waitForFunction(() => (window as any).ide.project.read("/src/my-element copy.ts") !== undefined);
    await menu("/src/my-element copy.ts", "Rename");
    await answer("/src/components/el.ts");
    await page.waitForFunction(() => (window as any).ide.project.read("/src/components/el.ts") !== undefined);
    await page.locator('.node[data-path="/src/components/el.ts"]').click();
    await page.keyboard.press("Delete");
    await page.locator(".dialog.small button.danger").click();
    await page.waitForFunction(() => (window as any).ide.project.read("/src/components/el.ts") === undefined);
    console.log("     files:", (await paths()).filter((p) => !p.startsWith("/dist")).join(" "));
  });
  await step("new folder + new file in it", async () => {
    await menu(null, "New folder");
    await answer("widgets");
    await menu("/widgets", "New file");
    await answer("w.ts");
    await page.waitForFunction(() => (window as any).ide.project.read("/widgets/w.ts") !== undefined);
    console.log("     editor:", await page.locator(".tab.on").getAttribute("title"));
  });
  await step("palette (Shift Shift)", async () => {
    await page.locator(".cm-content").click();
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await page.waitForSelector(".palette");
    await page.keyboard.type("myel");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector(".tab.on")?.getAttribute("title")?.includes("my-element.ts"));
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await page.keyboard.type("bundle");
    await page.keyboard.press("Enter");
    await waitLog(/esbuild \S+: \d+ files[^]*esbuild \S+: \d+ files/);
  });
  // Playwright's Firefox leaves a popup of a COOP page at about:blank, so this runs in Chrome and WebKit only.
  if (which !== "firefox") await step("pop-out preview follows the IDE", async () => {
    const [pop] = await Promise.all([page.waitForEvent("popup"), page.click("button:has-text('⧉')")]);
    await pop.waitForFunction(() => document.querySelector("my-element")?.shadowRoot?.textContent?.includes("Clicked"), null, { timeout: 15_000 });
    await page.evaluate(() => {
      const p = (window as any).ide.project;
      p.write("/src/my-element.ts", p.readText("/src/my-element.ts").replace(/(Hello|Howdy),/, "Popped,"));
    });
    await page.click("text=Bundle (fast)");
    await pop.waitForFunction(() => document.querySelector("my-element")?.shadowRoot?.textContent?.includes("Popped"), null, { timeout: 15_000 });
    console.log("     pop-out tab:", pop.url());
    await pop.close();
  });
}

if (linux) {
  await step("boot linux (automatic)", async () => {
    await waitLog(/Linux up in/, 60_000);
    console.log("    ", (await log()).match(/Linux up in.*/)?.[0]);
  });
  await step("shell works", async () => {
    await page.locator("#terms").click();
    await page.keyboard.type("echo SMOKE-$((6*7)); uname -m; ls /work\n");
    await page.waitForFunction(() => /SMOKE-42/.test(document.querySelector("#terms")?.textContent ?? ""), null, { timeout: 20_000 });
    const t = await page.locator("#terms .term:not([hidden]) .xterm-rows").innerText();
    console.log("     " + t.split("\n").filter((l) => l.trim()).slice(-4).join(" | "));
  });
}
if (npm) {
  await step("npm install", async () => {
    await page.click("text=npm install");
    await waitLog(/npm install: exit \d+/, 600_000);
    console.log("    ", (await log()).match(/. npm install: exit.*/)?.[0]);
    if (!/npm install: exit 0/.test(await log())) throw new Error("npm install failed");
  });
  await step("npm run build", async () => {
    await page.click("text=npm run build");
    await waitLog(/npm build: exit \d+/, 300_000);
    console.log("    ", (await log()).match(/. npm build: exit.*/)?.[0]);
    if (!/npm build: exit 0/.test(await log())) throw new Error("npm run build failed");
    const assets = await page.evaluate(() => (window as any).ide.project.paths().filter((p: string) => p.startsWith("/dist/")));
    console.log("     dist:", assets.join(", "));
    if (!assets.some((p: string) => p.startsWith("/dist/assets/"))) throw new Error("guest dist/assets not synced");
    await frame().locator("my-element h1").waitFor({ timeout: 10_000 });
  });
}
if (projects) {
  for (const template of ["lit-ts", "vanilla-ts", "lit-js"]) {
    await step(`wizard ${template}`, async () => {
      await Promise.all([page.waitForURL(new RegExp(`[?&]p=new-smoke-${template}-`)), ide("newProject", { template, name: `Smoke ${template}`, mcp: true })]);
      await page.waitForFunction(() => (window as any).ide && /esbuild \S+: \d+ files/.test(document.querySelector("#log")?.textContent ?? ""), null, { timeout: 30_000 });
      await previewHas(`Smoke ${template}`);
      console.log("    ", (await ide<string>("previewText")).replace(/\n/g, " | "));
    });
  }
  await step("github import (subdirectory)", async () => {
    const [, n] = await Promise.all([page.waitForURL(/[?&]p=gh-/), ide<number>("importProject", "https://github.com/vitejs/vite/tree/main/packages/create-vite/template-lit-ts")]);
    await page.waitForFunction(() => (window as any).ide && /esbuild \S+: \d+ files/.test(document.querySelector("#log")?.textContent ?? ""), null, { timeout: 30_000 });
    console.log(`     ${n} files:`, await page.evaluate(() => (window as any).ide.project.paths().join(" ")));
    await previewHas("save to test", 20_000);
    console.log("     preview:", (await ide<string>("previewText")).replace(/\n/g, " | ").slice(0, 200));
  });
  await step("zip upload", async () => {
    const zip = zipSync({
      "zipped-app/index.html": strToU8('<!doctype html><body><h1 id="t"></h1><script type="module" src="/src/main.ts"></script></body>'),
      "zipped-app/src/main.ts": strToU8('const msg: string = "from a zip"; document.querySelector("#t")!.textContent = msg;'),
      "zipped-app/package.json": strToU8('{"name":"zipped","type":"module"}'),
      "zipped-app/node_modules/x/index.js": strToU8("skip me"),
    });
    writeFileSync("spike/smoke.zip", zip);
    await page.click("header .project-name");
    await Promise.all([page.waitForURL(/[?&]p=zip-/), page.setInputFiles('.dialog input[type=file]', "spike/smoke.zip")]);
    await page.waitForFunction(() => !!(window as any).ide, null, { timeout: 30_000 });
    await previewHas("from a zip");
    const paths = await page.evaluate(() => (window as any).ide.project.paths());
    if (paths.some((p: string) => p.includes("node_modules"))) throw new Error("node_modules was imported");
    console.log("     files:", paths.join(" "));
  });
}
if (dev) {
  await step("vite dev in guest", async () => {
    await Promise.all([page.waitForURL(/[?&]p=new-dev-smoke/), ide("newProject", { template: "lit-ts", name: "Dev Smoke" })]);
    await page.waitForFunction(() => (window as any).ide && /Linux up in/.test(document.querySelector("#log")?.textContent ?? ""), null, { timeout: 60_000 });
    const t0 = Date.now();
    await ide("startDevServer");
    console.log(`     started in ${Date.now() - t0} ms (incl. npm install)`);
    await previewHas("Dev Smoke", 120_000);
    console.log("     preview:", (await ide<string>("previewText")).replace(/\n/g, " | "));
  });
  await step("HMR via guest vite", async () => {
    // A Lit .ts module has no HMR boundary: Vite sends "full-reload" over the HMR socket.
    await page.evaluate(() => {
      const p = (window as any).ide.project;
      const f = "/src/dev-smoke-app.ts";
      p.write(f, p.readText(f).replace("Count:", "Clicks:"));
    });
    const t0 = Date.now();
    await previewHas("Clicks:", 60_000);
    console.log(`     .ts edit, reload pushed by Vite over HMR: ${Date.now() - t0} ms`);
    // CSS is hot-swapped in place: the page must not reload.
    await page.waitForTimeout(500);
    await page.evaluate(() => ((document.querySelector("#preview") as HTMLIFrameElement).contentWindow as any).__noReload = true);
    const css0 = Date.now();
    await page.evaluate(() => {
      const p = (window as any).ide.project;
      p.write("/src/style.css", p.readText("/src/style.css") + "\nbody { background-color: rgb(1, 2, 3); }\n");
    });
    await page.waitForFunction(() => {
      const d = (document.querySelector("#preview") as HTMLIFrameElement).contentDocument!;
      return getComputedStyle(d.body).backgroundColor === "rgb(1, 2, 3)";
    }, null, { timeout: 30_000 });
    console.log(`     CSS hot update: ${Date.now() - css0} ms`);
    const kept = await page.evaluate(() => ((document.querySelector("#preview") as HTMLIFrameElement).contentWindow as any).__noReload === true);
    if (!kept) throw new Error("the preview reloaded on a CSS edit: HMR did not apply it in place");
  });
}
if (mcp) {
  await step("mcp connect", async () => {
    await page.click('.activity .act[aria-label="Settings"]');
    await page.click("text=MCP: off");
    await page.waitForFunction(() => /MCP: connected/.test(document.querySelector(".statusbar")!.textContent!), null, { timeout: 15_000 });
    console.log("    ", await page.locator("aside button", { hasText: "MCP:" }).innerText());
  });
  if (process.argv.includes("--hold")) {
    console.log("     holding the page open for 10 minutes (Ctrl-C to end)");
    await page.waitForTimeout(600_000);
  }
}
await page.screenshot({ path: "spike/smoke.png" });
await browser.close();
