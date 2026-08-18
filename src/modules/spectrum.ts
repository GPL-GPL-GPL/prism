import { Module2D, type RenderCtx } from "./base";
import { SpectrumShaper } from "../audio/spectrum-dsp";
import { colormapCss } from "../gl/colormaps";
import { MAJOR_FREQS, MINOR_FREQS, fmtHz, hzAtX, noteName } from "../ui/hz";
import type { ReferenceCurve } from "../audio/reference";

export class SpectrumModule extends Module2D {
  readonly title = "spectrum";
  readonly variants = ["bars", "line", "area", "mirror", "radial"];
  private shaper = new SpectrumShaper({ points: 480 });
  private reference: ReferenceCurve | null = null;
  private refNorm: Float32Array | null = null; // 0..1 display heights
  private refOffset = 0; // dB auto-alignment, smoothed

  constructor() {
    super();
    this.finalize();
  }

  setReference(c: ReferenceCurve | null): void {
    this.reference = c;
    this.refNorm = c ? new Float32Array(this.shaper.opts.points) : null;
    this.refOffset = 0;
  }

  /** Align the curve's overall level to the program, then normalize. */
  private updateReference(dt: number): void {
    if (!this.reference || !this.refNorm) return;
    const { points, dbFloor, dbCeil, tiltDbPerOct } = this.shaper.opts;
    const span = dbCeil - dbFloor;
    const n = this.reference.db.length;

    // median level difference over the 100 Hz – 5 kHz region where the
    // program has real content
    const diffs: number[] = [];
    for (let i = 0; i < points; i += 6) {
      const f = this.shaper.frequencyAt(i);
      if (f < 100 || f > 5000) continue;
      const v = this.shaper.values[i];
      if (v <= 0.02) continue;
      const progDb = v * span + dbFloor - tiltDbPerOct * Math.log2(f / 1000);
      const ri = (i / (points - 1)) * (n - 1);
      const r0 = Math.floor(ri);
      const refDb = this.reference.db[r0] * (1 - (ri - r0)) + this.reference.db[Math.min(n - 1, r0 + 1)] * (ri - r0);
      diffs.push(progDb - refDb);
    }
    if (diffs.length > 8) {
      diffs.sort((a, b) => a - b);
      const target = diffs[Math.floor(diffs.length / 2)];
      const k = Math.min(1, dt * 1.5);
      this.refOffset += (target - this.refOffset) * k;
    }

    for (let i = 0; i < points; i++) {
      const f = this.shaper.frequencyAt(i);
      const ri = (i / (points - 1)) * (n - 1);
      const r0 = Math.floor(ri);
      const refDb =
        this.reference.db[r0] * (1 - (ri - r0)) + this.reference.db[Math.min(n - 1, r0 + 1)] * (ri - r0);
      const disp = refDb + this.refOffset + tiltDbPerOct * Math.log2(f / 1000);
      this.refNorm[i] = Math.min(1, Math.max(0, (disp - dbFloor) / span));
    }
  }

