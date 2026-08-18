// Log-frequency spectrum shaping shared by the spectrum, spectrogram and
// vision modules: resamples FFT bins onto a log axis, applies a dB/octave
// tilt (pivot 1 kHz), attack/release ballistics and a decaying peak-hold.

export interface SpectrumOptions {
  points: number; // output resolution
  fMin: number;
  fMax: number;
  dbFloor: number;
  dbCeil: number;
  tiltDbPerOct: number; // +4.5 ≈ SPAN default: flattens pink material
  attack: number; // 0..1 per-frame lerp toward louder values
  release: number; // 0..1 per-frame lerp toward quieter values
  peakDecayDbPerS: number;
}

export const defaultSpectrumOptions: SpectrumOptions = {
  points: 512,
  fMin: 20,
  fMax: 20000,
  dbFloor: -90,
  dbCeil: 0,
  tiltDbPerOct: 4.5,
  attack: 0.55,
  release: 0.12,
  peakDecayDbPerS: 12,
};

export class SpectrumShaper {
  opts: SpectrumOptions;
  /** normalized 0..1 heights after ballistics */
  values: Float32Array;
  /** normalized 0..1 peak-hold heights */
  peaks: Float32Array;
  private freqs: Float32Array;
  private tilt: Float32Array;
  private raw: Float32Array;

  constructor(opts: Partial<SpectrumOptions> = {}) {
    this.opts = { ...defaultSpectrumOptions, ...opts };
    const n = this.opts.points;
    this.values = new Float32Array(n);
    this.peaks = new Float32Array(n);
    this.raw = new Float32Array(n);
    this.freqs = new Float32Array(n);
    this.tilt = new Float32Array(n);
    const { fMin, fMax, tiltDbPerOct } = this.opts;
    const logMin = Math.log2(fMin);
    const logMax = Math.log2(fMax);
    for (let i = 0; i < n; i++) {
      const f = Math.pow(2, logMin + ((logMax - logMin) * i) / (n - 1));
      this.freqs[i] = f;
      this.tilt[i] = tiltDbPerOct * Math.log2(f / 1000);
    }
  }

  frequencyAt(i: number): number {
    return this.freqs[i];
  }

  /** x position (0..1) of a frequency on the log axis. */
  xOf(f: number): number {
    const { fMin, fMax } = this.opts;
    return Math.log2(f / fMin) / Math.log2(fMax / fMin);
  }

  update(binsDb: Float32Array, binHz: number, dt: number): void {
    const { points, dbFloor, dbCeil, attack, release, peakDecayDbPerS } = this.opts;
    const nBins = binsDb.length;
    const span = dbCeil - dbFloor;

    for (let i = 0; i < points; i++) {
      // Average all bins that land in this log-bucket; below bucket
      // resolution, linearly interpolate between neighbouring bins.
      const f0 = i === 0 ? this.freqs[0] : Math.sqrt(this.freqs[i - 1] * this.freqs[i]);
      const f1 =
        i === points - 1 ? this.freqs[points - 1] : Math.sqrt(this.freqs[i] * this.freqs[i + 1]);
      let b0 = f0 / binHz;
      let b1 = f1 / binHz;
      let db: number;
      if (b1 - b0 >= 1) {
        let maxV = -Infinity;
        const i0 = Math.max(0, Math.floor(b0));
        const i1 = Math.min(nBins - 1, Math.ceil(b1));
        for (let b = i0; b <= i1; b++) if (binsDb[b] > maxV) maxV = binsDb[b];
        db = maxV;
      } else {
        const bc = this.freqs[i] / binHz;
        const bi = Math.min(nBins - 2, Math.max(0, Math.floor(bc)));
        const frac = bc - bi;
        db = binsDb[bi] * (1 - frac) + binsDb[bi + 1] * frac;
      }
      db += this.tilt[i];
      const target = Math.min(1, Math.max(0, (db - dbFloor) / span));

      const prev = this.raw[i];
      this.raw[i] = target > prev ? prev + (target - prev) * attack : prev + (target - prev) * release;
      this.values[i] = this.raw[i];

      const decay = (peakDecayDbPerS * dt) / span;
      this.peaks[i] = Math.max(this.values[i], this.peaks[i] - decay);
    }
  }
}
