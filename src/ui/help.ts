// The "?" help popup: short topics, each also reachable from a small "?"
// next to the thing it explains (showHelp("network")).
import { html, render, type TemplateResult } from "lit";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl";

const TOPICS: { id: string; title: string; body: TemplateResult }[] = [
  {
    id: "overview",
    title: "What is this?",
    body: html`<p>An IDE for Vite projects that runs entirely in this tab. There are two ways to build:</p>
      <ul>
        <li><strong>Bundle (fast)</strong>: esbuild inside the page. It takes well under a second and needs no setup. It cannot run Vite plugins.</li>
        <li><strong>Linux</strong>: a real Alpine Linux, running in WebAssembly (unkernel). It runs the real <code>npm install</code>,
          <code>npm run build</code> and <code>vite dev</code>, at about a tenth of native speed.</li>
      </ul>
      <p>Your project is saved in this browser. The preview on the right shows <code>dist/</code>, or the guest's
        <code>vite dev</code> while it runs.</p>`,
  },
  {
    id: "linux",
    title: "Linux, npm and vite dev",
    body: html`<p><strong>Boot Linux</strong> starts the VM in under a second. The terminal opens a shell in <code>/work</code>, which is your project.
      Changes go both ways: files the guest writes (such as <code>dist/</code> and <code>package-lock.json</code>) appear in the file tree.
      <code>node_modules</code> stays inside the VM.</p>
      <ul>
        <li><strong>npm install</strong> installs Node with apk the first time, then your dependencies. The first time takes about 1.5 minutes.</li>
        <li><strong>npm run build</strong> runs your build script. The preview reloads when it is done.</li>
        <li><strong>vite dev</strong> runs Vite's dev server in the VM and shows it in the preview, with hot reload.</li>
      </ul>
      <p>The VM's packages and <code>node_modules</code> are lost when you reload the page. Your project files are kept.</p>`,
  },
  {
    id: "network",
    title: "Network",
    body: html`<p>npm, apk and <code>vite dev</code> need the internet. A web page cannot open raw network connections, so the VM's traffic goes
      through a small relay on your computer: a <em>Wisp proxy</em>. Start it with <code>npm run wisp</code> in this project's folder.
      The IDE finds it at <code>ws://localhost:8090/</code> when the page loads.</p>
      <p>The proxy only lets the VM reach the npm registry, GitHub and Alpine's package mirror. The VM's network is set when Linux boots.
      If you change it later, reload the page.</p>`,
  },
  {
    id: "projects",
    title: "Projects",
    body: html`<p><strong>Project…</strong> replaces the current project with one of these:</p>
      <ul>
        <li>A <strong>new project</strong> from a template: Lit + TypeScript, vanilla TypeScript, or Lit + JavaScript.</li>
        <li>A <strong>GitHub repository</strong>. A public one works as is. For a private one, sign in or paste a token.
          You can import a subfolder, such as <code>github.com/owner/repo/tree/main/examples/app</code>.</li>
        <li>A <strong>zip file</strong>: pick one, or drop it anywhere on the IDE.</li>
      </ul>
      <p>To save your work elsewhere, right-click the file area and choose <em>Download project (.zip)</em>.</p>`,
  },
  {
    id: "files",
    title: "Files",
    body: html`<p>Right-click a file, a folder or the empty space in the file area for its menu. It has new file, new folder, rename, duplicate,
      delete, copy path, download, upload, and collapse.</p>
      <ul>
        <li><kbd>F2</kbd> renames, and <kbd>Delete</kbd> deletes, the selected file in the tree.</li>
        <li>Drag a file onto a folder to move it. Drop files from your computer to add them.</li>
        <li><kbd>${MOD}</kbd>+<kbd>S</kbd> in the editor bundles (or, with vite dev, pushes the change at once).</li>
      </ul>`,
  },
  {
    id: "preview",
    title: "Preview",
    body: html`<p>The preview shows <code>dist/</code> (from Bundle (fast) or npm run build), or the guest's <code>vite dev</code>.
      <strong>Pop out</strong> opens it in its own tab. That tab still gets its files, and with vite dev its hot reload, through this one,
      so keep the IDE tab open.</p>`,
  },
  {
    id: "mcp",
    title: "MCP (AI agents)",
    body: html`<p><strong>MCP</strong> connects the IDE to a local <a href="https://www.npmjs.com/package/js-bridge-mcp" target="_blank" rel="noopener">js-bridge-mcp</a>
      server (<code>npx js-bridge-mcp</code>). An AI agent connected to that server can then read, edit, search and move files, bundle, run
      commands in Linux, and read the preview and the log. The tools appear as <code>unkernel_ide__…</code>.</p>`,
  },
  {
    id: "keys",
    title: "Keyboard",
    body: html`<table class="keys">
      <tr><td><kbd>Shift</kbd> <kbd>Shift</kbd></td><td>Command palette: every command, and every file to open</td></tr>
      <tr><td><kbd>${MOD}</kbd>+<kbd>S</kbd></td><td>Bundle (or push to vite dev)</td></tr>
      <tr><td><kbd>F2</kbd></td><td>Rename the selected file</td></tr>
      <tr><td><kbd>Delete</kbd></td><td>Delete the selected file</td></tr>
      <tr><td><kbd>F1</kbd></td><td>This help</td></tr>
      <tr><td><kbd>Esc</kbd></td><td>Close a menu or dialog</td></tr>
    </table>`,
  },
];

let host: HTMLElement | undefined;

export function showHelp(topic = "overview") {
  host?.remove();
  host = document.createElement("div");
  document.body.append(host);
  const close = () => {
    removeEventListener("keydown", esc, true);
    host?.remove();
    host = undefined;
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  };
  addEventListener("keydown", esc, true);
  const draw = (id: string) => {
    const t = TOPICS.find((x) => x.id === id) ?? TOPICS[0];
    render(html`<div class="backdrop" @pointerdown=${(e: Event) => e.target === e.currentTarget && close()}>
      <div class="dialog help" role="dialog" aria-label="Help">
        <nav>${TOPICS.map((x) => html`<button class=${x.id === t.id ? "on" : ""} @click=${() => draw(x.id)}>${x.title}</button>`)}</nav>
        <article><h2>${t.title}</h2>${t.body}
          <div class="row"><span class="spacer"></span><button @click=${close}>Close</button></div></article>
      </div></div>`, host!);
  };
  draw(topic);
}

/** A small "?" that opens a help topic. */
export const helpLink = (topic: string, label = "Help") =>
  html`<button type="button" class="q" aria-label=${label} data-tip=${label} @click=${(e: Event) => (e.stopPropagation(), showHelp(topic))}>?</button>`;
