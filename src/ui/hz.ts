// Frequency-axis helpers: log-scale positions (EQ-style, 20 Hz – 20 kHz),
// tick lists, formatting, and note names.

export const F_MIN = 20;
export const F_MAX = 20000;

/** Major ticks — get labels. */
export const MAJOR_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];

/** Minor ticks — small marks only. Dense in the low end, where Hz matter. */
export const MINOR_FREQS = [
  30, 40, 60, 70, 80, 90, 150, 300, 400, 600, 700, 800, 900, 1500, 3000, 4000, 6000, 7000, 8000,
  9000, 15000,
];

/** 0..1 position of `f` on the log axis. */
export function xOfHz(f: number, fMin = F_MIN, fMax = F_MAX): number {
  return Math.log2(f / fMin) / Math.log2(fMax / fMin);
}

/** Frequency at 0..1 position `t` on the log axis. */
export function hzAtX(t: number, fMin = F_MIN, fMax = F_MAX): number {
  return fMin * Math.pow(fMax / fMin, t);
}

export function fmtHz(f: number): string {
  if (f >= 1000) {
    const k = f / 1000;
    return `${k % 1 === 0 ? k : k.toFixed(1)}k`;
  }
  return `${Math.round(f)}`;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** Nearest note name + octave for a frequency (A4 = 440). */
export function noteName(f: number): string {
  if (f <= 0) return "";
  const midi = Math.round(69 + 12 * Math.log2(f / 440));
  if (midi < 0 || midi > 135) return "";
  return `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}
