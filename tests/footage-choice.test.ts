/**
 * Footage chosen for what the narration means (#536): what the editor may
 * choose from, how its answer is read, and that what is placed shows the
 * picture that was chosen, on whole shots and never a title or a credit. The
 * films are synthetic shot lists.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ChosenFootage } from "@/components/studio/ChosenFootage";
import { aroundEvidence, aroundPicture, asideRanges, candidatesPerLine, chosenFilm, editorCandidates, footageCalls, footageCuts, footageEditorInput, footageSearchInput, inTurn, isFootageWords, isLineFootage, MAX_EDITOR_CHARS, offeredPictures, parseFootageChoice, parseFootageSearch, roomForNotes, titleRanges, type Candidate, type ChosenMoment, type FilmRules, type FootageScene } from "@/lib/video/autopilot/footage-choice";
import { findablesOf, type Findable } from "@/lib/video/library/understanding/moment-index";
import type { Shot, SourceLibrary } from "@/types/source-library";
import type { MediaUnderstanding, Moment, MomentPicture } from "@/types/understanding";
import { S, shotsOf } from "./helpers/scene-fixtures";
import { STORY, storedMoment } from "./helpers/understanding-fixtures";

const FILM = "a".repeat(64);
const libraryOf = (shots: Shot[]) => ({ analysis: (id: string) => (id === FILM ? { mediaId: FILM, durationUs: shots.at(-1)!.endUs, shots, scenes: [], transcript: { words: [], utterances: [] } } : null) }) as unknown as SourceLibrary;
const range = (inS: number, outS: number) => ({ mediaId: FILM, inUs: inS * S, outUs: outS * S });
const moment = (inS: number, outS: number, atS: number, momentId = `m${inS}`): ChosenMoment => ({ momentId, picture: 1, atUs: atS * S, ...range(inS, outS) });
const seconds = (r: { inUs: number; outUs: number } | null) => r && [r.inUs / S, r.outUs / S];

const SCENES: FootageScene[] = [
  { kind: "dialogue", sceneId: "s0", title: "Opening", lines: [{ text: "Leave it." }] },
  { kind: "narrator", sceneId: "s1", title: "The letter", wanted: true, lines: [{ id: "l1", text: "He never says he is worried.", seconds: 8 }, { id: "l2", text: "He hides it.", seconds: 3 }] },
  { kind: "narrator", sceneId: "s2", title: "Kept", wanted: false, lines: [{ id: "l3", text: "This scene keeps its pictures.", seconds: 5 }] },
  { kind: "narrator", sceneId: "s3", title: "The bridge", wanted: true, lines: [{ id: "l4", text: "And then she reads it.", seconds: 4 }] },
];

describe("what is asked", () => {
  it("shows the whole script, and marks only the lines to choose for, with how many pictures each needs", () => {
    const input = footageSearchInput(SCENES, "Why he hides it");
    expect(input).toContain('film: "Leave it."');
    expect(input).toContain("L1 [find, shots: 3] narrator, 8 s: He never says he is worried.");
    expect(input).toContain("L3 narrator, 5 s: This scene keeps its pictures.");
    expect(input).toContain("L4 [find, shots: 1]");
  });

  it("looks for a line by its own words too, and by them alone when the answer leaves it out", () => {
    const words = parseFootageSearch({ lines: [{ line: "L1", notes: ["He folds a letter.", 7], words: ["pocket"] }, { line: "L3", notes: ["x"], words: [] }] }, SCENES)!;
    expect([...words]).toEqual([["l1", "He never says he is worried. He folds a letter. pocket"], ["l2", "He hides it. "], ["l4", "And then she reads it. "]]);
    for (const bad of [null, {}, { lines: "L1" }]) expect(parseFootageSearch(bad, SCENES)).toBeNull();
  });

  it("gives few lines many candidates, and many lines at least a handful", () => {
    expect([1, 20, 40, 500].map(candidatesPerLine)).toEqual([14, 14, 8, 5]);
  });

  it("asks for a video of about ten minutes in one call, and for a longer one in runs of the script with about as many lines each (#586)", () => {
    const script = (...lines: number[]) => lines.map((n, i) => ({ sceneId: `s${i + 1}`, lines: n }));
    const sizes = (scenes: ReturnType<typeof script>) => footageCalls(scenes).map((call) => call.reduce((sum, id) => sum + scenes.find((s) => s.sceneId === id)!.lines, 0));
    expect(footageCalls([])).toEqual([]);
    expect(sizes(script(40, 60))).toEqual([100]);
    // A video of thirty minutes, in scenes of one to eight lines.
    const long = script(...Array.from({ length: 62 }, (_, i) => (i % 8) + 1));
    expect(sizes(long)).toEqual([93, 88, 92]);
    expect(footageCalls(long).flat()).toEqual(long.map((s) => s.sceneId));
    // A scene is never divided, and one that fills a call leaves no empty one beside it.
    expect(sizes(script(150))).toEqual([150]);
    expect(footageCalls(script(2, 240, 1))).toEqual([["s1"], ["s2"], ["s3"]]);
  });

  it("says beside a line what another call chose for it, and marks it no more than any other to be read (#586)", () => {
    const told = SCENES.map((s) => (s.kind === "narrator" && !s.wanted ? { ...s, lines: s.lines.map((l) => ({ ...l, shown: "A gate,\nshut." })) } : s));
    expect(footageSearchInput(told, "Why he hides it")).toContain("L3 narrator, 5 s: This scene keeps its pictures. [already shows: A gate, shut.]");
  });
});

const SHOTS = shotsOf(4, 4, 4, 4, 4);
const picture = (atS: number, shows: string, more: Partial<MomentPicture> = {}): MomentPicture => ({ atUs: atS * S, shows, use: [], means: "", ...more });
const five = [0, 1, 2, 3, 4].map((i) => storedMoment(SHOTS, i + 1, i, i, { seen: `Moment ${i + 1}.`, pictures: [picture(i * 4 + 1, `view ${i + 1}`)] }));
const seenFilm = (moments: Moment[], shots = SHOTS): MediaUnderstanding => ({ mediaId: FILM, by: { id: "x", version: "1" }, transcript: { id: "t", version: "1" }, shots: [...shots], moments, story: STORY });
const items = (moments: Moment[], shots = SHOTS): Findable[] => findablesOf(seenFilm(moments, shots), "Dawn", false).filter((f) => f.part === null);
const shotsOf4 = () => SHOTS;
/** What the editor may choose from when each line is offered these. */
const reading = (offered: Findable[][], { shown = [] as ReturnType<typeof range>[], never = [] as ReturnType<typeof range>[], chars = MAX_EDITOR_CHARS, shots = SHOTS } = {}): Candidate[] =>
  editorCandidates(offered, new Map(offered.flat().map((f) => [f, offeredPictures(f, shown, never, () => shots)])), () => shots, chars);
