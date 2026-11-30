// Copies the Alpine image into public/distros/ so the browser can read it
// with range requests. unkernel's fetchDistro() downloads it once (checked
// against the release's SHA-256) into ~/.cache/unkernel.
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { fetchDistro } from "unkernel/node";

const out = new URL("../public/distros/alpine.erofs", import.meta.url);
const src = await fetchDistro("alpine");
if (!existsSync(out) || statSync(out).size !== statSync(src).size) {
  mkdirSync(new URL(".", out), { recursive: true });
  copyFileSync(src, out);
  console.log(`[fetch-distro] ${src} -> public/distros/alpine.erofs`);
}
