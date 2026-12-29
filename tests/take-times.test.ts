/** Where a take is cut (#600): in a silence that was measured, on whichever side of the word's stated time it is, or not at all. */
import { describe, expect, it } from "vitest";
import { takeTranscript } from "@/lib/video/autopilot/narration";
import { cutsCleanly, piecesUs, takePieces, withHeardEnd, wordsInPieces } from "@/lib/video/autopilot/take-pieces";
import { heardTimes, silencesBefore } from "@/lib/video/autopilot/take-times";
import type { NarrationTake } from "@/lib/video/narration/types";
import { writeWav } from "@/lib/video/narration/wav";

const MS = 1_000;
const word = (text: string, from: number, to: number) => ({ text, startUs: from * MS, endUs: to * MS });
const quiet = (from: number, to: number) => ({ startUs: from * MS, endUs: to * MS });
const LINES = ["She checks the lamp.", "Then the boat turns."];
/** Two lines whose second is really said from 1,900 ms on, after a silence from 1,500: stamped `then`, with "lamp." stamped `lamp`. */
const stamped = (lamp: number, then: number) => [word("She", 0, 300), word("checks", 300, 700), word("the", 700, lamp), word("lamp.", lamp, then), word("Then", then, then + 250), word("the", Math.max(then + 250, 2_100), 2_300), word("boat", 2_300, 2_600), word("turns.", 2_600, 3_000)];
const SILENCE = quiet(1_500, 1_900);
const cutOf = (words: ReturnType<typeof stamped>, silences = [SILENCE]) => takePieces({ durationUs: 3_000 * MS, words }, LINES, new Map([[0, 1_000]]), silences);

describe("a pause made in a take", () => {
  it.each([
    ["is timed before its silence begins", 1_000, 1_360],
    ["is timed long after it ended", 1_000, 2_200],
    ["follows a word timed inside the silence", 1_650, 1_900],
    ["is timed right", 1_000, 1_900],
  ])("is in the silence between the lines when the second %s", (_, lamp, then) => {
    const words = stamped(lamp, then);
    const [before, after] = cutOf(words)!;
    for (const us of [before.outUs, after.inUs]) {
      expect(us).toBeGreaterThanOrEqual(SILENCE.startUs);
      expect(us).toBeLessThanOrEqual(SILENCE.endUs);
    }
    // The silence heard is the one asked for, and no word is lost.
    expect(before.outUs - SILENCE.startUs + before.gapUs + SILENCE.endUs - after.inUs).toBe(1_000 * MS);
    expect(wordsInPieces(words, [before, after]).map((w) => w.text)).toEqual(words.map((w) => w.text));
  });

  it("is never in the closure inside a word, nor where the voice ran on", () => {
    expect(cutOf(stamped(1_000, 1_360), [quiet(1_270, 1_350), SILENCE])![0].outUs).toBeGreaterThanOrEqual(SILENCE.startUs);
    expect(cutOf(stamped(1_000, 1_360), [quiet(1_270, 1_350)])).toBeNull();
    expect(cutOf(stamped(1_000, 1_360), [])).toBeNull();
  });

  it("does not take the silence of the sentence before, over when the last word is timed", () => {
    const words = [word("Stay.", 0, 900), word("Why", 900, 1_300), word("not.", 1_300, 1_700), word("So", 1_700, 2_000), word("stay.", 2_000, 2_400)];
    expect([...silencesBefore({ durationUs: 9_000 * MS, words }, [quiet(800, 1_100)]).keys()]).toEqual([1]);
  });

  it("gives each sentence its own silence, in order", () => {
    const words = [word("One.", 0, 500), word("Two.", 500, 900), word("Three.", 900, 1_500)];
    // Both sentences are timed nearest the second silence; the first cannot have it as well.
    const silences = [quiet(400, 560), quiet(860, 1_060)];
    expect([...silencesBefore({ durationUs: 9_000 * MS, words }, silences)].sort(([a], [b]) => a - b)).toEqual([[1, silences[0]], [2, silences[1]]]);
  });
});

describe("a line removed from a take", () => {
  const words = [word("Stay.", 0, 600), word("Gone.", 600, 1_500), word("Back.", 1_500, 2_200)];
  const spans = [[0, 1], [2, 3]] as Array<[number, number]>;

  it("leaves no scrap of itself and clips no word beside it, once the take is timed by its silences", () => {
    const silences = [quiet(700, 900), quiet(1_600, 1_800)];
    const timed = heardTimes(words, silences, 2_200 * MS);
    expect(cutsCleanly({ durationUs: 2_200 * MS, words: timed }, silences, spans)).toBe(true);
    const pieces = takePieces({ durationUs: 2_200 * MS, words: timed }, [], new Map(), silences, spans)!;
    expect(pieces[0].outUs).toBeGreaterThanOrEqual(700 * MS);
    expect(pieces[0].outUs).toBeLessThanOrEqual(900 * MS);
    expect(pieces[1].inUs).toBeGreaterThanOrEqual(1_600 * MS);
    expect(pieces[1].inUs).toBeLessThanOrEqual(1_800 * MS);
    expect(wordsInPieces(timed, pieces).map((w) => w.text)).toEqual(["Stay.", "Back."]);
  });

  it("is not cut out of a take without a silence on both sides, or whose words are timed on the wrong side of one", () => {
    expect(cutsCleanly({ durationUs: 2_200 * MS, words }, [quiet(700, 900)], spans)).toBe(false);
    expect(cutsCleanly({ durationUs: 2_200 * MS, words }, [quiet(700, 900), quiet(1_600, 1_800)], spans)).toBe(false);
    expect(cutsCleanly({ durationUs: 2_200 * MS, words }, [], [[0, 3]])).toBe(true);
  });
});

