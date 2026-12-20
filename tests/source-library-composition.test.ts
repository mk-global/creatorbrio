/**
 * The composition helpers (B3 of #398, #461): snapping a clip's range to
 * sentences and shot cuts, and footage near a piece of evidence, over the
 * fixture library (six 4 s shots, three two-shot scenes, seven sentences).
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_HANDLES_US, footageCandidates, MAX_HANDLES_US, snapRange } from "@/lib/video/library/composition";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import type { SourceRange } from "@/types/production";
import type { FootageCandidate, LibrarySnapshot, MediaAnalysis, Shot } from "@/types/source-library";

import { FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const library = createSourceLibrary(fixtureSnapshot());
const clip = FIXTURE_MEDIA.clip;
const ms = (n: number) => n * 1000;
const range = (inMs: number, outMs: number, mediaId: string = clip): SourceRange => ({ mediaId, inUs: ms(inMs), outUs: ms(outMs) });
/** The fixture's word times, from its sentences and 40 ms gaps. */
const words = () => library.analysis(clip)!.transcript.words;
const word = (text: string, nth = 0) => words().filter((w) => w.text === text)[nth];
/** Shots that tile the fixture clip, cut at these milliseconds. */
const shotsAt = (cutsMs: number[], durationUs = 24_000_000): Shot[] =>
  [0, ...cutsMs.map(ms), durationUs].slice(0, -1).map((startUs, i, starts) => ({ id: `cut${i}`, startUs, endUs: starts[i + 1] ?? durationUs }));
/** The fixture library with its clip's analysis changed (scenes dropped unless the change keeps them). */
function variant(change: (analysis: MediaAnalysis) => void): ReturnType<typeof createSourceLibrary> {
  const snapshot = fixtureSnapshot();
  change(snapshot.analyses.find((a) => a.mediaId === clip)!);
  return createSourceLibrary(snapshot);
}

