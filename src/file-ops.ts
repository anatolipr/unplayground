// File helpers for the tree: names, downloads, zips and uploads.
import { zipSync } from "fflate";
import type { FileData, ProjectFs } from "./project-fs";

export const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
export const dirName = (p: string) => p.slice(0, p.lastIndexOf("/")) || "";

/** "/src/a.ts" for a name typed relative to `dir` ("" is the root); rejects bad names. */
export function joinName(dir: string, name: string): string {
  const clean = name.trim().replace(/^\/+/, "");
  return (name.trim().startsWith("/") ? "" : dir) + "/" + clean;
}

export function checkName(name: string): string | undefined {
  if (!name.trim()) return "Type a name.";
  if (/(^|\/)\.\.?(\/|$)/.test(name)) return '"." and ".." are not allowed.';
  if (/[\\:*?"<>|]/.test(name)) return 'A name cannot contain \\ : * ? " < > |';
  return undefined;
}

/** "a.ts" -> "a copy.ts", "a copy.ts" -> "a copy 2.ts", for a path that does not exist yet. */
export function copyName(project: ProjectFs, path: string): string {
  const dir = dirName(path), base = baseName(path);
  const dot = base.lastIndexOf(".") > 0 ? base.lastIndexOf(".") : base.length;
  const stem = base.slice(0, dot).replace(/ copy( \d+)?$/, ""), ext = base.slice(dot);
  for (let i = 1; ; i++) {
    const p = `${dir}/${stem} copy${i > 1 ? " " + i : ""}${ext}`;
    if (project.read(p) === undefined && !project.isDir(p)) return p;
  }
}

function save(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const bytes = (d: FileData) => (typeof d === "string" ? new TextEncoder().encode(d) : d);

export function downloadFile(project: ProjectFs, path: string) {
  save(new Blob([bytes(project.read(path)!) as BlobPart]), baseName(path));
}

/** Zip a directory ("" = the whole project), without dist/. */
export function downloadZip(project: ProjectFs, dir: string, name: string) {
  const entries: Record<string, Uint8Array> = {};
  for (const [p, d] of project.files) {
    if (dir && !p.startsWith(dir + "/")) continue;
    if (!dir && p.startsWith("/dist/")) continue;
    entries[name + p.slice(dir.length)] = bytes(d);
  }
  save(new Blob([zipSync(entries) as BlobPart], { type: "application/zip" }), name + ".zip");
}

/** Text if it decodes as UTF-8, else bytes. */
export async function readUpload(f: File): Promise<FileData> {
  const b = new Uint8Array(await f.arrayBuffer());
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return b;
  }
}

export function pickFiles(accept = ""): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = accept;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.click();
  });
}
