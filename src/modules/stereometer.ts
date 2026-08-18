import { Module2D, type RenderCtx } from "./base";

// Stereometer: Lissajous / goniometer with phosphor-style persistence, plus a
// correlation bar (-1..+1). Variants follow MiniMeters: scaled / lissajous /
// dots / cloud.

const WIN = 4096;
const CORR_H = 46; // bottom strip: main correlation bar + 3 band bars

export class StereometerModule extends Module2D {
  readonly title = "stereo";
  readonly variants = ["scaled", "lissajous", "dots", "cloud"];
  private bufL = new Float32Array(WIN);
  private bufR = new Float32Array(WIN);
  private persist: HTMLCanvasElement;
  private pg: CanvasRenderingContext2D;

  constructor() {
    super();
    this.persist = document.createElement("canvas");
    this.pg = this.persist.getContext("2d")!;
    this.finalize();
  }

  protected onResize(): void {
    super.onResize();
    this.persist.width = this.canvas.width;
    this.persist.height = this.canvas.height;
  }

  render({ engine, theme }: RenderCtx): void {
    if (!engine.frozen) engine.latest(WIN, this.bufL, this.bufR);
    const w = this.width;
    const h = this.height;
    const size = Math.min(w, h - CORR_H);
    const cx = w / 2;
    const cy = (h - CORR_H) / 2;
    const scale = (size / 2) * 0.85;

    // fade the persistence buffer (phosphor decay); hold it while frozen
    const pg = this.pg;
    if (!engine.frozen) {
      pg.setTransform(1, 0, 0, 1, 0, 0);
      pg.globalCompositeOperation = "source-over";
      pg.fillStyle = "rgba(0,0,0,0.16)";
      pg.fillRect(0, 0, this.persist.width, this.persist.height);
    }

    pg.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    pg.globalCompositeOperation = "lighter";
    if (engine.frozen) {
      this.compose(engine, theme);
      return;
    }

    const step = this.variant === 3 ? 2 : 4;
    const scaled = this.variant === 0;
    pg.fillStyle = theme.accent;
    pg.strokeStyle = theme.accent;
    pg.lineWidth = 1;

    if (this.variant === 1) {
      // connected lissajous trace
      pg.globalAlpha = 0.5;
      pg.beginPath();
      for (let i = 0; i < WIN; i += 2) {
        const l = this.bufL[i];
        const r = this.bufR[i];
        // rotate 45°: x = (r - l), y = -(l + r)  → mono is vertical
        const x = cx + ((r - l) * scale) / Math.SQRT2;
        const y = cy - ((l + r) * scale) / Math.SQRT2;
        i === 0 ? pg.moveTo(x, y) : pg.lineTo(x, y);
      }
      pg.stroke();
    } else {
      for (let i = 0; i < WIN; i += step) {
        let l = this.bufL[i];
        let r = this.bufR[i];
        if (scaled) {
          // nonlinear zoom: magnify low-level detail
          const m = Math.hypot(l, r);
          if (m > 1e-6) {
            const k = Math.pow(m, 0.5) / m;
            l *= k;
            r *= k;
          }
        }
        const x = cx + ((r - l) * scale) / Math.SQRT2;
        const y = cy - ((l + r) * scale) / Math.SQRT2;
        const e = Math.min(1, Math.hypot(l, r) * 1.6);
        pg.globalAlpha = this.variant === 3 ? 0.05 + e * 0.1 : 0.12 + e * 0.5;
        const sz = this.variant === 3 ? 3.5 : 1.6;
        pg.fillRect(x - sz / 2, y - sz / 2, sz, sz);
      }
    }
    pg.globalAlpha = 1;
    this.compose(engine, theme);
  }

