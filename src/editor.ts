// CodeMirror 6: one EditorView, one EditorState per open file (keeps undo).
import { basicSetup } from "codemirror";
import { Compartment, EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, hoverTooltip, keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { javascript } from "@codemirror/lang-javascript";
import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import { python } from "@codemirror/lang-python";
import { java } from "@codemirror/lang-java";
import { xml } from "@codemirror/lang-xml";
import { css } from "@codemirror/lang-css";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { isDark, onTheme } from "./theme";

function language(path: string): Extension {
  if (/\.(ts|tsx|mts)$/.test(path)) return javascript({ typescript: true, jsx: path.endsWith("x") });
  if (/\.(js|jsx|mjs)$/.test(path)) return javascript({ jsx: path.endsWith("x") });
  if (path.endsWith(".html")) return html();
  if (path.endsWith(".json")) return json();
  if (/\.pyi?$/.test(path)) return python();
  if (/\.(java|kt)$/.test(path)) return java();
  if (/\.(xml|xsd|svg)$/.test(path)) return xml();
  if (path.endsWith(".css")) return css();
  return [];
}

/** Files the TypeScript worker knows: completions and hover come from it. */
export const TS_FILE = /\.(tsx?|mts)$/;

// The editor follows the IDE's light/dark setting (src/theme.ts).
const themeFor = (dark: boolean): Extension =>
  dark
    ? [oneDark, EditorView.theme({ "&": { backgroundColor: "var(--editor-bg)" }, ".cm-gutters": { backgroundColor: "var(--editor-bg)" } }, { dark: true })]
    : EditorView.theme({ "&": { backgroundColor: "var(--editor-bg)" }, ".cm-gutters": { backgroundColor: "var(--panel)", color: "var(--dim)", borderRight: "1px solid var(--line)" } });

export type Completion = { label: string; kind: string; detail?: string; sortText?: string };
export type EditorHooks = {
  onChange: (path: string, text: string) => void;
  onSave: () => void;
  /** Shift-Alt-F. */
  onFormat?: () => void;
  /** TypeScript completions at `pos` (the worker's). */
  complete?: (path: string, text: string, pos: number) => Promise<{ from: number; items: Completion[] } | undefined>;
  /** TypeScript quick info at `pos`. */
  hover?: (path: string, text: string, pos: number) => Promise<{ from: number; to: number; text: string; doc?: string } | undefined>;
};

/** CodeMirror's completion icons by TypeScript's ScriptElementKind. */
const KIND: Record<string, string> = {
  method: "method", function: "function", "local function": "function", constructor: "class", class: "class", "local class": "class",
  interface: "interface", type: "type", enum: "enum", "enum member": "enum", var: "variable", let: "variable", const: "constant",
  "local var": "variable", parameter: "variable", property: "property", getter: "property", setter: "property", module: "namespace", keyword: "keyword",
};

export class Editor {
  readonly view: EditorView;
  path: string | undefined;
  #states = new Map<string, EditorState>();
  #theme = new Compartment();
  /** Set while replace() applies an outside change: not echoed back through onChange. */
  #external = false;

  constructor(parent: HTMLElement, readonly hooks: EditorHooks) {
    this.view = new EditorView({ parent });
    onTheme((dark) => this.view.dispatch({ effects: this.#theme.reconfigure(themeFor(dark)) }));
  }

  #tsExtensions(path: string): Extension {
    if (!TS_FILE.test(path)) return [];
    const { complete, hover } = this.hooks;
    const source = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
      const word = ctx.matchBefore(/[\w$]*/);
      const afterDot = /\.\s*$/.test(ctx.state.sliceDoc(Math.max(0, ctx.pos - 2), ctx.pos));
      if (!ctx.explicit && !afterDot && (!word || word.from === word.to)) return null;
      const r = await complete?.(path, ctx.state.doc.toString(), ctx.pos);
      if (!r || ctx.aborted) return null;
      return {
        from: word?.from ?? ctx.pos,
        options: r.items.slice(0, 300).map((c) => ({ label: c.label, type: KIND[c.kind] ?? "text", detail: c.detail, boost: c.sortText ? -Number(c.sortText.replace(/\D/g, "") || 0) : 0 })),
        validFor: /^[\w$]*$/,
      };
    };
    return [
      autocompletion({ override: [source] }),
      hoverTooltip(async (view, pos) => {
        const r = await hover?.(path, view.state.doc.toString(), pos);
        if (!r) return null;
        return {
          pos: r.from, end: r.to, above: true,
          create: () => {
            const dom = document.createElement("div");
            dom.className = "cm-ts-hover";
            const code = document.createElement("pre");
            code.textContent = r.text;
            dom.append(code);
            if (r.doc) {
              const p = document.createElement("div");
              p.textContent = r.doc;
              dom.append(p);
            }
            return { dom };
          },
        };
      }),
    ];
  }

  #make(path: string, text: string): EditorState {
    return EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        keymap.of([
          indentWithTab,
          { key: "Mod-s", preventDefault: true, run: () => (this.hooks.onSave(), true) },
          { key: "Shift-Alt-f", preventDefault: true, run: () => (this.hooks.onFormat?.(), true) },
        ]),
        language(path),
        this.#tsExtensions(path),
        this.#theme.of(themeFor(isDark())),
        lintGutter(),
        EditorView.theme({ "&": { height: "100%" }, ".cm-scroller": { fontFamily: "ui-monospace, Menlo, monospace" } }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !this.#external) this.hooks.onChange(path, u.state.doc.toString());
        }),
      ],
    });
  }

  open(path: string, text: string) {
    if (this.path) this.#states.set(this.path, this.view.state);
    this.path = path;
    const saved = this.#states.get(path);
    this.view.setState(saved && saved.doc.toString() === text ? saved : this.#make(path, text));
    // A kept state may have the other theme.
    this.view.dispatch({ effects: this.#theme.reconfigure(themeFor(isDark())) });
  }

  /** The file changed outside the editor (guest, bundler, formatter): show the new text, keeping undo and the cursor. */
  replace(path: string, text: string) {
    if (path !== this.path) {
      this.#states.delete(path);
      return;
    }
    const doc = this.view.state.doc.toString();
    if (doc === text) return;
    const head = Math.min(this.view.state.selection.main.head, text.length);
    this.#external = true;
    try {
      this.view.dispatch({ changes: { from: 0, to: doc.length, insert: text }, selection: EditorSelection.cursor(head) });
    } finally {
      this.#external = false;
    }
  }

  close(path: string) {
    this.#states.delete(path);
    if (this.path === path) {
      this.path = undefined;
      this.view.setState(EditorState.create({ doc: "", extensions: [this.#theme.of(themeFor(isDark()))] }));
    }
  }

  /** Forget a file's state under its old name (rename). */
  rename(from: string, to: string) {
    const s = this.#states.get(from);
    this.#states.delete(from);
    if (s) this.#states.set(to, s);
    if (this.path === from) this.path = to;
  }

  /** Put the cursor on a 1-based line (and 0-based column) and scroll to it. */
  goTo(line: number, col = 0) {
    const doc = this.view.state.doc;
    const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
    const pos = Math.min(l.from + col, l.to);
    this.view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    this.view.focus();
  }

  setDiagnostics(diags: Diagnostic[]) {
    const len = this.view.state.doc.length;
    const clamped = diags.map((d) => ({ ...d, from: Math.min(d.from, len), to: Math.min(d.to, len) }));
    this.view.dispatch(setDiagnostics(this.view.state, clamped));
  }
}