describe("the times a take's words are kept with", () => {
  it("never take the silence a take opens or closes on for one between two sentences", () => {
    // Timed exactly, with a short last line: the closing silence is longer and nearly as near as its own.
    const words = [word("They", 0, 700), word("waited.", 700, 1_900), word("Nobody", 2_110, 2_400), word("came.", 2_400, 2_680)];
    const silences = [quiet(1_900, 2_110), quiet(2_680, 3_200)];
    const take = { durationUs: 3_200 * MS, words };
    expect(heardTimes(words, silences, take.durationUs)).toEqual(words);
    // Taken out, nothing of it is heard; with a pause before it, the pause is before it.
    expect(cutsCleanly(take, silences, [[0, 2]])).toBe(true);
    expect(takePieces(take, [], new Map(), silences, [[0, 2]])!.at(-1)!.outUs).toBeLessThanOrEqual(2_110 * MS);
    expect(takePieces(take, ["They waited.", "Nobody came."], new Map([[0, 1_000]]), silences)![0].outUs).toBeLessThanOrEqual(2_110 * MS);
    // Without a silence of its own it is not cut out at all.
    expect(cutsCleanly(take, silences.slice(1), [[0, 2]])).toBe(false);
    // And a short first line does not have its second begin where the take does.
    const first = [word("No.", 400, 600), word("Go", 800, 1_200), word("on.", 1_200, 1_700)];
    expect(heardTimes(first, [quiet(0, 400), quiet(600, 800)], 1_700 * MS)).toEqual(first);
  });

  it("are the exact ones of a take that was timed exactly, and in order for one that was not", () => {
    let seed = 7;
    const some = (from: number, to: number) => from + ((seed = (seed * 48_271) % 2_147_483_647) % (to - from));
    for (let n = 0; n < 3_000; n++) {
      const words: ReturnType<typeof word>[] = [];
      const silences = some(0, 2) ? [quiet(0, some(60, 500))] : [];
      let at = silences.length > 0 ? silences[0].endUs / MS : 0;
      const count = some(1, 6);
      for (let s = 0; s < count; s++) {
        const size = some(1, 7);
        for (let w = 0; w < size; w++) words.push(word(w === size - 1 ? "end." : "word", at, (at += some(120, 600))));
        const rest = some(130, 700);
        if (s < count - 1) silences.push(quiet(at, (at += rest)));
      }
      const closing = some(0, 800);
      if (closing >= 60) silences.push(quiet(at, at + closing));
      const durationUs = (closing >= 60 ? at + closing : at) * MS;
      expect(heardTimes(words, silences, durationUs)).toEqual(words);
      const guessed = words.map((w) => word(w.text, w.startUs / MS + some(0, 450), w.endUs / MS + 450));
      heardTimes(guessed, silences, durationUs).forEach((w, i, all) => {
        expect(w.endUs).toBeGreaterThanOrEqual(w.startUs);
        expect(w.startUs).toBeGreaterThanOrEqual(i > 0 ? all[i - 1].startUs : 0);
      });
    }
  });

  it("leave a first word timed late its place before the words after it", () => {
    const [first, second] = heardTimes([word("Row", 480, 700), word("home.", 700, 900), word("Now.", 900, 1_400)], [quiet(500, 800)], 1_400 * MS);
    expect(first.endUs).toBeGreaterThan(first.startUs);
    expect(second.startUs).toBeGreaterThanOrEqual(first.endUs);
    expect(second.endUs).toBe(500 * MS);
  });

  it("begin and end every sentence at the edges of its silences, in order and in whole microseconds", () => {
    const words = [word("She", 0, 100), word("waits.", 100, 300), word("Then", 300, 350), word("nobody", 350, 400), word("comes.", 400, 3_000)];
    const timed = heardTimes(words, [quiet(0, 200), quiet(600, 1_000), quiet(2_000, 2_500)], 2_500 * MS);
    expect([timed[0].startUs, timed[1].endUs, timed[2].startUs, timed[4].endUs]).toEqual([200, 600, 1_000, 2_000].map((ms) => ms * MS));
    timed.forEach((w, i) => {
      expect(Number.isSafeInteger(w.startUs) && Number.isSafeInteger(w.endUs)).toBe(true);
      expect(w.endUs).toBeGreaterThan(w.startUs);
      if (i > 0) expect(w.startUs).toBeGreaterThanOrEqual(timed[i - 1].endUs);
    });
    // Timed once is timed right.
    expect(heardTimes(timed, [quiet(0, 200), quiet(600, 1_000), quiet(2_000, 2_500)], 2_500 * MS)).toEqual(timed);
  });

  it("are the ones stated where nothing silent was measured, and a title ends no sentence", () => {
    const words = [word("Dr.", 0, 300), word("Vale", 300, 700), word("waits.", 700, 1_000)];
    expect(heardTimes(words, [], 1_000 * MS)).toEqual(words);
    expect(heardTimes(words, [quiet(290, 450)], 1_000 * MS)).toEqual(words);
  });

  it("are written into the transcript when the take is kept, from its own sound", () => {
    const rate = 16_000;
    const loud = (ms: number) => (ms < 1_000 || ms >= 1_400) && ms < 2_400;
    const wav = writeWav(Int16Array.from({ length: 3 * rate }, (_, i) => (loud((i * 1000) / rate) ? Math.round(Math.sin(i / 5) * 9_000) : 0)), rate);
    const take = { wav, sampleRate: rate, durationMs: 3_000, words: [{ word: "Wait.", startMs: 0, endMs: 700 }, { word: "Now.", startMs: 700, endMs: 3_000 }], provenance: { engine: "fake" } } as unknown as NarrationTake;
    expect(takeTranscript("m", take).words.map((w) => [w.startUs / MS, w.endUs / MS])).toEqual([[0, 1_000], [1_400, 2_400]]);
  });
});

