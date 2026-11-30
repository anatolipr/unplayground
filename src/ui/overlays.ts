// Small overlays drawn with lit-html into document.body: a context menu,
// text/confirm dialogs (instead of prompt()/confirm()), and the Shift-Shift
// command palette. Each returns when the user is done; Escape cancels.
import { html, nothing, render, type TemplateResult } from "lit";

// --- context menu ---------------------------------------------------------------

export type MenuItem =
  | { label: string; action: () => unknown; shortcut?: string; disabled?: boolean; danger?: boolean; hint?: string }
  | "-";

let closeMenu: (() => void) | undefined;

export function showContextMenu(x: number, y: number, items: MenuItem[]) {
  closeMenu?.();
  const host = document.createElement("div");
  document.body.append(host);
  let active = -1;
  const actionable = items.map((it, i) => (it !== "-" && !it.disabled ? i : -1)).filter((i) => i >= 0);
  const close = () => {
    removeEventListener("pointerdown", outside, true);
    removeEventListener("keydown", keys, true);
    removeEventListener("blur", close);
    host.remove();
    closeMenu = undefined;
  };
  const run = (it: MenuItem) => {
    if (it === "-" || it.disabled) return;
    close();
    void it.action();
  };
  const draw = () =>
    render(
      html`<div class="ctx" role="menu" style="left:${x}px;top:${y}px">
        ${items.map((it, i) =>
          it === "-"
            ? html`<div class="ctx-sep"></div>`
            : html`<div role="menuitem" class="ctx-item ${it.disabled ? "disabled" : ""} ${it.danger ? "danger" : ""} ${i === active ? "active" : ""}"
                title=${it.hint ?? ""} @pointerenter=${() => ((active = i), draw())} @click=${() => run(it)}>
                <span>${it.label}</span>${it.shortcut ? html`<span class="ctx-sc">${it.shortcut}</span>` : nothing}
              </div>`,
        )}
      </div>`,
      host,
    );
  const outside = (e: Event) => {
    if (!host.contains(e.target as Node)) close();
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const at = actionable.indexOf(active);
      active = actionable[(at + (e.key === "ArrowDown" ? 1 : -1) + actionable.length) % actionable.length];
      draw();
    } else if (e.key === "Enter" && active >= 0) run(items[active]);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  draw();
  // Keep it on screen.
  const el = host.firstElementChild as HTMLElement;
  const r = el.getBoundingClientRect();
  if (r.right > innerWidth - 4) el.style.left = `${Math.max(4, innerWidth - r.width - 4)}px`;
  if (r.bottom > innerHeight - 4) el.style.top = `${Math.max(4, innerHeight - r.height - 4)}px`;
  addEventListener("pointerdown", outside, true);
  addEventListener("keydown", keys, true);
  addEventListener("blur", close);
  closeMenu = close;
}

// --- dialogs --------------------------------------------------------------------------

function modal<T>(body: (done: (v: T) => void) => TemplateResult, cancel: T, focus?: (root: HTMLElement) => void): Promise<T> {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.append(host);
    const prev = document.activeElement as HTMLElement | null;
    const done = (v: T) => {
      removeEventListener("keydown", esc, true);
      host.remove();
      prev?.focus?.();
      resolve(v);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        done(cancel);
      }
    };
    addEventListener("keydown", esc, true);
    render(html`<div class="backdrop" @pointerdown=${(e: Event) => e.target === e.currentTarget && done(cancel)}>
      <div class="dialog small" role="dialog">${body(done)}</div></div>`, host);
    focus?.(host);
  });
}

export function askText(o: { title: string; label?: string; value?: string; ok?: string; hint?: string; validate?: (v: string) => string | undefined }): Promise<string | undefined> {
  let error = "";
  return modal<string | undefined>((done) => {
    const submit = (e: SubmitEvent) => {
      e.preventDefault();
      const v = String(new FormData(e.target as HTMLFormElement).get("v")).trim();
      error = o.validate?.(v) ?? "";
      const err = (e.target as HTMLElement).querySelector(".err") as HTMLElement;
      err.textContent = error;
      if (!error && v) done(v);
    };
    return html`<form @submit=${submit}>
      <h2>${o.title}</h2>
      <label>${o.label ?? ""}<input name="v" .value=${o.value ?? ""} autocomplete="off" spellcheck="false" /></label>
      ${o.hint ? html`<p class="dim">${o.hint}</p>` : nothing}
      <p class="err"></p>
      <div class="row"><span class="spacer"></span>
        <button type="button" @click=${() => done(undefined)}>Cancel</button>
        <button type="submit" class="primary">${o.ok ?? "OK"}</button></div>
    </form>`;
  }, undefined, (root) => {
    const input = root.querySelector("input")!;
    input.focus();
    // Select the name without its extension, as file managers do.
    const v = input.value, slash = v.lastIndexOf("/") + 1, dot = v.lastIndexOf(".");
    input.setSelectionRange(slash, dot > slash ? dot : v.length);
  });
}

