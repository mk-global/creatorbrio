/**
 * How tonal a sound is (#582): how far its strongest lasting lines in a band of
 * the spectrum stand above the noise beside them. The held notes of a score are
 * such lines, as are the beeps of a telephone or a monitor, and the sound of a
 * room has none, so this tells them apart where neither the transcript nor the
 * library's notes name them. Pure, on plain samples; `film-levels.ts` reads them.
 */

/** How long each measured piece is, and how far the next one begins after it, in seconds: a note lasts, a step or a door does not. */
export const TONE_PIECE_S = 1.5;
export const TONE_STEP_S = 0.5;

/** Where the notes of a score are, and where beeps are, in Hz. */
export const NOTES = { fromHz: 120, toHz: 2000 };
export const BEEPS = { fromHz: 2000, toHz: 7000 };
/** The spectrum: lines about 2 Hz apart, averaged over the piece's overlapping windows, so what does not last weighs little. */
const LINE_HZ = 2;
const WINDOW_STEP_S = 0.1875;
/** How many of the strongest lines count, and how many lines on each side are the noise beside one, measured afresh every few lines. */
const STRONGEST = 12;
const BESIDE = 30;
const FLOOR_EVERY = 8;

/** What adds the power of each line of the spectrum of `size` samples, a power of two, from `from` to `sum`. */
function spectrum(size: number) {
  const bits = Math.log2(size);
  const order = Uint32Array.from({ length: size }, (_, i) => {
    let reversed = 0;
    for (let b = 0; b < bits; b++) reversed |= ((i >> b) & 1) << (bits - 1 - b);
    return reversed;
  });
  const shape = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const cos = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
  const sin = Float64Array.from({ length: size / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / size));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  return (samples: ArrayLike<number>, from: number, sum: Float64Array) => {
    for (let i = 0; i < size; i++) re[i] = samples[from + order[i]] * shape[order[i]];
    im.fill(0);
    for (let half = 1; half < size; half *= 2) {
      const stride = size / 2 / half;
      for (let start = 0; start < size; start += 2 * half) {
        for (let k = 0; k < half; k++) {
          const a = start + k;
          const b = a + half;
          const r = re[b] * cos[k * stride] - im[b] * sin[k * stride];
          const i = re[b] * sin[k * stride] + im[b] * cos[k * stride];
          re[b] = re[a] - r;
          im[b] = im[a] - i;
          re[a] += r;
          im[a] += i;
        }
      }
    }
    for (let line = 0; line < sum.length; line++) sum[line] += re[line] ** 2 + im[line] ** 2;
  };
}

/** The measure in a band for each TONE_PIECE_S of some samples, one every TONE_STEP_S, in dB; one for all of them when they are shorter, and none when they are too short to tell. */
export function tonality(samples: ArrayLike<number>, rate: number, { fromHz, toHz }: typeof NOTES): number[] {
  const size = 2 ** Math.round(Math.log2(rate / LINE_HZ));
  const add = spectrum(size);
  const first = Math.ceil((fromHz * size) / rate);
  const last = Math.floor((toHz * size) / rate);
  const piece = Math.min(Math.round(TONE_PIECE_S * rate), samples.length);
  const out: number[] = [];
  if (piece < size) return out;
  for (let at = 0; at + piece <= samples.length; at += Math.round(TONE_STEP_S * rate)) {
    const sum = new Float64Array(last + BESIDE + FLOOR_EVERY + 1);
    for (let from = at; from + size <= at + piece; from += Math.round(WINDOW_STEP_S * rate)) add(samples, from, sum);
    const db = sum.map((power) => 10 * Math.log10(power + 1e-12));
    const over = new Float64Array(last - first + 1);
    for (let block = first; block <= last; block += FLOOR_EVERY) {
      const middle = block + FLOOR_EVERY / 2;
      const floor = db.slice(Math.max(0, middle - BESIDE), middle + BESIDE + 1).sort()[BESIDE];
      for (let line = block; line < Math.min(block + FLOOR_EVERY, last + 1); line++) over[line - first] = db[line] - floor;
    }
    out.push(over.sort().subarray(-STRONGEST).reduce((a, b) => a + b, 0) / STRONGEST);
  }
  return out;
}