describe("the silence after a scene's last word, as heard", () => {
  const saying = [{ startUs: 410 * MS }, { startUs: 2_200 * MS }];
  /** The silence between the last word, which ends at `spoken`, and the next voice's first, whose own opening silence is cut the same. */
  const heard = (spoken: number, silences: Array<ReturnType<typeof quiet>>, asked: number, voiceNext: boolean, pieces: Parameters<typeof withHeardEnd>[1] = null) => {
    const end = withHeardEnd({ durationUs: 3_000 * MS, words: saying }, pieces, silences, asked, voiceNext);
    const last = end.pieces.at(-1)!;
    const next = withHeardEnd({ durationUs: 3_000 * MS, words: saying }, null, silences, asked, voiceNext).pieces[0].inUs;
    return { ...end, ms: (last.outUs - spoken * MS) / MS + end.tailMs + (voiceNext ? (silences[0]?.startUs === 0 ? (silences[0].endUs - next) / MS : 60) : 0) };
  };

  it("is what was asked for, whatever the voice leaves by itself", () => {
    // One voice opens and closes on a second of its own silence in all, another on none and half of one.
    const [slow, quick] = [[quiet(0, 410), quiet(2_410, 3_000)], [quiet(2_550, 3_000)]];
    for (const asked of [150, 600, 1_000, 2_500]) {
      expect(heard(2_410, slow, asked, true).ms).toBe(asked);
      expect(heard(2_550, quick, asked, true).ms).toBe(asked);
      expect(heard(2_410, slow, asked, false).ms).toBe(asked);
    }
    const { pieces, tailMs } = heard(2_410, slow, 600, true);
    // Its breath in and the end of its last sound stay, and the scene is as long as both.
    expect(pieces).toEqual([{ inUs: 350 * MS, outUs: 2_660 * MS, gapUs: 0 }]);
    expect(piecesUs(pieces) / MS + tailMs).toBe(2_310 + 290);
  });

  it("changes nothing in the middle, and lays all of it after a take without a silence of its own", () => {
    const pieces = [{ inUs: 0, outUs: 1_200 * MS, gapUs: 500 * MS }, { inUs: 1_300 * MS, outUs: 3_000 * MS, gapUs: 0 }];
    expect(withHeardEnd({ durationUs: 3_000 * MS, words: saying }, pieces, [], 700, false)).toEqual({ pieces, tailMs: 700 });
  });

  it("never leaves out the time a take's first word is known by, or the take would not be heard at all", () => {
    const early = [{ startUs: 100 * MS }, { startUs: 2_200 * MS }];
    expect(withHeardEnd({ durationUs: 3_000 * MS, words: early }, null, [quiet(0, 410)], 600, true).pieces[0].inUs).toBe(100 * MS);
  });
});

describe("a short silence between two lines", () => {
  const said = [{ text: "Done.", startUs: 0, endUs: 400 * MS }, { text: "Go", startUs: 460 * MS, endUs: 700 * MS }, { text: "on.", startUs: 760 * MS, endUs: 1_000 * MS }];
  const cut = (silences: Array<ReturnType<typeof quiet>>) => takePieces({ durationUs: 1_000 * MS, words: said }, ["Done.", "Go on."], new Map([[0, 800]]), silences);

  it("is cut in where the voice's own times name the very same gap, and nowhere else", () => {
    expect(cut([quiet(400, 460)])).toEqual([{ inUs: 0, outUs: 430 * MS, gapUs: 740 * MS }, { inUs: 430 * MS, outUs: 1_000 * MS, gapUs: 0 }]);
    // The closure before a hard consonant, in the middle of what was said.
    expect(cut([quiet(300, 380)])).toBeNull();
  });
});
