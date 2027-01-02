import { describe, expect, it } from "vitest";

// How a held note is told from the sound of a room (#582), on synthetic samples.
import { NOTES, TONE_PIECE_S, TONE_STEP_S, tonality } from "@/lib/video/media/tonal";

const RATE = 16_000;
/** Between what a room and a soft held chord measure here. */
const MOST_TONAL = 9;

/** Repeatable noise, softer towards the high end as a room is. */
function noise(seconds: number, seed: number, soft = 0.9): number[] {
  let state = seed;
  let last = 0;
  return Array.from({ length: seconds * RATE }, () => {
    state = (state * 16_807) % 2_147_483_647;
    last = soft * last + (state / 2_147_483_647 - 0.5) * 0.02;
    return last;
  });
}
/** A monitor's beep of a third of a second, once a second; at 0.01 it is no louder than the noise. */
const beep = (samples: number[], level: number, hz: number) => samples.map((x, i) => ((i / RATE) % 1 < 0.33 ? x + level * Math.sin((2 * Math.PI * hz * i) / RATE) : x));
const chord = (samples: number[], level: number, fromS = 0) => samples.map((x, i) => (i / RATE < fromS ? x : x + [220, 277.2, 329.6, 440].reduce((sum, hz) => sum + level * Math.sin((2 * Math.PI * hz * i) / RATE), 0)));

describe("how tonal a sound is (#582)", () => {
  it("tells a held chord from noise, also a soft one in it", () => {
    for (const seed of [1, 2, 3]) {
      for (const soft of [0, 0.9, 0.98]) {
        const plain = noise(12, seed, soft);
        const measured = tonality(plain, RATE, NOTES);
        expect(measured).toHaveLength((12 - TONE_PIECE_S) / TONE_STEP_S + 1);
        expect(Math.max(...measured), `${seed} ${soft}`).toBeLessThan(7);
      }
      // No louder than the noise, all four notes together.
      expect(Math.min(...tonality(chord(noise(12, seed), 0.008), RATE, NOTES))).toBeGreaterThan(MOST_TONAL);
      expect(Math.min(...tonality(chord(noise(12, seed), 0.03), RATE, NOTES))).toBeGreaterThan(12);
    }
  });

  it("takes no beep above the notes of music for one", () => {
    for (const hz of [3200, 5000, 6800]) {
      expect(Math.max(...tonality(beep(noise(6, 3), 0.01, hz), RATE, NOTES)), String(hz)).toBeLessThan(MOST_TONAL);
    }
  });

  it("does not take a noise that does not last for a note", () => {
    const steps = noise(6, 5).map((x, i) => ([0.4, 1.3, 1.9, 2.7, 3.2, 4.4, 5.1].some((at) => i >= at * RATE && i < (at + 0.04) * RATE) ? x * 20 : x));
    expect(Math.max(...tonality(steps, RATE, NOTES))).toBeLessThan(MOST_TONAL);
  });

  it("says when the music begins", () => {
    const measured = tonality(chord(noise(12, 4), 0.02, 6), RATE, NOTES);
    measured.forEach((dB, i) => {
      if (i * TONE_STEP_S + TONE_PIECE_S <= 6) expect(dB, String(i)).toBeLessThan(7);
      if (i * TONE_STEP_S >= 6) expect(dB, String(i)).toBeGreaterThan(MOST_TONAL);
    });
  });

  it("measures a stretch a few samples short of a piece as one, and says nothing of one too short to tell", () => {
    expect(tonality(noise(2, 1).slice(0, TONE_PIECE_S * RATE - 3), RATE, NOTES)).toHaveLength(1);
    expect(tonality(noise(1, 1).slice(0, 4000), RATE, NOTES)).toEqual([]);
    expect(tonality([], RATE, NOTES)).toEqual([]);
    expect(tonality(new Float64Array(2 * RATE), RATE, NOTES)).toEqual([0, 0]);
  });
});