  /** Dashed reference line + red fill where the program exceeds it. */
  private drawReference(theme: import("../ui/themes").Theme): void {
    if (!this.refNorm || this.variant > 2) return;
    const g = this.g;
    const w = this.width;
    const h = this.height;
    const n = this.refNorm.length;
    const margin = 2 / (this.shaper.opts.dbCeil - this.shaper.opts.dbFloor); // 2 dB

    // exceed regions
    g.save();
    g.fillStyle = theme.danger;
    g.globalAlpha = 0.4;
    for (let i = 0; i < n; i++) {
      const v = this.shaper.values[i];
      const r = this.refNorm[i];
      if (v > r + margin && r > 0.005) {
        const x = (i / (n - 1)) * w;
        const bw = w / n + 1;
        g.fillRect(x, h - v * h, bw, (v - r) * h);
      }
    }
    g.restore();

    g.save();
    g.strokeStyle = theme.text;
    g.globalAlpha = 0.65;
    g.setLineDash([5, 4]);
    g.lineWidth = 1.4;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w;
      const y = h - this.refNorm[i] * h;
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    }
    g.stroke();
    g.restore();
  }

  render({ engine, theme, dt }: RenderCtx): void {
    this.themeMap = theme.colormap;
    if (!engine.frozen) this.shaper.update(engine.binsDb, engine.binHz, dt);
    const g = this.g;
    const w = this.width;
    const h = this.height;
    this.begin(theme.panel);

    if (this.variant !== 4) this.drawGridlines(theme);

    const v = this.shaper.values;
    const p = this.shaper.peaks;
    const n = v.length;

    const grad = g.createLinearGradient(0, h, 0, 0);
    grad.addColorStop(0, theme.grad[0]);
    grad.addColorStop(0.55, theme.grad[1]);
    grad.addColorStop(1, theme.grad[2]);

    switch (this.variant) {
      case 0: {
        // bars with peak-hold caps
        const bars = Math.min(96, Math.max(24, Math.floor(w / 9)));
        const step = n / bars;
        const bw = w / bars;
        g.fillStyle = grad;
        for (let b = 0; b < bars; b++) {
          let m = 0;
          let pk = 0;
          const i0 = Math.floor(b * step);
          const i1 = Math.floor((b + 1) * step);
          for (let i = i0; i < i1; i++) {
            if (v[i] > m) m = v[i];
            if (p[i] > pk) pk = p[i];
          }
          const bh = m * h;
          g.globalAlpha = 0.92;
          g.fillRect(b * bw + 1, h - bh, bw - 2, bh);
          g.globalAlpha = 1;
          g.fillStyle = theme.text;
          g.fillRect(b * bw + 1, h - pk * h - 2, bw - 2, 2);
          g.fillStyle = grad;
        }
        break;
      }
      case 1: {
        // pure line + peak line
        this.strokeCurve(v, w, h, theme.accent, 2, true);
        this.strokeCurve(p, w, h, theme.dim, 1, false);
        break;
      }
      case 2: {
        // filled area with glow
        g.save();
        g.globalCompositeOperation = "lighter";
        g.beginPath();
        g.moveTo(0, h);
        for (let i = 0; i < n; i++) g.lineTo((i / (n - 1)) * w, h - v[i] * h);
        g.lineTo(w, h);
        g.closePath();
        g.globalAlpha = 0.75;
        g.fillStyle = grad;
        g.fill();
        g.restore();
        this.strokeCurve(v, w, h, theme.accent, 1.6, true);
        break;
      }
      case 3: {
        // mirrored around the vertical center
        g.save();
        g.globalCompositeOperation = "lighter";
        g.fillStyle = grad;
        const bars = Math.min(120, Math.max(32, Math.floor(w / 7)));
        const step = n / bars;
        const bw = w / bars;
        for (let b = 0; b < bars; b++) {
          let m = 0;
          const i0 = Math.floor(b * step);
          const i1 = Math.floor((b + 1) * step);
          for (let i = i0; i < i1; i++) if (v[i] > m) m = v[i];
          const bh = (m * h) / 2;
          g.globalAlpha = 0.85;
          g.fillRect(b * bw + 0.5, h / 2 - bh, bw - 1, bh * 2);
        }
        g.restore();
        break;
      }
      case 4: {
        // radial: low freqs at the top, sweeping clockwise
        const cx = w / 2;
        const cy = h / 2;
        const r0 = Math.min(w, h) * 0.16;
        const r1 = Math.min(w, h) * 0.48;
        g.save();
        g.globalCompositeOperation = "lighter";
        for (let i = 0; i < n; i += 2) {
          const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
          const len = v[i] * (r1 - r0);
          const t = i / n;
          g.strokeStyle = colormapCss(this.themeMap, 0.25 + v[i] * 0.75);
          g.globalAlpha = 0.35 + v[i] * 0.65;
          g.lineWidth = Math.max(1.2, (Math.PI * 2 * r0) / (n / 2) - 1);
          g.beginPath();
          g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
          g.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
          g.stroke();
          void t;
        }
        g.restore();
        // center pulse driven by the low end
        let low = 0;
        for (let i = 0; i < 40; i++) low = Math.max(low, v[i]);
        g.beginPath();
        g.arc(cx, cy, r0 * (0.55 + low * 0.4), 0, Math.PI * 2);
        g.fillStyle = theme.accent;
        g.globalAlpha = 0.12 + low * 0.5;
        g.fill();
        g.globalAlpha = 1;
        break;
      }
    }

    this.updateReference(dt);
    this.drawReference(theme);
    if (this.variant !== 4) this.drawLabels(theme);
    this.drawHover(engine, theme);
  }

  private themeMap: import("../gl/colormaps").ColormapName = "neon";

  private strokeCurve(
    data: Float32Array,
    w: number,
    h: number,
    color: string,
    lw: number,
    glow: boolean
  ): void {
    const g = this.g;
    const n = data.length;
    g.save();
    if (glow) {
      g.shadowColor = color;
      g.shadowBlur = 10;
    }
    g.strokeStyle = color;
    g.lineWidth = lw;
    g.lineJoin = "round";
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w;
      const y = h - data[i] * h;
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    }
    g.stroke();
    g.restore();
  }

  private drawGridlines(theme: import("../ui/themes").Theme): void {
    const g = this.g;
    const w = this.width;
    const h = this.height;

    g.lineWidth = 1;
    g.strokeStyle = theme.text;
    g.globalAlpha = 0.06;
    g.beginPath();
    for (const f of MAJOR_FREQS) {
      const x = this.shaper.xOf(f) * w;
      g.moveTo(x, 0);
      g.lineTo(x, h);
    }
    g.stroke();
    g.globalAlpha = 0.025;
    g.beginPath();
    for (const f of MINOR_FREQS) {
      const x = this.shaper.xOf(f) * w;
      g.moveTo(x, 0);
      g.lineTo(x, h);
    }
    for (let db = -80; db < 0; db += 20) {
      const y =
        (1 -
          (db - this.shaper.opts.dbFloor) / (this.shaper.opts.dbCeil - this.shaper.opts.dbFloor)) *
        h;
      g.moveTo(0, y);
      g.lineTo(w, y);
    }
    g.stroke();
    g.globalAlpha = 1;
  }

  /** Label strip drawn on top of the bars, with a scrim for readability. */
  private drawLabels(theme: import("../ui/themes").Theme): void {
    const g = this.g;
    const w = this.width;
    const h = this.height;

    const scrim = g.createLinearGradient(0, h - 22, 0, h);
    scrim.addColorStop(0, "rgba(0,0,0,0)");
    scrim.addColorStop(1, "rgba(0,0,0,0.55)");
    g.fillStyle = scrim;
    g.fillRect(0, h - 22, w, 22);

    g.fillStyle = theme.text;
    g.font = "9px system-ui";
    g.textAlign = "center";
    g.globalAlpha = 0.75;
    for (const f of MAJOR_FREQS) {
      const x = this.shaper.xOf(f) * w;
      g.fillText(fmtHz(f), Math.min(w - 10, Math.max(10, x)), h - 4);
    }
    g.globalAlpha = 0.4;
    for (const f of [30, 40, 60, 80, 150, 300, 700, 1500, 3000, 7000, 15000]) {
      const x = this.shaper.xOf(f) * w;
      g.fillText(fmtHz(f), x, h - 4);
    }
    g.textAlign = "left";
    g.globalAlpha = 1;
  }

  /** Crosshair + Hz/note/dB readout under the cursor. */
  private drawHover(
    engine: import("../audio/engine").AudioEngine,
    theme: import("../ui/themes").Theme
  ): void {
    if (!this.mouse.inside || this.variant === 4) return;
    const g = this.g;
    const w = this.width;
    const h = this.height;
    const t = Math.max(0, Math.min(1, this.mouse.x / w));
    const f = hzAtX(t);

    // actual (untilted) level from the raw FFT at this frequency
    const bin = f / engine.binHz;
    const b0 = Math.min(engine.binsDb.length - 2, Math.max(0, Math.floor(bin)));
    const frac = bin - b0;
    const db = engine.binsDb[b0] * (1 - frac) + engine.binsDb[b0 + 1] * frac;

    g.strokeStyle = theme.text;
    g.globalAlpha = 0.25;
    g.beginPath();
    g.moveTo(this.mouse.x, 0);
    g.lineTo(this.mouse.x, h);
    g.stroke();
    g.globalAlpha = 1;

    const label = `${f < 100 ? f.toFixed(1) : Math.round(f)} Hz · ${noteName(f)} · ${
      db <= -120 ? "−∞" : db.toFixed(1)
    } dB`;
    g.font = "600 11px system-ui";
    const tw = g.measureText(label).width + 14;
    const bx = Math.min(w - tw - 4, Math.max(4, this.mouse.x + 8));
    const by = Math.max(6, Math.min(h - 30, this.mouse.y - 26));
    g.fillStyle = "rgba(0,0,0,0.72)";
    g.beginPath();
    g.roundRect(bx, by, tw, 20, 5);
    g.fill();
    g.fillStyle = theme.text;
    g.fillText(label, bx + 7, by + 14);
  }
}
