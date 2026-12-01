import "@xterm/xterm/css/xterm.css";
import "./style.css";
import swUrl from "./sw.ts?worker&url";
import type { IdeApp } from "./ide-app";
import { servePreview } from "./preview";
import { ProjectFs } from "./project-fs";
import { currentProjectId, getProject, openProject, saveProjectMeta } from "./projects";
import { seed } from "./seed";
import { linkRequest, openLink } from "./links";
import "./theme";

// ?template= or ?github=: make that project, then the page switches to it (src/links.ts).
const link = linkRequest();
if (link) {
  await openLink(link);
  await new Promise(() => {});
}

const id = currentProjectId();
const project = new ProjectFs(id);
let app: IdeApp | undefined;

// The preview service worker asks this page for /preview/* (dist/ or the guest's Vite).
servePreview(project, () => app?.previewSource());

await navigator.serviceWorker.register(swUrl, { type: "module", scope: "/" });
await navigator.serviceWorker.ready;
if (!(await project.load())) {
  // An unknown or removed project: fall back to the starter.
  if (id !== "starter") {
    openProject("starter");
    await new Promise(() => {});
  }
  await project.reset(seed);
}
saveProjectMeta({ id, title: getProject(id)?.title ?? "Starter (Lit + TypeScript)", source: getProject(id)?.source ?? "starter" });
document.title = `${getProject(id)?.title ?? id} · unplayground`;

await import("./ide-app");
app = document.createElement("ide-app") as IdeApp;
app.project = project;
document.body.append(app);
// Handy in DevTools (and for spike/smoke.ts).
(window as unknown as { ide: IdeApp }).ide = app;
