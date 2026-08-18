import type { ColormapName } from "../gl/colormaps";

export interface Theme {
  name: string;
  bg: string;
  panel: string;
  text: string;
  dim: string;
  accent: string;
  accent2: string;
  danger: string;
  /** low → high gradient used by bars, waveform bands, meters */
  grad: [string, string, string];
  colormap: ColormapName;
}

export const themes: Theme[] = [
  {
    name: "Nebula",
    bg: "#07080c",
    panel: "#0b0d14",
    text: "#e8ecf4",
    dim: "#8b93a7",
    accent: "#58f0d2",
    accent2: "#b26bff",
    danger: "#ff4d6d",
    grad: ["#2a3cff", "#b26bff", "#58f0d2"],
    colormap: "neon",
  },
  {
    name: "Inferno",
    bg: "#0a0605",
    panel: "#120a08",
    text: "#f4ece6",
    dim: "#a08b80",
    accent: "#ffb02e",
    accent2: "#ff4d2e",
    danger: "#ff2e5f",
    grad: ["#7a1a06", "#ff6a00", "#ffd166"],
    colormap: "inferno",
  },
  {
    name: "Glacier",
    bg: "#05070c",
    panel: "#080c14",
    text: "#e6eef8",
    dim: "#7f93ad",
    accent: "#5ad0ff",
    accent2: "#7f8cff",
    danger: "#ff5a7a",
    grad: ["#123d7a", "#2f9fdd", "#bff3ff"],
    colormap: "ice",
  },
  {
    name: "Acid",
    bg: "#060905",
    panel: "#0a0f08",
    text: "#eaf6e6",
    dim: "#87a37f",
    accent: "#8bff3d",
    accent2: "#2effc8",
    danger: "#ff6a3d",
    grad: ["#0f5f2a", "#4ddd35", "#eaff8a"],
    colormap: "acid",
  },
  {
    name: "Viridian",
    bg: "#070809",
    panel: "#0b0e10",
    text: "#eef2ef",
    dim: "#8fa39a",
    accent: "#5ec962",
    accent2: "#21918c",
    danger: "#ff5a6e",
    grad: ["#3b528b", "#21918c", "#fde725"],
    colormap: "viridis",
  },
];

export function applyThemeCss(t: Theme): void {
  const r = document.documentElement.style;
  r.setProperty("--bg", t.bg);
  r.setProperty("--panel", t.panel);
  r.setProperty("--text", t.text);
  r.setProperty("--text-dim", t.dim);
  r.setProperty("--accent", t.accent);
  r.setProperty("--accent2", t.accent2);
  r.setProperty("--danger", t.danger);
}
