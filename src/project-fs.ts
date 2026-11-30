// The project's file system: one Map of path to contents, the source of
// truth for the editor, the bundler, the preview and the Linux guest.
// Paths are absolute ("/src/main.ts"). It is saved to OPFS as one JSON file.

export type FileData = string | Uint8Array;
export type FsEvent = { type: "write" | "delete"; path: string; origin: string };

const OPFS_FILE = "project.json";

export class ProjectFs extends EventTarget {
  readonly files = new Map<string, FileData>();
  #saveTimer: ReturnType<typeof setTimeout> | undefined;

  read(path: string): FileData | undefined {
    return this.files.get(path);
  }

  readText(path: string): string | undefined {
    const d = this.files.get(path);
    return d === undefined ? undefined : typeof d === "string" ? d : new TextDecoder().decode(d);
  }

  /** `origin` lets a listener skip its own writes (e.g. "guest" or "editor"). */
  write(path: string, data: FileData, origin = "host") {
    const old = this.files.get(path);
    if (old === data) return;
    this.files.set(path, data);
    this.#emit({ type: "write", path, origin });
  }

  delete(path: string, origin = "host") {
    // A directory path deletes everything below it.
    const prefix = path.endsWith("/") ? path : path + "/";
    for (const p of [...this.files.keys()]) {
      if (p === path || p.startsWith(prefix)) {
        this.files.delete(p);
        this.#emit({ type: "delete", path: p, origin });
      }
    }
  }

  paths(): string[] {
    return [...this.files.keys()].sort();
  }

  #emit(e: FsEvent) {
    this.dispatchEvent(new CustomEvent<FsEvent>("change", { detail: e }));
    this.#scheduleSave();
  }

  onChange(fn: (e: FsEvent) => void): () => void {
    const h = (e: Event) => fn((e as CustomEvent<FsEvent>).detail);
    this.addEventListener("change", h);
    return () => this.removeEventListener("change", h);
  }

  // --- OPFS persistence ---------------------------------------------------

  #scheduleSave() {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => void this.save(), 400);
  }

  async save() {
    const out: Record<string, { t?: string; b?: string }> = {};
    for (const [p, d] of this.files) out[p] = typeof d === "string" ? { t: d } : { b: toBase64(d) };
    const dir = await navigator.storage.getDirectory();
    const fh = await dir.getFileHandle(OPFS_FILE, { create: true });
    const w = await fh.createWritable();
    await w.write(JSON.stringify(out));
    await w.close();
  }

  /** Load the saved project; false if there is none. */
  async load(): Promise<boolean> {
    try {
      const dir = await navigator.storage.getDirectory();
      const fh = await dir.getFileHandle(OPFS_FILE);
      const json = JSON.parse(await (await fh.getFile()).text()) as Record<string, { t?: string; b?: string }>;
      for (const [p, v] of Object.entries(json)) this.files.set(p, v.t ?? fromBase64(v.b ?? ""));
      return this.files.size > 0;
    } catch {
      return false;
    }
  }

  async reset(seed: Record<string, FileData>) {
    this.delete("/");
    for (const [p, d] of Object.entries(seed)) this.write(p, d, "seed");
    await this.save();
  }
}

function toBase64(u8: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
