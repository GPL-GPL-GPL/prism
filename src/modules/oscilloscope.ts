import { Module2D, type RenderCtx } from "./base";
import { noteName } from "../ui/hz";

// Pitch-locked oscilloscope: estimates f0 by autocorrelation on the recent
// window, then triggers on a rising zero-crossing so the wave holds still
// (MiniMeters "Pitch Tracking" behaviour).

const WIN = 8192;

export class OscilloscopeModule extends Module2D {
  readonly title = "oscilloscope";
  readonly variants = ["glow", "filled", "stereo", "free"];
  private bufL = new Float32Array(WIN);
  private bufR = new Float32Array(WIN);
  private mono = new Float32Array(WIN);
  private lastF0 = 0;
  private lastF0Time = -10;

  constructor() {
    super();
    this.finalize();
  }

  render({ engine, theme, time }: RenderCtx): void {
    this.now = time;
    if (!engine.frozen) {
      engine.latest(WIN, this.bufL, this.bufR);
      for (let i = 0; i < WIN; i++) this.mono[i] = (this.bufL[i] + this.bufR[i]) * 0.5;
    }

    const g = this.g;
    const w = this.width;
    const h = this.height;
    this.begin(theme.panel);

    // center line
    g.strokeStyle = theme.text;
    g.globalAlpha = 0.07;
    g.beginPath();
    g.moveTo(0, h / 2);
    g.lineTo(w, h / 2);
    g.stroke();
    g.globalAlpha = 1;

    const sr = engine.sampleRate;
    let span: number;
    let start: number;

    if (this.variant === 3) {
      // free-running
      span = Math.floor(sr * 0.024);
      start = WIN - span;
    } else {
      const f0 = this.estimateF0(sr);
      const period = f0 > 0 ? sr / f0 : sr * 0.006;
      const cycles = Math.max(2, Math.min(6, Math.round((sr * 0.02) / period)));
      span = Math.min(WIN - 256, Math.floor(period * cycles));
      start = this.findTrigger(span);
    }

    const amp = h * 0.42;

    if (this.variant === 2) {
      this.trace(this.bufL, start, span, w, h / 2 - h * 0.02, amp * 0.5, theme.accent, false);
      this.trace(this.bufR, start, span, w, h / 2 + h * 0.02, amp * 0.5, theme.accent2, false);
    } else if (this.variant === 1) {
      // filled lobe
      g.save();
      g.globalCompositeOperation = "lighter";
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, theme.grad[2]);
      grad.addColorStop(0.5, theme.grad[1]);
      grad.addColorStop(1, theme.grad[0]);
      g.fillStyle = grad;
      g.globalAlpha = 0.8;
      g.beginPath();
      g.moveTo(0, h / 2);
      for (let i = 0; i < span; i++) {
        g.lineTo((i / span) * w, h / 2 - this.mono[start + i] * amp);
      }
      g.lineTo(w, h / 2);
      g.closePath();
      g.fill();
      g.restore();
      this.trace(this.mono, start, span, w, h / 2, amp, theme.text, false);
    } else {
      this.trace(this.mono, start, span, w, h / 2, amp, theme.accent, true);
    }

    // detected-pitch chip (the x axis is time, so we show f0 instead of a ruler)
    if (this.variant !== 3 && this.lastF0 > 0 && this.now - this.lastF0Time < 1.2) {
      const label = `≈ ${this.lastF0 < 100 ? this.lastF0.toFixed(1) : Math.round(this.lastF0)} Hz · ${noteName(this.lastF0)}`;
      g.font = "600 11px system-ui";
      const tw = g.measureText(label).width + 14;
      g.fillStyle = "rgba(0,0,0,0.55)";
      g.beginPath();
      g.roundRect(w - tw - 8, h - 28, tw, 20, 5);
      g.fill();
      g.fillStyle = theme.dim;
      g.fillText(label, w - tw - 1, h - 14);
    }
  }

  private now = 0;

  private trace(
    buf: Float32Array,
    start: number,
    span: number,
    w: number,
    cy: number,
    amp: number,
    color: string,
    glow: boolean
  ): void {
    const g = this.g;
    g.save();
    if (glow) {
      g.shadowColor = color;
      g.shadowBlur = 14;
      g.lineWidth = 2;
    } else {
      g.lineWidth = 1.6;
    }
    g.strokeStyle = color;
    g.lineJoin = "round";
    g.beginPath();
    const step = Math.max(1, Math.floor(span / (w * 2)));
    for (let i = 0; i < span; i += step) {
      const x = (i / span) * w;
      const y = cy - buf[start + i] * amp;
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    }
    g.stroke();
    g.restore();
  }

  /** Coarse autocorrelation f0 estimate over 50–1000 Hz. */
  private estimateF0(sr: number): number {
    const n = 2048;
    const off = WIN - n;
    let energy = 0;
    for (let i = 0; i < n; i++) energy += this.mono[off + i] * this.mono[off + i];
    if (energy < 1e-4) return this.lastF0;

    const minLag = Math.floor(sr / 1000);
    const maxLag = Math.min(n - 1, Math.floor(sr / 50));
    let bestLag = 0;
    let best = 0;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let sum = 0;
      for (let i = 0; i < n - lag; i += 2) sum += this.mono[off + i] * this.mono[off + i + lag];
      if (sum > best) {
        best = sum;
        bestLag = lag;
      }
    }
    if (bestLag === 0 || best < energy * 0.25) return this.lastF0;
    const f0 = sr / bestLag;
    this.lastF0 = this.lastF0 === 0 ? f0 : this.lastF0 * 0.6 + f0 * 0.4;
    this.lastF0Time = this.now;
    return this.lastF0;
  }

  /** Rising zero-crossing nearest to the ideal start, with hysteresis. */
  private findTrigger(span: number): number {
    const ideal = WIN - span - 64;
    const searchBack = Math.min(ideal, 2400);
    let armed = false;
    for (let i = ideal; i > ideal - searchBack; i--) {
      const s = this.mono[i];
      if (!armed && s < -0.004) armed = true;
      else if (armed && s >= 0.004 && this.mono[i + 1] > s) return i;
    }
    return ideal;
  }
}
