// The terminal panel's tabs: one xterm.js per shell, all in one container,
// only the active one shown. The IDE connects each to a pty in the guest.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { onTheme } from "../theme";

// xterm.js colours for light and dark (One Dark / One Light).
const THEMES = {
  dark: {
    background: "#1e2127", foreground: "#dcdfe4", cursor: "#61afef", selectionBackground: "#3e4451",
    black: "#1e2127", red: "#e06c75", green: "#98c379", yellow: "#e5c07b", blue: "#61afef", magenta: "#c678dd", cyan: "#56b6c2", white: "#dcdfe4",
    brightBlack: "#5c6370", brightRed: "#e06c75", brightGreen: "#98c379", brightYellow: "#e5c07b", brightBlue: "#61afef", brightMagenta: "#c678dd", brightCyan: "#56b6c2", brightWhite: "#ffffff",
  },
  light: {
    background: "#ffffff", foreground: "#383a42", cursor: "#526fff", selectionBackground: "#d6e2fb",
    black: "#383a42", red: "#e45649", green: "#50a14f", yellow: "#986801", blue: "#4078f2", magenta: "#a626a4", cyan: "#0184bc", white: "#a0a1a7",
    brightBlack: "#696c77", brightRed: "#e45649", brightGreen: "#50a14f", brightYellow: "#986801", brightBlue: "#4078f2", brightMagenta: "#a626a4", brightCyan: "#0184bc", brightWhite: "#383a42",
  },
};

export type TermTab = {
  id: number;
  label: string;
  term: Terminal;
  fit: FitAddon;
  el: HTMLElement;
  /** Keystrokes go here (the pty, once it exists). */
  write?: (data: string) => void;
  resize?: (cols: number, rows: number) => void;
  dispose?: () => void;
};

export class Terminals {
  tabs: TermTab[] = [];
  active = 0;
  #next = 1;
  #dark = false;

  constructor(readonly container: HTMLElement, readonly onChange: () => void) {
    onTheme((dark) => {
      this.#dark = dark;
      for (const t of this.tabs) t.term.options.theme = dark ? THEMES.dark : THEMES.light;
    });
    new ResizeObserver(() => this.fit()).observe(container);
  }

  add(label?: string): TermTab {
    const id = this.#next++;
    const el = document.createElement("div");
    el.className = "term";
    this.container.append(el);
    const term = new Terminal({ fontSize: 13, fontFamily: "ui-monospace, Menlo, monospace", theme: this.#dark ? THEMES.dark : THEMES.light });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    const tab: TermTab = { id, label: label ?? `Terminal ${id}`, term, fit, el };
    term.onData((d) => tab.write?.(d));
    this.tabs.push(tab);
    this.show(id);
    return tab;
  }

  get current(): TermTab | undefined {
    return this.tabs.find((t) => t.id === this.active);
  }

  show(id: number) {
    this.active = id;
    for (const t of this.tabs) t.el.hidden = t.id !== id;
    this.fit();
    this.current?.term.focus();
    this.onChange();
  }

  close(id: number) {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [t] = this.tabs.splice(i, 1);
    t.dispose?.();
    t.term.dispose();
    t.el.remove();
    if (this.active === id && this.tabs.length) this.show(this.tabs[Math.max(0, i - 1)].id);
    else this.onChange();
  }

  fit() {
    const t = this.current;
    if (!t || !t.el.offsetParent) return;
    t.fit.fit();
    t.resize?.(t.term.cols, t.term.rows);
  }
}
