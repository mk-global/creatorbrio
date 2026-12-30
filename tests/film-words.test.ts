import { describe, expect, it } from "vitest";

// What a film's own subtitles make of its transcript (#600): the words, their times and the sentences, for one
// production only. An invented film: two people and a lighthouse.
import { readFilmWords } from "@/lib/video/autopilot/film-words-read";
import { alike, correctedAnalysis, isFilmWords, withFilmWords, wordsFromCues } from "@/lib/video/library/film-words";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import type { FilmCue } from "@/lib/video/media/film-hearing";
import type { MediaAnalysis } from "@/types/source-library";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const S = 1_000_000;
const film = createSourceLibrary(fixtureSnapshot()).analysis(FIXTURE_MEDIA.clip)!;
/** A film in which these words are heard, all in one sentence, as speech recognition leaves it. */
function heard(...words: ReadonlyArray<readonly [text: string, from: number, to: number]>): MediaAnalysis {
  const list = words.map(([text, from, to], i) => ({ id: `w${i + 1}`, text, startUs: from * S, endUs: to * S, kind: "word" as const }));
  return { ...film, transcript: { ...film.transcript, corrections: [], words: list, utterances: [{ id: "u1", wordIds: list.map((w) => w.id) }] } };
}
const cue = (from: number, to: number, text: string | null, kind?: FilmCue["kind"]): FilmCue => ({ startUs: from * S, endUs: to * S, text, ...(kind ? { kind } : {}) });
const ALL = [{ inUs: 0, outUs: 24 * S }];
/** Words said evenly between two times. */
const evenly = (text: string, from: number, to: number) => text.split(" ").map((w, i, all) => [w, from + ((to - from) * i) / all.length, from + ((to - from) * (i + 1)) / all.length] as const);
/** What a film says after its subtitles were read, sentence by sentence. */
function sentences(analysis: MediaAnalysis, cues: FilmCue[]): string[] {
  const changed = wordsFromCues(analysis, cues, ALL);
  const { transcript } = changed ? correctedAnalysis(analysis, changed) : analysis;
  const texts = new Map(transcript.corrections.map((c) => [c.wordId, c.text]));
  const words = new Map(transcript.words.map((w) => [w.id, w]));
  return transcript.utterances.map((u) => u.wordIds.map((id) => words.get(id)!).filter((w) => w.kind !== "breath").map((w) => texts.get(w.id) ?? w.text).join(" ")).filter(Boolean);
}

