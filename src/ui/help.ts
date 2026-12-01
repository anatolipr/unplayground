// The "?" help popup: short topics, each also reachable from a small "?"
// next to the thing it explains (showHelp("network")).
import { html, render, type TemplateResult } from "lit";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl";

const TOPICS: { id: string; title: string; body: TemplateResult }[] = [
  {
    id: "overview",
    title: "What is this?",
    body: html`<p>An IDE that runs entirely in this tab: Node (Vite) projects, and also Python and Java (see "Python, Java and Node").</p>
      <p><strong>Press ▶ Run.</strong> It does every step in order: boots Linux, installs the language and the dependencies, builds,
        then starts the server (the preview shows it) or runs the program (its output is in the build log). The steps show next to
        the button; a step with nothing to do passes in a moment. If a step fails, a box says which one, shows the decisive error line
        and what to do. <strong>■ Stop</strong> stops it; <strong>More ▾</strong> has the single steps.</p>
      <p>For Node there are two ways to build:</p>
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
      <p><strong>Linux boots by itself</strong> when the page opens. A project with a <code>package.json</code> and no
        <code>node_modules</code> yet gets <code>npm install</code> once. Both can be turned off in the palette (Shift Shift, "Auto-").</p>
      <p><strong>Everything is cached in this browser, per project.</strong> Node, npm's cache and each project's
        <code>node_modules</code> live on the VM's disk in IndexedDB, so reopening a project takes about a second instead of a
        minute or more. Only one tab at a time keeps the disk. A second tab runs on a copy in memory.</p>`,
  },
  {
    id: "languages",
    title: "Python, Java and Node",
    body: html`<p>The toggle in the toolbar (<strong>Node · Python · Java</strong>) picks the project's language. The toolbar,
      the palette and the MCP tools show that language's commands. A dot marks a language whose files the project has.
      A new project from a Python or Java template sets it; otherwise it follows the files.</p>
      <ul>
        <li><strong>Node</strong>: the original tools: Bundle (fast), npm install, npm run build, vite dev.</li>
        <li><strong>Python</strong>: Python 3 from Alpine; <strong>pip install</strong> puts <code>requirements.txt</code> into a venv
          for the project, kept in this browser. <strong>Run</strong>, <strong>Test</strong> (unittest, pytest or Django's), and
          <strong>Start Django</strong> for a project with <code>manage.py</code> (port 8000).</li>
        <li><strong>Java</strong>: OpenJDK 21 from Alpine. Plain <code>.java</code> files build with javac; a <code>pom.xml</code> uses
          Maven, a <code>build.gradle</code> Gradle. <strong>Run</strong> builds a Spring Boot or Micronaut app and starts it on port 8080. The first time installs the JDK and
          Maven or Gradle and downloads from Maven Central (several minutes); later runs reuse them. Each JVM start takes 15–20 s.</li>
      </ul>
      <p><strong>The preview shows the app's server</strong> while it runs. The app sees its pages at <code>/</code>, the preview at
        <code>/preview/</code>, so links and <code>fetch()</code> calls in the app should be relative (<code>api/items</code>).</p>
      <p>Other commands and ports: add <code>/unplayground.json</code>, for example
        <code>{ "actions": { "test": "python -m pytest -q" }, "app": { "cmd": "python app.py", "port": 5000 } }</code>.</p>
      <p><strong>Generate</strong> (in the project dialog) makes a project with create-vite (Lit, TS, React, Vue, Svelte…),
        Spring Initializr or Micronaut Launch. Java projects build with Maven in the VM.</p>
      <p><strong>Panes</strong>: drag the lines between them to resize; double-click a line to reset it.</p>`,
  },
  {
    id: "network",
    title: "Network",
    body: html`<p><strong>npm and Alpine's packages work out of the box.</strong> The page fetches the npm registry for the VM
      (it allows that), and Alpine's packages come through this site's <code>/mirror/</code>.</p>
      <p>For anything else (git dependencies from GitHub, other registries, <code>curl</code>), the VM needs a <em>Wisp proxy</em>,
      a small relay on your computer, because a web page cannot open raw network connections. Run <code>npm run wisp</code> in a
      checkout of unplayground. The IDE finds it at <code>ws://localhost:8090/</code>, or you can set it in the Network dialog.</p>`,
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
      <p>Each project gets its own address (<code>?p=…</code>) and its own cache. Open any of them again from the
        <strong>project name</strong> in the toolbar (Recent). Importing the same repository or zip again reuses its cache.</p>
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
      <tr><td><kbd>Shift</kbd> <kbd>Shift</kbd> or <kbd>${MOD}</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd></td><td>Command palette: every command, and every file to open</td></tr>
      <tr><td><kbd>${MOD}</kbd>+<kbd>P</kbd></td><td>Go to file</td></tr>
      <tr><td><kbd>${MOD}</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd></td><td>Search in files</td></tr>
      <tr><td><kbd>${MOD}</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd></td><td>Files</td></tr>
      <tr><td><kbd>${MOD}</kbd>+<kbd>B</kbd></td><td>Show or hide the side panel</td></tr>
      <tr><td><kbd>${MOD}</kbd>+<kbd>S</kbd></td><td>Bundle (or push to vite dev); formats first when "Format on save" is on</td></tr>
      <tr><td><kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>F</kbd></td><td>Format document (Prettier)</td></tr>
      <tr><td><kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd></td><td>Close the editor tab (middle-click a tab works too)</td></tr>
      <tr><td><kbd>Ctrl</kbd>+<kbd>Space</kbd></td><td>TypeScript completions (they also appear as you type)</td></tr>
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
