// The new-project wizard's generators. Each returns a flat file map.
import type { FileData } from "./project-fs";
import type { RuntimeId } from "./runtimes";
import { generateMore, type MoreTemplateId } from "./templates-more";

export type TemplateId = "lit-ts" | "vanilla-ts" | "lit-js" | MoreTemplateId;
export type WizardOptions = {
  template: TemplateId;
  name: string;
  strict: boolean;
  /** Register js-bridge-mcp tools in the app (connects to a local js-bridge-mcp server). */
  mcp: boolean;
};

/** The gallery's sections (new-project dialog). */
export const TEMPLATE_GROUPS = ["Frontend", "Python", "Java"] as const;

export const TEMPLATES: {
  id: TemplateId; label: string; runtime: RuntimeId;
  /** The gallery card: a short name, what you get, and its section. */
  title: string; subtitle: string; group: (typeof TEMPLATE_GROUPS)[number];
}[] = [
  { id: "lit-ts", label: "Lit + TypeScript", runtime: "node", title: "Lit", subtitle: "TypeScript · Vite", group: "Frontend" },
  { id: "vanilla-ts", label: "Vanilla TypeScript", runtime: "node", title: "Vanilla", subtitle: "TypeScript · Vite", group: "Frontend" },
  { id: "lit-js", label: "Lit + JavaScript", runtime: "node", title: "Lit", subtitle: "JavaScript · Vite", group: "Frontend" },
  { id: "python-basic", label: "Python script + unittest", runtime: "python", title: "Python script", subtitle: "Python 3 · unittest", group: "Python" },
  { id: "python-django", label: "Django REST app", runtime: "python", title: "Django", subtitle: "REST API + page · no database", group: "Python" },
  { id: "java-basic", label: "Java (javac, no build tool)", runtime: "java", title: "Plain Java", subtitle: "javac · no build tool", group: "Java" },
  { id: "java-spring", label: "Spring Boot REST app (Gradle)", runtime: "java", title: "Spring Boot", subtitle: "REST API + page · Gradle · JDK 21", group: "Java" },
  { id: "java-micronaut", label: "Micronaut REST app (Gradle)", runtime: "java", title: "Micronaut", subtitle: "REST API + page · Gradle · JDK 21", group: "Java" },
];

const VERSIONS = { lit: "^3.3.3", vite: "^8.4.0", typescript: "~5.9.3" };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "app";

export function generate(o: WizardOptions): Record<string, FileData> {
  if (TEMPLATES.find((t) => t.id === o.template)?.runtime !== "node") return generateMore(o.template as MoreTemplateId, o.name);
  const name = slug(o.name);
  const ts = o.template !== "lit-js";
  const lit = o.template !== "vanilla-ts";
  const ext = ts ? "ts" : "js";
  const files: Record<string, FileData> = {};

  files["/package.json"] = JSON.stringify(
    {
      name,
      private: true,
      version: "0.0.0",
      type: "module",
      scripts: { dev: "vite", build: "vite build", ...(ts && { typecheck: "tsc --noEmit" }), preview: "vite preview" },
      dependencies: lit ? { lit: VERSIONS.lit } : {},
      devDependencies: { vite: VERSIONS.vite, ...(ts && { typescript: VERSIONS.typescript }) },
    },
    null,
    2,
  ) + "\n";

  if (ts) {
    files["/tsconfig.json"] = JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          lib: ["ES2022", "DOM", "DOM.Iterable"],
          ...(lit && { experimentalDecorators: true, useDefineForClassFields: false }),
          strict: o.strict,
          noEmit: true,
          skipLibCheck: true,
        },
        include: ["src"],
      },
      null,
      2,
    ) + "\n";
  }

  files["/vite.config." + ext] = `import { defineConfig } from "vite";

// Relative asset URLs, so dist/ also works under the IDE's /preview/ path.
export default defineConfig({ base: "./" });
`;

  const body = lit ? `<${name}-app></${name}-app>` : `<div id="app"></div>`;
  files["/index.html"] = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${o.name}</title>
    <script type="module" src="/src/main.${ext}"></script>
  </head>
  <body>
    ${body}
  </body>
</html>
`;

  const imports = [`import "./style.css";`];
  if (lit) imports.push(`import "./${name}-app";`);
  else imports.push(`import { mount } from "./counter";`);
  if (o.mcp) imports.push(`import { connectTools } from "./mcp";`);
  const mainLines = [...imports, ""];
  if (!lit) mainLines.push(`const counter = mount(document.querySelector${ts ? "<HTMLDivElement>" : ""}("#app")${ts ? "!" : ""});`);
  if (o.mcp) mainLines.push(lit ? `void connectTools(document.querySelector("${name}-app")${ts ? "!" : ""});` : `void connectTools(counter);`);
  files[`/src/main.${ext}`] = mainLines.join("\n") + "\n";

  files["/src/style.css"] = `:root { font-family: system-ui, sans-serif; color-scheme: light dark; background: Canvas; color: CanvasText; }
