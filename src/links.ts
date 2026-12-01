// Links that open a project, like StackBlitz's /fork/github/… URLs:
//
//   ?template=java-micronaut[&name=my-api][&file=/README.md]
//       a new project from one of our templates (a new one per visit)
//   ?github=owner/repo[/tree/REF/sub/dir][&title=…][&file=/README.md]
//       a public GitHub repository (also a github.com URL); the same repo,
//       ref and folder reuse their project (and its cached dependencies)
//   ?p=<id>&file=/src/app.ts
//       a saved project, with that file open (ide-app.ts reads ?file=)
//
// The first two make the project, then replace the address with ?p=<id>,
// so reloading opens it instead of making another one.
import { getToken } from "./github-auth";
import { importGitHub } from "./importers";
import { getProject, projectIdFor, saveProjectMeta } from "./projects";
import { ProjectFs } from "./project-fs";
import { generate, TEMPLATES, type TemplateId } from "./templates";

/** "owner/repo/tree/ref/dir" (StackBlitz's form) as a github.com URL; other forms pass through. */
export function githubSpec(s: string): string {
  const t = s.trim().replace(/^\/+|\/+$/g, "");
  if (/^https?:\/\//.test(t) || t.includes("#")) return t;
  const parts = t.split("/");
  return parts.length > 2 ? `https://github.com/${t}` : t;
}

/** A link to open: the template or repository in the address, or undefined. */
export function linkRequest(): { kind: "template" | "github"; value: string } | undefined {
  const q = new URLSearchParams(location.search);
  if (q.get("template")) return { kind: "template", value: q.get("template")! };
  if (q.get("github")) return { kind: "github", value: q.get("github")! };
  return undefined;
}

function show(html: string) {
  document.body.innerHTML = `<div class="link-page">${html}</div>`;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Make the linked project and switch the address to it. Resolves only when it failed (the page navigates otherwise). */
export async function openLink(req: { kind: "template" | "github"; value: string }): Promise<void> {
  const q = new URLSearchParams(location.search);
  const file = q.get("file") ?? undefined;
  try {
    let id: string;
    if (req.kind === "template") {
      const t = TEMPLATES.find((x) => x.id === req.value);
      if (!t) throw new Error(`There is no template "${req.value}". Templates: ${TEMPLATES.map((x) => x.id).join(", ")}.`);
      const name = q.get("name") ?? q.get("title") ?? t.id;
      show(`<p>Creating <b>${esc(t.label)}</b>…</p>`);
      id = projectIdFor("new", name);
      const store = new ProjectFs(id);
      await store.reset(generate({ template: t.id as TemplateId, name, strict: true, mcp: false }));
      saveProjectMeta({ id, title: name, source: "new", detail: name, runtime: t.runtime });
    } else {
      const spec = githubSpec(req.value);
      const detail = spec.replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "");
      id = projectIdFor("github", detail);
      if (!getProject(id) || !(await new ProjectFs(id).load())) {
        show(`<p>Importing <b>${esc(detail)}</b> from GitHub…</p>`);
        const files = await importGitHub(spec, (d, n) => show(`<p>Importing <b>${esc(detail)}</b> from GitHub: ${d}/${n} files</p>`), getToken());
        const store = new ProjectFs(id);
        await store.reset(files);
      }
      saveProjectMeta({ id, title: q.get("title") ?? detail, source: "github", detail });
    }
    const u = new URL(location.origin + location.pathname);
    u.searchParams.set("p", id);
    if (file) u.searchParams.set("file", file.startsWith("/") ? file : "/" + file);
    location.replace(u.href);
    await new Promise(() => {});
  } catch (e) {
    show(`<h2>Could not open this link</h2><p>${esc((e as Error).message)}</p><p><a href="${esc(location.pathname)}">Open the IDE</a></p>`);
  }
}
