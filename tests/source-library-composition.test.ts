/**
 * The composition helpers (B3 of #398, #461): snapping a clip's range to
 * sentences and shot cuts, and footage near a piece of evidence, over the
 * fixture library (six 4 s shots, three two-shot scenes, seven sentences).
 */
import { describe, expect, it } from "vitest";

import { footageCandidates, MAX_HANDLES_US, snapRange } from "@/lib/video/library/composition";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import type { SourceRange } from "@/types/production";
import type { FootageCandidate, LibrarySnapshot } from "@/types/source-library";

import { FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const library = createSourceLibrary(fixtureSnapshot());
const clip = FIXTURE_MEDIA.clip;
const ms = (n: number) => n * 1000;
const range = (inMs: number, outMs: number, mediaId: string = clip): SourceRange => ({ mediaId, inUs: ms(inMs), outUs: ms(outMs) });
/** The fixture's word times, from its sentences and 40 ms gaps. */
const words = () => library.analysis(clip)!.transcript.words;
const word = (text: string, nth = 0) => words().filter((w) => w.text === text)[nth];

describe("snapRange", () => {
  it("snaps a range inside a sentence to the whole sentence with its handles", () => {
    // "We didn’t build this to listen alone." runs 4,500 to 6,540 ms, inside shot 2 (4 to 8 s).
    const build = word("build");
    const snapped = snapRange(library, { mediaId: clip, inUs: build.startUs, outUs: build.endUs });
    expect(snapped).toEqual(range(4_380, 6_660));
  });

  it("starts on a cut that lies within the handles, the one nearest the words", () => {
    // "Twenty-one days..." starts at 8,300 ms; shot 3 starts at 8,000 ms.
    const twenty = word("Twenty-one");
    const wide = snapRange(library, { mediaId: clip, inUs: twenty.startUs, outUs: twenty.endUs }, { handlesUs: 400_000 });
    expect(wide.inUs).toBe(ms(8_000));
    const sentencesOnly = snapRange(library, { mediaId: clip, inUs: twenty.startUs, outUs: twenty.endUs }, { handlesUs: 400_000, to: "sentences" });
    expect(sentencesOnly.inUs).toBe(ms(7_900));
    const narrow = snapRange(library, { mediaId: clip, inUs: twenty.startUs, outUs: twenty.endUs });
    expect(narrow.inUs).toBe(ms(8_180));
  });

  it("never reaches into the neighbouring sentence's words, nor before the media", () => {
    // "Then someone is still out there." starts at 2,000 ms; the sentence before ends at 1,920 ms.
    const someone = word("someone");
    expect(snapRange(library, { mediaId: clip, inUs: someone.startUs, outUs: someone.endUs }).inUs).toBe(ms(1_920));
    // The first sentence starts at 100 ms: the handle stops at the media's start.
    const signal = word("signal");
    expect(snapRange(library, { mediaId: clip, inUs: signal.startUs, outUs: signal.endUs }).inUs).toBe(0);
  });

  it("holds every word it touches whole, across sentences", () => {
    // From inside "back" (first sentence) to inside "Then" (second): both sentences, whole.
    const snapped = snapRange(library, range(1_000, 2_100));
    expect(snapped.inUs).toBe(0);
    const there = word("there.");
    expect(snapped.outUs).toBe(there.endUs + 120_000);
  });

  it("caps the handles and keeps a range past the media's end inside it", () => {
    const internal = library.analysis(FIXTURE_MEDIA.internal)!;
    const now = internal.transcript.words.find((w) => w.text === "now.")!;
    const snapped = snapRange(library, { mediaId: FIXTURE_MEDIA.internal, inUs: now.startUs, outUs: 9_000_000 }, { handlesUs: 60_000_000 });
    const first = internal.transcript.words[0];
    expect(snapped.inUs).toBe(Math.max(0, first.startUs - MAX_HANDLES_US));
    expect(snapped.outUs).toBe(internal.transcript.words.at(-1)!.endUs + MAX_HANDLES_US);
    expect(snapped.outUs).toBeLessThanOrEqual(internal.durationUs);
  });

  it("with shots alone, moves an edge onto a nearby cut and widens a cut word to its end", () => {
    // From 3,900 ms (before shot 2's cut at 4,000) to inside "listen" (5,760 to 6,080 ms).
    const snapped = snapRange(library, range(3_900, 6_000), { to: "shots", handlesUs: 200_000 });
    expect(snapped).toEqual(range(4_000, 6_080));
  });

  it("snaps a range holding no words onto the nearest cut within the handles", () => {
    // 7,000 to 7,950 ms is silence before shot 3's cut at 8,000 ms.
    expect(snapRange(library, range(7_000, 7_950))).toEqual(range(7_000, 8_000));
    expect(snapRange(library, range(7_000, 7_950), { to: "sentences" })).toEqual(range(7_000, 7_950));
  });

  it("never moves an edge onto a cut inside a word", () => {
    // A snapshot whose cut falls inside "signal" (320 to 700 ms).
    const snapshot: LibrarySnapshot = fixtureSnapshot();
    const analysis = snapshot.analyses.find((a) => a.mediaId === clip)!;
    analysis.shots = [
      { id: "a", startUs: 0, endUs: 500_000 },
      { id: "b", startUs: 500_000, endUs: analysis.durationUs },
    ];
    analysis.scenes = [];
    const cutInWord = createSourceLibrary(snapshot);
    expect(snapRange(cutInWord, range(600, 640), { to: "shots", handlesUs: 200_000 }).inUs).toBe(ms(320));
    // From 705 ms (just after "signal") to inside "at": the cut 205 ms before the start lies inside "signal", so the start stays.
    expect(snapRange(cutInWord, range(705, 1_400), { to: "shots", handlesUs: 250_000 })).toEqual(range(705, 1_460));
  });

  it("refuses an unknown media, an empty range and a range outside its media", () => {
    expect(() => snapRange(library, range(0, 100, "0".repeat(64)))).toThrow(RangeError);
    expect(() => snapRange(library, range(500, 500))).toThrow(RangeError);
    expect(() => snapRange(library, range(30_000, 31_000))).toThrow(RangeError);
  });
});

/** The checks every candidate list must pass. */
function expectWellFormed(candidates: FootageCandidate[], evidence: SourceRange, durationUs: number) {
  const analysis = library.analysis(evidence.mediaId)!;
  candidates.forEach((c, i) => {
    expect(c.range.mediaId).toBe(evidence.mediaId);
    expect(c.range.outUs - c.range.inUs).toBe(durationUs);
    expect(c.range.inUs).toBeGreaterThanOrEqual(0);
    expect(c.range.outUs).toBeLessThanOrEqual(analysis.durationUs);
    const distance = Math.max(0, evidence.inUs - c.range.outUs, c.range.inUs - evidence.outUs);
    expect(c.distanceUs).toBe(distance);
    if (c.sceneId) {
      const scene = analysis.scenes.find((s) => s.id === c.sceneId)!;
      expect(c.range.inUs).toBeGreaterThanOrEqual(scene.startUs);
      expect(c.range.outUs).toBeLessThanOrEqual(scene.endUs);
    }
    const shots = analysis.shots.filter((s) => s.startUs < c.range.outUs && c.range.inUs < s.endUs).map((s) => s.id);
    expect(c.shotIds).toEqual(shots);
    if (i > 0) expect(c.distanceUs).toBeGreaterThanOrEqual(candidates[i - 1].distanceUs);
    for (const other of candidates.slice(0, i)) expect(other.range.inUs < c.range.outUs && c.range.inUs < other.range.outUs).toBe(false);
  });
}

describe("footageCandidates", () => {
  // "Twenty-one days without a word — and now this?": 8,300 to about 11,060 ms, in shot 3 (8 to 12 s) of scene 2 (8 to 16 s).
  const evidence = library.searchText("twenty one days without a word")[0].range;

  it("offers the evidence's own shot first, then its scene, each starting or ending at a cut", () => {
    const candidates = footageCandidates(library, evidence, { durationUs: 2_000_000 });
    expectWellFormed(candidates, evidence, 2_000_000);
    expect(candidates.length).toBe(5);
    expect(candidates[0]).toMatchObject({ relation: "same-shot", distanceUs: 0, sceneId: "scene002", shotIds: ["shot003"] });
    expect(candidates.every((c) => c.relation !== "adjacent-scene" || c.distanceUs > 0)).toBe(true);
    const cuts = new Set(library.analysis(clip)!.shots.flatMap((s) => [s.startUs, s.endUs]));
    const middle = Math.round((evidence.inUs + evidence.outUs) / 2 - 1_000_000);
    for (const c of candidates) expect(cuts.has(c.range.inUs) || cuts.has(c.range.outUs) || c.range.inUs === middle).toBe(true);
  });

  it("reaches the neighbouring scenes when asked for more, and never crosses a scene's edge", () => {
    const candidates = footageCandidates(library, evidence, { durationUs: 3_000_000, limit: 50 });
    expectWellFormed(candidates, evidence, 3_000_000);
    const relations = new Set(candidates.map((c) => c.relation));
    expect(relations).toEqual(new Set(["same-shot", "same-scene", "adjacent-scene"]));
    expect(new Set(candidates.filter((c) => c.relation === "adjacent-scene").map((c) => c.sceneId))).toEqual(new Set(["scene001", "scene003"]));
  });

  it("leaves out footage overlapping an excluded range", () => {
    const shot3 = range(8_000, 12_000);
    const candidates = footageCandidates(library, evidence, { durationUs: 2_000_000, limit: 50, exclude: [shot3] });
    expectWellFormed(candidates, evidence, 2_000_000);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.some((c) => c.range.inUs < shot3.outUs && shot3.inUs < c.range.outUs)).toBe(false);
    expect(candidates.some((c) => c.relation === "same-shot")).toBe(false);
    // An excluded range of another media changes nothing.
    expect(footageCandidates(library, evidence, { durationUs: 2_000_000, exclude: [range(8_000, 12_000, FIXTURE_MEDIA.internal)] })).toEqual(
      footageCandidates(library, evidence, { durationUs: 2_000_000 })
    );
  });

  it("offers only the evidence's own shots for a media without scene summaries", () => {
    const line = library.searchText("the signal is ours", { collectionId: "fixture-internal" })[0].range;
    const candidates = footageCandidates(library, line, { durationUs: 1_000_000, limit: 50 });
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((c) => c.relation === "same-shot" && c.sceneId === null)).toBe(true);
    expectWellFormed(candidates, line, 1_000_000);
  });

  it("offers nothing longer than its scene can hold or the media lasts, and nothing for a limit of 0", () => {
    expect(footageCandidates(library, evidence, { durationUs: 30_000_000 })).toEqual([]);
    expect(footageCandidates(library, evidence, { durationUs: 2_000_000, limit: 0 })).toEqual([]);
    // Scenes last 8 s: a 9 s window fits in none.
    expect(footageCandidates(library, evidence, { durationUs: 9_000_000 })).toEqual([]);
  });

  it("refuses a duration that is not a positive whole number of microseconds, and an unknown media", () => {
    expect(() => footageCandidates(library, evidence, { durationUs: 0 })).toThrow(RangeError);
    expect(() => footageCandidates(library, evidence, { durationUs: 1.5 })).toThrow(RangeError);
    expect(() => footageCandidates(library, range(0, 100, "0".repeat(64)), { durationUs: 1_000_000 })).toThrow(RangeError);
  });
});