const ids = (candidates: Candidate[]) => candidates.map((c) => c.item.moments[0].id);
const pick = (moment: unknown, picture: unknown = 1, hold: unknown = false) => ({ moment, picture, hold });

describe("what the editor chooses from", () => {
  const [one, two, three, four, last] = items(five);
  const all = [one, two, three, four, last].map((item): Candidate => ({ item, pictures: [1] }));

  it("is what the lines cite and what was proposed, each once, in the film's order", () => {
    expect(ids(reading([inTurn([four], [three, one]), [one, last]]))).toEqual(["m0001", "m0003", "m0004", "m0005"]);
    expect(aroundEvidence([one, two, three], [range(5, 6)])).toEqual([two]);
    expect(aroundEvidence([one, two, three], [])).toEqual([]);
  });

  it("offers a line what it cites before what the search proposes", () => {
    expect(inTurn([three, four], [one])).toEqual([three, one, four]);
    expect(inTurn([], [one, two])).toEqual([one, two]);
  });

  it("leaves out a picture whose shot the video shows in part, and keeps the moment's others", () => {
    expect(ids(reading([[one, two, three]], { shown: [range(3, 5)] }))).toEqual(["m0003"]);
    const [wide] = items([storedMoment(SHOTS, 1, 0, 4, { pictures: [picture(1, "hands"), picture(9, "a face"), picture(17, "a boat")] })]);
    expect(offeredPictures(wide, [range(9, 10)], [], shotsOf4)).toEqual([1, 3]);
    // A held frame is shown too.
    expect(offeredPictures(wide, [{ mediaId: FILM, inUs: 18 * S, outUs: 18 * S + 1 }], [], shotsOf4)).toEqual([1, 2]);
  });

  it("never offers a title, a logo, or a picture in a shot with words printed over it", () => {
    const film = seenFilm([
      storedMoment(SHOTS, 1, 0, 0, { kinds: ["titles"], pictures: [picture(1, "the studio's logo")] }),
      storedMoment(SHOTS, 2, 1, 2, { pictures: [picture(5, "a bare room"), picture(9, "a face under a name")], printed: [{ startUs: 8 * S, endUs: 12 * S, words: "credits" }] }),
      // Titles over a scene, though the answer named no printed words in this shot.
      storedMoment(SHOTS, 3, 3, 3, { kinds: ["establishing", "titles"], pictures: [picture(13, "a street with the film's name")] }),
      five[4],
    ]);
    const read = reading([findablesOf(film, "Dawn", false)], { never: titleRanges(film) });
    expect(read.map((c) => [c.item.moments[0].id, c.pictures])).toEqual([["m0002", [1]], ["m0005", [1]]]);
    // Even of an index that holds them, as one made for a request about printed words does.
    expect(reading([findablesOf(film, "Dawn", true)], { never: titleRanges(film) }).map((c) => [c.item.moments[0].id, c.pictures])).toEqual([["m0002", [1]], ["m0005", [1]]]);
  });

  it("reads who is there and who speaks by name, how it is told, what its pictures mean and which can be shown", () => {
    const [dream] = items([
      storedMoment(SHOTS, 1, 0, 1, {
        told: "dreamed",
        seen: "The bearded man lets the letter fall.",
        feeling: "dread",
        people: [{ who: "Ada Holm", basis: "named" }, { who: "Bram", basis: "context" }],
        said: [{ wordIds: ["w1"], startUs: 0, endUs: S, by: "Bram", to: null, sure: true }, { wordIds: ["w2"], startUs: S, endUs: 2 * S, by: "Ada Holm", to: null, sure: false }],
        pictures: [picture(1, "Bram's open hand", { use: ["symbol"], means: "no way back" }), picture(5, "the letter in the water")],
      }),
    ]);
    const input = footageEditorInput(SCENES, "x", reading([[dream]], { shown: [range(5, 6)] }), new Map([["l1", [dream]], ["l4", [one]]]), shotsOf4);
    for (const said of ["[8 s] Dawn.", "Someone's dream, not happening.", "The bearded man lets the letter fall.", "Feeling: dread.", "With: Ada Holm, Bram.", "Speaking: Bram.", "Perhaps speaking, not certain: Ada Holm.", 'Bram\'s open hand (symbol, could mean "no way back")', "Can be shown: picture 1 (shot of 4.0 s)."]) expect(input).toContain(said);
    // A line is told which of the moments it cites; one that is not in the list is not named.
    expect(input).toContain("L1 [find, shots: 3, cites moments 1] narrator");
    expect(input).toContain("L4 [find, shots: 1] narrator");
  });

  it("reads the answer by scene, each picture once, and nothing the list does not hold", () => {
    const [wide] = items([storedMoment(SHOTS, 2, 1, 2, { told: "recap", pictures: [picture(5, "a door"), picture(9, "a face")] })]);
    const list: Candidate[] = [all[0], { item: wide, pictures: [1, 2] }, all[3]];
    const answer = { lines: [
      { line: "L1", shots: [pick(2, 2, true), pick(9), pick(2, 2), pick("1"), pick(2, 3), pick(2, "1"), null], why: "He looks away." },
      // The same moment again, with another of its pictures.
      { line: "L2", shots: [pick(2, 1), pick(1)], why: 5 },
      { line: "L3", shots: [pick(3)], why: "not asked" },
      { line: "L4", shots: [], why: "" },
    ] };
    const choice = parseFootageChoice(answer, SCENES, list)!;
    expect([...choice.keys()]).toEqual(["s1", "s3"]);
    const recap = { mediaId: FILM, momentId: "m0002", inUs: 4 * S, outUs: 12 * S, told: "recap" };
    expect(choice.get("s1")).toEqual([
      { lineId: "l1", moments: [{ ...recap, picture: 2, atUs: 9 * S, hold: true }], why: "He looks away." },
      { lineId: "l2", moments: [{ ...recap, picture: 1, atUs: 5 * S }, { mediaId: FILM, momentId: "m0001", inUs: 0, outUs: 4 * S, picture: 1, atUs: S }], why: "" },
    ]);
    expect(choice.get("s3")).toEqual([{ lineId: "l4", moments: [], why: "" }]);
    expect(isLineFootage(JSON.parse(JSON.stringify(choice.get("s1"))))).toBe(true);
    for (const bad of [null, [{ lineId: "l1", why: "" }], [{ lineId: "l1", why: "", moments: [{ mediaId: FILM, momentId: "m1", inUs: 5, outUs: 9, picture: 1, atUs: 9 }] }], [{ lineId: "l1", why: "", moments: [{ mediaId: FILM, momentId: "m1", inUs: 5, outUs: 9, atUs: 6 }] }]]) expect(isLineFootage(bad)).toBe(false);
    expect(parseFootageChoice({}, SCENES, [])).toBeNull();
  });

  it("takes no answer for a choice: a scene with no line answered is left out, and an answer that names no line is unusable", () => {
    const read = (...lines: unknown[]) => parseFootageChoice({ lines }, SCENES, all.slice(0, 3));
    expect([...read({ line: "L2", shots: [pick(1)], why: "" })!.keys()]).toEqual(["s1"]);
    // Nothing would do for the line: that is an answer.
    expect([...read({ line: "L4", shots: [], why: "" })!.keys()]).toEqual(["s3"]);
    // Only a picture an earlier scene has: its scene is still to be chosen, while a line beside one with its own is answered.
    expect([...read({ line: "L1", shots: [pick(2)], why: "" }, { line: "L2", shots: [pick(2)], why: "" }, { line: "L4", shots: [pick(2)], why: "" })!.keys()]).toEqual(["s1"]);
    // No line, a label not in the script, a line not asked about, no shots at all, and moments or pictures the list does not hold.
    for (const lines of [[], [{ line: "1", shots: [pick(1)], why: "" }], [{ line: "L3", shots: [pick(1)], why: "" }], [{ line: "L1", why: "" }], [{ line: "L1", shots: [pick(4), pick(0), pick("2"), pick(1, 2), 1], why: "" }]]) expect(read(...lines)).toBeNull();
  });

  it("stops at a number of characters, the first of what every line is offered before their others", () => {
    const note = (c: Candidate[]) => footageEditorInput([], "", c, new Map(), shotsOf4).length;
    const length = note([all[0]]) - note([]) + 6;
    const read = (notes: number) => ids(reading([inTurn([last], [one, two]), [three, four]], { chars: notes * length }));
    expect(read(2)).toEqual(["m0003", "m0005"]);
    expect(read(3)).toEqual(["m0001", "m0003", "m0005"]);
    expect(read(9)).toEqual(["m0001", "m0002", "m0003", "m0004", "m0005"]);

    // A long script over a large library: never more than the limit, and every line still has its best, beside what it cites.
    const shots = shotsOf(...Array.from({ length: 600 }, () => 4));
    const many = items(shots.map((_, i) => storedMoment(shots, i + 1, i, i, { seen: `Moment ${i + 1}. ${"A long note. ".repeat(80)}`, pictures: [picture(i * 4 + 1, "a view")] })), shots);
    const lines = Array.from({ length: 120 }, (_, i) => ({ id: `l${i}`, text: "What he never says to anyone. ".repeat(6), seconds: 5 }));
    const script: FootageScene[] = [{ kind: "narrator", sceneId: "s1", title: "Long", wanted: true, lines }];
    const proposed = lines.map((_, i) => many.slice(i * 5, i * 5 + 5));
    const cites = new Map(lines.map((l, i) => [l.id, many.slice(i * 5, i * 5 + 4)]));
    const chosen = reading(proposed, { shots, chars: roomForNotes(script, "x") });
    const input = footageEditorInput(script, "x", chosen, cites, () => shots).length;
    expect(input).toBeLessThanOrEqual(MAX_EDITOR_CHARS);
    expect(input).toBeGreaterThan(MAX_EDITOR_CHARS - 7_000);
    for (const [best] of proposed) expect(chosen.map((c) => c.item)).toContain(best);
  });

  it("knows the words kept for a scene's lines", () => {
    expect(isFootageWords(JSON.parse('[["l1", "He hides it."]]'))).toBe(true);
    for (const bad of [null, {}, [["l1"]], [["l1", 2]], ["l1"]]) expect(isFootageWords(bad)).toBe(false);
  });

  it("never shows titles, nor a shot with credits printed over it", () => {
    const moments = [storedMoment(SHOTS, 1, 0, 0, { kinds: ["titles"] }), storedMoment(SHOTS, 2, 1, 3, { printed: [{ startUs: 8 * S, endUs: 12 * S, words: "credits" }] }), five[4]];
    expect(titleRanges(seenFilm(moments))).toEqual([range(0, 4), range(8, 12)]);
  });

  it("knows what is not the story here and now", () => {
    expect(asideRanges(seenFilm([five[0], { ...five[1], told: "recap" }, { ...five[2], told: "dreamed" }]))).toEqual([range(4, 8), range(8, 12)]);
  });
});

