import { describe, expect, it } from "vitest";

// How the film a video plays with its own sound is cut and how loud it is (#600). An invented film.
import { after, before, isFilmCut, leadIn, levelFor, momentEdges, trailOut, voiceDown } from "@/lib/video/autopilot/film-cut";
import { stretchHolding } from "@/lib/video/autopilot/scene-cut";
import { stretchesToRead } from "@/lib/video/autopilot/film-words-read";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import type { FilmCue } from "@/lib/video/media/film-hearing";
import type { MediaAnalysis } from "@/types/source-library";
import { FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const S = 1_000_000;
const base = createSourceLibrary(fixtureSnapshot()).analysis(FIXTURE_MEDIA.clip)!;
const film = (words: ReadonlyArray<readonly [number, number]>, cuts: number[] = []): MediaAnalysis => ({
  ...base,
  durationUs: 60 * S,
  shots: [0, ...cuts].map((at, i) => ({ id: `s${i}`, startUs: at * S, endUs: (cuts[i] ?? 60) * S })),
  transcript: { ...base.transcript, words: words.map(([from, to], i) => ({ id: `w${i}`, text: "word", startUs: from * S, endUs: to * S, kind: "word" as const })) },
});
const cue = (from: number, to: number, kind?: FilmCue["kind"]): FilmCue => ({ startUs: from * S, endUs: to * S, text: "word", ...(kind ? { kind } : {}) });
const range = (from: number, to: number) => ({ mediaId: base.mediaId, inUs: from * S, outUs: to * S });

describe("a moment of film (#600)", () => {
  it("always has the picture it was chosen for in it, or says why there is none", () => {
    const words = film([[10, 12], [16, 18]]);
    const found = stretchHolding(words, { inUs: 8 * S, outUs: 30 * S }, 14 * S, 3 * S, 1.5 * S, []);
    expect(found.source!.inUs).toBeGreaterThanOrEqual(12.12 * S);
    expect(found.source!.outUs).toBeLessThanOrEqual(15.88 * S);
    expect(found.source!.inUs <= 14 * S && 14 * S < found.source!.outUs).toBe(true);
    // Beside the picture there would be room: nobody chose what is shown there.
    expect(stretchHolding(words, { inUs: 8 * S, outUs: 30 * S }, 11 * S, 3 * S, 1.5 * S, [])).toEqual({ source: null, why: "somebody speaks while the picture is shown" });
    expect(stretchHolding(words, { inUs: 8 * S, outUs: 30 * S }, 20 * S, 3 * S, 1.5 * S, [{ inUs: 19 * S, outUs: 21 * S }])).toMatchObject({ source: null, why: expect.stringContaining("already") });
    expect(stretchHolding(words, { inUs: 8 * S, outUs: 30 * S }, 14 * S, 3 * S, 4 * S, [])).toMatchObject({ source: null });
    expect(stretchHolding(words, { inUs: 8 * S, outUs: 30 * S }, 40 * S, 3 * S, 1.5 * S, [])).toMatchObject({ source: null });
  });

  it("does not leave the shot its picture is in to spare a flash", () => {
    // The picture is in a shot of 0.4 s, at the start of all the room there is.
    const { source } = stretchHolding(film([[10, 12]], [12.5]), { inUs: 8 * S, outUs: 30 * S }, 12.3 * S, 3 * S, 1.5 * S, []);
    expect(source!.inUs).toBeLessThanOrEqual(12.3 * S);
  });

  it("goes straight on from the quotation before it, unless somebody speaks between them", () => {
    expect(momentEdges(film([[8, 10]]), [], range(10.6, 14), [], range(8, 10.2))).toEqual({ source: range(10.2, 14), inMs: 0, outMs: 500 });
    expect(momentEdges(film([[8, 10]]), [], range(10.6, 14), [], range(8, 11))).toEqual({ source: range(11, 14), inMs: 0, outMs: 500 });
    expect(momentEdges(film([[8, 10], [10.3, 10.5]]), [], range(10.6, 14), [], range(8, 10.2)).source).toEqual(range(10.6, 14));
    expect(momentEdges(film([]), [], range(20, 24), [], range(8, 10)).source).toEqual(range(20, 24));
  });

  it("is heard from before the blow it shows, which is never faded in", () => {
    expect(momentEdges(film([]), [], range(20, 24), [19.6 * S], null)).toEqual({ source: range(19.3, 24), inMs: 50, outMs: 500 });
    expect(momentEdges(film([]), [], range(20, 24), [20.4 * S], null)).toEqual({ source: range(20, 24), inMs: 50, outMs: 500 });
    expect(momentEdges(film([[19, 19.8]]), [], range(20, 24), [19.6 * S], null).source).toEqual(range(20, 24));
    expect(momentEdges(film([]), [], range(20, 24), [22 * S], null).inMs).toBe(500);
  });
});

describe("the film beside its picture (#600)", () => {
  it("is heard only where nobody speaks or sings", () => {
    const words = film([[8, 9.5], [14, 15]]);
    expect(before(words, null, base.mediaId, 12 * S)).toEqual(range(11.1, 12));
    expect(before(words, null, base.mediaId, 10 * S)).toEqual(range(9.6, 10));
    expect(before(words, null, base.mediaId, 9.7 * S)).toBeNull();
    expect(before(words, [cue(11, 11.6)], base.mediaId, 12 * S)).toEqual(range(11.7, 12));
    expect(after(words, null, base.mediaId, 10 * S)).toEqual(range(10, 11.3));
    expect(after(words, null, base.mediaId, 13.2 * S)).toEqual(range(13.2, 13.9));
    // A subtitle stays a while after what it says; a sung one is sung as long as it is there.
    expect(after(words, [cue(8, 11)], base.mediaId, 10 * S)).toEqual(range(10, 11.3));
    expect(after(words, [cue(8, 11, "sung")], base.mediaId, 10 * S)).toBeNull();
    expect(after(words, [cue(10.1, 11, "sound")], base.mediaId, 10 * S)).toEqual(range(10, 11.3));
  });

  it("meets its picture exactly, in whole frames", () => {
    const lead = leadIn(range(11.1, 12), 12 * S, 90, 30)!;
    expect(lead).toEqual({ mediaId: base.mediaId, inUs: 12 * S - framesToSourceSpanUs(27, 30), outUs: 12 * S });
    expect(trailOut(range(10, 11.3), 10 * S, 12, 30)).toEqual({ mediaId: base.mediaId, inUs: 10 * S, outUs: 10 * S + framesToSourceSpanUs(12, 30) });
    expect(leadIn(range(11.99, 12), 12 * S, 90, 30)).toBeNull();
  });
});

describe("how loud it is beside the narrator (#600)", () => {
  it("turns the narrator down to a quiet quotation, never far, and never turns film up", () => {
    expect(voiceDown(-24, [-20, -26.4, null])).toBe(2.5);
    expect(voiceDown(-24, [-35])).toBe(4);
    expect(voiceDown(-24, [-19])).toBe(0);
    expect(voiceDown(-24, [null])).toBe(0);
    expect(levelFor("dialogue", -19, -26.5)).toBe(-7.5);
    expect(levelFor("dialogue", -29, -26.5)).toBe(0);
    expect(levelFor("moment", -14, -26.5)).toBe(-14.5);
    expect(levelFor("moment", null, -26.5)).toBe(0);
  });
});

describe("what is kept (#600)", () => {
  it("is read back only when it is a cut", () => {
    const cut = { source: range(1, 2), inMs: 0, outMs: 150, lufs: null };
    expect([isFilmCut(cut), isFilmCut({ ...cut, lead: range(0.2, 1) })]).toEqual([true, true]);
    for (const bad of [null, {}, { ...cut, source: range(2, 1) }, { ...cut, lufs: "loud" }, { ...cut, trail: {} }]) expect(isFilmCut(bad)).toBe(false);
  });

  it("reads the whole scenes moments are in, once", () => {
    const scene = (id: string, from: number, to: number) => ({ id, startUs: from * S, endUs: to * S, shotIds: [], characters: [], summary: "" });
    const analysis = { ...film([]), scenes: [scene("a", 0, 10), scene("b", 10, 30)] };
    const at = (from: number, to: number) => ({ mediaId: base.mediaId, startUs: from * S, endUs: to * S });
    expect(stretchesToRead(() => analysis, [at(12, 14), at(2, 3), at(20, 22)])).toEqual([range(0, 30)]);
    expect(stretchesToRead(() => ({ ...analysis, scenes: [] }), [at(50, 52)])).toEqual([range(5, 60)]);
    expect(stretchesToRead(() => null, [at(50, 52)])).toEqual([]);
    // Scenes that follow one another through a film are never one stretch too long to read.
    const long = { ...film([]), durationUs: 2_400 * S, scenes: Array.from({ length: 20 }, (_, i) => scene(`s${i}`, i * 120, (i + 1) * 120)) };
    const read = stretchesToRead(() => long, long.scenes.map((s) => ({ mediaId: base.mediaId, startUs: s.startUs + S, endUs: s.endUs - S })));
    expect([read[0].inUs, read.at(-1)!.outUs]).toEqual([0, 2_400 * S]);
    expect(read.every((r, i) => r.outUs - r.inUs <= 300 * S && (i === 0 || r.inUs === read[i - 1].outUs))).toBe(true);
  });
});
