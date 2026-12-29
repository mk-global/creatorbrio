import { describe, expect, it } from "vitest";

// Shots that come in on their words (#602): where each begins, what is done when one runs out, and how long a picture is
// really seen. The library is a synthetic film of shots, one a scene.
import { createSourceLibrary } from "@/lib/video/library/source-library";
import type { ChosenMoment, LineFootage } from "@/lib/video/autopilot/footage-choice";
import type { SceneShot } from "@/lib/video/autopilot/picture-layout";
import { shotRanges, wordTimes } from "@/lib/video/autopilot/picture-layout";
import { unfitFilms } from "@/lib/video/autopilot/word-editor";
import { filmOnWords, layOnWords, pinnedShown, placeOfWords, slotsOnWords, type WordFilm, type WordsLine } from "@/lib/video/autopilot/word-layout";
import type { Production, SourceRange } from "@/types/production";
import type { Shot } from "@/types/source-library";
import { FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const S = 1_000_000;
const FPS = 30;
const FILM = FIXTURE_MEDIA.clip;
/** The film's cuts, in seconds. */
const CUTS = [0, 4, 8, 9, 20, 22, 30, 40, 60];
const library = (() => {
  const snapshot = fixtureSnapshot();
  const film = snapshot.analyses.find((a) => a.mediaId === FILM)!;
  film.durationUs = 60 * S;
  film.shots = CUTS.slice(1).map((end, i): Shot => ({ ...film.shots[0], id: `shot${i + 1}`, startUs: CUTS[i] * S, endUs: end * S }));
  film.scenes = [{ ...film.scenes[0], id: "scene001", startUs: 0, endUs: 60 * S, shotIds: film.shots.map((s) => s.id) }];
  return createSourceLibrary(snapshot);
})();
const shotsOf = () => library.analysis(FILM)!.shots;
const film = (more: Partial<WordFilm> = {}): WordFilm => ({ library, fps: FPS, shotsOf, never: () => [], asides: () => [], all: [], ...more });
/** A moment from one second to another, with its picture. */
const moment = (from: number, to: number, at: number, more: Partial<ChosenMoment> = {}): ChosenMoment => ({ mediaId: FILM, momentId: `m${from}`, inUs: from * S, outUs: to * S, picture: 1, atUs: at * S, ...more });
/** Lines said one word every `every` frames, one after another. */
function said(texts: string[], every = 15): { lines: WordsLine[]; frames: number } {
  const frames = texts.join(" ").split(" ").length * every;
  const each = wordTimes(texts, null, frames, FPS);
  return { frames, lines: texts.map((text, i) => ({ lineId: `l${i + 1}`, text, words: each[i], from: each[i][0], to: each[i + 1]?.[0] ?? frames })) };
}
const chosen = (...lines: ChosenMoment[][]): LineFootage[] => lines.map((moments, i) => ({ lineId: `l${i + 1}`, moments, why: "" }));
const total = (shots: readonly SceneShot[]) => shots.reduce((sum, s) => sum + s.frames, 0);
const seen = (shots: readonly SceneShot[]) => shots.map((s) => (s.kind === "film" ? [s.source.inUs / S, s.frames] : s.kind === "hold" ? [`held ${(s.frameUs / S).toFixed(1)}`, s.frames] : ["card", s.frames]));

describe("when a shot comes in", () => {
  it("is as its first words are said, whatever their case and punctuation", () => {
    const { lines, frames } = said(["The keeper lit the lamp, and Ada Voss walked out into the rain."]);
    const slots = slotsOnWords(lines, chosen([moment(0, 4, 2), moment(9, 20, 12, { from: "ada voss walked" })]), frames, FPS);
    expect(slots.map((s) => [s.from, s.to])).toEqual([[0, 6 * 15], [6 * 15, frames]]);
    expect(placeOfWords("He rows. He rests. He rows.", "He rows", 1)).toBe(4);
    expect(placeOfWords("He rows.", "She rows")).toBeNull();
  });

  it("is where a sentence begins when its words are not in the line, and never the middle of a thought", () => {
    const { lines, frames } = said(["He rows out every morning. Nobody asks him why he does it."]);
    const at = (from?: string) => slotsOnWords(lines, chosen([moment(0, 4, 2), moment(9, 20, 12, from ? { from } : {})]), frames, FPS).map((s) => s.from);
    expect(at("words nobody says")).toEqual([0, 5 * 15]);
    expect(at()).toEqual([0, 5 * 15]);
    const whole = said(["He rows out every single morning without saying why"]);
    expect(slotsOnWords(whole.lines, chosen([moment(0, 4, 2), moment(9, 20, 12)]), whole.frames, FPS)).toHaveLength(1);
  });

  it("goes on through a line with no shots of its own, and may come in after its line began", () => {
    const { lines, frames } = said(["He rows out alone.", "Nobody asks why.", "And then the bell rings twice."]);
    const slots = slotsOnWords(lines, chosen([moment(0, 4, 2)], [], [moment(9, 20, 12, { from: "the bell rings" })]), frames, FPS);
    expect(slots.map((s) => [s.lineId, s.from, s.to])).toEqual([["l1", 0, 9 * 15], ["l3", 9 * 15, frames]]);
  });

  it("is a little sooner for a name that ends its line, so the face can be seen", () => {
    const { lines, frames } = said(["The one who rang the bell that night was Ada."], 12);
    const [, ada] = slotsOnWords(lines, chosen([moment(0, 4, 2), moment(9, 20, 12, { from: "Ada" })]), frames, FPS);
    expect([ada.from, ada.to]).toEqual([frames - 24, frames]);
  });
});

describe("what is seen until the next shot comes in", () => {
  const lay = (texts: string[], moments: ChosenMoment[][], more: Partial<WordFilm> = {}, used: SourceRange[] = []) => {
    const { lines, frames } = said(texts);
    const shots = layOnWords(slotsOnWords(lines, chosen(...moments), frames, FPS), used, [], film({ all: moments.flat(), ...more }));
    expect(total(shots)).toBe(frames);
    return shots;
  };
  const SIX = "one two three four five six";

  it("is the shot itself where it is long enough, with its picture soon after its words", () => {
    const [shot] = lay([SIX], [[moment(30, 40, 38)]]);
    expect(seen([shot])).toEqual([[37, 90]]);
  });

  it("is never stopped at its end while it has film left, however many frames its words take", () => {
    for (const fps of [24, 30, 60] as const) for (let frames = fps * 3; frames < fps * 6; frames++) {
      const slot = { lineId: "l1", moment: moment(30, 40, 38), from: 0, to: frames, pinned: false };
      expect(seen(layOnWords([slot], [], [], film({ fps })))).toMatchObject([[expect.any(Number), frames]]);
    }
  });

  it("is never a flash of a short shot, however much film the next one has", () => {
    // 0.3 s of the first picture can be played, and the next has film to spare: the picture is held for its words.
    const next = { lineId: "l2", moment: moment(30, 40, 35), pinned: false };
    for (const time of [24, 30, 40, 60, 90]) {
      const shots = layOnWords([{ lineId: "l1", moment: moment(8, 9, 8.5), from: 0, to: time, pinned: false }, { ...next, from: time, to: time + 60 }], [{ mediaId: FILM, inUs: 8 * S, outUs: 8.4 * S }, { mediaId: FILM, inUs: 8.7 * S, outUs: 9 * S }], [], film());
      expect(total(shots)).toBe(time + 60);
      expect(shots[0]).toMatchObject({ kind: "hold", frameUs: 8.5 * S });
      expect(shots[0].frames).toBeGreaterThanOrEqual(24);
      expect(shots.every((s) => s.frames > 0)).toBe(true);
    }
  });

  it("is one picture, or film between two of it that is there long enough to be seen", () => {
    for (let frames = 100; frames < 200; frames++) {
      const shots = layOnWords([{ lineId: "l1", moment: moment(8, 9, 8.5), from: 0, to: frames, pinned: false }], [{ mediaId: FILM, inUs: 8 * S, outUs: 8.4 * S }], [], film());
      expect(total(shots)).toBe(frames);
      if (shots.length === 1) expect([shots[0].kind, frames < 144]).toEqual(["hold", true]);
      else expect(shots.slice(1, -1).every((s) => s.kind === "film" && s.frames >= 24)).toBe(true);
    }
  });

  it("is what follows in its moment once the shot is over", () => {
    expect(seen(lay([SIX], [[moment(8, 20, 8.5)]]))).toEqual([[8, 90]]);
  });

  it("is the next shot a little early, when that has the length", () => {
    // The first shot lasts one second of the first line's two, and its moment ends with it.
    const shots = lay(["one two three four", "five six seven eight"], [[moment(8, 9, 8.5)], [moment(30, 40, 35)]]);
    expect(seen(shots)).toEqual([[8, 30], [34, 90]]);
  });

  it("is the last picture, held, and never film from elsewhere under a line's last words", () => {
    const shots = lay([SIX], [[moment(20, 22, 21)]]);
    expect(shots.map((s) => s.kind)).toEqual(["film", "hold"]);
    const [moving, held] = shots as [Extract<SceneShot, { kind: "film" }>, Extract<SceneShot, { kind: "hold" }>];
    // It stops on the very picture it had reached, before the cut.
    expect(held.frameUs).toBeGreaterThanOrEqual(moving.source.outUs - S / FPS - 1);
    expect(held.frameUs).toBeLessThan(22 * S);
    const long = lay([Array(24).fill("word").join(" ")], [[moment(20, 22, 21)]]);
    expect(long[0].kind).toBe("film");
    expect(long.slice(1, -1).every((s) => s.kind === "film")).toBe(true);
    expect(long.length).toBeGreaterThan(2);
    expect(long.at(-1)).toMatchObject({ kind: "hold", frameUs: 21 * S, frames: 60 });
  });

  it("is never what another line's moment, a title or another scene shows", () => {
    const other = moment(9, 20, 12);
    const [shot] = lay([SIX, "seven eight nine ten"], [[moment(4, 20, 6)], [other]]) as Array<Extract<SceneShot, { kind: "film" }>>;
    expect(shot.source.outUs).toBeLessThanOrEqual(9 * S);
    const titled = lay([SIX], [[moment(4, 20, 6)]], { never: () => [{ mediaId: FILM, inUs: 8 * S, outUs: 9 * S }] });
    expect(titled.every((s) => s.kind !== "film" || s.source.outUs <= 8 * S)).toBe(true);
    const { lines, frames } = said([SIX]);
    const asked = filmOnWords(lines, chosen([moment(4, 8, 6)]), frames, film());
    expect(asked(frames, [{ mediaId: FILM, inUs: 5 * S, outUs: 7 * S }], 0, [])).toBeNull();
  });

  it("is never a later line's picture before its words, when the first line's was just shown", () => {
    // Four words of 0.5 s before "five": two seconds of the first line, whose moment another scene played up to a second.
    const { lines, frames } = said(["one two three four", "five six seven eight"]);
    const [first, later] = [moment(9, 20, 12), moment(30, 40, 35)];
    const after = (outUs: number, more: Partial<WordFilm> = {}, reads = first) => {
      const used = [{ mediaId: FILM, inUs: 9 * S, outUs }];
      const ask = filmOnWords(lines, chosen([reads], [later]), frames, film({ all: [reads, later], ...more }));
      const shots: SceneShot[] = [];
      while (total(shots) < frames) shots.push(ask(frames - total(shots), [...used, ...shotRanges(shots)], total(shots), shotRanges(shots))!);
      return seen(shots);
    };
    // It goes on from where it stopped.
    expect(after(15 * S)[0]).toEqual([15, 60]);
    // It is held once it runs out: 1.2 s of it are left.
    const [plays, held, next] = after(18.8 * S);
    expect(plays).toEqual([18.8, 33]);
    expect(held[0]).toBe("held 19.9");
    expect(held[1]).toBe(27);
    // The later picture comes in on its own words, however the first line was filled.
    expect(next[1]).toBe(60);
    // Nothing of it is left: film from beside it, never the later moment.
    const [beside, on] = after(20 * S);
    expect([beside[1], on[1]]).toEqual([60, 60]);
    expect(Number(beside[0]) < 9 || (Number(beside[0]) >= 20 && Number(beside[0]) <= 28)).toBe(true);
  });

  it("is a picture placed on purpose although another scene shows it too", () => {
    const { lines, frames } = said([SIX]);
    const pinned: LineFootage[] = [{ lineId: "l1", moments: [moment(9, 20, 12)], why: "", pinned: true }];
    const shot = filmOnWords(lines, pinned, frames, film())(frames, [{ mediaId: FILM, inUs: 9 * S, outUs: 20 * S }], 0, []);
    expect(shot).toMatchObject({ kind: "film", frames });
  });

  it("is the same however it is asked for, one shot after another", () => {
    const { lines, frames } = said(["one two three four", "five six seven eight"]);
    const ask = filmOnWords(lines, chosen([moment(8, 9, 8.5)], [moment(30, 40, 35)]), frames, film());
    const first = ask(frames, [], 0, [])!;
    expect([first.frames, ask(frames - first.frames, [], first.frames, [])!.frames]).toEqual([30, 90]);
  });
});

it("says how long a picture placed on a line is really seen (#602)", () => {
  const source = { mediaId: FILM, inUs: 9 * S, outUs: 20 * S };
  const doc = { format: { fps: FPS }, timeline: { tracks: [{ clips: [
    { id: "a", kind: "video", sceneId: "s", start: 0, duration: 15, source: { mediaId: FILM, inUs: 19.5 * S, outUs: 20 * S } },
    { id: "b", kind: "still", sceneId: "s", start: 15, duration: 45, mediaId: FILM, frameUs: 19.9 * S },
    { id: "c", kind: "video", sceneId: "other", start: 60, duration: 60, source: { mediaId: FILM, inUs: 10 * S, outUs: 12 * S } },
  ] }] } } as unknown as Production;
  const scene = { id: "s", cut: { footage: [{ lineId: "l1", source, atUs: 12 * S }, { lineId: "l2", source: { ...source, inUs: 40 * S, outUs: 50 * S }, atUs: 45 * S }] } };
  expect(pinnedShown(doc, scene)).toEqual([{ lineId: "l1", seconds: 2, heldSeconds: 1.5 }, { lineId: "l2", seconds: 0, heldSeconds: 0 }]);
});

describe("films no footage is chosen from", () => {
  const canvas = { width: 1920, height: 1080 };
  const file = (mediaId: string, name: string | null, width = 1920, height = 1080) => ({ mediaId, name, size: { width, height } });
  const episodes = [1, 2, 3].map((n) => file(`e${n}`, `Harbour - S01E0${n}.mkv`));

  it("are the extras of a collection of episodes, and what is far softer or narrower than the rest", () => {
    expect([...unfitFilms([...episodes, file("extra", "Behind the scenes.mkv")], canvas)]).toEqual(["extra"]);
    expect([...unfitFilms([...episodes, file("soft", "Harbour - S01E04.mkv", 854, 480), file("narrow", "Harbour - S01E05.mkv", 1440, 1080), file("ready", "Harbour - S01E06.mkv", 1280, 720)], canvas)]).toEqual(["soft", "narrow"]);
  });

  it("are none where the films are all alike, or nothing is known of them", () => {
    expect(unfitFilms([file("a", "Harvest.mp4", 640, 480), file("b", "Rowing.mp4", 640, 480)], canvas).size).toBe(0);
    expect(unfitFilms([{ mediaId: "a", name: null, size: null }, ...episodes], canvas).size).toBe(0);
  });
});