describe("what a film's subtitles make of its transcript (#600)", () => {
  it("puts the words that were said in place of the ones misheard, and ends the sentences where they end", () => {
    const words = heard(...evenly("the light has to fine its own way and nobody rose tonight", 2, 6));
    expect(sentences(words, [cue(2, 4.2, "The light has to find its own way."), cue(4.3, 6, "And nobody rows tonight.")])).toEqual(["The light has to find its own way.", "And nobody rows tonight."]);
  });

  it("lets five words be two and two be five", () => {
    expect(sentences(heard(...evenly("the boat does a little roc", 2, 4)), [cue(2, 4, "The boat doesn't rock.")])).toEqual(["The boat doesn't rock."]);
    expect(sentences(heard(...evenly("the keeper wasn't there", 2, 4)), [cue(2, 4, "The keeper was not in there.")])).toEqual(["The keeper was not in there."]);
  });

  it("keeps words that are the same, each on its own word, whatever their capitals", () => {
    const words = heard(...evenly("a little oil you think it lasts", 2, 6));
    const changed = wordsFromCues(words, [cue(2, 3.7, "A little oil."), cue(3.8, 6, "You think it lasts?")], ALL)!;
    expect(changed.words.map((w) => w.text)).toEqual(["A", "little", "oil.", "You", "think", "it", "lasts?"]);
  });

  it("moves words into the subtitle that says them, and gives every one of them some time", () => {
    // Timed two seconds late, the first ones with no time at all.
    const words = heard(["Light", 7, 7], ["the", 7, 7], ["lamp", 7, 7.02], ["now.", 7.02, 7.1]);
    const { words: changed } = wordsFromCues(words, [cue(4, 5.5, "Light the lamp now.")], ALL)!;
    expect(changed.every((w) => w.startUs >= 4 * S && w.endUs <= 5.5 * S && w.endUs > w.startUs)).toBe(true);
    expect(changed.map((w) => w.startUs)).toEqual([...changed.map((w) => w.startUs)].sort((a, b) => a - b));
  });

  it("keeps what somebody answers in nearly the same words, where a slow exchange was timed seconds early", () => {
    const words = heard(...evenly("You mean to paint the fence, don't you?", 4, 6.5), ...evenly("I never mean to paint the fence.", 7, 9.6));
    expect(sentences(words, [cue(7.2, 8.8, "You mean to paint the fence, don't you?"), cue(11.9, 13.3, "I never mean to paint the fence.")])).toEqual(["You mean to paint the fence, don't you?", "I never mean to paint the fence."]);
  });

  it("does not take a small k for a capital inside a sentence", () => {
    const words = heard(...evenly("you know Kit keeps it. know that", 2, 6));
    expect(sentences(words, [cue(2, 4.4, "You Know Kit Keeps it."), cue(4.5, 6, "Know that.")])).toEqual(["You know Kit keeps it.", "Know that."]);
  });

  it("takes what nobody has a subtitle for, or what is sung, for nothing anyone says", () => {
    const words = heard(...evenly("row the boat ashore", 1, 4), ...evenly("who goes there", 8, 9), ...evenly("mm mm", 14, 15));
    expect(sentences(words, [cue(1, 4, "Row the boat ashore", "sung"), cue(8, 9, "Who goes there?")])).toEqual(["Who goes there?"]);
  });

  it("takes nothing out for subtitles that hold almost none of what is said", () => {
    const words = heard(...evenly("bring the ladder down until the paint is dry", 2, 5), ...evenly("nobody told the keeper about the ladder", 8, 11), ...evenly("who goes there", 14, 15));
    const all = ["bring the ladder down until the paint is dry nobody told the keeper about the ladder", "Who goes there?"];
    // No line at all, one that is foreign only, and those of another cut of the film.
    expect(sentences(words, [])).toEqual([all.join(" ").replace("Who goes there?", "who goes there")]);
    expect(sentences(words, [cue(14, 15, "Who goes there?")])).toEqual(all);
    expect(sentences(words, [cue(17, 20, "Bring the ladder down until the paint is dry."), cue(21, 23, "Nobody told the keeper about the ladder.")])).toEqual([all.join(" ").replace("Who goes there?", "who goes there")]);
    expect(wordsFromCues(words, [cue(14, 15, "Who goes there?")], ALL)!.complete).toBe(false);
  });

  it("keeps what was heard where the two do not say the same, and everywhere when a line could not be read", () => {
    const words = heard(...evenly("bring the ladder down", 2, 4));
    expect(sentences(words, [cue(2, 4, "Xq vvz jjk pp ww")])).toEqual(["bring the ladder down"]);
    expect(wordsFromCues(words, [cue(2, 4, "Bring the ladder down."), cue(5, 6, null)], ALL)).toBeNull();
  });

  it("changes only what it read, and leaves the library it was given as it was", () => {
    const library = createSourceLibrary(fixtureSnapshot());
    const before = JSON.stringify(library.analysis(FIXTURE_MEDIA.clip));
    const first = film.transcript.words[0];
    const mine = withFilmWords(library, [{ mediaId: FIXTURE_MEDIA.clip, words: [{ wordId: first.id, text: "Hello there", startUs: first.startUs, endUs: first.endUs, begins: true }] }]);
    expect(mine.analysis(FIXTURE_MEDIA.clip)!.transcript.corrections).toContainEqual({ wordId: first.id, text: "Hello there" });
    expect(JSON.stringify(library.analysis(FIXTURE_MEDIA.clip))).toBe(before);
    expect(mine.collection(FIXTURE_COLLECTIONS.shorts)!.mediaIds).toEqual(library.collection(FIXTURE_COLLECTIONS.shorts)!.mediaIds);
    expect(withFilmWords(library, [])).toBe(library);
  });

  it("reads back only what it could have kept", () => {
    const word = { wordId: "w1", text: "a b", startUs: 1, endUs: 2 };
    expect(isFilmWords([{ mediaId: "m", words: [word, { ...word, text: null }] }])).toBe(true);
    for (const bad of [null, {}, [{ mediaId: "m" }], [{ mediaId: "m", words: [{ ...word, text: "a  b" }] }], [{ mediaId: "m", words: [{ ...word, endUs: 0 }] }]]) expect(isFilmWords(bad)).toBe(false);
  });

  it("keeps a last line that stays on screen after its film ends inside the film", () => {
    const library = createSourceLibrary(fixtureSnapshot());
    const { transcript, durationUs } = library.analysis(FIXTURE_MEDIA.clip)!;
    const last = transcript.words.at(-1)!;
    const mine = withFilmWords(library, [{ mediaId: FIXTURE_MEDIA.clip, words: [{ wordId: last.id, text: last.text, startUs: last.startUs, endUs: durationUs + 5 * S }] }]);
    expect(mine.analysis(FIXTURE_MEDIA.clip)!.transcript.words.at(-1)!.endUs).toBe(durationUs);
  });

  it("compares two texts by the letters both have in order", () => {
    expect(alike("rock", "rock")).toBe(1);
    expect(alike("rock", "roc")).toBeCloseTo(6 / 7);
    expect(alike("", "")).toBe(0);
  });
});

