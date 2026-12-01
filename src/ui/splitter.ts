// Draggable splitters between the IDE's panes (the lit-resizable-split-pane
// pattern): pointerdown on a thin divider, pointermove/pointerup on
// document, the size clamped on every move and saved to localStorage once,
// when the drag ends. The size goes into a CSS variable on the host, which
// the grid in style.css uses. While dragging, the host gets the class
// "resizing", which turns off pointer events in the preview iframe (it
// would swallow pointermove) and shows the resize cursor everywhere.

export type SplitterOptions = {
  /** localStorage key and CSS variable name (--<name>). */
  name: string;
  /** "x": a vertical divider that changes a width; "y": a horizontal one that changes a height. */
  axis: "x" | "y";
  /** Which edge of the container the size is measured from. */
  from: "start" | "end";
  /** The element the size is relative to. */
  container: () => HTMLElement | null;
  unit: "px" | "%";
  initial: number;
  min: number;
  /** Max size; for px a function of the container size. */
  max: number | ((containerSize: number) => number);
  /** Pixels between the container's edge and where the size starts (e.g. the activity bar). */
  offset?: () => number;
  /** Called after every change (e.g. to refit the terminal). */
  onResize?: () => void;
};

const KEY = "unkernel-ide.layout.";

export class Splitter {
  value: number;
  #onMove = (e: PointerEvent) => this.#move(e);
  #onUp = () => this.#end();

  constructor(readonly host: HTMLElement, readonly o: SplitterOptions) {
    const saved = Number(localStorage.getItem(KEY + o.name));
    this.value = Number.isFinite(saved) && saved > 0 ? saved : o.initial;
    this.#apply();
  }

  /** Bind to the divider's pointerdown. */
  start = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); // no text selection while dragging
    this.host.classList.add("resizing", this.o.axis === "x" ? "resizing-x" : "resizing-y");
    (e.currentTarget as HTMLElement | null)?.classList.add("dragging");
    document.addEventListener("pointermove", this.#onMove);
    document.addEventListener("pointerup", this.#onUp);
  };

  /** Bind to the divider's dblclick: back to the default size. */
  reset = () => {
    this.value = this.o.initial;
    localStorage.removeItem(KEY + this.o.name);
    this.#apply();
  };

  #move(e: PointerEvent) {
    const box = this.o.container()?.getBoundingClientRect();
    if (!box) return;
    const size = this.o.axis === "x" ? box.width : box.height;
    const pos = this.o.axis === "x"
      ? (this.o.from === "start" ? e.clientX - box.left : box.right - e.clientX)
      : (this.o.from === "start" ? e.clientY - box.top : box.bottom - e.clientY);
    const v = this.o.unit === "%" ? (pos / size) * 100 : pos - (this.o.offset?.() ?? 0);
    const max = typeof this.o.max === "function" ? this.o.max(size) : this.o.max;
    this.value = Math.round(Math.min(max, Math.max(this.o.min, v)) * 10) / 10;
    this.#apply();
  }

  #end() {
    this.host.classList.remove("resizing", "resizing-x", "resizing-y");
    this.host.querySelectorAll(".split.dragging").forEach((d) => d.classList.remove("dragging"));
    document.removeEventListener("pointermove", this.#onMove);
    document.removeEventListener("pointerup", this.#onUp);
    localStorage.setItem(KEY + this.o.name, String(this.value));
  }

  #apply() {
    this.host.style.setProperty(`--${this.o.name}`, `${this.value}${this.o.unit}`);
    this.o.onResize?.();
  }
}
