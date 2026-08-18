import { AudioEngine, type SourceKind, type ChannelMode } from "./audio/engine";
import {
  decodeAndAnalyze,
  averageCurves,
  saveCurve,
  loadCurve,
  clearCurve,
  type ReferenceCurve,
} from "./audio/reference";
import { themes, applyThemeCss, type Theme } from "./ui/themes";
import type { VisualModule, RenderCtx } from "./modules/base";
import { SpectrumModule } from "./modules/spectrum";
import { SpectrogramModule } from "./modules/spectrogram";
import { OscilloscopeModule } from "./modules/oscilloscope";
import { StereometerModule } from "./modules/stereometer";
import { WaveformModule } from "./modules/waveform";
import { LoudnessModule } from "./modules/loudness";
import { VisionModule } from "./modules/vision";

const engine = new AudioEngine();

const stage = document.getElementById("stage")!;
const hint = document.getElementById("hint")!;
const lufsReadout = document.getElementById("lufs-readout")!;
const corrReadout = document.getElementById("corr-readout")!;
const clipLight = document.getElementById("clip-light")!;
const deviceSelect = document.getElementById("device-select") as HTMLSelectElement;
const themeSelect = document.getElementById("theme-select") as HTMLSelectElement;

// ---------------------------------------------------------------- modules
const modules: Record<string, VisualModule> = {
  vision: new VisionModule(),
  spectrum: new SpectrumModule(),
  spectrogram: new SpectrogramModule(),
  oscilloscope: new OscilloscopeModule(),
  stereometer: new StereometerModule(),
  waveform: new WaveformModule(),
  loudness: new LoudnessModule(),
};
const moduleOrder = Object.keys(modules);

const layouts: Record<string, string[]> = {
  quad: ["vision", "spectrum", "spectrogram", "stereometer"],
  strip: ["spectrum", "waveform", "stereometer", "loudness"],
  studio: ["spectrum", "spectrogram", "oscilloscope", "waveform", "stereometer", "loudness"],
  focus: ["vision"],
};

let currentLayout = "quad";
let focusIndex = 0;
let active: VisualModule[] = [];

function applyLayout(name: string): void {
  currentLayout = name;
  localStorage.setItem("prism.layout", name);
  stage.className = `layout-${name}`;
  stage.replaceChildren();
  const names = name === "focus" ? [moduleOrder[focusIndex]] : layouts[name];
  active = names.map((n) => modules[n]);
  for (const m of active) {
    m.el.classList.remove("maxi");
    stage.appendChild(m.el);
  }
  document.querySelectorAll<HTMLButtonElement>("#layout-picker button").forEach((b) => {
    b.classList.toggle("active", b.dataset.layout === name);
  });
}

// ---------------------------------------------------------------- theme
let theme: Theme = themes[0];
themes.forEach((t, i) => {
  const o = document.createElement("option");
  o.value = String(i);
  o.textContent = t.name;
  themeSelect.appendChild(o);
});
themeSelect.addEventListener("change", () => {
  theme = themes[Number(themeSelect.value)];
  applyThemeCss(theme);
  localStorage.setItem("prism.theme", themeSelect.value);
});
const savedTheme = localStorage.getItem("prism.theme");
if (savedTheme && themes[Number(savedTheme)]) {
  themeSelect.value = savedTheme;
  theme = themes[Number(savedTheme)];
}
applyThemeCss(theme);

// ---------------------------------------------------------------- hint
let hintTimer = 0;
function showHint(msg: string, ms = 5000): void {
  hint.textContent = msg;
  hint.classList.remove("hidden");
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => hint.classList.add("hidden"), ms);
}

// ---------------------------------------------------------------- overlay
const goOverlay = document.getElementById("go-overlay")!;
const goBtn = document.getElementById("go-btn")!;
const goDemo = document.getElementById("go-demo")!;

function refreshOverlay(): void {
  goOverlay.classList.toggle("hidden", engine.running);
}
goBtn.addEventListener("click", () => setSource("loopback"));
goDemo.addEventListener("click", () => setSource("demo"));

