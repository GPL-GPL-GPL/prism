import { Module2D, type RenderCtx } from "./base";

// Loudness: BS.1770 LUFS (momentary / short-term / integrated) + sample-peak
// bars with peak hold. Variants: meters / big / history.

const DB_TOP = 0;
const DB_BOT = -60;

export class LoudnessModule extends Module2D {
  readonly title = "loudness";
  readonly variants = ["meters", "big", "history"];
  private stHistory: number[] = [];
  private histWait = 0;

  constructor() {
    super();
    this.finalize();
  }

  render({ engine, theme, dt }: RenderCtx): void {
    const L = engine.loudness;
    const g = this.g;
    const w = this.width;
    const h = this.height;
    this.begin(theme.panel);

    if (!engine.frozen) this.histWait += dt;
    if (this.histWait > 0.2) {
      this.histWait = 0;
      this.stHistory.push(L.shortTerm);
      if (this.stHistory.length > 600) this.stHistory.shift();
    }

    const fmt = (v: number) => (v === -Infinity || isNaN(v) ? "−∞" : v.toFixed(1));

    if (this.variant === 1) {
      // big momentary readout
      const m = L.momentary;
      g.textAlign = "center";
      g.fillStyle = theme.accent;
      g.font = `700 ${Math.min(h * 0.36, w * 0.24)}px "Segoe UI", system-ui`;
      g.fillText(fmt(m), w / 2, h * 0.48);
      g.fillStyle = theme.dim;
      g.font = `600 ${Math.max(10, h * 0.05)}px system-ui`;
      g.fillText("LUFS  MOMENTARY", w / 2, h * 0.58);
      g.font = `500 ${Math.max(11, h * 0.07)}px system-ui`;
      g.fillStyle = theme.text;
      g.fillText(`S ${fmt(L.shortTerm)}    I ${fmt(L.integrated)}`, w / 2, h * 0.75);
      g.textAlign = "left";
      return;
    }

    if (this.variant === 2) {
      // short-term history graph with -14 / -23 reference lines
      const n = this.stHistory.length;
      const y = (v: number) => {
        const t = (v - -40) / (0 - -40);
        return h - Math.max(0, Math.min(1, t)) * (h - 24) - 4;
      };
      for (const [ref, label] of [
        [-14, "-14 streaming"],
        [-23, "-23 broadcast"],
      ] as [number, string][]) {
        g.strokeStyle = theme.dim;
        g.globalAlpha = 0.25;
        g.setLineDash([4, 4]);
        g.beginPath();
        g.moveTo(0, y(ref));
        g.lineTo(w, y(ref));
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = 0.5;
        g.fillStyle = theme.dim;
        g.font = "9px system-ui";
        g.fillText(label, 6, y(ref) - 3);
        g.globalAlpha = 1;
      }
      if (n > 1) {
        g.strokeStyle = theme.accent;
        g.lineWidth = 2;
        g.lineJoin = "round";
        g.beginPath();
        for (let i = 0; i < n; i++) {
          const x = w - (n - 1 - i) * 2;
          if (x < 0) continue;
          const yy = y(this.stHistory[i]);
          g.lineTo(x, yy);
        }
        g.stroke();
      }
      g.fillStyle = theme.text;
      g.font = "600 12px system-ui";
      g.fillText(`S ${fmt(L.shortTerm)} LUFS   I ${fmt(L.integrated)}`, 6, h - 8);
      return;
    }

    // default: dual peak bars + LUFS column
    const pad = 10;
    const barW = Math.min(26, w * 0.12);
    const meterH = h - pad * 2 - 14;
    const toY = (db: number) => {
      const t = (Math.max(DB_BOT, Math.min(DB_TOP, db)) - DB_BOT) / (DB_TOP - DB_BOT);
      return pad + (1 - t) * meterH;
    };

    const drawBar = (x: number, db: number, hold: number, rms: number, label: string) => {
      g.fillStyle = theme.text;
      g.globalAlpha = 0.06;
      g.fillRect(x, pad, barW, meterH);
      g.globalAlpha = 1;
      const grad = g.createLinearGradient(0, pad + meterH, 0, pad);
      grad.addColorStop(0, theme.grad[0]);
      grad.addColorStop(0.7, theme.grad[1]);
      grad.addColorStop(0.92, theme.grad[2]);
      grad.addColorStop(1, theme.danger);
      g.fillStyle = grad;
      const yy = toY(db);
      g.fillRect(x, yy, barW, pad + meterH - yy);
      // rms core
      g.globalAlpha = 0.55;
      g.fillStyle = "#ffffff";
      const ry = toY(rms);
      g.fillRect(x + barW * 0.3, ry, barW * 0.4, pad + meterH - ry);
      g.globalAlpha = 1;
      // hold tick
      if (hold > DB_BOT) {
        g.fillStyle = hold > -0.1 ? theme.danger : theme.text;
        g.fillRect(x, toY(hold) - 1, barW, 2);
      }
      g.fillStyle = theme.dim;
      g.font = "9px system-ui";
      g.textAlign = "center";
      g.fillText(label, x + barW / 2, h - 4);
      g.textAlign = "left";
    };

    drawBar(pad, L.peakL, L.holdL, L.rmsL, "L");
    drawBar(pad + barW + 6, L.peakR, L.holdR, L.rmsR, "R");

    // dB scale
    g.fillStyle = theme.dim;
    g.font = "8px system-ui";
    g.globalAlpha = 0.6;
    for (let db = 0; db >= DB_BOT; db -= 12) {
      g.fillText(`${db}`, pad + barW * 2 + 12, toY(db) + 3);
    }
    g.globalAlpha = 1;

    // LUFS column
    const tx = pad + barW * 2 + 40;
    if (tx < w - 60) {
      const rows: [string, string, string][] = [
        ["M", fmt(L.momentary), theme.accent],
        ["S", fmt(L.shortTerm), theme.text],
        ["I", fmt(L.integrated), theme.text],
      ];
      g.font = "600 15px system-ui";
      rows.forEach(([k, v, c], i) => {
        const yy = pad + 22 + i * 26;
        g.fillStyle = theme.dim;
        g.font = "600 10px system-ui";
        g.fillText(k, tx, yy);
        g.fillStyle = c;
        g.font = "600 16px system-ui";
        g.fillText(v, tx + 16, yy);
      });
      g.fillStyle = theme.dim;
      g.font = "9px system-ui";
      g.fillText("LUFS", tx, pad + 22 + 3 * 26);
      g.fillText(`corr ${engine.loudness.correlation.toFixed(2)}`, tx, pad + 22 + 3 * 26 + 16);
    }
  }
}
