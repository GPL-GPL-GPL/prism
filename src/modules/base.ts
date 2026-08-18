import type { AudioEngine } from "../audio/engine";
import type { Theme } from "../ui/themes";

export interface RenderCtx {
  engine: AudioEngine;
  theme: Theme;
  dt: number;
  time: number;
}

export abstract class VisualModule {
  el: HTMLElement;
  abstract readonly title: string;
  abstract readonly variants: string[];
  variant = 0;
  protected width = 0; // css px
  protected height = 0;
  protected dpr = 1;
  /** pointer position in css px, for hover readouts */
  protected mouse = { x: 0, y: 0, inside: false };
  private ro: ResizeObserver;
  private tagEl: HTMLElement;
  private btnEl: HTMLButtonElement;

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "module";
    this.tagEl = document.createElement("div");
    this.tagEl.className = "tag";
    this.btnEl = document.createElement("button");
    this.btnEl.className = "variant-btn";
    this.btnEl.addEventListener("click", (e) => {
      e.stopPropagation();
      this.cycleVariant();
    });
    this.el.appendChild(this.tagEl);
    this.el.appendChild(this.btnEl);
    this.el.addEventListener("dblclick", () => {
      this.el.classList.toggle("maxi");
    });
    this.el.addEventListener("pointermove", (e) => {
      const r = this.el.getBoundingClientRect();
      this.mouse.x = e.clientX - r.left;
      this.mouse.y = e.clientY - r.top;
      this.mouse.inside = true;
    });
    this.el.addEventListener("pointerleave", () => {
      this.mouse.inside = false;
    });
    this.ro = new ResizeObserver(() => this.handleResize());
    this.ro.observe(this.el);
  }

  /** Call after subclass constructor finishes (labels need `variants`). */
  protected finalize(): void {
    this.updateLabels();
  }

  cycleVariant(): void {
    this.variant = (this.variant + 1) % this.variants.length;
    this.updateLabels();
    this.onVariantChange();
  }

  protected onVariantChange(): void {}

  private updateLabels(): void {
    this.tagEl.textContent = this.title;
    this.btnEl.textContent = this.variants[this.variant] ?? "";
  }

  private handleResize(): void {
    const r = this.el.getBoundingClientRect();
    this.width = Math.max(1, r.width);
    this.height = Math.max(1, r.height);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.onResize();
  }

  protected abstract onResize(): void;
  abstract render(ctx: RenderCtx): void;
  dispose(): void {
    this.ro.disconnect();
    this.el.remove();
  }
}

/** 2D-canvas module base. */
export abstract class Module2D extends VisualModule {
  protected canvas: HTMLCanvasElement;
  protected g: CanvasRenderingContext2D;

  constructor() {
    super();
    this.canvas = document.createElement("canvas");
    this.el.appendChild(this.canvas);
    this.g = this.canvas.getContext("2d")!;
  }

  protected onResize(): void {
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
  }

  /** Reset transform to CSS-pixel space and clear. */
  protected begin(bg?: string): void {
    this.g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.g.globalCompositeOperation = "source-over";
    if (bg) {
      this.g.fillStyle = bg;
      this.g.fillRect(0, 0, this.width, this.height);
    } else {
      this.g.clearRect(0, 0, this.width, this.height);
    }
  }
}

/** WebGL2 module base, with a 2D overlay canvas for rulers/readouts. */
export abstract class ModuleGL extends VisualModule {
  protected canvas: HTMLCanvasElement;
  protected gl: WebGL2RenderingContext;
  protected overlay: HTMLCanvasElement;
  protected og: CanvasRenderingContext2D;

  constructor() {
    super();
    this.canvas = document.createElement("canvas");
    this.el.appendChild(this.canvas);
    const gl = this.canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (!gl) throw new Error("WebGL2 unavailable");
    this.gl = gl;
    this.overlay = document.createElement("canvas");
    this.overlay.style.zIndex = "2";
    this.overlay.style.pointerEvents = "none";
    this.el.appendChild(this.overlay);
    this.og = this.overlay.getContext("2d")!;
  }

  protected onResize(): void {
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.overlay.width = this.canvas.width;
    this.overlay.height = this.canvas.height;
  }

  /** Reset the overlay to CSS-pixel space and clear it. */
  protected beginOverlay(): void {
    this.og.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.og.clearRect(0, 0, this.width, this.height);
  }
}