// ---------------------------------------------------------------- sources
async function setSource(kind: SourceKind): Promise<void> {
  document.querySelectorAll<HTMLButtonElement>("#source-picker button").forEach((b) => {
    b.classList.toggle("active", b.dataset.source === kind);
  });
  deviceSelect.classList.toggle("hidden", kind !== "device");
  try {
    if (kind === "device") {
      await populateDevices();
      await engine.start("device", deviceSelect.value || undefined);
      showHint("Listening to input device. Route Ableton's master to it (e.g. VB-Cable) for a zero-latency feed.");
    } else if (kind === "loopback") {
      await engine.start("loopback");
      showHint('Capturing system audio. Tip: pick "Entire screen" + "Also share system audio" — the video is discarded, only audio is used.');
    } else {
      await engine.start("demo");
      showHint("Demo signal running — a little 128 BPM groove so every meter has something to chew on.");
    }
    localStorage.setItem("prism.source", kind);
  } catch (err) {
    showHint(`${(err as Error).message}`, 8000);
    document.querySelectorAll<HTMLButtonElement>("#source-picker button").forEach((b) => {
      b.classList.toggle("active", b.dataset.source === engine.sourceKind && engine.running);
    });
  }
  refreshOverlay();
}

async function populateDevices(): Promise<void> {
  // need permission once for labels
  try {
    const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
    tmp.getTracks().forEach((t) => t.stop());
  } catch {}
  const devs = await navigator.mediaDevices.enumerateDevices();
  const inputs = devs.filter((d) => d.kind === "audioinput");
  deviceSelect.replaceChildren();
  for (const d of inputs) {
    const o = document.createElement("option");
    o.value = d.deviceId;
    o.textContent = d.label || `Input ${deviceSelect.length + 1}`;
    deviceSelect.appendChild(o);
  }
}

document.querySelectorAll<HTMLButtonElement>("#source-picker button").forEach((b) => {
  b.addEventListener("click", () => setSource(b.dataset.source as SourceKind));
});
deviceSelect.addEventListener("change", () => setSource("device"));

document.querySelectorAll<HTMLButtonElement>("#layout-picker button").forEach((b) => {
  b.addEventListener("click", () => applyLayout(b.dataset.layout!));
});

clipLight.addEventListener("click", () => {
  engine.loudness.clipped = false;
  engine.resetMeters();
});

// ---------------------------------------------------------------- channel mode
const channelPicker = document.getElementById("channel-picker")!;
channelPicker.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
  b.addEventListener("click", () => {
    const mode = b.dataset.ch as ChannelMode;
    engine.setChannelMode(mode);
    localStorage.setItem("prism.channel", mode);
    channelPicker.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
    if (mode === "side") showHint("Analyzing the Side signal — what lives only in your stereo width.");
  });
});
{
  const saved = localStorage.getItem("prism.channel") as ChannelMode | null;
  if (saved) {
    engine.setChannelMode(saved);
    channelPicker
      .querySelectorAll<HTMLButtonElement>("button")
      .forEach((x) => x.classList.toggle("active", x.dataset.ch === saved));
  }
}

// ---------------------------------------------------------------- freeze
const frozenBadge = document.getElementById("frozen-badge")!;
function setFrozen(on: boolean): void {
  engine.frozen = on;
  frozenBadge.classList.toggle("hidden", !on);
  if (on) {
    showHint("Frozen. Scroll on the spectrogram to zoom in, drag to pan, hover for Hz/notes. Space resumes.");
  } else {
    hint.classList.add("hidden");
  }
}

// ---------------------------------------------------------------- projector
let projector = false;
let layoutBeforeProjector = "quad";
function setProjector(on: boolean): void {
  projector = on;
  (modules.vision as VisionModule).setBoost(on);
  if (on) {
    layoutBeforeProjector = currentLayout;
    focusIndex = moduleOrder.indexOf("vision");
    applyLayout("focus");
    document.body.classList.add("zen");
    document.documentElement.requestFullscreen().catch(() => {});
  } else {
    document.body.classList.remove("zen");
    applyLayout(layoutBeforeProjector === "focus" ? "quad" : layoutBeforeProjector);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
}
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && projector) setProjector(false);
});

// ---------------------------------------------------------------- reference curves
const refChip = document.getElementById("ref-chip")!;
const refName = document.getElementById("ref-name")!;
document.getElementById("ref-clear")!.addEventListener("click", () => {
  clearCurve();
  setReference(null);
});