describe("placing a moment", () => {
  it("shows the shot its picture is in, not the nearest whole shots", () => {
    // The picture is in the short shot from 10 to 13 s: a window beside it would show someone else.
    const library = libraryOf(shotsOf(10, 3, 10, 10));
    expect(seconds(aroundPicture(library, moment(0, 33, 11), 3 * S, []))).toEqual([10, 13]);
    // Longer than the shot: all of it, with the shot after it whole or none too short to see.
    const [from, to] = seconds(aroundPicture(library, moment(0, 33, 11), 5 * S, []))!;
    expect(from).toBeLessThanOrEqual(10);
    expect(to).toBeGreaterThanOrEqual(13);
  });

  it("stays about the picture in a long shot, and beside what is shown already", () => {
    const library = libraryOf(shotsOf(60));
    expect(seconds(aroundPicture(library, moment(0, 60, 30), 4 * S, []))).toEqual([28, 32]);
    expect(seconds(aroundPicture(library, moment(0, 60, 30), 4 * S, [range(20, 29)]))).toEqual([29, 33]);
    // The picture itself is on screen already.
    expect(aroundPicture(library, moment(0, 60, 30), 4 * S, [range(28, 32)])).toBeNull();
    expect(aroundPicture(library, moment(0, 60, 30), 70 * S, [])).toBeNull();
  });

  it("goes by the shots the viewing found, which may cut one the library holds as whole", () => {
    // The library knows one shot of 20 s; the viewing saw a cut at 8 and at 11 s, and the picture is between them.
    const library = libraryOf(shotsOf(20));
    expect(seconds(aroundPicture(library, moment(0, 20, 9), 3 * S, [], () => shotsOf(8, 3, 9)))).toEqual([8, 11]);
  });

  it("keeps inside the moment when it is long enough", () => {
    expect(seconds(aroundPicture(libraryOf(shotsOf(4, 4, 4)), moment(4, 12, 5), 6 * S, []))![0]).toBeGreaterThanOrEqual(4);
  });
});

