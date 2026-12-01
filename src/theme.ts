// Light or dark: the OS setting, unless Settings picks one. The choice is
// kept in localStorage and set as <html data-theme="light|dark"> (style.css
// has the colours for both); the editor and the terminal listen with onTheme().

export type ThemeChoice = "system" | "light" | "dark";

const KEY = "unkernel-ide.theme";
const os = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<(dark: boolean) => void>();

export function themeChoice(): ThemeChoice {
  const v = localStorage.getItem(KEY);
  return v === "light" || v === "dark" ? v : "system";
}

export function isDark(): boolean {
  const c = themeChoice();
  return c === "system" ? os.matches : c === "dark";
}

function apply() {
  const c = themeChoice();
  if (c === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset.theme = c;
  const dark = isDark();
  for (const fn of listeners) fn(dark);
}

export function setTheme(c: ThemeChoice) {
  if (c === "system") localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, c);
  apply();
}

/** Called now and on every change (OS setting or Settings). */
export function onTheme(fn: (dark: boolean) => void): () => void {
  listeners.add(fn);
  fn(isDark());
  return () => listeners.delete(fn);
}

os.addEventListener("change", () => themeChoice() === "system" && apply());
apply();