  private compose(
    engine: import("../audio/engine").AudioEngine,
    theme: import("../ui/themes").Theme
  ): void {
    const g = this.g;
    const w = this.width;
    const h = this.height;
    const size = Math.min(w, h - CORR_H);
    const cx = w / 2;
    const cy = (h - CORR_H) / 2;
    const scale = (size / 2) * 0.85;

    this.begin(theme.panel);
    // guides: mono axis + L/R diagonals + circle
    g.save();
    g.strokeStyle = theme.text;
    g.globalAlpha = 0.07;
    g.beginPath();
    g.moveTo(cx, cy - scale);
    g.lineTo(cx, cy + scale);
    g.moveTo(cx - scale, cy);
    g.lineTo(cx + scale, cy);
    g.moveTo(cx - scale * 0.707, cy - scale * 0.707);
    g.lineTo(cx + scale * 0.707, cy + scale * 0.707);
    g.moveTo(cx + scale * 0.707, cy - scale * 0.707);
    g.lineTo(cx - scale * 0.707, cy + scale * 0.707);
    g.stroke();
    g.beginPath();
    g.arc(cx, cy, scale, 0, Math.PI * 2);
    g.stroke();
    g.globalAlpha = 0.3;
    g.fillStyle = theme.dim;
    g.font = "9px system-ui";
    g.fillText("L", cx - scale * 0.75 - 10, cy - scale * 0.75);
    g.fillText("R", cx + scale * 0.75 + 4, cy - scale * 0.75);
    g.restore();

    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = "lighter";
    g.drawImage(this.persist, 0, 0);
    g.restore();

    // main correlation bar
    const corr = engine.loudness.correlation;
    const barY = h - CORR_H + 8;
    const barH = 8;
    g.fillStyle = theme.text;
    g.globalAlpha = 0.08;
    g.fillRect(8, barY, w - 16, barH);
    g.globalAlpha = 1;
    const mid = w / 2;
    const cw = ((w - 16) / 2) * Math.abs(corr);
    g.fillStyle = corr >= 0 ? theme.accent : theme.danger;
    if (corr >= 0) g.fillRect(mid, barY, cw, barH);
    else g.fillRect(mid - cw, barY, cw, barH);
    g.fillStyle = theme.text;
    g.globalAlpha = 0.5;
    g.fillRect(mid - 0.5, barY - 2, 1, barH + 4);
    g.globalAlpha = 0.6;
    g.font = "9px system-ui";
    g.fillText("-1", 8, barY - 3);
    g.fillText("+1", w - 20, barY - 3);
    g.globalAlpha = 1;

    // per-band correlation (low / mid / high) — find WHERE phase problems live
    const bands = engine.loudness.corrBands;
    const labels = ["LO", "MID", "HI"];
    const bandY = barY + barH + 10;
    const bandH = 6;
    const colW = (w - 16 - 16) / 3;
    for (let b = 0; b < 3; b++) {
      const x0 = 8 + b * (colW + 8);
      const bmid = x0 + colW / 2;
      g.fillStyle = theme.text;
      g.globalAlpha = 0.07;
      g.fillRect(x0, bandY, colW, bandH);
      const c = bands[b];
      const bw2 = (colW / 2) * Math.abs(c);
      g.globalAlpha = 1;
      g.fillStyle = c >= 0 ? theme.accent2 : theme.danger;
      if (c >= 0) g.fillRect(bmid, bandY, bw2, bandH);
      else g.fillRect(bmid - bw2, bandY, bw2, bandH);
      g.fillStyle = theme.text;
      g.globalAlpha = 0.4;
      g.fillRect(bmid - 0.5, bandY - 1, 1, bandH + 2);
      g.globalAlpha = 0.55;
      g.font = "8px system-ui";
      g.fillText(labels[b], x0, bandY + bandH + 9);
      g.fillStyle = c < 0 ? theme.danger : theme.dim;
      g.fillText(`${c >= 0 ? "+" : ""}${c.toFixed(2)}`, x0 + 16, bandY + bandH + 9);
      g.globalAlpha = 1;
    }
  }
}