describe("snapRange", () => {
  it("snaps a range inside a sentence to the whole sentence with its handles", () => {
    // "We didn’t build this to listen alone." runs 4,500 to 6,540 ms, inside shot 2 (4 to 8 s).
    const build = word("build");
    const snapped = snapRange(library, { mediaId: clip, inUs: build.startUs, outUs: build.endUs }, { handlesUs: 120_000 });
    expect(snapped).toEqual(range(4_380, 6_660));
  });

  it("leaves half a second around the words by default, so a line whose cue ends early or starts late keeps its spoken words (#487)", () => {
    // "We didn’t build this to listen alone." runs 4,500 to 6,540 ms; the sentence before ends at 3,820 ms and the one after starts at 8,300 ms.
    const build = word("build");
    expect(DEFAULT_HANDLES_US).toBe(500_000);
    expect(snapRange(library, { mediaId: clip, inUs: build.startUs, outUs: build.endUs }, { to: "sentences" })).toEqual(range(4_000, 7_040));
    // With shots as well, shot 2's start at 4,000 ms lies in that room and takes the edge.
    expect(snapRange(library, { mediaId: clip, inUs: build.startUs, outUs: build.endUs })).toEqual(range(4_000, 7_040));
  });

  it("starts on a cut that lies within the handles, the one nearest the words", () => {
    // "Twenty-one days..." starts at 8,300 ms; shot 3 starts at 8,000 ms.
    const twenty = word("Twenty-one");
    const wide = snapRange(library, { mediaId: clip, inUs: twenty.startUs, outUs: twenty.endUs }, { handlesUs: 400_000 });
    expect(wide.inUs).toBe(ms(8_000));
    const sentencesOnly = snapRange(library, { mediaId: clip, inUs: twenty.startUs, outUs: twenty.endUs }, { handlesUs: 400_000, to: "sentences" });
    expect(sentencesOnly.inUs).toBe(ms(7_900));
    const narrow = snapRange(library, { mediaId: clip, inUs: twenty.startUs, outUs: twenty.endUs }, { handlesUs: 120_000 });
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
    const snapped = snapRange(library, range(1_000, 2_100), { handlesUs: 120_000 });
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

  it("ends a clip at the start of the next sentence when the handle would reach into it", () => {
    // "The signal came back at dawn." ends at 1,920 ms and the next sentence starts at 2,000 ms.
    const came = word("came");
    expect(snapRange(library, { mediaId: clip, inUs: came.startUs, outUs: came.endUs }).outUs).toBe(ms(2_000));
  });

  it("ends on a cut that lies within the handles after the words", () => {
    // "Then someone is still out there." ends at 3,820 ms; shot 2 starts at 4,000 ms.
    const someone = word("someone");
    expect(snapRange(library, { mediaId: clip, inUs: someone.startUs, outUs: someone.endUs }, { handlesUs: 200_000 }).outUs).toBe(ms(4_000));
    expect(snapRange(library, { mediaId: clip, inUs: someone.startUs, outUs: someone.endUs }, { handlesUs: 200_000, to: "sentences" }).outUs).toBe(ms(4_020));
  });

  it("chooses the cut nearest the words, and with shots alone the cut nearest each edge", () => {
    const cuts = variant((a) => {
      a.shots = shotsAt([6_900, 7_150, 7_400, 7_650, 7_950, 8_100, 11_150, 11_300]);
      a.scenes = [];
    });
    // "Twenty-one days ... this?" runs 8,300 to 11,080 ms: cuts at 7,950 and 8,100 before it, 11,150 and 11,300 after.
    const twenty = cuts.analysis(clip)!.transcript.words.find((w) => w.text === "Twenty-one")!;
    expect(snapRange(cuts, { mediaId: clip, inUs: twenty.startUs, outUs: twenty.endUs }, { handlesUs: 400_000 })).toEqual(range(8_100, 11_150));
    // Silence from 7,000 to 7,500 ms: the nearest cuts are 6,900 (not 7,150) and 7,400 (not 7,650).
    expect(snapRange(cuts, range(7_000, 7_500), { to: "shots", handlesUs: 200_000 })).toEqual(range(6_900, 7_400));
  });

  it("with shots alone, never moves an edge onto a cut that would shorten a held word", () => {
    // Cuts in the gaps after "didn’t" (ends 5,000 ms) and after "build" (ends 5,300 ms); the range starts inside "didn’t" and ends inside "this".
    const cuts = variant((a) => {
      a.shots = shotsAt([5_020, 5_320]);
      a.scenes = [];
    });
    expect(snapRange(cuts, range(4_750, 5_450), { to: "shots", handlesUs: 400_000 })).toEqual(range(4_700, 5_560));
  });

  it("holds a word that overlaps the next one whole, and measures a sentence by its latest end", () => {
    // "listen" made to end at 6,800 ms, after "alone." (6,540 ms), as nested subtitle cues give.
    const nested = variant((a) => {
      a.transcript.words.find((w) => w.text === "listen")!.endUs = 6_800_000;
    });
    const build = nested.analysis(clip)!.transcript.words.find((w) => w.text === "build")!;
    expect(snapRange(nested, { mediaId: clip, inUs: build.startUs, outUs: build.endUs }, { handlesUs: 120_000 })).toEqual(range(4_380, 6_920));
    // Holding "listen" and "alone.", the range ends at the later end of the two, not the last word's.
    expect(snapRange(nested, range(5_800, 6_200), { to: "shots" }).outUs).toBe(ms(6_800));
  });

  it("never cuts a neighbouring sentence's word that overlaps the sentence held", () => {
    // "dawn." made to end at 2,300 ms (inside "Then", which starts at 2,000) and "there." at 4,700 ms (inside "We", from 4,500).
    const crossing = variant((a) => {
      a.transcript.words.find((w) => w.text === "dawn.")!.endUs = 2_300_000;
      a.transcript.words.find((w) => w.text === "there.")!.endUs = 4_700_000;
    });
    const still = crossing.analysis(clip)!.transcript.words.find((w) => w.text === "still")!;
    expect(snapRange(crossing, { mediaId: clip, inUs: still.startUs, outUs: still.endUs })).toEqual(range(2_000, 4_700));
  });

  it("treats breath words as no words: they are never held and never stop a handle", () => {
    const breathing = variant((a) => {
      const at = a.transcript.words.findIndex((w) => w.text === "Twenty-one");
      a.transcript.words.splice(at, 0, { id: "breath1", text: "(breath)", startUs: 7_950_000, endUs: 8_250_000, kind: "breath" });
      a.shots = shotsAt([]);
      a.scenes = [];
    });
    const twenty = breathing.analysis(clip)!.transcript.words.find((w) => w.text === "Twenty-one")!;
    expect(snapRange(breathing, { mediaId: clip, inUs: twenty.startUs, outUs: twenty.endUs }, { handlesUs: 400_000 }).inUs).toBe(ms(7_900));
    expect(snapRange(breathing, range(8_000, 8_200), { to: "sentences" })).toEqual(range(8_000, 8_200));
  });

  it("keeps a range starting before the media inside it, and never turns a range around", () => {
    expect(snapRange(library, { mediaId: clip, inUs: -500_000, outUs: 50_000 }).inUs).toBe(0);
    // Both edges are near the same cut at 4,000 ms: the start takes it and the end, needing a cut after the start, keeps its place.
    expect(snapRange(library, range(3_950, 4_050))).toEqual(range(4_000, 4_050));
    expect(snapRange(library, range(4_020, 4_100))).toEqual(range(4_000, 4_100));
    // A range shorter than its handles, just before a cut: the start cannot take a cut past the range's end, so the end takes it.
    expect(snapRange(library, range(3_900, 3_950))).toEqual(range(3_900, 4_000));
    // A range ending exactly on a cut: the start may not take that cut, or the range would be empty.
    expect(snapRange(library, range(3_900, 4_000))).toEqual(range(3_900, 4_000));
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

  it("offers the scenes beside the evidence's own, never one further away", () => {
    const first = library.searchText("the signal came back at dawn")[0].range;
    const candidates = footageCandidates(library, first, { durationUs: 3_000_000, limit: 50 });
    expectWellFormed(candidates, first, 3_000_000);
    expect(new Set(candidates.filter((c) => c.relation === "adjacent-scene").map((c) => c.sceneId))).toEqual(new Set(["scene002"]));
  });

  it("inside a long shot, offers footage nearest the evidence, and right beside an excluded clip of it", () => {
    // One sentence at 30 to 32 s inside a 60 s shot of an 80 s media.
    const snapshot = fixtureSnapshot();
    const a = snapshot.analyses.find((x) => x.mediaId === clip)!;
    a.durationUs = 80_000_000;
    a.transcript.words = [{ id: "w1", text: "Look.", startUs: 30_000_000, endUs: 32_000_000, kind: "word" }];
    a.transcript.utterances = [{ id: "s1", wordIds: ["w1"] }];
    a.shots = shotsAt([10_000, 70_000], 80_000_000);
    a.scenes = [];
    const long = createSourceLibrary(snapshot);
    const evidence = range(30_000, 32_000);
    expect(footageCandidates(long, evidence, { durationUs: 4_000_000 })[0]).toMatchObject({ range: range(29_000, 33_000), distanceUs: 0 });
    const placed = range(29_880, 32_120);
    const beside = footageCandidates(long, evidence, { durationUs: 4_000_000, exclude: [placed] });
    expect(beside[0]).toMatchObject({ range: range(25_880, 29_880), distanceUs: 120_000, relation: "same-shot" });
    expect(beside[1]).toMatchObject({ range: range(32_120, 36_120), distanceUs: 120_000 });
  });

  it("orders footage at the same distance by relation, then by time", () => {
    // Inside the evidence's shot, two footage windows touch it: earliest first.
    const near = footageCandidates(library, evidence, { durationUs: 2_000_000, limit: 3 });
    expect(near.slice(0, 2).map((c) => c.range)).toEqual([range(8_000, 10_000), range(10_000, 12_000)]);
    // With the evidence's shot partly excluded, same-shot footage after it comes before same-scene footage as near before it.
    const partly = footageCandidates(library, range(8_500, 9_000), { durationUs: 2_500_000, exclude: [range(8_000, 9_500)] });
    expect(partly[0]).toMatchObject({ range: range(9_500, 12_000), relation: "same-shot" });
  });

  it("without scene summaries, reaches every shot a window overlapping the evidence's shot can start in, and never past the media", () => {
    const cuts = variant((a) => {
      a.shots = shotsAt([4_000, 6_000, 8_000, 12_000, 16_000, 20_000]);
      a.scenes = [];
    });
    const offered = footageCandidates(cuts, range(8_100, 8_200), { durationUs: 3_000_000, limit: 50 }).map((c) => c.range);
    expect(offered).toEqual(expect.arrayContaining([range(6_000, 9_000), range(9_000, 12_000)]));
    expect(footageCandidates(cuts, range(20_100, 20_300), { durationUs: 5_000_000, exclude: [range(18_000, 19_500)] })).toEqual([]);
  });

  it("never calls footage two scenes away adjacent, even when the evidence's shots reach toward it", () => {
    // Shots every second; scenes of 0 to 4 s, 4 to 5 s and 5 to 24 s; evidence in the first.
    const close = variant((a) => {
      a.shots = shotsAt(Array.from({ length: 23 }, (_, i) => (i + 1) * 1_000));
      const scene = (id: string, from: number, to: number) => ({ id, startUs: ms(from * 1_000), endUs: ms(to * 1_000), shotIds: a.shots.slice(from, to).map((x) => x.id), characters: [], summary: id });
      a.scenes = [scene("one", 0, 4), scene("two", 4, 5), scene("three", 5, 24)];
    });
    const candidates = footageCandidates(close, range(3_200, 3_800), { durationUs: 3_000_000, limit: 50 });
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.some((c) => c.sceneId === "three")).toBe(false);
  });

  it("reaches footage beside every shot of evidence that spans several scenes", () => {
    // Evidence from 7.5 to 17 s spans scenes 1 to 3 of the fixture; the footage just after it, in scene 3, is offered.
    const offered = footageCandidates(library, range(7_500, 17_000), { durationUs: 2_000_000, limit: 50 }).map((c) => c.range);
    expect(offered).toContainEqual(range(18_000, 20_000));
  });

  it("orders footage of one relation at one distance by time", () => {
    // One shot over the whole media, evidence from 2 to 22 s: the shot's first and last windows and the one centred on the evidence all overlap it.
    const one = variant((a) => {
      a.shots = shotsAt([20_000]).slice(0, 1).map((x) => ({ ...x, endUs: 24_000_000 }));
      a.scenes = [];
    });
    const offered = footageCandidates(one, range(2_000, 22_000), { durationUs: 4_000_000, limit: 3 }).map((c) => c.range);
    expect(offered).toEqual([range(0, 4_000), range(10_000, 14_000), range(20_000, 24_000)]);
  });

  it("without scene summaries, reaches the shots after the evidence's last one", () => {
    const cuts = variant((a) => {
      a.shots = shotsAt([4_000, 6_000, 8_000, 12_000, 14_000, 20_000]);
      a.scenes = [];
    });
    const first = footageCandidates(cuts, range(11_500, 11_900), { durationUs: 3_000_000, exclude: [range(9_000, 9_500)] })[0];
    expect(first.range).toEqual(range(11_000, 14_000));
  });

  it("puts footage that flashes a sliver of another shot after footage that does not", () => {
    // A 200 ms shot at 4.0 s: 4.1 s windows from 0 or ending at 4.2 s show a sliver of it.
    const snapshot = fixtureSnapshot();
    const a = snapshot.analyses.find((x) => x.mediaId === clip)!;
    a.shots = shotsAt([4_000, 4_200]);
    a.scenes = [{ id: "all", startUs: 0, endUs: 24_000_000, shotIds: a.shots.map((s) => s.id), characters: [], summary: "Everything." }];
    const sliver = createSourceLibrary(snapshot);
    const first = sliver.searchText("the signal came back at dawn")[0].range;
    const candidates = footageCandidates(sliver, first, { durationUs: 4_100_000, limit: 50 });
    const clean = (c: FootageCandidate) => c.shotIds.length === 1;
    expect(candidates.length).toBeGreaterThan(1);
    expect(clean(candidates[0])).toBe(true);
    const firstFlash = candidates.findIndex((c) => !clean(c));
    expect(firstFlash).toBeGreaterThan(0);
    expect(candidates.slice(firstFlash).every((c) => !clean(c))).toBe(true);
  });

  it("refuses a duration that is not a positive whole number of microseconds, and an unknown media", () => {
    expect(() => footageCandidates(library, evidence, { durationUs: 0 })).toThrow(RangeError);
    expect(() => footageCandidates(library, evidence, { durationUs: 1.5 })).toThrow(RangeError);
    expect(() => footageCandidates(library, range(0, 100, "0".repeat(64)), { durationUs: 1_000_000 })).toThrow(RangeError);
  });
});
