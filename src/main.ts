import "@xterm/xterm/css/xterm.css";
import "./style.css";
import swUrl from "./sw.ts?worker&url";
import type { IdeApp } from "./ide-app";
import { servePreview } from "./preview";
import { ProjectFs } from "./project-fs";
import { seed } from "./seed";

const project = new ProjectFs();
let app: IdeApp | undefined;

// The preview service worker asks this page for /preview/* (dist/ or the guest's Vite).
servePreview(project, () => app?.previewSource());

await navigator.serviceWorker.register(swUrl, { type: "module", scope: "/" });
await navigator.serviceWorker.ready;
if (!(await project.load())) await project.reset(seed);

await import("./ide-app");
app = document.createElement("ide-app") as IdeApp;
app.project = project;
document.body.append(app);
// Handy in DevTools (and for spike/smoke.ts).
(window as unknown as { ide: IdeApp }).ide = app;
