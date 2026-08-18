# Prism

Free, GPU-shader audio visualizer suite in the spirit of **MiniMeters** and **Excite Audio VISION 4X** (the Noisia one) — built to run alongside Ableton Live on a second monitor. No paid tools, no installs beyond `npm`, runs in Chrome/Edge.

**Start it**: double-click **Prism** on the desktop (or `Prism.cmd` in this folder) — it serves the built app and opens a chromeless Chrome window. Then click the one **Visualize Ableton** button and Share. Done.

For development: `npm run dev` → http://localhost:5199.

## Modules (7)

| Module | Variants (⟳ hover top-right, or press V) | Notes |
|---|---|---|
| **Vision** | landscape / wire / silk / points | 3D spectrogram landscape flowing away from camera, bass-reactive |
| **Spectrum** | bars / line / area / mirror / radial | 4.5 dB/oct slope (SPAN/Pro-Q convention), peak hold, log 20 Hz–20 k |
| **Spectrogram** | flow / crisp / vertical | "flow" = VISION-style fluid look (blur + saturation encode loudness) |
| **Oscilloscope** | glow / filled / stereo / free | pitch-locked trigger (autocorrelation), like MiniMeters Pitch Tracking |
| **Stereo** | scaled / lissajous / dots / cloud | phosphor-persistence goniometer + correlation bar −1…+1 |
| **Waveform** | multiband / solid / colormap / rms | DJ-style 3-band coloring (low/mid/high energy) |
| **Loudness** | meters / big / history | real ITU-R BS.1770-4 LUFS: momentary / short-term / gated integrated |

The LUFS engine runs K-weighting biquads (re-derived per sample rate) in an AudioWorklet with 100 ms blocks, 400 ms/3 s windows, −70 LUFS absolute + −10 LU relative gating — the same math as a broadcast meter.

## Getting Ableton into it

Pick one (top-left source picker):

1. **System / Tab** (zero setup): captures Windows system audio via the screen-share picker. Choose **Entire screen** and tick **"Also share system audio."** The video track is discarded — only audio is analyzed. Requires Ableton to output to your normal Windows device (WASAPI/DirectX driver, or ASIO drivers that aren't exclusive-mode).
2. **Input** (best for ASIO): install the free [VB-Audio Cable](https://vb-audio.com/Cable/), set Ableton's **Cue Out** or an **External Out** (or the master) to *CABLE Input*, then pick *CABLE Output* in Prism's device list. Use Ableton's "External Audio Effect" or Sends if you want to keep hearing your interface at the same time.
3. **Demo**: built-in 128 BPM generative groove so every meter has signal — useful for theming.

## Controls

- **1–7** — focus a single module full-window (←/→ to cycle) · **Q / S / G** — 4X quad / strip / studio layouts
- **V** — cycle visual variants · double-click a module — maximize it
- **Z** — zen (hide top bar) · **F** — fullscreen · **R** — reset meters (integrated LUFS + clip latch)
- **Space** — freeze everything; then scroll on the spectrogram to zoom in (cursor-centered), drag to pan, hover for Hz/note readouts
- **P** — projector mode: fullscreen Vision, boosted exposure, transient flashes — party/stream backdrop
- **Vision panel**: drag to orbit the camera, scroll wheel to fly closer/further
- **Themes**: Nebula, Inferno, Glacier, Acid, Viridian — recolors UI and all GPU colormap LUTs

## Analysis features

- **Reference curves** (the Noisia/VISION 4X idea): drop an audio file — or several at once — anywhere on the window. Prism averages its spectrum over the whole track (silence-gated) and overlays it as a dashed line, auto-level-aligned to your program. Red fill = your mix exceeds the reference there. Persists across sessions; × on the topbar chip clears it.
- **Channel modes** — the ST/L/R/M/S picker feeds the FFT views (spectrum, spectrogram, vision) with Stereo, Left, Right, Mid, or Side. Side mode shows exactly what lives in your stereo width. Meters/scope stay true stereo.
- **Multiband correlation** — the stereo panel's LO/MID/HI bars (crossovers at 200 Hz / 2.2 kHz) show per-band phase correlation, so you can see *where* a mono-compatibility problem lives (e.g. wide bass going negative in LO).

## Architecture

- `src/audio/engine.ts` — sources (loopback / device / demo), 16384-pt FFT analyser, sample ring buffer
- `public/tap-worklet.js` — AudioWorklet: raw-sample tap + K-weighted loudness/correlation blocks
- `src/audio/spectrum-dsp.ts` — log-frequency resampling, tilt, attack/release ballistics, peak hold
- `src/modules/*` — each visualizer; 2D canvas where crispness wins, WebGL2 where shaders win
- `src/gl/*` — WebGL2 helpers + colormap LUTs (inferno/viridis/magma/neon/ice/acid)

Design references came from deep-research on VISION 4X (engines, freeze/zoom, reference curves, fluid spectrogram behavior) and MiniMeters (module set, slope conventions, pitch tracking, layout system).
