// Prism tap worklet: ships raw stereo samples to the main thread and computes
// per-100ms K-weighted loudness block stats per ITU-R BS.1770-4.

class Biquad {
  constructor(b0, b1, b2, a1, a2) {
    this.b0 = b0; this.b1 = b1; this.b2 = b2; this.a1 = a1; this.a2 = a2;
    this.z1 = 0; this.z2 = 0;
  }
  process(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

// RBJ cookbook designs re-derived at the running sample rate, using the
// BS.1770 K-weighting parameters (high shelf ~+4 dB @ 1681.97 Hz, then a
// 2nd-order high-pass @ 38.135 Hz).
function makeShelf(fs) {
  const f0 = 1681.9744509555319, G = 3.99984385397, Q = 0.7071752369554196;
  const K = Math.tan((Math.PI * f0) / fs);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0 = 1 + K / Q + K * K;
  return new Biquad(
    (Vh + Vb * K / Q + K * K) / a0,
    (2 * (K * K - Vh)) / a0,
    (Vh - Vb * K / Q + K * K) / a0,
    (2 * (K * K - 1)) / a0,
    (1 - K / Q + K * K) / a0
  );
}

function makeHighpass(fs) {
  const f0 = 38.13547087602444, Q = 0.5003270373238773;
  const K = Math.tan((Math.PI * f0) / fs);
  const a0 = 1 + K / Q + K * K;
  return new Biquad(
    1 / a0,
    -2 / a0,
    1 / a0,
    (2 * (K * K - 1)) / a0,
    (1 - K / Q + K * K) / a0
  );
}

const RAW_BATCH = 2048;

class TapProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.shelfL = makeShelf(sampleRate);
    this.shelfR = makeShelf(sampleRate);
    this.hpL = makeHighpass(sampleRate);
    this.hpR = makeHighpass(sampleRate);

    this.rawL = new Float32Array(RAW_BATCH);
    this.rawR = new Float32Array(RAW_BATCH);
    this.rawFill = 0;

    this.blockLen = Math.round(sampleRate / 10); // 100 ms
    this.blockFill = 0;
    this.kwSum = 0;      // K-weighted mean-square accumulator (L+R power sum)
    this.sumLR = 0;
    this.sumL2 = 0;
    this.sumR2 = 0;
    this.peakL = 0;
    this.peakR = 0;

    // 3-band correlation (one-pole crossovers at 200 / 2200 Hz)
    this.kLow = 1 - Math.exp((-2 * Math.PI * 200) / sampleRate);
    this.kMid = 1 - Math.exp((-2 * Math.PI * 2200) / sampleRate);
    this.lp1L = 0; this.lp2L = 0; this.lp1R = 0; this.lp2R = 0;
    this.band = [
      { lr: 0, l2: 0, r2: 0 },
      { lr: 0, l2: 0, r2: 0 },
      { lr: 0, l2: 0, r2: 0 },
    ];
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const l = input[0];
    const r = input.length > 1 ? input[1] : input[0];
    const n = l.length;

    for (let i = 0; i < n; i++) {
      const xl = l[i];
      const xr = r[i];

      this.rawL[this.rawFill] = xl;
      this.rawR[this.rawFill] = xr;
      this.rawFill++;
      if (this.rawFill === RAW_BATCH) {
        const cl = this.rawL.slice();
        const cr = this.rawR.slice();
        this.port.postMessage({ t: "raw", l: cl, r: cr }, [cl.buffer, cr.buffer]);
        this.rawFill = 0;
      }

      const kl = this.hpL.process(this.shelfL.process(xl));
      const kr = this.hpR.process(this.shelfR.process(xr));
      this.kwSum += kl * kl + kr * kr;
      this.sumLR += xl * xr;
      this.sumL2 += xl * xl;
      this.sumR2 += xr * xr;

      // band split (matched one-poles on both channels)
      this.lp1L += this.kLow * (xl - this.lp1L);
      this.lp2L += this.kMid * (xl - this.lp2L);
      this.lp1R += this.kLow * (xr - this.lp1R);
      this.lp2R += this.kMid * (xr - this.lp2R);
      const bl = [this.lp1L, this.lp2L - this.lp1L, xl - this.lp2L];
      const br = [this.lp1R, this.lp2R - this.lp1R, xr - this.lp2R];
      for (let b = 0; b < 3; b++) {
        this.band[b].lr += bl[b] * br[b];
        this.band[b].l2 += bl[b] * bl[b];
        this.band[b].r2 += br[b] * br[b];
      }
      const al = Math.abs(xl);
      const ar = Math.abs(xr);
      if (al > this.peakL) this.peakL = al;
      if (ar > this.peakR) this.peakR = ar;

      this.blockFill++;
      if (this.blockFill === this.blockLen) {
        this.port.postMessage({
          t: "block",
          kwMs: this.kwSum / this.blockLen,
          sumLR: this.sumLR,
          sumL2: this.sumL2,
          sumR2: this.sumR2,
          peakL: this.peakL,
          peakR: this.peakR,
          bands: this.band.map((b) => ({ lr: b.lr, l2: b.l2, r2: b.r2 })),
        });
        this.blockFill = 0;
        this.kwSum = 0;
        this.sumLR = 0;
        this.sumL2 = 0;
        this.sumR2 = 0;
        this.peakL = 0;
        this.peakR = 0;
        for (let b = 0; b < 3; b++) {
          this.band[b].lr = 0;
          this.band[b].l2 = 0;
          this.band[b].r2 = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("prism-tap", TapProcessor);