body { margin: 0; padding: 24px; }
button { font: inherit; padding: 6px 14px; }
`;

  if (lit && ts) {
    files[`/src/${name}-app.ts`] = `import { LitElement, css, html } from "lit";
import { customElement, property } from "lit/decorators.js";

@customElement("${name}-app")
export class App extends LitElement {
  static styles = css\`:host { display: block; }\`;

  @property() heading = ${JSON.stringify(o.name)};
  @property({ type: Number }) count = 0;

  render() {
    return html\`
      <h1>\${this.heading}</h1>
      <button @click=\${() => this.count++}>Count: \${this.count}</button>
    \`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "${name}-app": App;
  }
}
`;
  } else if (lit) {
    files[`/src/${name}-app.js`] = `import { LitElement, css, html } from "lit";

export class App extends LitElement {
  static styles = css\`:host { display: block; }\`;
  static properties = { heading: {}, count: { type: Number } };

  constructor() {
    super();
    this.heading = ${JSON.stringify(o.name)};
    this.count = 0;
  }

  render() {
    return html\`
      <h1>\${this.heading}</h1>
      <button @click=\${() => this.count++}>Count: \${this.count}</button>
    \`;
  }
}
customElements.define("${name}-app", App);
`;
  } else {
    files["/src/counter.ts"] = `export type Counter = { count: number; heading: string };

/** A tiny counter without a framework. The returned object re-renders when set. */
export function mount(root: HTMLElement): Counter {
  const state = { count: 0, heading: ${JSON.stringify(o.name)} };
  const h1 = document.createElement("h1");
  const button = document.createElement("button");
  const render = () => {
    h1.textContent = state.heading;
    button.textContent = \`Count: \${state.count}\`;
  };
  button.onclick = () => counter.count++;
  root.append(h1, button);
  const counter = new Proxy(state, {
    set(t, k, v) {
      (t as Record<string | symbol, unknown>)[k] = v;
      render();
      return true;
    },
  });
  render();
  return counter;
}
`;
  }

  if (o.mcp) {
    const T = ts;
    const target = lit ? (T ? `{ count: number; heading: string }` : "") : T ? `Counter` : "";
    files[`/src/mcp.${ext}`] = `// Exposes this app's state as MCP tools through js-bridge-mcp
// (https://www.npmjs.com/package/js-bridge-mcp). Run \`npx js-bridge-mcp\`
// and point an MCP client at http://localhost:8766/mcp. The bridge's
// client is imported by URL from the server at run time, so the app has
// no npm dependency on it and works offline without it.
${!lit && T ? `import type { Counter } from "./counter";\n` : ""}
const HOST = "http://localhost:8766";

export async function connectTools(target${T ? `: ${target}` : ""}) {
  try {
    await import(/* @vite-ignore */ \`\${HOST}/tool-bus.js\`);
    const bus = (window${T ? " as any" : ""}).__mcpToolBus;
    bus.registerTool("get_state", () => ({ count: target.count, heading: target.heading }), {
      description: "Read the counter and the heading.",
      annotations: { readOnlyHint: true },
    });
    bus.registerTool("set_count", ({ count }${T ? ": { count: number }" : ""}) => { target.count = count; return { count }; }, {
      description: "Set the counter.",
      params: { count: { type: "number", description: "The new value" } },
    });
    bus.registerTool("set_heading", ({ heading }${T ? ": { heading: string }" : ""}) => { target.heading = heading; return { heading }; }, {
      description: "Set the heading.",
      params: { heading: { type: "string" } },
    });
    const { createMcpConnect } = await import(/* @vite-ignore */ \`\${HOST}/connect.js\`);
    createMcpConnect({ appName: ${JSON.stringify(name)}, serverUrl: HOST }).init();
  } catch (e) {
    console.info("js-bridge-mcp not reachable at", HOST, e);
  }
}
`;
  }

  files["/README.md"] = `# ${o.name}

Generated by the unkernel IDE wizard (${TEMPLATES.find((t) => t.id === o.template)!.label}).

\`\`\`sh
npm install
npm run dev
npm run build
\`\`\`
${o.mcp ? "\nThe app registers MCP tools (`get_state`, `set_count`, `set_heading`) with a local js-bridge-mcp server: run `npx js-bridge-mcp` first.\n" : ""}`;
  return files;
}
