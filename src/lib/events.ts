// What the library reports while it works, for a host app to show: a
// status line, a log panel, a progress list, a terminal.

export type UnplaygroundEvent =
  // createLinux()
  | { type: "boot"; stage: string; loaded?: number; total?: number } // stages: compile, download (loaded/total bytes of the kernel), compiled, memory, instantiate, start
  | { type: "ready"; bootMs: number; persistent: boolean }
  | { type: "phase"; phase: "node-install" | "npm-install" | "npm-run" | "idle"; detail?: string }
  | { type: "command-start"; id: number; command: string; root: boolean }
  | { type: "output"; id: number; stream: "stdout" | "stderr"; text: string }
  | { type: "command-end"; id: number; command: string; exitCode: number; ms: number; aborted: boolean }
  | { type: "file"; change: string; path: string; to?: string } // what the guest changed in /work
  | { type: "log"; message: string } // unkernel host diagnostics ("[net] …")
  | { type: "closed" }
  // bundle()
  | { type: "bundle-start"; entry: string; files: number }
  | { type: "fetch"; url: string; cached: boolean; ms: number; bytes: number } // an npm/URL import
  | { type: "bundle-end"; ok: boolean; ms: number; outputs: number; messages: string[] };

export type EventListener = (e: UnplaygroundEvent) => void;

/** A small event hub: on() returns the unsubscribe function. */
export class Events {
  #listeners = new Set<EventListener>();
  constructor(first?: EventListener) {
    if (first) this.#listeners.add(first);
  }
  on(fn: EventListener): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }
  emit(e: UnplaygroundEvent) {
    for (const fn of this.#listeners) {
      try {
        fn(e);
      } catch (err) {
        console.error("unplayground event listener failed:", err);
      }
    }
  }
}

/** The parts of an xterm.js Terminal (or anything like it) that attachTerminal() uses. */
export interface TerminalLike {
  readonly cols: number;
  readonly rows: number;
  write(data: string | Uint8Array): void;
  onData(cb: (data: string) => void): { dispose(): void };
  onResize?(cb: (size: { cols: number; rows: number }) => void): { dispose(): void };
}