describe("reading the subtitles for one production", () => {
  it("keeps both lines two people have on screen from the same moment, and one line read in two stretches once", async () => {
    const analysis = heard(...evenly("who goes there", 4.2, 5), ...evenly("only the keeper", 5.2, 6));
    const both = [cue(4, 6, "Who goes there?"), cue(4, 6, "Only the keeper.")];
    const range = (inUs: number, outUs: number) => ({ mediaId: analysis.mediaId, inUs: inUs * S, outUs: outUs * S });
    const { changed, unread } = await readFilmWords({ cues: async () => both } as never, { analysis: () => analysis } as never, [range(0, 5), range(5, 10)]);
    expect(unread).toBe(0);
    const after = correctedAnalysis(analysis, { ...changed[0], complete: true } as never).transcript;
    const texts = new Map(after.corrections.map((c) => [c.wordId, c.text]));
    expect(after.words.filter((w) => w.kind !== "breath").map((w) => texts.get(w.id) ?? w.text).join(" ")).toBe("Who goes there? Only the keeper.");
  });

  it("counts a film as not read where only some of it was", async () => {
    const at = (inUs: number, outUs: number) => ({ mediaId: FIXTURE_MEDIA.clip, inUs: inUs * S, outUs: outUs * S });
    const library = createSourceLibrary(fixtureSnapshot());
    const { transcript, durationUs } = library.analysis(FIXTURE_MEDIA.clip)!;
    const said = new Map(transcript.words.map((w) => [w.id, w]));
    const lines = transcript.utterances.map((u) => ({ startUs: said.get(u.wordIds[0])!.startUs, endUs: said.get(u.wordIds.at(-1)!)!.endUs, text: u.wordIds.map((id) => said.get(id)!.text).join(" ") }));
    const reads = (lost: number) => ({ cues: async (r: { inUs: number; outUs: number }) => lines.filter((c) => c.startUs < r.outUs && c.endUs > r.inUs).map((c) => (r.inUs === lost * S ? { ...c, text: null } : c)) }) as never;
    expect(await readFilmWords(reads(-1), library, [at(0, 5), at(10, 15)])).toMatchObject({ films: 1, unread: 0 });
    expect(await readFilmWords(reads(10), library, [at(0, 5), at(10, 15)])).toMatchObject({ films: 1, unread: 1 });
    // One that has a track, but hardly any of what is said on it, was not read either, and keeps all its words.
    expect(await readFilmWords({ cues: async () => [cue(23, 24, "Hold on.")] } as never, library, [at(0, 5), at(10, 15)])).toEqual({ changed: [], films: 1, unread: 1 });
    // One line that cannot be read leaves only what is said around it as it was heard.
    const lost = { cues: async () => lines.map((c, i) => (i === 0 ? { ...c, text: null } : c)) } as never;
    const { changed, unread } = await readFilmWords(lost, library, [{ mediaId: FIXTURE_MEDIA.clip, inUs: 0, outUs: durationUs }]);
    const touched = changed.flatMap((c) => c.words.map((w) => said.get(w.wordId)!.startUs));
    expect(unread).toBe(1);
    expect(touched.length).toBeGreaterThan(0);
    expect(Math.min(...touched)).toBeGreaterThan(lines[0].endUs + 5 * S);
    // A line that only marks music says nothing, and was read.
    const notes = { cues: async () => [{ startUs: 0, endUs: 5 * S, text: null, kind: "sung" }] } as never;
    expect(await readFilmWords(notes, library, [at(0, 5)])).toMatchObject({ films: 1, unread: 0 });
  });
});
