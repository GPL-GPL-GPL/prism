// Prism audio engine: source management (system loopback / input device / demo
// synth), FFT analyser, worklet tap for raw samples + loudness/correlation.

export type SourceKind = "loopback" | "device" | "demo";
export type ChannelMode = "stereo" | "left" | "right" | "mid" | "side";

const RING_SIZE = 1 << 16; // 65536 samples ≈ 1.37 s @ 48k

export interface LoudnessState {
  momentary: number; // LUFS, 400 ms
  shortTerm: number; // LUFS, 3 s
  integrated: number; // LUFS, gated per BS.1770-4
  peakL: number; // dBFS sample peak (fast decay)
  peakR: number;
  holdL: number; // slow-decay peak hold, dBFS
  holdR: number;
  rmsL: number; // dBFS
  rmsR: number;
  correlation: number; // -1..1 smoothed
  corrBands: [number, number, number]; // low / mid / high (200, 2200 Hz splits)
  clipped: boolean; // latched until reset
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  analyser: AnalyserNode | null = null;
  binsDb: Float32Array<ArrayBuffer> = new Float32Array(0);
  sampleRate = 48000;
  running = false;
  sourceKind: SourceKind = "demo";
  channelMode: ChannelMode = "stereo";
  /** When true, visual modules stop ingesting new data (FFT also holds). */
  frozen = false;

  ringL = new Float32Array(RING_SIZE);
  ringR = new Float32Array(RING_SIZE);
  ringPos = 0; // next write index

  loudness: LoudnessState = {
    momentary: -Infinity,
    shortTerm: -Infinity,
    integrated: -Infinity,
    peakL: -Infinity,
    peakR: -Infinity,
    holdL: -Infinity,
    holdR: -Infinity,
    rmsL: -Infinity,
    rmsR: -Infinity,
    correlation: 1,
    corrBands: [1, 1, 1],
    clipped: false,
  };

  private stream: MediaStream | null = null;
  private srcNode: AudioNode | null = null;
  private tap: AudioWorkletNode | null = null;
  private matrixIn: ChannelSplitterNode | null = null;
  private matrixL: GainNode | null = null;
  private matrixR: GainNode | null = null;
  private demoNodes: AudioNode[] = [];
  private demoTimer: number | null = null;

  // loudness bookkeeping (100 ms blocks from the worklet)
  private kwBlocks: number[] = []; // K-weighted mean-square per 100 ms
  private gateHistory: number[] = []; // 400 ms window loudness values (LUFS)
  private gateMs: number[] = []; // matching mean-square values

  async start(kind: SourceKind, deviceId?: string): Promise<void> {
    await this.stop();
    const ctx = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;
    this.sampleRate = ctx.sampleRate;
    await ctx.audioWorklet.addModule("/tap-worklet.js");

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 16384;
    analyser.smoothingTimeConstant = 0; // we do our own ballistics
    this.analyser = analyser;
    this.binsDb = new Float32Array(analyser.frequencyBinCount);

    const tap = new AudioWorkletNode(ctx, "prism-tap", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
    });
    this.tap = tap;
    tap.port.onmessage = (e) => this.onTapMessage(e.data);

