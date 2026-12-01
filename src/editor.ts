// CodeMirror 6: one EditorView, one EditorState per open file (keeps undo).
import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import { python } from "@codemirror/lang-python";
import { java } from "@codemirror/lang-java";
import { xml } from "@codemirror/lang-xml";
import { css } from "@codemirror/lang-css";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";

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

// The editor follows the OS light/dark setting, as the rest of the IDE does.
const dark = matchMedia("(prefers-color-scheme: dark)");
const themeFor = (isDark: boolean): Extension =>
  isDark
    ? [oneDark, EditorView.theme({ "&": { backgroundColor: "var(--editor-bg)" }, ".cm-gutters": { backgroundColor: "var(--editor-bg)" } }, { dark: true })]
    : EditorView.theme({ "&": { backgroundColor: "var(--editor-bg)" }, ".cm-gutters": { backgroundColor: "var(--panel)", color: "var(--dim)", borderRight: "1px solid var(--line)" } });

export type EditorHooks = {
  onChange: (path: string, text: string) => void;
  onSave: () => void;
};

export class Editor {
  readonly view: EditorView;
  path: string | undefined;
  #states = new Map<string, EditorState>();
  #theme = new Compartment();

  constructor(parent: HTMLElement, readonly hooks: EditorHooks) {
    this.view = new EditorView({ parent });
    dark.addEventListener("change", () => {
      this.view.dispatch({ effects: this.#theme.reconfigure(themeFor(dark.matches)) });
      this.#states.clear();
    });
  }

  #make(path: string, text: string): EditorState {
    return EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        keymap.of([indentWithTab, { key: "Mod-s", preventDefault: true, run: () => (this.hooks.onSave(), true) }]),
        language(path),
        this.#theme.of(themeFor(dark.matches)),
        lintGutter(),
        EditorView.theme({ "&": { height: "100%" }, ".cm-scroller": { fontFamily: "ui-monospace, Menlo, monospace" } }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) this.hooks.onChange(path, u.state.doc.toString());
        }),
      ],
    });
  }

  open(path: string, text: string) {
    if (this.path) this.#states.set(this.path, this.view.state);
    this.path = path;
    const saved = this.#states.get(path);
    this.view.setState(saved && saved.doc.toString() === text ? saved : this.#make(path, text));
  }

  /** The file changed outside the editor (guest, bundler): show the new text. */
  replace(path: string, text: string) {
    if (path !== this.path) {
      this.#states.delete(path);
      return;
    }
    if (this.view.state.doc.toString() === text) return;
    this.view.setState(this.#make(path, text));
  }

  close(path: string) {
    this.#states.delete(path);
    if (this.path === path) {
      this.path = undefined;
      this.view.setState(EditorState.create({ doc: "", extensions: [this.#theme.of(themeFor(dark.matches))] }));
    }
  }

  setDiagnostics(diags: Diagnostic[]) {
    const len = this.view.state.doc.length;
    const clamped = diags.map((d) => ({ ...d, from: Math.min(d.from, len), to: Math.min(d.to, len) }));
    this.view.dispatch(setDiagnostics(this.view.state, clamped));
  }
}
