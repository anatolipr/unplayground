// Speed spike: boot unkernel (Alpine) in Node, mount the template project,
// and time apk/npm/tsc inside the guest.
//
//   node spike/node.mjs              # project and node_modules on the 9p mount
//   node spike/node.mjs --local-nm   # node_modules on the guest's root fs
//   node spike/node.mjs --wisp ws://localhost:8090/   # network through services/wisp
//
// The project is copied into a MemoryFs mounted at /work, so nothing on the
// host is touched. Pass --nodefs to mount template/ with nodeFs() instead
// (the guest then writes node_modules into template/).
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createKernel, directBackend, fetchDistro, MemoryFs, nodeFs, wispBackend } from "unkernel/node";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "template");
const useNodeFs = process.argv.includes("--nodefs");
// --local-nm: node_modules on the guest's own root fs (a symlink), not on the 9p mount.
const localNm = process.argv.includes("--local-nm");
// --wisp ws://localhost:8090/: the network through a Wisp proxy, as in the browser.
const wispAt = process.argv.indexOf("--wisp");
const wisp = wispAt > 0 ? process.argv[wispAt + 1] : undefined;

function treeOf(dir) {
  const out = {};
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = path.join(dir, name);
    out[name] = statSync(p).isDirectory() ? treeOf(p) : readFileSync(p);
  }
  return out;
}

const results = [];
const t = async (label, fn) => {
  const t0 = performance.now();
  const r = await fn();
  const ms = performance.now() - t0;
  results.push({ step: label, seconds: +(ms / 1000).toFixed(2), exit: r?.exitCode ?? "" });
  console.log(`\n== ${label}: ${(ms / 1000).toFixed(2)} s (exit ${r?.exitCode ?? "-"})`);
  if (r && typeof r === "object" && "exitCode" in r && r.exitCode !== 0) console.log(r.stdout.slice(-2000), r.stderr.slice(-2000));
  return r;
};

const distro = await t("fetchDistro(alpine)", () => fetchDistro("alpine"));
const work = useNodeFs ? nodeFs(root) : new MemoryFs(treeOf(root));
let changes = 0;
if (!useNodeFs) work.onChange(() => changes++);

const vm = await t("boot (createKernel)", () =>
  createKernel({
    distro,
    net: wisp ? wispBackend(wisp, { log: console.log }) : directBackend(),
    memoryMiB: 2048,
    mounts: { "/work": work },
    log: () => {},
  }),
);

// exec() waits for kwtty and the mounts.
await t("first exec (uname -m)", () => vm.exec("uname", ["-m"]));

const sh = (cmd, opts = {}) => vm.exec("sh", ["-lc", cmd], { cwd: "/work", ...opts });

// npm is in Alpine's community repository, which the image does not enable.
await vm.exec("sh", ["-c", "sed 's#/main$#/community#' /etc/apk/repositories | head -1 >> /etc/apk/repositories"], { user: "root" });
await t("apk add nodejs npm", () => vm.exec("apk", ["add", "--no-progress", "nodejs", "npm"], { user: "root" }));
await t("node --version", () => sh("node --version && npm --version"));
if (localNm) await sh("mkdir -p /home/user/nm && ln -sfn /home/user/nm /work/node_modules");
await t("npm install", () => sh("npm install --no-audit --no-fund --loglevel=error"));
await t("npm run build", () => sh("npm run build"));
await t("npx tsc --noEmit", () => sh("npx tsc --noEmit"));
await t("npm run build (2nd)", () => sh("npm run build"));

if (!useNodeFs) {
  console.log(`\nMemoryFs changes reported by onChange: ${changes}`);
  console.log("dist/:", work.exists("/dist") ? work.list("/dist").join(", ") : "(missing)");
}
console.table(results);

await vm.exec("poweroff", [], { user: "root" }).catch(() => {});
vm.stop?.();
process.exit(0);