    let src: AudioNode;
    if (kind === "loopback") {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 1, width: 320, height: 180 },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          // @ts-expect-error chrome-only hint to keep system audio flowing
          suppressLocalAudioPlayback: false,
        },
      });
      if (stream.getAudioTracks().length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error(
          'No audio in capture — tick "Also share system audio" (Entire screen) or "Share tab audio" in the picker.'
        );
      }
      // We only want the audio; stop pulling video frames beyond the minimum.
      this.stream = stream;
      stream.getVideoTracks().forEach((t) => (t.enabled = false));
      stream.getAudioTracks()[0].addEventListener("ended", () => {
        if (this.sourceKind === "loopback") this.start("demo").catch(() => {});
      });
      src = ctx.createMediaStreamSource(stream);
    } else if (kind === "device") {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 2,
        },
      });
      this.stream = stream;
      src = ctx.createMediaStreamSource(stream);
    } else {
      src = this.buildDemo(ctx);
    }

    this.srcNode = src;
    // FFT path goes through a channel matrix (ST/L/R/M/S); the worklet tap
    // always sees true stereo so meters stay honest.
    this.matrixIn = ctx.createChannelSplitter(2);
    this.matrixL = ctx.createGain();
    this.matrixR = ctx.createGain();
    src.connect(this.matrixIn);
    this.matrixIn.connect(this.matrixL, 0);
    this.matrixIn.connect(this.matrixR, 1);
    this.matrixL.connect(analyser);
    this.matrixR.connect(analyser);
    this.applyChannelMode();
    src.connect(tap);
    // Keep the worklet pulled without echoing captured audio to the speakers.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    tap.connect(sink).connect(ctx.destination);

    this.resetMeters();
    this.sourceKind = kind;
    this.running = true;
    if (ctx.state === "suspended") await ctx.resume();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.demoTimer !== null) {
      clearInterval(this.demoTimer);
      this.demoTimer = null;
    }
    this.demoNodes.forEach((n) => {
      try {
        (n as OscillatorNode).stop?.();
      } catch {}
      n.disconnect();
    });
    this.demoNodes = [];
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.tap?.port.close();
    this.tap = null;
    this.srcNode = null;
    this.analyser = null;
    if (this.ctx) {
      const c = this.ctx;
      this.ctx = null;
      await c.close().catch(() => {});
    }
  }

  setChannelMode(mode: ChannelMode): void {
    this.channelMode = mode;
    this.applyChannelMode();
  }

  private applyChannelMode(): void {
    if (!this.matrixL || !this.matrixR) return;
    // The two gains sum into the analyser (which downmixes to mono anyway),
    // so the FFT sees: ST (L+R)/2, L, R, M (L+R)/2, S (L−R)/2.
    const [gl, gr] = {
      stereo: [0.5, 0.5],
      left: [1, 0],
      right: [0, 1],
      mid: [0.5, 0.5],
      side: [0.5, -0.5],
    }[this.channelMode] as [number, number];
    this.matrixL.gain.value = gl;
    this.matrixR.gain.value = gr;
  }

  resetMeters(): void {
    this.kwBlocks = [];
    this.gateHistory = [];
    this.gateMs = [];
    this.ringL.fill(0);
    this.ringR.fill(0);
    this.ringPos = 0;
    const l = this.loudness;
    l.momentary = l.shortTerm = l.integrated = -Infinity;
    l.peakL = l.peakR = l.holdL = l.holdR = l.rmsL = l.rmsR = -Infinity;
    l.correlation = 1;
    l.corrBands = [1, 1, 1];
    l.clipped = false;
  }

  /** Pull the freshest FFT frame (dB per bin). Call once per rAF. */
  updateFFT(): void {
    if (this.analyser && !this.frozen) this.analyser.getFloatFrequencyData(this.binsDb);
  }

  get binHz(): number {
    return this.sampleRate / (this.analyser?.fftSize ?? 16384);
  }

  /** Copy the most recent `n` samples (per channel) ending at the write head. */
  latest(n: number, outL: Float32Array, outR: Float32Array): void {
    const start = (this.ringPos - n + RING_SIZE * 4) % RING_SIZE;
    for (let i = 0; i < n; i++) {
      const idx = (start + i) % RING_SIZE;
      outL[i] = this.ringL[idx];
      outR[i] = this.ringR[idx];
    }
  }

  private onTapMessage(msg: any): void {
    if (msg.t === "raw") {
      const l: Float32Array = msg.l;
      const r: Float32Array = msg.r;
      let p = this.ringPos;
      for (let i = 0; i < l.length; i++) {
        this.ringL[p] = l[i];
        this.ringR[p] = r[i];
        p = (p + 1) % RING_SIZE;
      }
      this.ringPos = p;
      return;
    }
    if (msg.t !== "block") return;

    const n = Math.round(this.sampleRate / 10);
    const L = this.loudness;

    // sample peaks — fast readout + slow hold + clip latch
    const pkL = 20 * Math.log10(msg.peakL + 1e-12);
    const pkR = 20 * Math.log10(msg.peakR + 1e-12);
    L.peakL = Math.max(pkL, L.peakL - 3); // ~30 dB/s fall at 10 blocks/s
    L.peakR = Math.max(pkR, L.peakR - 3);
    L.holdL = Math.max(pkL, L.holdL - 0.15);
    L.holdR = Math.max(pkR, L.holdR - 0.15);
    if (msg.peakL >= 0.999 || msg.peakR >= 0.999) L.clipped = true;

    L.rmsL = 10 * Math.log10(msg.sumL2 / n + 1e-12);
    L.rmsR = 10 * Math.log10(msg.sumR2 / n + 1e-12);

    const denom = Math.sqrt(msg.sumL2 * msg.sumR2);
    const corr = denom > 1e-9 ? msg.sumLR / denom : 1;
    L.correlation = L.correlation * 0.8 + corr * 0.2;

    if (msg.bands) {
      for (let b = 0; b < 3; b++) {
        const bd = msg.bands[b];
        const dn = Math.sqrt(bd.l2 * bd.r2);
        const c = dn > 1e-10 ? bd.lr / dn : 1;
        L.corrBands[b] = L.corrBands[b] * 0.75 + c * 0.25;
      }
    }

    // LUFS windows from K-weighted 100 ms mean squares
    this.kwBlocks.push(msg.kwMs);
    if (this.kwBlocks.length > 30) this.kwBlocks.shift();

    const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    const toLufs = (ms: number) => -0.691 + 10 * Math.log10(ms + 1e-12);

    if (this.kwBlocks.length >= 4) {
      const m = mean(this.kwBlocks.slice(-4));
      L.momentary = toLufs(m);
      // integrated gating history: every 100 ms hop, one 400 ms window
      this.gateMs.push(m);
      this.gateHistory.push(L.momentary);
      if (this.gateMs.length > 36000) {
        // cap at 1 h of history
        this.gateMs.shift();
        this.gateHistory.shift();
      }
      // absolute gate at -70 LUFS, then relative gate at -10 below ungated mean
      let sum = 0;
      let c = 0;
      for (let i = 0; i < this.gateMs.length; i++) {
        if (this.gateHistory[i] > -70) {
          sum += this.gateMs[i];
          c++;
        }
      }
      if (c > 0) {
        const rel = toLufs(sum / c) - 10;
        let sum2 = 0;
        let c2 = 0;
        for (let i = 0; i < this.gateMs.length; i++) {
          if (this.gateHistory[i] > -70 && this.gateHistory[i] > rel) {
            sum2 += this.gateMs[i];
            c2++;
          }
        }
        if (c2 > 0) L.integrated = toLufs(sum2 / c2);
      }
    }
    if (this.kwBlocks.length === 30) {
      L.shortTerm = toLufs(mean(this.kwBlocks));
    }
  }

  // ------------------------------------------------------------------ demo
  private buildDemo(ctx: AudioContext): AudioNode {
    const out = ctx.createGain();
    out.gain.value = 0.55;

    const bpm = 128;
    const beat = 60 / bpm;

    // kick: sine drop 150→40 Hz
    const kickGain = ctx.createGain();
    kickGain.gain.value = 0;
    const kick = ctx.createOscillator();
    kick.type = "sine";
    kick.frequency.value = 50;
    kick.start();
    kick.connect(kickGain).connect(out);

    // bass: detuned saws through a wobble filter
    const bassGain = ctx.createGain();
    bassGain.gain.value = 0.16;
    const filt = ctx.createBiquadFilter();
    filt.type = "lowpass";
    filt.Q.value = 8;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 2;
    const lfoAmt = ctx.createGain();
    lfoAmt.gain.value = 900;
    filt.frequency.value = 1100;
    lfo.connect(lfoAmt).connect(filt.frequency);
    lfo.start();
    const saw1 = ctx.createOscillator();
    saw1.type = "sawtooth";
    const saw2 = ctx.createOscillator();
    saw2.type = "sawtooth";
    saw2.detune.value = 14;
    saw1.start();
    saw2.start();
    saw1.connect(filt);
    saw2.connect(filt);
    filt.connect(bassGain);

    // stereo width: bass split with a haas-ish delay on the right
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const delayR = ctx.createDelay();
    delayR.delayTime.value = 0.012;
    bassGain.connect(split);
    split.connect(merge, 0, 0);
    split.connect(delayR, 0);
    delayR.connect(merge, 0, 1);
    merge.connect(out);

    // hats: filtered noise bursts
    const noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    noise.loop = true;
    const hatFilt = ctx.createBiquadFilter();
    hatFilt.type = "highpass";
    hatFilt.frequency.value = 8000;
    const hatGain = ctx.createGain();
    hatGain.gain.value = 0;
    noise.start();
    noise.connect(hatFilt).connect(hatGain).connect(out);

    // lead: pentatonic plucks
    const leadGain = ctx.createGain();
    leadGain.gain.value = 0;
    const lead = ctx.createOscillator();
    lead.type = "triangle";
    lead.start();
    const leadPan = ctx.createStereoPanner();
    lead.connect(leadGain).connect(leadPan).connect(out);

    const scale = [220, 261.63, 293.66, 329.63, 392, 440, 523.25];
    const bassNotes = [55, 55, 65.41, 49];
    let step = 0;

    const seq = () => {
      const t = ctx.currentTime + 0.02;
      const s16 = step % 16;
      if (s16 % 4 === 0) {
        kick.frequency.cancelScheduledValues(t);
        kick.frequency.setValueAtTime(150, t);
        kick.frequency.exponentialRampToValueAtTime(40, t + 0.09);
        kickGain.gain.cancelScheduledValues(t);
        kickGain.gain.setValueAtTime(0.9, t);
        kickGain.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      }
      if (s16 % 2 === 1) {
        hatGain.gain.cancelScheduledValues(t);
        hatGain.gain.setValueAtTime(s16 % 4 === 3 ? 0.22 : 0.1, t);
        hatGain.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
      }
      if (s16 % 8 === 0) {
        const f = bassNotes[(step >> 3) % bassNotes.length];
        saw1.frequency.setValueAtTime(f, t);
        saw2.frequency.setValueAtTime(f, t);
      }
      if (s16 % 2 === 0 && Math.random() < 0.55) {
        const f = scale[Math.floor(Math.random() * scale.length)] * 2;
        lead.frequency.setValueAtTime(f, t);
        leadPan.pan.setValueAtTime(Math.random() * 1.4 - 0.7, t);
        leadGain.gain.cancelScheduledValues(t);
        leadGain.gain.setValueAtTime(0.12, t);
        leadGain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
      }
      step++;
    };
    this.demoTimer = window.setInterval(seq, (beat / 4) * 1000);
    seq();

    this.demoNodes = [kick, saw1, saw2, lfo, noise, lead, out];
    // The demo is audible on purpose — it's a signal generator for testing.
    const audible = ctx.createGain();
    audible.gain.value = 0.5;
    out.connect(audible).connect(ctx.destination);
    return out;
  }
}
