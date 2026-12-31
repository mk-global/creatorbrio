import { describe, expect, it } from "vitest";

// How a plan's cut is worked out (#554): a take played with other silences, the film's sound under the narrator, the room
// around quoted words and captions phrased as thoughts. Synthetic words and audio only.
import { sameSubject, spansFrom, spansKept } from "@/lib/video/autopilot/earlier-work";
import { filmGain, releaseHolds, SILENT_DB, voiceSpans } from "@/lib/video/autopilot/film-sound";
import { withPinned, withRoom, wordsHeard, wordsSaid } from "@/lib/video/autopilot/scene-cut";
import { piecesUs, quietIn, takePieces, wordsInPieces } from "@/lib/video/autopilot/take-pieces";
import { FADE } from "@/lib/video/capabilities/fade";
import { writeWav } from "@/lib/video/narration/wav";
import { captionPhrases } from "@/lib/video/production/caption-phrases";
import { admitProduction } from "@/lib/video/production";
import { playedWords, wordCues } from "@/lib/video/production/narration";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import type { Scene, ScriptLine, TranscriptWord } from "@/types/production";
import { footageProduction } from "./helpers/production-fixtures";
import { FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const S = 1_000_000;
/** Six words of 0.4 s: two lines of three, the second starting at 2 s after 0.8 s of quiet. A word's end holds the quiet after it, as a provider reports it. */
const WORDS = [0, 0.4, 0.8, 2, 2.4, 2.8].map((at, i, all) => ({ text: ["He", "says", "no.", "Then", "he", "leaves."][i], startUs: at * S, endUs: (all[i + 1] ?? 3.2) * S }));
const TAKE = { durationUs: 3.2 * S, words: WORDS };
const LINES = ["He says no.", "Then he leaves."];
const QUIET = [{ startUs: 1.2 * S, endUs: 2 * S }];
const paused = (ms: number, quiet = QUIET) => takePieces(TAKE, LINES, new Map([[0, ms]]), quiet);

describe("a take played with other silences", () => {
  it("opens a gap in the middle of the voice's own quiet, so the silence is the one asked for", () => {
    const pieces = paused(2_000)!;
    expect(pieces).toEqual([{ inUs: 0, outUs: 1.6 * S, gapUs: 1.2 * S }, { inUs: 1.6 * S, outUs: 3.2 * S, gapUs: 0 }]);
    expect(piecesUs(pieces)).toBe(4.4 * S);
    expect(wordsInPieces(WORDS, pieces).map((w) => w.startUs / S)).toEqual([0, 0.4, 0.8, 3.2, 3.6, 4]);
  });

  it("leaves quiet out for a shorter silence than the voice's", () => {
    const pieces = paused(200)!;
    expect(piecesUs(pieces)).toBe(2.6 * S);
    expect(wordsInPieces(WORDS, pieces)[3].startUs).toBe(1.4 * S);
  });

  it("is played without the pause when no quiet was found between the lines, and never loses a word", () => {
    for (const quiet of [[], [{ startUs: 0.1 * S, endUs: 0.2 * S }]]) expect(paused(1_000, quiet)).toBeNull();
    // Timed inside its own quiet, as a word is that has begun by then: cut before it.
    const pieces = paused(1_000, [{ startUs: 1.9 * S, endUs: 2.3 * S }])!;
    expect(wordsInPieces(WORDS, pieces).map((w) => w.text)).toEqual(WORDS.map((w) => w.text));
    expect(pieces[0].outUs).toBeLessThanOrEqual(2 * S);
  });

  it("is cut as it was in a video started before #600: where the next word is said to start when no quiet was found", () => {
    for (const quiet of [[], [{ startUs: 0.1 * S, endUs: 0.2 * S }], [{ startUs: 1.9 * S, endUs: 2.3 * S }]]) {
      const pieces = takePieces(TAKE, LINES, new Map([[0, 1_000]]), quiet, undefined, false)!;
      expect(wordsInPieces(WORDS, pieces).map((w) => w.text)).toEqual(WORDS.map((w) => w.text));
      expect(pieces[0].outUs).toBeLessThanOrEqual(2 * S);
    }
  });

  it("is played whole without a pause between lines, or when the lines are not its words", () => {
    expect(takePieces(TAKE, LINES, new Map(), QUIET)).toBeNull();
    expect(takePieces(TAKE, LINES, new Map([[1, 2_000]]), QUIET)).toBeNull();
    expect(takePieces(TAKE, ["He says yes.", LINES[1]], new Map([[0, 2_000]]), QUIET)).toBeNull();
  });

  it("finds the quiet in the audio against the voice's own loudness", () => {
    const rate = 16_000;
    for (const loud of [12_000, 1_200]) {
      const samples = Int16Array.from({ length: 3 * rate }, (_, i) => (i >= rate && i < 1.5 * rate ? Math.round(Math.sin(i) * loud * 0.004) : Math.round(Math.sin(i / 5) * loud)));
      const [only, ...others] = quietIn(writeWav(samples, rate));
      expect(others).toEqual([]);
      expect([only.startUs, only.endUs].map((us) => Math.round(us / 20_000) / 50)).toEqual([1, 1.5]);
    }
  });
});

describe("what an edit leaves of the work already done (#556)", () => {
  const line = (id: string, text: string, tone?: "warm" | "serious") => ({ id, text, speakerId: "narrator", claimIds: [], ...(tone ? { delivery: { tone } } : {}) }) as unknown as ScriptLine;

  it("finds the lines that are left in the take of all of them, only when they are said alike and in order", () => {
    const was = [line("a", "He says no."), line("b", "She waits."), line("c", "They leave together.")];
    expect(spansKept([was[0], was[2]], was)).toEqual([[0, 3], [5, 8]]);
    expect(spansKept([was[1]], was)).toEqual([[3, 5]]);
    expect(spansKept(was, was)).toBeNull();
    expect(spansKept([was[2], was[0]], was)).toBeNull();
    expect(spansKept([line("a", "He says yes.")], was)).toBeNull();
    expect(spansKept([line("a", "He says no.", "warm")], was)).toBeNull();
    expect(spansKept([line("new", "Something else.")], was)).toBeNull();
  });

  it("reads only spans a take can have from a stored record", () => {
    expect(spansFrom("0-3,5-8", 8)).toEqual([[0, 3], [5, 8]]);
    for (const bad of [undefined, "", "3-3", "5-8,0-3", "0-9", "0-3;5-8", "a-b"]) expect(spansFrom(bad, 8), String(bad)).toBeNull();
  });

  it("plays a take without the line removed from its middle, its start or its end, and nothing of it", () => {
    const words = Array.from({ length: 6 }, (_, i) => ({ text: `w${i}`, startUs: 200_000 + i * S, endUs: 900_000 + i * S }));
    const quiet = [{ startUs: 0, endUs: 200_000 }, ...words.map((w) => ({ startUs: w.endUs, endUs: w.endUs + 300_000 }))];
    const take = { durationUs: 6.2 * S, words };
    for (const spans of [[[0, 2], [4, 6]], [[2, 6]], [[0, 4]], [[2, 4]]] as Array<Array<[number, number]>>) {
      const pieces = takePieces(take, [], new Map(), quiet, spans)!;
      const kept = spans.flatMap(([a, b]) => words.slice(a, b));
      for (const w of words) {
        const heard = pieces.some((p) => p.inUs <= w.startUs && p.outUs >= w.endUs);
        const silent = pieces.every((p) => p.outUs <= w.startUs || p.inUs >= w.endUs);
        expect(kept.includes(w) ? heard : silent, `${w.text} in ${JSON.stringify(spans)}`).toBe(true);
      }
    }
    // The pause asked for after the line before the cut is the silence heard there.
    const [first, second] = takePieces(take, [], new Map([[0, 2_000]]), quiet, [[0, 2], [4, 6]])!;
    expect(first.gapUs + (first.outUs - words[1].endUs) + (words[4].startUs - second.inUs)).toBe(2 * S);
  });

  it("ends before a word left out that is timed inside the quiet before it", () => {
    const words = [{ text: "stay", startUs: 100_000, endUs: 900_000 }, { text: "gone", startUs: 1_030_000, endUs: 1_500_000 }, { text: "back", startUs: 2_000_000, endUs: 2_400_000 }];
    const quiet = [{ startUs: 1_000_000, endUs: 1_100_000 }, { startUs: 1_550_000, endUs: 1_950_000 }];
    const take = { durationUs: 2_500_000, words };
    for (const spans of [[[0, 1]], [[0, 1], [2, 3]]] as Array<Array<[number, number]>>) {
      const pieces = takePieces(take, [], new Map(), quiet, spans)!;
      expect(wordsInPieces(words, pieces).map((w) => w.text)).toEqual(spans.map(([a]) => words[a].text));
    }
  });

  it("knows a line reworded from a line about something else", () => {
    expect(sameSubject("He erases the message before anyone hears it.", "He quietly erases the message before anyone hears it.")).toBe(true);
    expect(sameSubject("He erases the message.", "The hospital closes its doors tonight.")).toBe(false);
    expect(sameSubject("So he did.", "And it was.")).toBe(false);
  });
});

describe("the film's sound under the narrator", () => {
  const source = { mediaId: "m", inUs: 10 * S, outUs: 20 * S };
  const word = (from: number, to: number): TranscriptWord => ({ id: `w-${from}`, text: "w", startUs: from * S, endUs: to * S, kind: "word" });
  const at = (keys: ReturnType<typeof filmGain>, seconds: number) => {
    const frame = seconds * 30;
    const after = keys.findIndex((k) => k.frame > frame);
    if (after === 0) return keys[0].value;
    if (after < 0) return keys.at(-1)!.value;
    const [a, b] = [keys[after - 1], keys[after]];
    return a.value + ((b.value - a.value) * (frame - a.frame)) / (b.frame - a.frame);
  };

  it("is low under the voice, comes up where it pauses, and is silent around anything said in the film", () => {
    const keys = filmGain("quiet", source, 300, 0, [{ from: 0, to: 3 }, { from: 5, to: 10 }], [word(17, 17.5)], 30);
    expect([1, 4, 6, 7.2, 9.5].map((s) => at(keys, s))).toEqual([-20, -10, -20, SILENT_DB, -20]);
    for (let s = 6.7; s < 7.9; s += 0.1) expect(at(keys, s)).toBeLessThan(-90);
    expect(keys.map((k) => k.frame)).toEqual([...new Set(keys.map((k) => k.frame))].sort((a, b) => a - b));
  });

  it("is not heard when it is off, or when the film speaks throughout", () => {
    const silent = [{ frame: 0, value: SILENT_DB }];
    expect(filmGain("off", source, 300, 0, [], [], 30)).toEqual(silent);
    expect(filmGain("present", source, 300, 0, [{ from: 0, to: 10 }], Array.from({ length: 12 }, (_, i) => word(9 + i, 9.6 + i)), 30)).toEqual(silent);
  });

  it("plays with all its sound in a silence left to it on purpose, where a song's words would otherwise mute it", () => {
    const sung = Array.from({ length: 12 }, (_, i) => word(9 + i, 9.6 + i));
    const keys = filmGain("quiet", source, 300, 0, [{ from: 0, to: 4 }, { from: 7, to: 12 }], sung, 30);
    expect([2, 5.5, 8].map((s) => at(keys, s))).toEqual([SILENT_DB, -10, SILENT_DB]);
    // The breath between two lines is not one.
    expect(filmGain("quiet", source, 300, 0, [{ from: 0, to: 4 }, { from: 5.1, to: 12 }], sung, 30)).toEqual([{ frame: 0, value: SILENT_DB }]);
  });

  it("lets a held frame go where a silence left on purpose begins over it, and never into a flash of another shot", () => {
    const film = (...ends: number[]) => () => ({ durationUs: 60 * S, shots: ends.map((end, i) => ({ id: `s${i}`, startUs: (ends[i - 1] ?? 0) * S, endUs: end * S })) as never });
    const hold = { kind: "hold" as const, frames: 180, mediaId: "m", frameUs: 10 * S };
    const quietAfter4 = [{ from: 0, to: 4 }];
    const go = releaseHolds([hold], quietAfter4, 30, film(20, 60));
    expect(go).toEqual([
      { kind: "hold", frames: 120, mediaId: "m", frameUs: 10 * S },
      { kind: "film", frames: 60, source: { mediaId: "m", inUs: 10 * S, outUs: 12 * S }, released: true },
    ]);
    // Its shot ends 1.8 s on: held 0.2 s longer, so the next shot does not flash by.
    expect(releaseHolds([hold], quietAfter4, 30, film(11.8, 60)).map((s) => s.frames)).toEqual([126, 54]);
    // Nothing worth letting go, no film known, or no silence but a breath: held as it was.
    expect(releaseHolds([hold], quietAfter4, 30, film(10.3, 60))).toEqual([hold]);
    expect(releaseHolds([hold], quietAfter4, 30, () => null)).toEqual([hold]);
    expect(releaseHolds([hold], [{ from: 0, to: 5.2 }], 30, film(20, 60))).toEqual([hold]);
    // The film that went on from the frame goes on in one piece.
    const on = { kind: "film" as const, frames: 60, source: { mediaId: "m", inUs: 10 * S, outUs: 12 * S } };
    const joined = releaseHolds([hold, on], [{ from: 0, to: 4 }, { from: 7, to: 8 }], 30, film(20, 60));
    expect(joined.map((s) => [s.kind, s.frames])).toEqual([["hold", 120], ["film", 120]]);
    expect(joined.reduce((sum, s) => sum + s.frames, 0)).toBe(240);
  });

  it("lets a frame go no longer than its own shot lasts in a video that is directed (#615)", () => {
    const film = (...ends: number[]) => () => ({ durationUs: 60 * S, shots: ends.map((end, i) => ({ id: `s${i}`, startUs: (ends[i - 1] ?? 0) * S, endUs: end * S })) as never });
    const hold = { kind: "hold" as const, frames: 180, mediaId: "m", frameUs: 10 * S };
    const quiet = [{ from: 0, to: 2 }];
    const go = (within: boolean, ...ends: number[]) => releaseHolds([hold], quiet, 30, film(...ends), { within }).map((s) => [s.kind, s.frames]);
    // Four seconds of silence at the end of a video, and 1.5 s until the film cuts to somebody else.
    expect(go(false, 11.5, 60)).toEqual([["hold", 60], ["film", 120]]);
    expect(go(true, 11.5, 60)).toEqual([["hold", 135], ["film", 45]]);
    expect(go(true, 20, 60)).toEqual(go(false, 20, 60));
    expect(go(true, 10.3, 60)).toEqual([["hold", 180]]);
  });

  it("never lets a held frame go into film without a picture: held longer, or for good (#581)", () => {
    const film = (...blank: Array<[number, number]>) => () => ({ durationUs: 60 * S, shots: [{ id: "s0", startUs: 0, endUs: 60 * S }] as never, blank: blank.map(([from, to]) => ({ mediaId: "m", inUs: from * S, outUs: to * S })) });
    const hold = { kind: "hold" as const, frames: 180, mediaId: "m", frameUs: 10 * S };
    const quiet = [{ from: 0, to: 4 }];
    const go = (...blank: Array<[number, number]>) => releaseHolds([hold], quiet, 30, film(...blank));
    // Black 1.5 s on, in a silence of 2 s: held half a second into it, and the film ends where its picture does.
    expect(go([11.5, 14])).toEqual([
      { kind: "hold", frames: 135, mediaId: "m", frameUs: 10 * S },
      { kind: "film", frames: 45, source: { mediaId: "m", inUs: 10 * S, outUs: 11.5 * S }, released: true },
    ]);
    // Too little film before it: held for good. Black before the frame or after the silence changes nothing.
    expect(go([10.2, 14])).toEqual([hold]);
    expect(go([8, 9.5], [12, 14])).toEqual(go());
    // The film that goes on from the frame counts too: one piece up to the black, or the frame stays held. Never the same moment twice.
    const on = { kind: "film" as const, frames: 60, source: { mediaId: "m", inUs: 10 * S, outUs: 12 * S } };
    const going = (length: number, ...blank: Array<[number, number]>) => releaseHolds([hold, on], [{ from: 0, to: 4 }, { from: 7, to: 8 }], 30, () => ({ ...film(...blank)(), durationUs: length * S }));
    expect(going(60, [13.5, 15])).toEqual([
      { kind: "hold", frames: 135, mediaId: "m", frameUs: 10 * S },
      { kind: "film", frames: 105, source: { mediaId: "m", inUs: 10 * S, outUs: 13.5 * S }, released: true },
    ]);
    expect(going(60, [12.5, 15])).toEqual([hold, on]);
    // The end of the video is no different.
    expect(going(13.5)).toEqual(going(60, [13.5, 15]));
    expect(going(12.5)).toEqual([hold, on]);
  });

  it("knows a word's end can hold the silence after it", () => {
    expect(voiceSpans([{ text: "no.", startUs: 0, endUs: 3 * S }, { text: "Then", startUs: 3 * S, endUs: 3.3 * S }], 3.3 * S)).toEqual([{ from: 0, to: 0.9 }, { from: 3, to: 3.3 }]);
  });
});

describe("film kept around quoted words", () => {
  const library = createSourceLibrary(fixtureSnapshot());
  const analysis = library.analysis(FIXTURE_MEDIA.clip)!;
  const quoted = library.searchText("Open the door, Theo.", { collectionId: "fixture-shorts" })[0].range;
  const room = (beforeMs: number, afterMs: number) => withRoom(analysis, quoted, { beforeMs, afterMs });

  it("lets the words land, up to the next words", () => {
    expect(room(0, 1_000)).toMatchObject({ inUs: quoted.inUs, outUs: quoted.outUs + S });
    // "If we open it" starts at 16.4 s, and a flash of its shot, from 16 s, is not shown.
    expect(room(0, 3_000).outUs).toBe(16 * S);
    expect(wordsSaid(analysis, [room(3_000, 3_000)]).map((w) => w.text).join(" ")).toBe("Open the door, Theo.");
  });
});

describe("what is heard in a clip of film (#603)", () => {
  const analysis = createSourceLibrary(fixtureSnapshot()).analysis(FIXTURE_MEDIA.clip)!;
  // "Come in." is quoted; "We row at dawn." is said after the clip, and its first word is timed in the clip's last moment.
  const said = [["Come", 1, 1.3], ["in.", 1.3, 1.6], ["We", 2.95, 2.98], ["row", 2.98, 3.2], ["at", 3.2, 3.4], ["dawn.", 3.4, 3.7]] as const;
  const words = said.map(([text, from, to], i) => ({ id: `w${i}`, text, startUs: from * S, endUs: to * S, kind: "word" as const }));
  const film = { ...analysis, transcript: { ...analysis.transcript, corrections: [], words, utterances: [["w0", "w1"], ["w2", "w3", "w4", "w5"]].map((wordIds) => ({ ...analysis.transcript.utterances[0], wordIds })) } };
  const heard = (outUs: number, quotedTo = 1.6 * S) => wordsHeard(film, { inUs: 0.5 * S, outUs }, [{ inUs: S, outUs: quotedTo }]).map((w) => w.text).join(" ");

  it("leaves out a word of a sentence the clip does not have", () => {
    expect(heard(3 * S)).toBe("Come in.");
  });

  it("keeps a sentence the clip has, and every quoted word", () => {
    expect(heard(4 * S)).toBe("Come in. We row at dawn.");
    expect(heard(3 * S, 2.98 * S)).toBe("Come in. We");
  });
});

describe("footage pinned to a line", () => {
  it("takes the place of what was chosen for that line only", () => {
    const moment = { mediaId: "a", momentId: "m1", inUs: 0, outUs: S, picture: 1, atUs: 1 };
    const chosen = [{ lineId: "l1", moments: [moment], why: "" }, { lineId: "l2", moments: [moment], why: "" }];
    const scene = { cut: { footage: [{ lineId: "l2", source: { mediaId: "b", inUs: 5, outUs: 9 }, atUs: 6 }] } } as unknown as Scene;
    expect(withPinned(scene, chosen).map((l) => [l.lineId, l.moments[0].mediaId])).toEqual([["l1", "a"], ["l2", "b"]]);
    expect(withPinned({} as Scene, chosen)).toEqual(chosen);
  });
});

describe("captions phrased as thoughts", () => {
  const phrases = (text: string, silence = 0) => captionPhrases(text.split(/(?<=[.?])\s+/).map((s) => s.split(" ").map((w) => ({ text: w }))), () => silence).map((p) => p.map((w) => w.text).join(" "));

  it("breaks where the sentence breathes and never leaves a word or two alone", () => {
    const text = "The baker could have opened at nine, but she lights the oven before dawn, because waiting would mean selling yesterday's bread again.";
    const said = phrases(text);
    expect(said.join(" ")).toBe(text);
    for (const p of said) expect([p.length <= 60, p.split(" ").length > 2]).toEqual([true, true]);
    expect(said[0]).toBe("The baker could have opened at nine,");
    // A part of a sentence is kept whole, and "she's" stays with what follows it.
    expect(phrases("And when the first customer asks about the burnt loaves, she gives them away for free.")).toEqual(["And when the first customer asks about the burnt loaves,", "she gives them away for free."]);
    expect(phrases("But before the square wakes up, she remembers she's on an early train where nobody talks at all.").some((p) => p.endsWith("she's"))).toBe(false);
  });

  it("keeps a short sentence with its neighbour only when they are said in one breath", () => {
    expect(phrases("He asks him anyway. No.", 0.3)).toEqual(["He asks him anyway. No."]);
    expect(phrases("He asks him anyway. No.", 1.5)).toEqual(["He asks him anyway.", "No."]);
  });

  it("breaks a caption where a sentence is paused, so what comes after is not read before it is said (#555)", () => {
    const said = (words: string[], from: number, until: number) => words.map((text, i) => ({ text, frame: from + i * 10, until }));
    const paused = [...said("But the one thing nobody says,".split(" "), 0, 80), ...said("is that they already know.".split(" "), 150, 220)];
    expect(wordCues(paused, 0, 240, { fps: 30 })).toEqual([
      { start: 0, end: 80, text: "But the one thing nobody says," },
      { start: 150, end: 220, text: "is that they already know." },
    ]);
  });

  it("takes a caption away when what says it has been over for a while", () => {
    const cues = wordCues([{ text: "He", frame: 0, until: 60 }, { text: "leaves.", frame: 10, until: 60 }, { text: "Alone.", frame: 120, until: 400 }], 0, 300, { fps: 30 });
    expect(cues).toEqual([{ start: 0, end: 60, text: "He leaves." }, { start: 120, end: 300, text: "Alone." }]);
  });
});

describe("captions of the film's own words", () => {
  it("come with their first word and are gone soon after their last, so none stands through the film's silence", () => {
    const words = [{ text: "Stay.", startUs: 1 * S, endUs: 1.4 * S }, { text: "Please.", startUs: 5 * S, endUs: 5.5 * S }];
    const cues = wordCues(playedWords({ start: 0, source: { inUs: 0, outUs: 12 * S } }, words, 30, "word"), 0, 360, { fps: 30 }, true);
    expect(cues).toEqual([{ start: 30, end: 63, text: "Stay." }, { start: 150, end: 186, text: "Please." }]);
  });
});

describe("what a plan may say about its cut", () => {
  const FILM = "a".repeat(64);
  const film = (inUs: number, outUs: number) => ({ mediaId: FILM, inUs, outUs });
  /** The issues admission finds in a scene's cut or a story's direction, by where they are. */
  const refused = (change: (doc: Record<string, never>) => void) => {
    const doc = structuredClone(footageProduction()) as never as Record<string, never>;
    change(doc);
    const admitted = admitProduction(doc);
    return admitted.ok ? [] : admitted.issues.map((i) => i.path);
  };
  const cut = (value: unknown) => refused((doc) => ((doc as never as { storyboard: { scenes: Array<{ cut?: unknown }> } }).storyboard.scenes[0].cut = value)).filter((p) => p.includes(".cut"));
  const direction = (value: unknown) => refused((doc) => ((doc as never as { storyboard: { structure?: unknown } }).storyboard.structure = { chapters: [], tensionCurve: [], direction: value })).filter((p) => p.includes(".direction"));

  it("takes a cut within its limits and refuses any other", () => {
    for (const good of [{}, { pauses: [{ lineId: "l1", ms: 0 }, { lineId: "l2", ms: 8_000 }] }, { room: { beforeMs: 0, afterMs: 3_000 } }, { filmSound: "off" }, { voiceDb: -18 }, { voiceDb: 6 }, { moment: film(0, 60 * S) }, { footage: [{ lineId: "l1", source: film(0, 2), atUs: 1, hold: true }] }]) expect(cut(good), JSON.stringify(good)).toEqual([]);
    for (const bad of [
      [], { other: 1 },
      { pauses: [{ lineId: "l1", ms: -1 }] }, { pauses: [{ lineId: "l1", ms: 8_001 }] }, { pauses: [{ lineId: "l1", ms: 1.5 }] }, { pauses: [{ lineId: "l1" }] }, { pauses: [{ lineId: "l1", ms: 1 }, { lineId: "l1", ms: 2 }] },
      { room: { beforeMs: 0 } }, { room: { beforeMs: 0, afterMs: 3_001 } },
      { filmSound: "loud" }, { voiceDb: -19 }, { voiceDb: 7 }, { voiceDb: "quiet" },
      { moment: film(5, 5) }, { moment: film(0, 60 * S + 1) }, { moment: { ...film(0, 5), mediaId: "a" } },
      { footage: [{ lineId: "l1", source: film(5, 9), atUs: 9 }] }, { footage: [{ lineId: "l1", source: film(5, 9), atUs: 6, hold: false }] }, { footage: [{ lineId: "l1", source: film(5, 9) }] },
    ]) expect(cut(bad), JSON.stringify(bad)).not.toEqual([]);
  });

  it("takes the record of how a realization laid its take, and refuses a malformed one", () => {
    const laid = (take: unknown) => refused((doc) => ((doc as never as { storyboard: { scenes: Array<{ realization?: unknown }> } }).storyboard.scenes[0].realization = { clipIds: [], materializedAtRevision: 0, fingerprint: "f", diverged: false, take })).filter((p) => p.includes(".take"));
    const piece = { at: 0, inUs: 0, outUs: S };
    expect(laid({ mediaId: FILM, pieces: [piece, { at: 45, inUs: S, outUs: 2 * S }] })).toEqual([]);
    for (const bad of [{}, { mediaId: "a", pieces: [] }, { mediaId: FILM }, { mediaId: FILM, pieces: [{ ...piece, at: -1 }] }, { mediaId: FILM, pieces: [{ ...piece, outUs: 0 }] }, { mediaId: FILM, pieces: [{ at: 0, inUs: 0 }] }, { mediaId: FILM, pieces: [], more: 1 }]) expect(laid(bad), JSON.stringify(bad)).not.toEqual([]);
  });

  it("takes a direction within its limits and refuses any other", () => {
    const good = { filmSound: "quiet", dialogueCaptions: true, ending: { holdMs: 8_000, fadeMs: 4_000 } };
    expect([direction(good), direction({ ...good, ending: null })]).toEqual([[], []]);
    for (const bad of [{}, { ...good, filmSound: "loud" }, { ...good, dialogueCaptions: 1 }, { ...good, ending: { holdMs: 8_001, fadeMs: 0 } }, { ...good, ending: { holdMs: 0, fadeMs: 4_001 } }, { ...good, ending: { holdMs: 0 } }, { ...good, more: 1 }]) expect(direction(bad), JSON.stringify(bad)).not.toEqual([]);
  });

  it("takes music that names its file, its level and its scenes, and refuses any other (#559)", () => {
    const music = (value: unknown) => refused((doc) => ((doc as never as { storyboard: { structure?: unknown } }).storyboard.structure = { chapters: [], tensionCurve: [], music: value })).filter((p) => p.includes(".music"));
    const good = { mediaId: FILM, level: "quiet", scenes: null };
    expect([music(good), music({ ...good, level: "present", scenes: ["scene-hook"] })]).toEqual([[], []]);
    for (const bad of [{}, { ...good, mediaId: "song.mp3" }, { ...good, level: "loud" }, { ...good, scenes: "all" }, { mediaId: FILM, level: "quiet" }, { ...good, more: 1 }]) expect(music(bad), JSON.stringify(bad)).not.toEqual([]);
  });
});

describe("the closing fade", () => {
  it("takes only what it knows, and covers the whole canvas", () => {
    const frame = { durationFrames: 30, fps: 30, canvas: { width: 1920, height: 1080 } };
    expect(FADE.parse({ to: "white" }, frame).ok).toBe(false);
    expect(FADE.parse({ to: "black", extra: 1 }, frame).ok).toBe(false);
    const { css } = FADE.emit({ to: "black" }, { ...frame, prefix: "c1", startFrame: 60, safeZone: { left: 0, top: 0, right: 1, bottom: 1 }, fontFamily: "x" });
    expect(css).toContain("width: 1920px; height: 1080px");
  });
});
