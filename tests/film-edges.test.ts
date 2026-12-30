import { describe, expect, it } from "vitest";

// Where a quotation's film begins and ends (#600), from its subtitles and how loud its speech is. An invented film.
import { AROUND_US, quotationEdges } from "@/lib/video/autopilot/film-edges";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import type { FilmCue } from "@/lib/video/media/film-hearing";
import type { MediaAnalysis } from "@/types/source-library";
import { FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const S = 1_000_000;
const base = createSourceLibrary(fixtureSnapshot()).analysis(FIXTURE_MEDIA.clip)!;
const film = (words: ReadonlyArray<readonly [number, number]>, cuts: number[] = []): MediaAnalysis => ({
  ...base,
  shots: [0, ...cuts].map((at, i) => ({ id: `s${i}`, startUs: at * S, endUs: (cuts[i] ?? 24) * S })),
  transcript: { ...base.transcript, words: words.map(([from, to], i) => ({ id: `w${i}`, text: "word", startUs: from * S, endUs: to * S, kind: "word" as const })) },
});
const cue = (from: number, to: number): FilmCue => ({ startUs: from * S, endUs: to * S, text: "word" });
/** Speech at -20 dB in these stretches of the film and a room at -60 dB elsewhere. */
const voice = (...spoken: ReadonlyArray<readonly [number, number]>) => ({ fromUs: 0, levels: Array.from({ length: 2_400 }, (_, i) => (spoken.some(([a, b]) => i / 100 >= a && i / 100 < b) ? -20 : -60)) });
const said = (from: number, to: number) => ({ mediaId: base.mediaId, inUs: from * S, outUs: to * S });
const ROOM = { beforeMs: 500, afterMs: 1_100 };

describe("where a quotation's film begins and ends (#600)", () => {
  it("keeps its room where nobody else speaks", () => {
    const edges = quotationEdges(film([[8, 10]]), said(8, 10), ROOM, { cues: [cue(8, 10)], voice: voice([8, 10]) })!;
    expect(edges.source).toEqual(said(7.5, 11.1));
    expect([edges.inMs, edges.outMs]).toEqual([150, 150]);
  });

  it("begins after what is said before it and ends before what is said next, in the quiet between them", () => {
    const edges = quotationEdges(film([[6, 7.9], [8, 10], [10.2, 12]]), said(8, 10), ROOM, { cues: [cue(6, 7.9), cue(8, 10), cue(10.1, 12)], voice: voice([6, 7.9], [8, 10], [10.15, 12]) })!;
    expect(edges.source.inUs).toBeGreaterThanOrEqual(7.9 * S);
    expect(edges.source.inUs).toBeLessThan(8 * S);
    expect(edges.source.outUs).toBeGreaterThan(10 * S);
    expect(edges.source.outUs).toBeLessThanOrEqual(10.15 * S);
    // Never fading over a word.
    expect(edges.inMs * 1_000).toBeLessThanOrEqual(Math.max(25_000, 8 * S - edges.source.inUs));
    expect(edges.outMs * 1_000).toBeLessThanOrEqual(150_000);
  });

  it("lets a last word finish that is timed as over before it is", () => {
    // Heard until 10.4 s, whatever the transcript says.
    const edges = quotationEdges(film([[8, 10]]), said(8, 10), { beforeMs: 500, afterMs: 300 }, { cues: [cue(8, 10.5)], voice: voice([8, 10.4]) })!;
    expect(edges.source.outUs).toBe(10.7 * S);
  });

  it("ends in the quiet after its last word, not in a dip inside it, when the next subtitle comes early", () => {
    // The voice dips for a moment inside the last word; the next one speaks from 10.18 s, though their line is shown from 10 s.
    const loud = voice([8, 9.9], [9.93, 10.11], [10.18, 12]);
    const edges = quotationEdges(film([[8, 9.4], [9.7, 10], [10.17, 12]]), said(8, 10), ROOM, { cues: [cue(8, 9.99), cue(10, 12)], voice: loud })!;
    expect(edges.source.outUs).toBeGreaterThanOrEqual(10.11 * S);
    expect(edges.source.outUs).toBeLessThanOrEqual(10.18 * S);
  });

  it("starts where its subtitle does when its first word is timed late", () => {
    const edges = quotationEdges(film([[8.6, 10]]), said(8.6, 10), ROOM, { cues: [cue(8, 10)], voice: voice([8, 10]) })!;
    expect(edges.source.inUs).toBe(7.5 * S);
  });

  it("does not begin or end on a flash of another shot, unless a word is said there", () => {
    const heard = { cues: [cue(8, 10)], voice: voice([8, 10]) };
    expect(quotationEdges(film([[8, 10]], [7.8, 10.9]), said(8, 10), ROOM, heard)!.source).toEqual(said(7.8, 10.9));
    expect(quotationEdges(film([[8, 10]], [8.2]), said(8, 10), ROOM, heard)!.source.inUs).toBe(7.5 * S);
  });

  it("works by the transcript alone where nothing could be measured", () => {
    const edges = quotationEdges(film([[6, 7], [8, 10], [10.2, 12]]), said(8, 10), ROOM, { cues: null, voice: null })!;
    expect(edges.source.inUs).toBe(7.5 * S);
    expect(edges.source.outUs).toBeGreaterThanOrEqual(10 * S);
    expect(edges.source.outUs).toBeLessThanOrEqual(10.3 * S);
    expect(quotationEdges(film([[8, 10]]), said(14, 15), ROOM, { cues: null, voice: null })).toBeNull();
    expect(AROUND_US).toBeGreaterThanOrEqual(3 * S);
  });
});
