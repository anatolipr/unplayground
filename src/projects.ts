// Projects: each opened playground (starter, a wizard project, a GitHub
// repository, a zip) has an id. Its files are saved under that id
// (ProjectFs), and the Linux VM keeps its node_modules under that id, so
// reopening a project restores both. The current project is ?p=<id>.

import type { RuntimeId } from "./runtimes";

export type ProjectSource = "starter" | "new" | "github" | "zip";
export type ProjectMeta = {
  id: string; title: string; source: ProjectSource; detail?: string; created: number; opened: number;
  /** Chosen with the toolbar's runtime toggle; unset means detected from the files. */
  runtime?: RuntimeId;
};

const KEY = "unkernel-ide.projects";
const LAST = "unkernel-ide.last-project";

export function listProjects(): ProjectMeta[] {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? "[]") as ProjectMeta[]).sort((a, b) => b.opened - a.opened);
  } catch {
    return [];
  }
}

export function getProject(id: string): ProjectMeta | undefined {
  return listProjects().find((p) => p.id === id);
}

export function saveProjectMeta(meta: Omit<ProjectMeta, "created" | "opened"> & Partial<ProjectMeta>) {
  const all = listProjects().filter((p) => p.id !== meta.id);
  const old = getProject(meta.id);
  all.push({ created: old?.created ?? Date.now(), ...old, ...meta, opened: Date.now() });
  localStorage.setItem(KEY, JSON.stringify(all));
  localStorage.setItem(LAST, meta.id);
}

export function forgetProject(id: string) {
  localStorage.setItem(KEY, JSON.stringify(listProjects().filter((p) => p.id !== id)));
  if (localStorage.getItem(LAST) === id) localStorage.removeItem(LAST);
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project";

/** A stable id: the same GitHub repo (and folder, and ref) or zip name maps to the same project and cache. */
export function projectIdFor(source: ProjectSource, detail = ""): string {
  if (source === "starter") return "starter";
  if (source === "new") return `new-${slug(detail)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${source === "github" ? "gh" : "zip"}-${slug(detail)}`;
}

/** The project to open: ?p=, else the last one, else the starter. */
export function currentProjectId(): string {
  return new URLSearchParams(location.search).get("p") ?? localStorage.getItem(LAST) ?? "starter";
}

/** Switch to another project: a page load, so the VM restarts with that project's files and node_modules. */
export function openProject(id: string) {
  localStorage.setItem(LAST, id);
  const u = new URL(location.href);
  u.searchParams.set("p", id);
  location.href = u.href;
}