export function confirmDialog(o: { title: string; message: string; ok?: string; danger?: boolean }): Promise<boolean> {
  return modal<boolean>((done) => html`
    <h2>${o.title}</h2>
    <p>${o.message}</p>
    <div class="row"><span class="spacer"></span>
      <button type="button" @click=${() => done(false)}>Cancel</button>
      <button type="button" class="${o.danger ? "danger" : "primary"}" @click=${() => done(true)}>${o.ok ?? "OK"}</button></div>`,
  false, (root) => (root.querySelector("button:last-child") as HTMLElement).focus());
}

// --- Shift-Shift palette -------------------------------------------------------------------

export type PaletteItem = { id: string; label: string; group: "Recent" | "Command" | "File"; detail?: string; run: () => unknown };

const RECENT_KEY = "unkernel-ide.palette.recent";

/** Subsequence match with a score: consecutive and word-start hits score higher. */
function score(text: string, q: string): number {
  if (!q) return 1;
  const t = text.toLowerCase();
  let s = 0, at = -1, run = 0;
  for (const c of q.toLowerCase()) {
    const i = t.indexOf(c, at + 1);
    if (i < 0) return 0;
    run = i === at + 1 ? run + 1 : 0;
    s += 1 + run * 2 + (i === 0 || /[\s/._-]/.test(t[i - 1]) ? 3 : 0);
    at = i;
  }
  return s - t.length * 0.01;
}

let paletteOpen = false;

export function showPalette(items: PaletteItem[]) {
  if (paletteOpen) return;
  paletteOpen = true;
  const recentIds: string[] = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
  const host = document.createElement("div");
  document.body.append(host);
  const prev = document.activeElement as HTMLElement | null;
  let q = "", sel = 0, shown: PaletteItem[] = [];
  const close = () => {
    host.remove();
    paletteOpen = false;
  };
  const run = (it: PaletteItem | undefined) => {
    if (!it) return;
    localStorage.setItem(RECENT_KEY, JSON.stringify([it.id, ...recentIds.filter((x) => x !== it.id)].slice(0, 8)));
    close();
    prev?.focus?.();
    void it.run();
  };
  const compute = () => {
    if (!q) {
      const recent = recentIds.map((id) => items.find((i) => i.id === id)).filter((i): i is PaletteItem => !!i).map((i) => ({ ...i, group: "Recent" as const }));
      shown = [...recent, ...items.filter((i) => i.group === "Command" && !recentIds.includes(i.id)), ...items.filter((i) => i.group === "File")].slice(0, 60);
    } else {
      shown = items
        .map((i) => ({ i, s: Math.max(score(i.label, q), score(i.detail ?? "", q) * 0.8) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 60)
        .map((x) => x.i);
    }
    sel = Math.min(sel, Math.max(0, shown.length - 1));
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") close(), prev?.focus?.();
    else if (e.key === "ArrowDown") sel = Math.min(shown.length - 1, sel + 1);
    else if (e.key === "ArrowUp") sel = Math.max(0, sel - 1);
    else if (e.key === "Enter") return void run(shown[sel]);
    else return;
    e.preventDefault();
    draw();
    host.querySelector(".pal-item.active")?.scrollIntoView({ block: "nearest" });
  };
  const draw = () => {
    let lastGroup = "";
    render(html`<div class="backdrop top" @pointerdown=${(e: Event) => e.target === e.currentTarget && close()}>
      <div class="palette" role="dialog" aria-label="Command palette">
        <input placeholder="Type a command or a file name…  (↑↓ Enter, Esc)" .value=${q} spellcheck="false"
          @input=${(e: Event) => ((q = (e.target as HTMLInputElement).value), (sel = 0), compute(), draw())} @keydown=${keys} />
        <div class="pal-list">
          ${shown.length ? nothing : html`<div class="dim pal-empty">Nothing matches.</div>`}
          ${shown.map((it, i) => {
            const head = it.group !== lastGroup ? html`<div class="pal-group">${it.group}</div>` : nothing;
            lastGroup = it.group;
            return html`${head}<div class="pal-item ${i === sel ? "active" : ""}" @pointermove=${() => sel !== i && ((sel = i), draw())} @click=${() => run(it)}>
              <span>${it.label}</span>${it.detail ? html`<span class="dim">${it.detail}</span>` : nothing}</div>`;
          })}
        </div>
      </div></div>`, host);
  };
  compute();
  draw();
  host.querySelector("input")!.focus();
}

/** Shift pressed twice within 300 ms (and no other key between). */
export function onShiftShift(cb: () => void) {
  let last = 0;
  addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key !== "Shift") {
      last = 0;
      return;
    }
    if (e.repeat) return;
    const now = performance.now();
    if (now - last < 300) {
      last = 0;
      cb();
    } else last = now;
  }, true);
}