function setReference(c: ReferenceCurve | null): void {
  (modules.spectrum as SpectrumModule).setReference(c);
  refChip.classList.toggle("hidden", !c);
  if (c) refName.textContent = `ref: ${c.name}`;
}

let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  e.preventDefault();
  if (e.dataTransfer?.types.includes("Files")) {
    dragDepth++;
    document.body.classList.add("dropping");
  }
});
window.addEventListener("dragleave", () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    document.body.classList.remove("dropping");
  }
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dropping");
  const files = [...(e.dataTransfer?.files ?? [])].filter((f) =>
    /^audio\/|\.(mp3|wav|flac|ogg|m4a|aac|aiff?)$/i.test(f.type + " " + f.name)
  );
  if (!files.length) return;
  showHint(`Analyzing ${files.length === 1 ? files[0].name : `${files.length} references`}…`, 60000);
  try {
    const curves: ReferenceCurve[] = [];
    for (const f of files) curves.push(await decodeAndAnalyze(f, engine.ctx));
    const curve = averageCurves(curves);
    saveCurve(curve);
    setReference(curve);
    showHint(
      "Reference curve set (dashed line on the spectrum). Red = your mix pokes above the reference. Drop another file to replace it, × to clear.",
      8000
    );
  } catch (err) {
    showHint(`Couldn't decode that: ${(err as Error).message}`, 6000);
  }
});

{
  const saved = loadCurve();
  if (saved) setReference(saved);
}

// ---------------------------------------------------------------- keys
window.addEventListener("keydown", (e) => {
  if (e.key >= "1" && e.key <= "7") {
    focusIndex = Number(e.key) - 1;
    applyLayout("focus");
  } else if (e.key === "ArrowRight" && currentLayout === "focus") {
    focusIndex = (focusIndex + 1) % moduleOrder.length;
    applyLayout("focus");
  } else if (e.key === "ArrowLeft" && currentLayout === "focus") {
    focusIndex = (focusIndex + moduleOrder.length - 1) % moduleOrder.length;
    applyLayout("focus");
  } else if (e.key === "z" || e.key === "Z") {
    document.body.classList.toggle("zen");
  } else if (e.key === "f" || e.key === "F") {
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  } else if (e.key === "v" || e.key === "V") {
    active.forEach((m) => m.cycleVariant());
  } else if (e.key === " ") {
    e.preventDefault();
    setFrozen(!engine.frozen);
  } else if (e.key === "r" || e.key === "R") {
    engine.resetMeters();
    showHint("Meters reset (integrated LUFS, peak holds, clip latch).", 2500);
  } else if (e.key === "p" || e.key === "P") {
    setProjector(!projector);
  } else if (e.key === "q") {
    applyLayout("quad");
  } else if (e.key === "s") {
    applyLayout("strip");
  } else if (e.key === "g") {
    applyLayout("studio");
  }
});

// ---------------------------------------------------------------- loop
let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (engine.running || engine.frozen) {
    engine.updateFFT();
    const ctx: RenderCtx = { engine, theme, dt, time: now / 1000 };
    for (const m of active) m.render(ctx);

    const L = engine.loudness;
    const f = (v: number) => (v === -Infinity || isNaN(v) ? "−∞" : v.toFixed(1));
    lufsReadout.textContent = `${f(L.momentary)} LUFS`;
    corrReadout.textContent = `${L.correlation >= 0 ? "+" : ""}${L.correlation.toFixed(2)}`;
    clipLight.classList.toggle("lit", L.clipped);
  }
  requestAnimationFrame(frame);
}

const savedLayout = localStorage.getItem("prism.layout");
applyLayout(savedLayout && layouts[savedLayout] ? savedLayout : "quad");
requestAnimationFrame(frame);

// Auto-reconnect: mic-style permissions persist, so a previously used input
// device comes back with zero clicks. Loopback capture can't be resumed
// without a gesture — the GO button covers that.
(async () => {
  if (localStorage.getItem("prism.source") === "device") {
    try {
      const perms = await navigator.permissions.query({ name: "microphone" as PermissionName });
      if (perms.state === "granted") {
        await setSource("device");
        return;
      }
    } catch {}
  }
  refreshOverlay();
})();
