import { Module2D, type RenderCtx } from "./base";
import { colormapCss } from "../gl/colormaps";

// Scrolling waveform history. Variants: multiband (DJ-style 3-band tint à la
// MiniMeters), solid, colormap-by-level, rms (outline + core).

export class WaveformModule extends Module2D {
  readonly title = "waveform";
  readonly variants = ["multiband", "solid", "colormap", "rms"];
  private history: HTMLCanvasElement;
  private hg: CanvasRenderingContext2D;
  private colWait = 0;
  private bufL = new Float32Array(2048);
  private bufR = new Float32Array(2048);

  // simple one-pole band split state
  private lp1 = 0;
  private lp2 = 0;

  constructor() {
    super();
    this.history = document.createElement("canvas");
    this.hg = this.history.getContext("2d")!;
    this.finalize();
  }

  protected onResize(): void {
    super.onResize();
    // preserve as much history as possible on resize
    const old = this.history;
    this.history = document.createElement("canvas");
    this.history.width = Math.max(2, this.canvas.width);
    this.history.height = Math.max(2, this.canvas.height);
    this.hg = this.history.getContext("2d")!;
    if (old.width > 2) this.hg.drawImage(old, 0, 0, this.history.width, this.history.height);
  }

  protected onVariantChange(): void {
    this.hg.clearRect(0, 0, this.history.width, this.history.height);
  }

  render({ engine, theme, dt }: RenderCtx): void {
    const colsPerSec = 90;
    if (!engine.frozen) this.colWait += dt * colsPerSec;
    const cols = Math.min(6, Math.floor(this.colWait));

    if (cols > 0 && this.history.width > 2) {
      this.colWait -= cols;
      const hw = this.history.width;
      const hh = this.history.height;
      const hg = this.hg;

      // scroll left by `cols` device px
      hg.setTransform(1, 0, 0, 1, 0, 0);
      hg.globalCompositeOperation = "copy";
      hg.drawImage(this.history, -cols, 0);
      hg.globalCompositeOperation = "source-over";
      hg.clearRect(hw - cols, 0, cols, hh);

      // analyse the freshest slice of audio for this column
      const n = Math.min(2048, Math.max(256, Math.floor(engine.sampleRate / colsPerSec) * 2));
      engine.latest(n, this.bufL, this.bufR);

      let peak = 0;
      let sumSq = 0;
      let eLow = 0;
      let eMid = 0;
      let eHigh = 0;
      const sr = engine.sampleRate;
      const kLow = 1 - Math.exp((-2 * Math.PI * 200) / sr);
      const kMid = 1 - Math.exp((-2 * Math.PI * 2200) / sr);
      for (let i = 0; i < n; i++) {
        const s = (this.bufL[i] + this.bufR[i]) * 0.5;
        const a = Math.abs(s);
        if (a > peak) peak = a;
        sumSq += s * s;
        this.lp1 += kLow * (s - this.lp1);
        this.lp2 += kMid * (s - this.lp2);
        const low = this.lp1;
        const mid = this.lp2 - this.lp1;
        const high = s - this.lp2;
        eLow += low * low;
        eMid += mid * mid;
        eHigh += high * high;
      }
      const rms = Math.sqrt(sumSq / n);

      const cy = hh / 2;
      const amp = hh * 0.48;
      const ph = Math.max(1, peak * amp);
      const rh = Math.max(1, rms * amp * 1.35);

      let color: string;
      if (this.variant === 0) {
        const tot = eLow + eMid + eHigh + 1e-9;
        // energy mix → theme band colors
        const l = eLow / tot;
        const m = eMid / tot;
        const hgh = eHigh / tot;
        color = this.mixColors(theme.grad, l, m, hgh);
      } else if (this.variant === 2) {
        color = colormapCss(theme.colormap, Math.min(1, rms * 3.2));
      } else {
        color = theme.accent;
      }

      for (let c = 0; c < cols; c++) {
        const x = hw - cols + c;
        if (this.variant === 3) {
          hg.fillStyle = theme.dim;
          hg.globalAlpha = 0.4;
          hg.fillRect(x, cy - ph, 1, ph * 2);
          hg.globalAlpha = 1;
          hg.fillStyle = color;
          hg.fillRect(x, cy - rh, 1, rh * 2);
        } else {
          hg.fillStyle = color;
          hg.globalAlpha = 0.55;
          hg.fillRect(x, cy - ph, 1, ph * 2);
          hg.globalAlpha = 1;
          hg.fillRect(x, cy - rh, 1, rh * 2);
        }
      }
    }

    // compose to screen
    const g = this.g;
    this.begin(theme.panel);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.history, 0, 0, this.canvas.width, this.canvas.height);
    g.restore();

    // center line
    g.strokeStyle = theme.text;
    g.globalAlpha = 0.08;
    g.beginPath();
    g.moveTo(0, this.height / 2);
    g.lineTo(this.width, this.height / 2);
    g.stroke();
    g.globalAlpha = 1;
  }

  private mixColors(grad: [string, string, string], a: number, b: number, c: number): string {
    const pa = this.parse(grad[0]);
    const pb = this.parse(grad[1]);
    const pc = this.parse(grad[2]);
    const r = pa[0] * a + pb[0] * b + pc[0] * c;
    const g = pa[1] * a + pb[1] * b + pc[1] * c;
    const bl = pa[2] * a + pb[2] * b + pc[2] * c;
    return `rgb(${r | 0},${g | 0},${bl | 0})`;
  }

  private parseCache = new Map<string, [number, number, number]>();
  private parse(hex: string): [number, number, number] {
    let v = this.parseCache.get(hex);
    if (!v) {
      v = [
        parseInt(hex.slice(1, 3), 16),
        parseInt(hex.slice(3, 5), 16),
        parseInt(hex.slice(5, 7), 16),
      ];
      this.parseCache.set(hex, v);
    }
    return v;
  }
}