describe("a scene's film", () => {
  const library = libraryOf(shotsOf(...Array.from({ length: 20 }, () => 4)));
  const rules = (more: Partial<FilmRules> = {}, of = library): FilmRules => ({ never: () => [], shotsOf: (id) => of.analysis(id)?.shots ?? [], ...more });
  /** The film of a shot in seconds, or the second it holds. */
  const shown = (shot: ReturnType<ReturnType<typeof chosenFilm>>) => (shot?.kind === "hold" ? shot.frameUs / S : seconds(shot && shot.source));
  const source = (shot: ReturnType<ReturnType<typeof chosenFilm>>) => (shot as { source: ReturnType<typeof range> }).source;
  const times = [{ lineId: "a", from: 0, to: 240 }, { lineId: "b", from: 240, to: 330 }, { lineId: "c", from: 330, to: 450 }];
  const chosen = [{ lineId: "a", moments: [moment(40, 44, 41), moment(8, 12, 9)], why: "" }, { lineId: "b", moments: [], why: "" }, { lineId: "c", moments: [moment(60, 64, 61)], why: "" }];

  it("cuts where lines begin, once for each of a line's moments, and lets a line with none share the pictures before it", () => {
    expect(footageCuts(times, chosen, 450, 180, 30)).toEqual([165, 165, 120]);
    // Never longer than a piece may be, never shorter than two seconds, always the whole scene.
    expect(footageCuts([{ lineId: "a", from: 0, to: 600 }], [], 600, 180, 30)).toEqual([150, 150, 150, 150]);
    expect(footageCuts([{ lineId: "a", from: 0, to: 30 }, { lineId: "c", from: 30, to: 300 }], chosen, 300, 180, 30).reduce((x, y) => x + y, 0)).toBe(300);
  });

  it("plays each chosen shot for as long as it lasts, the others longer, and cuts only what they cannot fill into pieces of its own (#584)", () => {
    const line = (...n: number[]) => [{ lineId: "a", moments: n.map((s, i) => moment(i * 100, i * 100 + s, i * 100 + 1)), why: "" }];
    const cuts = (frames: number, ...n: number[]) => footageCuts([{ lineId: "a", from: 0, to: frames }], line(...n), frames, 180, 30, (m) => (m.outUs - m.inUs) / S * 30);
    // Seven seconds of a 2.5 s, a 10 s and a 2 s shot: the long one takes what the others cannot fill.
    expect(cuts(210, 2.5, 10, 2)).toEqual([75, 75, 60]);
    expect(cuts(240, 2.5, 10, 2)).toEqual([75, 105, 60]);
    // Nothing is left for one the time has no room for.
    expect(cuts(120, 10, 10, 10)).toEqual([60, 60]);
    // What is left is a piece of its own, or goes on from the longest where it is too short to be one.
    expect(cuts(210, 2, 2.5)).toEqual([60, 75, 75]);
    expect(cuts(150, 2, 2.5)).toEqual([60, 90]);
    for (const [frames, ...n] of [[150, 1], [901, 3, 7, 2.2], [61, 0.5, 4]]) expect(cuts(frames, ...n).reduce((x, y) => x + y, 0)).toBe(frames);
  });

  it("shows each line's moments in turn, and what is beside them once their pictures have been shown", () => {
    const film = chosenFilm(library, chosen, times, 30, rules());
    const first = source(film(120, [], 0));
    expect(seconds(first)).toEqual([40, 44]);
    const second = source(film(120, [first], 120));
    expect(seconds(second)).toEqual([8, 12]);
    // The line without its own goes on with the line before it; both pictures have been shown, so nothing repeats.
    expect(film(90, [first, second], 240)).toBeNull();
    expect(shown(film(120, [first, second], 330))).toEqual([60, 64]);
  });

  it("goes through two pictures of one moment before the next moment", () => {
    const line = [{ lineId: "a", moments: [moment(40, 52, 41), { ...moment(40, 52, 49), picture: 2 }, moment(8, 12, 9)], why: "" }];
    const film = chosenFilm(library, line, times, 30, rules({ all: line[0].moments }));
    const first = source(film(120, [], 0));
    const second = source(film(120, [first], 100));
    expect([first, second, source(film(120, [first, second], 120))].map(seconds)).toEqual([[40, 44], [48, 52], [8, 12]]);
  });

  it("shows one placed on its line on purpose also when another scene shows it, once in its own, and never a title (#584)", () => {
    const elsewhere = [range(40, 44)];
    const film = (more: Partial<ChosenMoment>, { pinned = true, here = [] as Array<ReturnType<typeof range>>, never = [] as Array<ReturnType<typeof range>> } = {}) =>
      shown(chosenFilm(library, [{ lineId: "a", moments: [{ ...moment(40, 44, 41), ...more }], why: "", ...(pinned ? { pinned } : {}) }], times, 30, rules({ never: () => never }))(120, [...elsewhere, ...here], 0, here));
    expect(film({})).toEqual([40, 44]);
    expect(film({ hold: true })).toBe(41);
    // Chosen by itself, it gives way to what is not on screen yet, as before.
    expect(film({}, { pinned: false })).not.toEqual([40, 44]);
    expect(film({ hold: true }, { pinned: false })).not.toBe(41);
    // Its own scene does not show it twice.
    expect(film({}, { here: [range(40, 44)] })).not.toEqual([40, 44]);
    expect(film({}, { never: [range(40, 44)] })).not.toEqual([40, 44]);
  });

  it("passes over a moment of a video the library cannot read now, held or not", () => {
    const away = { ...moment(40, 44, 41), mediaId: "b".repeat(64) };
    const film = (...moments: ChosenMoment[]) => chosenFilm(library, [{ lineId: "a", moments, why: "" }], times, 30, rules())(120, [], 0);
    expect([film(away), film({ ...away, hold: true })]).toEqual([null, null]);
    expect(shown(film(away, moment(8, 12, 9)))).toEqual([8, 12]);
  });

  it("holds the picture itself where that was chosen, once, and then goes on beside it", () => {
    const wide = libraryOf(shotsOf(60));
    const film = chosenFilm(wide, [{ lineId: "a", moments: [{ ...moment(20, 60, 41), hold: true }], why: "" }], times, 30, rules({}, wide));
    expect(film(120, [], 0)).toEqual({ kind: "hold", frames: 120, mediaId: FILM, frameUs: 41 * S });
    expect(source(film(120, [{ mediaId: FILM, inUs: 41 * S, outUs: 41 * S + 1 }], 120))).toEqual(range(37, 41));
  });

  it("shows a shot shorter than the time for as long as it lasts only in a directed cut; otherwise its picture is held, as before (#554)", () => {
    const short = (more: Partial<FilmRules>) => chosenFilm(library, [{ lineId: "a", moments: [moment(40, 44, 41)], why: "" }], times, 30, rules({ never: () => [range(0, 40), range(44, 80)], ...more }))(180, [], 0);
    expect(short({})).toMatchObject({ kind: "hold", frames: 180 });
    const film = short({ shorter: true });
    expect(film?.kind).toBe("film");
    expect(film!.frames).toBeLessThanOrEqual(120);
  });

  it("holds a picture whose shot cannot fill the time clear of printed words, rather than show those or something else", () => {
    // Four seconds asked for around a shot of four with a credit right before it and right after it.
    const between = rules({ never: () => [range(36, 40), range(44, 48)] });
    const one = [{ lineId: "a", moments: [moment(40, 44, 41)], why: "" }];
    expect(shown(chosenFilm(library, one, times, 30, between)(120, [], 0))).toEqual([40, 44]);
    expect(shown(chosenFilm(library, one, times, 30, between)(180, [], 0))).toBe(41);
    // Not when its shot is on screen already: the viewer has just seen it.
    expect(shown(chosenFilm(library, one, times, 30, between)(180, [range(42, 44)], 0))).not.toBe(41);
  });

  it("does not fill up from a dream or a recap beside a moment, and shows one where it was chosen", () => {
    const aside = { asides: () => [range(44, 60)] };
    const shows = (m: ChosenMoment, more: Partial<FilmRules>) => shown(chosenFilm(library, [{ lineId: "a", moments: [m], why: "" }], times, 30, rules(more))(180, [], 0));
    expect(shows(moment(40, 44, 43), {})).toEqual([40, 46]);
    expect(shows(moment(40, 44, 43), aside)).toEqual([38, 44]);
    expect(shows(moment(44, 60, 49), aside)).toEqual([46, 52]);
  });

  it("keeps the pictures chosen for other lines for them, while there is other film", () => {
    // Six seconds about the picture at 9 s would take the one at 7 s with it.
    const before = moment(4, 8, 7, "m-before");
    const film = (all: ChosenMoment[]) => shown(chosenFilm(library, [{ lineId: "a", moments: [moment(8, 12, 9)], why: "" }], times, 30, rules({ all }))(180, [], 0));
    expect(film([])).toEqual([6, 12]);
    expect(film([before])).toEqual([8, 14]);
    // With no other film the line's own picture still comes first.
    expect(film([before, moment(12, 16, 13, "m-next")])).toEqual([6, 12]);
  });

  it("keeps clear of the whole of the other chosen moments beside its own, while there is other film", () => {
    // One long shot whose picture, at 30 s, has been shown: the film right after it is nearest, then the film right before it.
    const wide = libraryOf(shotsOf(60));
    const beside = (...others: ChosenMoment[]) => shown(chosenFilm(wide, [{ lineId: "a", moments: [moment(4, 56, 30)], why: "" }], times, 30, rules({ all: others }, wide))(120, [range(28, 32)], 0));
    expect(beside()).toEqual([32, 36]);
    const after = moment(34, 60, 50, "m-after");
    expect(beside(after)).toEqual([24, 28]);
    // With other moments on both sides, only their pictures are kept.
    expect(beside(after, moment(0, 26, 21, "m-before"))).toEqual([32, 36]);
  });

  it("never uses film that must not be shown", () => {
    const film = chosenFilm(library, chosen, times, 30, rules({ never: () => [range(40, 44)] }));
    expect(shown(film(120, [], 0))).toEqual([8, 12]);
  });

  it("gives nothing when nothing was chosen", () => {
    expect(chosenFilm(library, [{ lineId: "a", moments: [], why: "" }], times, 30, rules())(120, [], 0)).toBeNull();
  });
});

it("shows the person each line's pictures, where they are from and why, and nothing for a line that is gone", () => {
  const production = { script: { sections: [{ lines: [{ id: "a", text: "He hides it." }] }] } };
  const report = { footage: [{ sceneId: "s1", lines: [{ lineId: "a", moments: [{ ...moment(300, 304, 301, "m0007"), picture: 2, hold: true, told: "remembered" }], why: "He folds the letter away." }, { lineId: "gone", moments: [moment(1, 2, 1)], why: "Not this." }] }] };
  const show = (r: unknown) => renderToStaticMarkup(createElement(ChosenFootage, { production: production as never, report: r as never, media: [{ mediaId: FILM, originalName: "Signal Shorts - S01E02 - The Door.mkv" }] }));
  const html = show(report);
  for (const text of ["Why these pictures", "He hides it.", "S01E02, 5:01", "He folds the letter away.", "/pictures/m0007-2", "A memory, Held still"]) expect(html).toContain(text);
  expect(html).not.toContain("Not this.");
  for (const none of [null, {}, { footage: [] }]) expect(show(none)).toBe("");
});
