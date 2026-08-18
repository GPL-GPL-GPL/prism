// Reference curves: decode a dropped audio file, average its spectrum over
// the whole track, and map it onto the display's 512-point log axis — the
// VISION 4X / Noisia "reference curve" idea.

import { xOfHz, hzAtX } from "../ui/hz";

export interface ReferenceCurve {
  name: string;
  /** average dB per log-frequency point (512 points, 20 Hz – 20 kHz) */
  db: Float32Array;
}

const POINTS = 512;
const FFT_N = 8192;

/** In-place iterative radix-2 FFT (re/im pairs). */
function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const hann = new Float32Array(FFT_N);
for (let i = 0; i < FFT_N; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_N);

/** Analyze a decoded buffer into an averaged log-axis dB curve. */
export function analyzeBuffer(buf: AudioBuffer, name: string): ReferenceCurve {
  const sr = buf.sampleRate;
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels;
  }

  const power = new Float64Array(FFT_N / 2);
  const re = new Float32Array(FFT_N);
  const im = new Float32Array(FFT_N);
  let frames = 0;
  const hop = FFT_N; // no overlap — plenty of frames on a full track

  for (let start = 0; start + FFT_N <= mono.length; start += hop) {
    // skip near-silence so intros/outros don't drag the curve down
    let sum = 0;
    for (let i = 0; i < FFT_N; i += 16) sum += mono[start + i] * mono[start + i];
    if (sum / (FFT_N / 16) < 1e-6) continue; // < -60 dBFS RMS

    for (let i = 0; i < FFT_N; i++) {
      re[i] = mono[start + i] * hann[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let b = 0; b < FFT_N / 2; b++) {
      power[b] += re[b] * re[b] + im[b] * im[b];
    }
    frames++;
  }
  if (frames === 0) frames = 1;

  // fold power bins onto the 512-point log axis (average per bucket)
  const db = new Float32Array(POINTS);
  const binHz = sr / FFT_N;
  // AnalyserNode dB convention: 20*log10(|X|/N) per bin with Hann — match
  // closely enough for overlay purposes (constant offsets are normalized
  // away at draw time anyway).
  for (let i = 0; i < POINTS; i++) {
    const f0 = hzAtX(Math.max(0, (i - 0.5) / (POINTS - 1)));
    const f1 = hzAtX(Math.min(1, (i + 0.5) / (POINTS - 1)));
    const b0 = Math.max(1, Math.floor(f0 / binHz));
    const b1 = Math.min(FFT_N / 2 - 1, Math.max(b0, Math.ceil(f1 / binHz)));
    let acc = 0;
    for (let b = b0; b <= b1; b++) acc += power[b] / frames;
    acc /= b1 - b0 + 1;
    db[i] = 10 * Math.log10(acc / (FFT_N * FFT_N) + 1e-20);
  }
  return { name, db };
}

export async function decodeAndAnalyze(file: File, ctx: BaseAudioContext | null): Promise<ReferenceCurve> {
  const ac = ctx ?? new AudioContext();
  const data = await file.arrayBuffer();
  const buf = await ac.decodeAudioData(data);
  const curve = analyzeBuffer(buf, file.name.replace(/\.[^.]+$/, ""));
  if (!ctx) await (ac as AudioContext).close();
  return curve;
}

/** Average several curves (drop a folder of references). */
export function averageCurves(curves: ReferenceCurve[]): ReferenceCurve {
  if (curves.length === 1) return curves[0];
  const db = new Float32Array(POINTS);
  for (let i = 0; i < POINTS; i++) {
    // average in power domain
    let acc = 0;
    for (const c of curves) acc += Math.pow(10, c.db[i] / 10);
    db[i] = 10 * Math.log10(acc / curves.length + 1e-20);
  }
  return { name: `${curves.length} refs`, db };
}

export function saveCurve(c: ReferenceCurve): void {
  localStorage.setItem(
    "prism.refcurve",
    JSON.stringify({ name: c.name, db: Array.from(c.db, (v) => Math.round(v * 10) / 10) })
  );
}

export function loadCurve(): ReferenceCurve | null {
  try {
    const raw = localStorage.getItem("prism.refcurve");
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o?.db?.length) return null;
    return { name: o.name, db: Float32Array.from(o.db) };
  } catch {
    return null;
  }
}

export function clearCurve(): void {
  localStorage.removeItem("prism.refcurve");
}

// re-export for consumers aligning curve points to x positions
export { xOfHz };
