/**
 * Understanding every collected video by itself (#534, #539): what a part
 * shows, how answers become moments that tile the video, who says what in them
 * and what is stated, names carried from video to video, and a run that keeps what it paid for, never pays twice, pauses, and
 * stops asking when it gets nothing. The model and the frames are stubs.
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { analyserKey, SHOTS, SHOTS_FILE, SUBTITLES, TRANSCRIPT_FILE } from "@/lib/video/library/analysers";
import { MAX_CALLS, type CallOutcome } from "@/lib/video/library/scene-run";
import { SceneRunLock } from "@/lib/video/library/scene-run-lock";
import { SceneSpendLedger } from "@/lib/video/library/scene-spend";
import { sentencesOf } from "@/lib/video/library/scenes";
import { readAnalysis } from "@/lib/video/library/snapshot";
import { clean, jsonObject } from "@/lib/video/library/understanding/answer";
import { forgetPlan } from "@/lib/claude-subscription";
import { claudeUnderstandingCaller, lastResult, understandingArgs, type UnderstandingOutcome, type UnderstandingRequest } from "@/lib/video/library/understanding/caller";
import { Understandings, understandingEnabled, type UnderstandingOptions } from "@/lib/video/library/understanding/run";
import { knownPeople, storyFromAnswer, storyInput } from "@/lib/video/library/understanding/story";
import { momentsFit, picturePath, readUnderstanding, understandingFits, understandingIdentity } from "@/lib/video/library/understanding/store";
import { frameTimes, LAST_FRAMES, PART_FRAMES, partEnd, partFromAnswer, partInput, peopleMet, toldOf, type MetPerson } from "@/lib/video/library/understanding/watch";
import { CollectionStore } from "@/lib/video/media/collections";
import { MediaRegistry } from "@/lib/video/media/registry";
import type { Shot } from "@/types/source-library";
import { analysedFilm, DIALOGUE, filmCollection, objectDir, S, sceneMediaId, SHOTS_A, shotsOf, transcript } from "./helpers/scene-fixtures";

const moment = (firstShot: number, lastShot: number, more: Record<string, unknown> = {}) => ({ firstShot, lastShot, newScene: false, place: "a lab", seen: `Shots ${firstShot} to ${lastShot}.`, people: [], kinds: ["action"], reading: "", feeling: "calm", pictures: [{ shot: firstShot, shows: "a bench" }], worth: 1, ...more });
/** Shots of two seconds, so of one picture each. */
const numbered = (n: number) => shotsOf(...Array.from({ length: n }, () => 2));
const linesOf = (...args: Parameters<typeof transcript>) => sentencesOf(transcript(...args)).map((s, i) => ({ ...s, n: i + 1 }));
const LINES = linesOf("m", DIALOGUE);
/** An answer read over silent shots. */
const read = (answer: Record<string, unknown>, shots: Shot[], from = 0, end = shots.length) => partFromAnswer(answer, shots, from, end, []);

describe("a part of a video", () => {
  it("shows whole shots, a picture for about every two seconds, inside the shot", () => {
    const [short, long] = shotsOf(1, 8);
    expect(frameTimes(short)).toEqual([500_000]);
    expect(frameTimes(long)).toEqual([2 * S, 4 * S, 6 * S, 8 * S]);
    expect(partEnd(numbered(600), 0)).toBe(PART_FRAMES);
    // The rest of the video goes along only up to a number of pictures, however few or many shots it is.
    expect([partEnd(numbered(LAST_FRAMES), 0), partEnd(numbered(LAST_FRAMES + 1), 0)]).toEqual([LAST_FRAMES, PART_FRAMES]);
    expect(partEnd([...numbered(PART_FRAMES - 10), ...shotsOf(200)], 0)).toBe(PART_FRAMES - 10);
    // One shot longer than a part is shown whole rather than never.
    expect(partEnd(shotsOf(PART_FRAMES * 8, 4, 600), 0)).toBe(1);
  });

  it("gives each shot its words and pictures, and who and what came before", () => {
    const items = partInput(shotsOf(4, 2, 2, 8), 1, 4, LINES, [{ who: "Thom", look: "a red scarf", known: "called Thom" }], ["They land."]);
    const text = items.flatMap((i) => ("text" in i ? [i.text] : [])).join("\n");
    expect(text).toContain("- Thom: a red scarf (called Thom)");
    expect(text).toContain("- They land.");
    expect(text).toContain("shots 2 to 4");
    expect(text).toContain("[Shot 2, 0:04.0-0:06.0]\nLine 2, at 0:05.0: Look Celia, we have to go.");
    expect(text).not.toContain("jerk");
    expect(items.filter((i) => "frameUs" in i)).toHaveLength(6);
    // A shot shown by one picture needs no number for it.
    expect(text).not.toContain("Shot 2, picture 1");
  });

  it("keeps the very pictures that are named, of a long shot shown by several, best first", () => {
    const shots = shotsOf(8, 2);
    expect(partInput(shots, 0, 2, [], [], []).flatMap((i) => ("text" in i ? [i.text] : ["*"])).slice(0, 4)).toEqual([expect.stringContaining("Shot 1, picture 1 of 4, at 0:01.0:"), "*", "Shot 1, picture 2 of 4, at 0:03.0:", "*"]);
    const picturesOf = (pictures: unknown) => read({ moments: [moment(1, 2, { pictures })] }, shots).moments[0].pictures;
    const good = { shot: 1, picture: 4, shows: "a hand on a door", use: ["cutaway", "nonsense", "symbol", "symbol"], means: "no way out" };
    expect(picturesOf([good, { shot: 2, shows: "a lamp", use: "freeze", means: "dropped: it stands for nothing" }])).toEqual([
      { atUs: 7 * S, shows: "a hand on a door", use: ["cutaway", "symbol"], means: "no way out" },
      { atUs: 9 * S, shows: "a lamp", use: ["freeze"], means: "" },
    ]);
    // One that is wrong loses only itself: a picture or a shot that is not there, one given twice, one that shows nothing.
    expect(picturesOf([{ ...good, picture: 9 }, { ...good, shot: 7 }, good, good, { shot: 2, shows: " " }, "x", null]).map((p) => p.atUs)).toEqual([7 * S]);
    // With none that can be used, the middle one, which says nothing.
    for (const none of [undefined, [], "x", [{ shot: 9, shows: "a door" }]]) expect(picturesOf(none)).toEqual([{ atUs: 5 * S, shows: "", use: [], means: "" }]);
    // And never more than six.
    expect(read({ moments: [moment(1, 9, { pictures: Array.from({ length: 9 }, (_, i) => ({ shot: i + 1, shows: "a lamp" })) })] }, numbered(9)).moments[0].pictures).toHaveLength(6);
  });

  it("keeps the shots with words printed over them, its own only, and no picture of those while there is another", () => {
    const momentsOf = (more: Record<string, unknown>) => read({ moments: [moment(1, 3, more), moment(4, 5)] }, numbered(5)).moments;
    const printedOf = (printed: unknown) => momentsOf({ printed }).map((m) => m.printed);
    expect(printedOf([{ shot: 3, words: "" }, { shot: 2, words: "The\u202E Pass" }, { shot: 3, words: "credits" }, { shot: 4, words: "not here" }])).toEqual([[{ startUs: 2 * S, endUs: 4 * S, words: "The Pass" }, { startUs: 4 * S, endUs: 6 * S, words: "credits" }], []]);
    for (const none of [undefined, [], "2", [0, 9, "x", null]]) expect(printedOf(none)).toEqual([[], []]);
    const pictures = [1, 2, 3].map((shot) => ({ shot, shows: `shot ${shot}` }));
    const shownOf = (...shots: number[]) => momentsOf({ pictures, printed: shots.map((shot) => ({ shot, words: "credits" })) })[0].pictures.map((p) => p.shows);
    expect([shownOf(1), shownOf(1, 2, 3)]).toEqual([["shot 2", "shot 3"], ["shot 1"]]);
    // Where the answer names no picture that can be used, too: the middle of the others, or of all when every shot has words.
    const chosenOf = (...shots: number[]) => momentsOf({ pictures: [], printed: shots })[0].pictures[0].atUs / S;
    expect([chosenOf(), chosenOf(2), chosenOf(1, 2), chosenOf(1, 2, 3)]).toEqual([3, 1, 5, 3]);
  });

  it("keeps how a moment is told, and takes what it does not know for now", () => {
    const toldAs = (told: unknown) => read({ moments: [moment(1, 2, { told })] }, numbered(2)).moments[0].told;
    expect(["dreamed", "recap", "asleep", undefined].map(toldAs)).toEqual(["dreamed", "recap", "now", "now"]);
  });

  it("lays an answer's moments end to end over its shots, whatever gaps and overlaps it holds", () => {
    const shots = numbered(10);
    const { moments, next } = read({ moments: [moment(2, 3), moment(3, 5), moment(8, 9)], people: [] }, shots);
    expect(moments.map((m) => [m.firstShot, m.lastShot])).toEqual([[0, 1], [2, 6], [7, 9]]);
    expect(next).toBe(10);
    // Shots that two moments claim, or none does, go to the one that names more of them, else to the one before.
    const namingShots = (...named: number[]) => ({ pictures: named.map((shot) => ({ shot, shows: `shot ${shot}` })) });
    const borderOf = (a: Record<string, unknown>, b: Record<string, unknown>) => read({ moments: [a, b] }, shots).moments[1].firstShot + 1;
    expect([borderOf(moment(1, 6, namingShots(1)), moment(4, 10, namingShots(9))), borderOf(moment(1, 6, namingShots(5)), moment(4, 10, namingShots(9))), borderOf(moment(1, 6, namingShots(1)), moment(4, 10, namingShots(4)))]).toEqual([7, 7, 4]);
    expect([borderOf(moment(1, 3, namingShots(1)), moment(7, 10, namingShots(9))), borderOf(moment(1, 3, namingShots(1)), moment(7, 10, namingShots(5)))]).toEqual([7, 4]);
    // One given twice is one, and moments out of order are put in order.
    expect(read({ moments: [moment(1, 3), moment(1, 3), moment(4, 10)] }, shots).moments.map((m) => [m.firstShot, m.lastShot])).toEqual([[0, 2], [3, 9]]);
    expect(read({ moments: [moment(1, 3), moment(7, 10), moment(4, 6)] }, shots).moments.map((m) => m.seen)).toEqual(["Shots 1 to 3.", "Shots 4 to 6.", "Shots 7 to 10."]);
  });

  it("loses at most its own moment to a wrong shot number, whichever it is and however wrong", () => {
    let seed = 539;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 3_000; round++) {
      const moments: ReturnType<typeof moment>[] = [];
      let at = 0;
      for (let i = 0; i < 5 + random(20); i++) {
        const [first, last] = [at + 1, (at += 1 + random(9))];
        // Some name no picture, and so say nothing more about where they are.
        const named = random(3) === 0 ? [] : [first, first + random(last - first + 1), last];
        moments.push(moment(first, last, { seen: `Moment ${i}.`, pictures: named.map((shot) => ({ shot, shows: `shot ${shot}` })) }));
      }
      if (at < 40) continue;
      const shots = numbered(at + 20);
      const own = random(moments.length);
      const field = (["firstShot", "lastShot"] as const)[random(2)];
      const right = moments[own][field];
      const wrong = [null, "x", 0, -4, right * 10, right + 20, right - 20, right + 1, right - 1, right + 0.5, random(at + 40), moments[random(moments.length)].firstShot, moments[random(moments.length)].lastShot][random(13)];
      const slipped = moments.map((m, i) => (i === own ? { ...m, [field]: wrong } : m));
      // As the last part of a video, and as one before others.
      for (const video of [shots.slice(0, at), shots]) {
        const [clean, got] = [moments, slipped].map((given) => read({ moments: given }, video, 0, at));
        const others = (part: typeof got) => part.moments.filter((m) => m.seen !== `Moment ${own}.`).map((m) => [m.seen, m.pictures.filter((p) => p.shows)]);
        // The last moment of a part before others is watched again, and so is one whose end is not known.
        const again = got.next < clean.next ? [] : others(clean).slice(others(got).length);
        const what = `${field} of moment ${own} of ${moments.length}, ${right}, given as ${wrong}`;
        expect(others(got), what).toEqual(others(clean).slice(0, others(clean).length - again.length));
        expect([again.length, got.moments[0].firstShot, got.moments.at(-1)!.lastShot + 1], what).toEqual([0, 0, got.next]);
        expect(got.moments.every((m, i) => i === 0 || m.firstShot === got.moments[i - 1].lastShot + 1), what).toBe(true);
      }
    }
  });

  it("leaves to the next part what an answer left out after its last moment, in a video's last part too", () => {
    const upTo = (last: number, end: number, shots = numbered(130)) => read({ moments: [moment(1, 40), moment(41, last)] }, shots, 0, end);
    expect(upTo(75, 130)).toMatchObject({ next: 75, moments: [{ lastShot: 39 }, { lastShot: 74 }] });
    expect(upTo(75, 120).next).toBe(75);
    // A few pictures are a miscount: five shots here, but one long one is more than that.
    expect([upTo(125, 130).next, upTo(124, 130).next]).toEqual([130, 124]);
    const longLast = [...numbered(129), ...shotsOf(12).map((s) => ({ ...s, startUs: 258 * S, endUs: 270 * S }))];
    expect(upTo(129, 130, longLast).next).toBe(129);
    // Where the last moment ends is not known: it is watched again whole.
    expect(read({ moments: [moment(1, 70), moment(71, 7)] }, numbered(130))).toMatchObject({ next: 70, moments: [{ lastShot: 69 }] });
    // And a line said after the last moment is the next part's.
    const said = partFromAnswer({ moments: [moment(1, 6), moment(7, 12)] }, numbered(20), 0, 20, linesOf("m", [{ at: 1 * S, words: ["Here."] }, { at: 30 * S, words: ["Later."] }]));
    expect([said.next, said.moments.map((m) => m.said.length)]).toEqual([12, [1, 0]]);
  });

  it("leaves the last moment of a part to the next one, which may see it whole", () => {
    const shots = numbered(40);
    const part = read({ moments: [moment(1, 5), moment(6, 9), moment(10, 12)], people: [] }, shots, 0, 12);
    expect([part.moments.length, part.next]).toEqual([2, 9]);
    // A part that is one moment is kept, so the video always goes forward.
    expect(read({ moments: [moment(1, 12)], people: [] }, shots, 0, 12).next).toBe(12);
    // And all of it when watching the last one again would gain less than half of the part.
    expect(read({ moments: [moment(1, 1), moment(2, 12)], people: [] }, shots, 0, 12)).toMatchObject({ next: 12, moments: [{ lastShot: 0 }, { lastShot: 11 }] });
  });

  it("shows no more than a part's worth of pictures of one shot, however long", () => {
    const shots = shotsOf(PART_FRAMES * 8, 4, 100);
    expect(frameTimes(shots[0])).toHaveLength(PART_FRAMES);
    expect(partInput(shots, 0, partEnd(shots, 0), [], [], []).filter((i) => "frameUs" in i)).toHaveLength(PART_FRAMES);
  });

  it("refuses only an answer with no moment to use or that covers less than half, and loses nothing else but what is wrong", () => {
    const shots = numbered(20);
    expect(() => read({ moments: [] }, shots)).toThrow("no moments");
    expect(() => read({ moments: [moment(1, 20, { seen: " " })] }, shots)).toThrow("no moments");
    expect(() => read({ moments: [moment(1, null as never)] }, shots)).toThrow("no moments");
    // It stops too early, starts too late, or both.
    for (const [first, last] of [[1, 9], [12, 20], [6, 14]]) expect(() => read({ moments: [moment(first, last)] }, shots)).toThrow("less than half");
    expect(read({ moments: [moment(11, 20)] }, shots).moments).toHaveLength(1);
    // One that does not say what is seen leaves its shots to the one before it.
    expect(read({ moments: [moment(1, 4), moment(5, 9, { seen: "" }), moment(10, 20)] }, shots).moments.map((m) => [m.firstShot, m.lastShot])).toEqual([[0, 8], [9, 19]]);
    const [m] = read({ moments: [moment(1, 20, { kinds: ["reveal", "nonsense"], worth: 9, people: [{ who: "Thom", basis: "sure" }], pictures: [{ shot: 99 }], said: "x" })] }, shots).moments;
    expect([m.kinds, m.worth, m.people, m.printed, m.said]).toEqual([["reveal"], 0, [{ who: "Thom", basis: "unknown" }], [], []]);
    expect(m.pictures).toHaveLength(1);
  });

  it("keeps the newest look of everyone and the newest picture of their face, and says who appears as themselves", () => {
    const peopleOf = (...people: unknown[]) => read({ moments: [moment(1, 4)], people }, SHOTS_A);
    const parts = [
      peopleOf({ who: "Thom", self: false, look: "a red scarf", known: "called Thom", face: { shot: 2, picture: 2 } }, { who: "a potter", self: true, look: "grey hair", known: "", face: null }),
      peopleOf({ who: "Thom", self: "yes", look: "a coat", known: "", face: { shot: 9, picture: 1 } }),
    ];
    // Whoever appeared as themselves once does, whatever a later part says.
    expect(peopleMet([...parts, peopleOf({ who: "a potter", self: false })]).map((p) => [p.who, p.self])).toEqual([["Thom", false], ["a potter", true]]);
    const met = peopleMet(parts);
    expect(met).toEqual([
      { who: "a potter", self: true, look: "grey hair", known: "not named", faceUs: null },
      { who: "Thom", self: false, look: "a coat", known: "not named", faceUs: 7 * S },
    ]);
    expect(met.map(toldOf).map((p) => p.known)).toEqual(["not named; speaks as themselves", "not named"]);
  });

  it("takes a video that is one shot, or two", () => {
    for (const n of [1, 2]) expect(read({ moments: [moment(1, 1)], people: [] }, numbered(n))).toMatchObject({ next: n, moments: [{ firstShot: 0, lastShot: n - 1 }] });
  });

  it("reads the JSON object out of an answer and cleans its text", () => {
    const of = (text: string) => jsonObject(text, "moments");
    expect(of('Here:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => of("no")).toThrow("no JSON object");
    expect(() => of("{a}")).toThrow("not valid JSON");
    expect(clean("a\u202Eb\n  c", 50)).toBe("a b c");
    expect(clean("one two three four", 12)).toBe("one two...");
  });

  it("reads the last whole object of an answer that starts over, whichever of them was cut short", () => {
    const [draft, final] = [1, 2].map((n) => JSON.stringify({ moments: [{ firstShot: n, seen: 'a sign: "} {"' }], people: [] }));
    const firstShotOf = (text: string) => (jsonObject(text, "moments").moments as { firstShot: number }[])[0].firstShot;
    expect(firstShotOf(`${draft}\nThat holds an error. Here is the complete answer:\n${final}`)).toBe(2);
    expect(firstShotOf(`${draft.slice(0, 30)}\nThat holds an error:\n${final}\nDone {all}.`)).toBe(2);
    expect(firstShotOf(`${draft}\nAgain:\n${final.slice(0, -12)}`)).toBe(1);
  });
});

describe("the whole video", () => {
  const met: MetPerson[] = [
    { who: "a man in a red scarf", look: "tall", known: "not named", self: false, faceUs: 2 * S },
    { who: "the scarfed man", look: "a coat", known: "not named", self: false, faceUs: 9 * S },
    { who: "a pilot", look: "", known: "not named", self: true, faceUs: 3 * S },
  ];
  const watched = partFromAnswer(
    {
      moments: [
        moment(1, 2, { people: [{ who: "a man in a red scarf", basis: "unknown" }, { who: "a pilot", basis: "unknown" }], said: ["1 a voice on the radio>1", "2 1>2"] }),
        moment(3, 4, { told: "dreamed", said: ["3 the scarfed man>all ?"] }),
      ],
    },
    SHOTS_A, 0, 4, LINES
  ).moments;
  const answer = {
    synopsis: "Two people part.",
    people: [
      { name: "Thom", named: true, notes: ["P1", 2, 4], evidence: "0:01 Thom", look: "red scarf", role: "pilot", arc: "leaves" },
      { name: "Celia", named: true, notes: [2, 3], evidence: "0:05 Celia", look: "", role: "", arc: "" },
      { name: "a guard", named: false, notes: [9], evidence: "", look: "", role: "", arc: "" },
    ],
    threads: [{ title: "Parting", story: "They part.", moments: [2, 1, 9] }],
    links: [{ kind: "payoff", moments: ["M1", 2], why: "It pays off." }, { kind: "other", moments: [1], why: "x" }],
    relationships: [{ between: ["Thom", "Celia"], what: "They argue.", moments: [1] }],
    themes: [{ theme: "leaving", moments: [2], note: "" }],
    statements: [],
    corrections: [{ moment: 2, field: "seen", wrong: "x", right: "The laser is readied." }],
  };
  const tell = (more: Record<string, unknown> = {}) => storyFromAnswer({ ...answer, ...more }, SHOTS_A, watched, met);

  it("names someone by a description only one person has, corrects its notes, and keeps only real moments", () => {
    const { moments, story, corrected } = tell();
    expect(moments[0].people).toEqual([{ who: "Thom", basis: "context" }, { who: "a pilot", basis: "unknown" }]);
    expect([moments[1].seen, corrected]).toEqual(["The laser is readied.", 1]);
    expect(story.threads[0].moments).toEqual(["m0001", "m0002"]);
    expect(story.links).toEqual([{ kind: "payoff", moments: ["m0001", "m0002"], why: "It pays off." }]);
    expect(momentsFit(moments, SHOTS_A)).toBe(true);
    expect(momentsFit(moments, shotsOf(4, 4, 4, 5))).toBe(false);
    expect(() => tell({ synopsis: "" })).toThrow("no synopsis");
  });

  it("refuses a story the model closed early, but keeps one whose sections are there and empty", () => {
    const early = '{"synopsis":"Two people part.","people":[],"threads":[],"links":[]},"relationships":[],"themes":[],"statements":[]}';
    expect(() => storyFromAnswer(jsonObject(early, "synopsis"), SHOTS_A, watched, met)).toThrow("no relationships, themes, statements");
    expect(tell({ people: [], threads: [], links: [], relationships: [], themes: [], statements: [] }).story.themes).toEqual([]);
  });

  it("is told who says each line, with its doubt, and which moments are no events", () => {
    const input = storyInput(SHOTS_A, watched, met, [], LINES);
    // Whoever is only heard is one of the notes' people too.
    expect(input).toContain("P1 a man in a red scarf: tall (not named)\nP2 a pilot:  (not named; speaks as themselves)\nP3 a voice on the radio\nP4 the scarfed man: a coat (not named)");
    expect(input).toContain("2 [0:05.0] a man in a red scarf to a pilot: Look Celia, we have to go.\n3 [0:13.0] the scarfed man? to all: Ready the laser.");
    expect(input).toContain("M2 0:08.0-0:16.0 (dreamed) a lab");
    expect(storyInput(SHOTS_A, partFromAnswer({ moments: [moment(1, 4)] }, SHOTS_A, 0, 4, LINES).moments, [], [], LINES)).toContain("1 [0:01.0] ?: You're a jerk, Thom.");
  });

  it("settles names where someone speaks as in people, and gives a person their newest face", () => {
    const { moments, story } = tell();
    expect(moments.map((m) => m.said.map((s) => [s.by, s.to, s.sure]))).toEqual([[["Celia", "Thom", true], ["Thom", "a pilot", true]], [["Thom", "all", false]]]);
    expect(moments[0].said[0]).toEqual({ wordIds: ["w000001", "w000002", "w000003", "w000004"], startUs: 1 * S, endUs: 2 * S, by: "Celia", to: "Thom", sure: true });
    expect(story.people.map((p) => [p.name, p.self, p.faceUs])).toEqual([["Thom", false, 9 * S], ["Celia", false, null], ["a guard", false, null]]);
    // Someone with a description that appears as themselves does.
    expect(tell({ people: [{ name: "Rune", named: true, notes: [2] }] }).story.people[0]).toMatchObject({ self: true, faceUs: 3 * S });
    // Any of their descriptions will do, the one met first or last.
    for (const order of [met, met.toReversed()]) expect(storyFromAnswer({ ...answer, people: [{ name: "Rune", named: true, notes: [1, 2] }] }, SHOTS_A, watched, order).story.people[0].self).toBe(true);
  });

  it("holds a line in doubt while who speaks is only possibly someone, until the story settles who that is", () => {
    const maybe = "a man in a grey coat, possibly Rune";
    const parts = partFromAnswer({ moments: [moment(1, 4, { people: [{ who: maybe, basis: "unknown" }, { who: "Thom", basis: "named" }], said: ["1 1>2", "2 2>1"] })] }, SHOTS_A, 0, 4, LINES).moments;
    const who = [{ who: maybe, look: "", known: "not named", self: false, faceUs: null }];
    const said = (people: object[]) => storyFromAnswer({ ...answer, corrections: [], people }, SHOTS_A, parts, who).moments[0].said.slice(0, 2).map((s) => [s.by, s.sure]);
    expect(said([])).toEqual([[maybe, false], ["Thom", true]]);
    expect(said([{ name: "Rune", named: true, notes: [1] }])).toEqual([["Rune", true], ["Thom", true]]);
  });

  it("corrects how a moment is told to a known way only, and makes a doubtful line unsure without giving it to another", () => {
    const { moments } = tell({ corrections: [{ moment: 1, field: "told", right: "remembered" }, { moment: 2, field: "told", right: "asleep" }], doubtful: [2, "x", 99] });
    expect(moments.map((m) => m.told)).toEqual(["remembered", "dreamed"]);
    expect(moments[0].said.map((s) => [s.by, s.sure])).toEqual([["Celia", true], ["Thom", false]]);
    const sureWith = (doubtful: unknown) => tell({ doubtful }).moments[0].said.map((s) => s.sure);
    expect([["1-2"], "1-2", ["L2"], 2, [], null, ["2-1"], ["1-99999999999999999999"]].map(sureWith)).toEqual([[false, false], [false, false], [true, false], [true, false], [true, true], [true, true], [true, true], [false, false]]);
  });

  it("makes a line unsure when the one who says it and the one spoken to turn out to be one person", () => {
    const { moments } = tell({ people: [{ name: "Thom", named: true, notes: [1, 3] }] });
    expect(moments[0].said.map((s) => [s.by, s.to, s.sure])).toEqual([["Thom", "Thom", false], ["Thom", "a pilot", true]]);
    // Someone who was said to talk to themselves still does.
    const alone = partFromAnswer({ moments: [moment(1, 4, { people: [{ who: "a pilot" }], said: ["1 1>1"] })] }, SHOTS_A, 0, 4, LINES).moments;
    expect(storyFromAnswer({ ...answer, people: [{ name: "Thom", named: true, notes: [1] }] }, SHOTS_A, alone, []).moments[0].said[0]).toMatchObject({ by: "Thom", to: "Thom", sure: true });
  });

  it("keeps statements over the words of their lines, and marks one that rests on a line in doubt or on another's", () => {
    const statement = (lines: unknown, who: string, more: Record<string, unknown> = {}) => ({ lines, who, to: "a man in a red scarf", kind: "belief", serious: true, says: "He is no good.", ...more });
    const kept = (statements: unknown[], more: Record<string, unknown> = {}) => tell({ statements, ...more }).story.statements;
    expect(kept([statement([1, 77], "a voice on the radio", { serious: false })])).toEqual([
      { kind: "belief", who: "Celia", to: "Thom", says: "He is no good.", serious: false, sure: true, lines: [{ wordIds: ["w000001", "w000002", "w000003", "w000004"], startUs: 1 * S, endUs: 2 * S }], moments: ["m0001"] },
    ]);
    expect(kept([statement([2], "Thom"), statement([3], "Thom"), statement([2, 3], "Thom"), statement([1], "Thom")]).map((s) => [s.sure, s.moments])).toEqual([[true, ["m0001"]], [false, ["m0002"]], [false, ["m0001", "m0002"]], [false, ["m0001"]]]);
    expect(kept([statement([2], "Thom")], { doubtful: [2] })[0].sure).toBe(false);
    // A run of lines is all of them.
    expect(kept([statement(["1-2"], "Thom")])).toEqual(kept([statement([1, 2], "Thom")]));
    expect(kept([statement(["1-2"], "Thom")])[0].lines).toHaveLength(2);
    // One without a line, a speaker, a kind or anything stated loses only itself.
    expect(kept([statement([], "Thom"), statement([99], "Thom"), statement([1], ""), statement([1], "Thom", { kind: "joke" }), statement([1], "Thom", { says: "" }), null, statement([1], "Celia")])).toHaveLength(1);
    expect(kept(Array.from({ length: 30 }, () => statement([1], "Celia")))).toHaveLength(20);
    expect(tell().story.statements).toEqual([]);
  });

  /** A story that names these people. */
  const naming = (...names: string[]) => {
    const { story } = tell();
    return { ...story, people: names.map((name) => ({ ...story.people[0], name })) };
  };
  const names = (...args: Parameters<typeof knownPeople>) => knownPeople(...args).map((p) => p.who);

  it("gives later videos the named people, those in most videos first, then those met last", () => {
    expect(names([naming("Thom", "Celia"), naming("Celia"), naming("Rune")])).toEqual(["Celia", "Rune", "Thom"]);
    const { story } = tell();
    expect(names([story])).toEqual(["Thom", "Celia"]);
    // Whoever appears as themselves is nobody in a story.
    expect(names([{ ...story, people: story.people.map((p) => ({ ...p, self: p.name === "Thom" })) }])).toEqual(["Celia"]);
  });

  it("keeps a quarter of the places for the people of the last few videos, who are new to a long series", () => {
    const regulars = Array.from({ length: 12 }, (_, i) => `regular ${i + 1}`);
    const series = [...Array.from({ length: 5 }, () => naming(...regulars)), naming("early guest"), naming("newcomer 1", "newcomer 2"), naming("newcomer 3"), naming("newcomer 4")];
    const told = names(series, 8);
    expect(told).toEqual([...regulars.slice(0, 6), "newcomer 4", "newcomer 3"]);
    // Nobody new, and the regulars have those places too.
    expect(names(series.slice(0, 5), 8)).toEqual(regulars.slice(0, 8));
    // The last few are three videos, and a quarter of twelve places is three.
    const old = series.slice(0, 5);
    expect(names([...old, naming("too early"), naming("newcomer"), naming(), naming()], 8)).toEqual([...regulars.slice(0, 6), "newcomer", "regular 7"]);
    expect(names([...old, naming(), naming(), naming("a", "b", "c", "d")], 12)).toEqual([...regulars.slice(0, 9), "a", "b", "c"]);
  });
});

it("asks the CLI with no tools, settings, memory or session, and reads its last result", () => {
  const args = understandingArgs("prompt", 3);
  for (const [flag, value] of [["--tools", ""], ["--setting-sources", ""], ["--max-budget-usd", "3"], ["--model", "claude-opus-5-6"]]) expect(args[args.indexOf(flag) + 1]).toBe(value);
  expect(args).toEqual(expect.arrayContaining(["--no-session-persistence", "--strict-mcp-config"]));
  expect(lastResult('{"type":"assistant"}\n{"type":"result","total_cost_usd":0.4,"result":"{}"}\n')).toMatchObject({ total_cost_usd: 0.4, result: "{}" });
  expect(lastResult("")).toBeNull();
  expect([understandingEnabled({ NODE_ENV: "test" }), understandingEnabled({ NODE_ENV: "test", CREATORBRIO_UNDERSTANDING: "off" })]).toEqual([true, false]);
});

/** A stand-in for the CLI, signed in with a plan, that says what `STUB_FIRST` and `STUB_RESULT` hold and writes down each call. */
async function standInCli(first: object[] = []): Promise<() => Promise<string[]>> {
  forgetPlan();
  const [cli, calls] = [path.join(work, "claude"), path.join(work, "calls")];
  await writeFile(calls, "");
  const script = [
    'if [ "$1" = auth ]; then printf \'%s\' "$STUB_PLAN"; exit 0; fi',
    `echo "key:$ANTHROPIC_API_KEY folder:$CLAUDE_CONFIG_DIR attachments:$CLAUDE_CODE_DISABLE_ATTACHMENTS caching:$DISABLE_PROMPT_CACHING out:$CLAUDE_CODE_MAX_OUTPUT_TOKENS" >> '${calls}'`,
    "cat > /dev/null",
    'printf \'%s\\n\' "$STUB_FIRST" "$STUB_RESULT"',
    'case "$STUB_RESULT" in *\'"is_error":true\'*) exit 1;; esac',
  ];
  await writeFile(cli, `#!/bin/sh\n${script.join("\n")}\n`, { mode: 0o755 });
  vi.stubEnv("CLAUDE_CLI_PATH", cli);
  vi.stubEnv("STUB_PLAN", JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
  vi.stubEnv("STUB_FIRST", [{ type: "system", subtype: "init", apiKeySource: "none" }, ...first].map((m) => JSON.stringify(m)).join("\n"));
  return async () => (await readFile(calls, "utf8")).split("\n").filter(Boolean);
}
const callOnce = () => claudeUnderstandingCaller()({ system: "prompt", content: [], capUsd: 3 }, new AbortController().signal);

it("runs on the person's Claude subscription or not at all, and never on paid extra usage", async () => {
  const limit = (info: object) => ({ type: "rate_limit_event", rate_limit_info: { status: "allowed", overageStatus: "rejected", isUsingOverage: false, resetsAt: Date.now() / 1000 + 3600, ...info } });
  const answered = JSON.stringify({ type: "result", is_error: false, total_cost_usd: 0.5, result: "{}" });
  vi.stubEnv("ANTHROPIC_API_KEY", "synthetic-key");
  vi.stubEnv("CLAUDE_CONFIG_DIR", "/elsewhere");
  // Close to the limit it goes on, as long as nothing paid would follow.
  let calls = await standInCli([limit({ status: "allowed_warning" })]);
  vi.stubEnv("STUB_RESULT", answered);
  expect([await callOnce(), await callOnce()]).toEqual([{ status: "succeeded", output: "{}", costUsd: 0.5 }, { status: "succeeded", output: "{}", costUsd: 0.5 }]);
  expect(await calls()).toEqual(Array(2).fill("key: folder: attachments:1 caching:1 out:64000"));
  // At the limit nothing was used, so it is Claude's trouble and everything waits.
  calls = await standInCli([limit({ status: "rejected" })]);
  vi.stubEnv("STUB_RESULT", JSON.stringify({ type: "result", is_error: true, total_cost_usd: 0, api_error_status: 429, result: "limit" }));
  expect(await callOnce()).toEqual({ status: "failed", costUsd: 0, message: "your Claude plan's usage limit is reached", account: "your Claude plan's usage limit is reached" });
  // Paid extra usage would follow: this call is the last.
  calls = await standInCli([limit({ status: "allowed_warning", overageStatus: "allowed" })]);
  vi.stubEnv("STUB_RESULT", answered);
  expect((await callOnce()).status).toBe("succeeded");
  const near = expect.stringContaining("would be paid extra usage");
  expect(await callOnce()).toMatchObject({ status: "failed", costUsd: 0, message: near, account: near });
  expect(await calls()).toHaveLength(1);
  // It is in use already: what the stopped call used is not known.
  await standInCli([limit({ isUsingOverage: true })]);
  vi.stubEnv("STUB_RESULT", answered);
  const stopped = expect.stringContaining("may have cost a little; turn that off");
  expect(await callOnce()).toMatchObject({ status: "uncertain", costUsd: null, message: stopped, account: stopped });
  // Signed in with something else, or not known: no call.
  for (const [plan, said] of [['{"loggedIn":true,"authMethod":"api_key"}', "not signed in with a Claude subscription"], ["?", "could not be asked"]]) {
    calls = await standInCli();
    vi.stubEnv("STUB_PLAN", plan);
    expect(await callOnce()).toMatchObject({ status: "failed", costUsd: 0, message: expect.stringContaining(said), account: expect.stringContaining(said) });
    expect(await calls()).toEqual([]);
  }
  vi.unstubAllEnvs();
  forgetPlan();
});

it("marks a request Claude would not take and did not charge for as refused, and nothing else", async () => {
  await standInCli();
  const refused: boolean[] = [];
  for (const [status, costUsd] of [[400, 0], [413, 0], [422, 0], [401, 0], [429, 0], [529, 0], [undefined, 0], [400, 0.2]] as const) {
    vi.stubEnv("STUB_RESULT", JSON.stringify({ type: "result", is_error: true, total_cost_usd: costUsd, api_error_status: status }));
    const outcome = await callOnce();
    expect([outcome.status, outcome.costUsd]).toEqual(["failed", costUsd]);
    refused.push(outcome.refused === true);
  }
  // An account out of credit or at its limit is answered as an invalid request, and is no fault of the video.
  for (const result of ["Credit balance is too low", "You have reached your specified API usage limits.", "This organization has been disabled."]) {
    vi.stubEnv("STUB_RESULT", JSON.stringify({ type: "result", is_error: true, total_cost_usd: 0, api_error_status: 400, result }));
    refused.push((await callOnce()).refused === true);
  }
  // Too long for the CLI itself, which sends nothing and gives no status.
  vi.stubEnv("STUB_RESULT", JSON.stringify({ type: "result", is_error: true, total_cost_usd: 0, terminal_reason: "blocking_limit", result: "Prompt is too long" }));
  refused.push((await callOnce()).refused === true);
  vi.unstubAllEnvs();
  expect(refused).toEqual([true, true, true, false, false, false, false, false, false, false, false, true]);
});

// ---------------------------------------------------------------------------

let work: string;
let dataDir: string;
const open: Understandings[] = [];
beforeEach(async () => {
  work = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-understanding-test-")));
  dataDir = path.join(work, "data");
});
afterEach(async () => {
  for (const u of open.splice(0)) {
    u.stop();
    await u.idle();
  }
  await rm(work, { recursive: true, force: true });
});

const registry = () => new MediaRegistry({ dataDir });
const ledger = () => new SceneSpendLedger(registry(), "understanding");
const ok = (value: unknown, costUsd = 0.4): CallOutcome => ({ status: "succeeded", output: JSON.stringify(value), costUsd });
const FREE: CallOutcome = { status: "failed", costUsd: 0, message: "signed out" };
const HUNG: CallOutcome = { status: "uncertain", costUsd: null, message: "the model call timed out" };
const REFUSED: UnderstandingOutcome = { status: "failed", costUsd: 0, message: "refused", refused: true };
const STORY = { synopsis: "It happens.", people: [{ name: "Thom", named: true, notes: [], evidence: "Thom", look: "red scarf", role: "pilot", arc: "" }], threads: [], links: [], relationships: [], themes: [], statements: [], corrections: [] };

/** A model that watches each part as two moments and tells the whole, unless `outcome` says otherwise. */
function model(outcome: (call: number, request: UnderstandingRequest) => UnderstandingOutcome | null | Promise<UnderstandingOutcome | null> = () => null) {
  const calls: string[] = [];
  const caller = async (request: UnderstandingRequest): Promise<UnderstandingOutcome> => {
    const text = request.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
    calls.push(text);
    const said = await outcome(calls.length, request);
    if (said) return said;
    const part = /shots (\d+) to (\d+)\./.exec(text);
    if (!part) return ok(STORY, 0.5);
    const [from, to] = [Number(part[1]), Number(part[2])];
    const middle = Math.floor((from + to) / 2);
    return ok({ moments: [moment(from, middle), moment(middle + 1, to)], people: [{ who: "a pilot", look: "red scarf", known: "not named" }] });
  };
  return { caller, calls };
}

const frames: UnderstandingOptions["frames"] = async (_file, times, _width, dir) => {
  await mkdir(dir, { recursive: true });
  return Promise.all(times.map(async (t, i) => {
    const file = path.join(dir, `f${i}.jpg`);
    await writeFile(file, `frame at ${t}`);
    return file;
  }));
};

function server(caller: UnderstandingOptions["caller"], options: UnderstandingOptions = {}): Understandings {
  const u = new Understandings(registry(), { caller, frames, cuts: async () => [], log: () => undefined, enabled: true, backoff: () => 0, leastMs: 0, ...options });
  open.push(u);
  return u;
}
async function look(u: Understandings, times = 1) {
  for (let i = 0; i < times; i++) {
    u.wake();
    await u.idle();
  }
}
/** An analysed video with its preview copy, which the stand-in for FFmpeg never opens. */
async function film(mediaId: string, shots: Shot[], name?: string): Promise<void> {
  await analysedFilm(dataDir, mediaId, shots);
  if (name) {
    const file = path.join(objectDir(dataDir, mediaId), "record.json");
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf-8")), originalName: name }));
  }
  await writeFile(path.join(objectDir(dataDir, mediaId), "proxy.mp4"), "a preview copy");
}
/** Gives an analysed video another transcript. */
async function says(mediaId: string, sentences: Parameters<typeof transcript>[1]): Promise<void> {
  const file = path.join(objectDir(dataDir, mediaId), "analysis", encodeURIComponent(analyserKey(SUBTITLES)), TRANSCRIPT_FILE);
  await writeFile(file, JSON.stringify({ stream: null, transcript: transcript(mediaId, sentences), none: null }));
}
async function films(shots: Shot[], n: number): Promise<string[]> {
  const ids = Array.from({ length: n }, (_, i) => sceneMediaId(i + 1));
  for (const id of ids) await film(id, shots);
  await filmCollection(dataDir, ids);
  return ids;
}
/** A video of each of these shots in a collection of its own, so that none waits for another, listed in this order. */
async function apart(...shots: Shot[][]): Promise<string[]> {
  const ids = shots.map((_, i) => sceneMediaId(i + 1));
  for (const [i, id] of ids.entries()) {
    await film(id, shots[i]);
    await filmCollection(dataDir, [id], `film-${i + 1}`);
  }
  return ids;
}
const textOf = (request: UnderstandingRequest) => request.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
/** The person lets it go on: each time ends a wait and starts one more round. */
async function goOn(u: Understandings, times: number) {
  for (let i = 0; i < times; i++) {
    await u.resume();
    await u.idle();
  }
}
const waits = { backoff: () => 60_000 };
/** Permissions do not hold back the superuser, so what needs a folder that takes no file is not tried as one. */
const asRoot = process.getuid?.() === 0;
const books = () => path.join(dataDir, "video-media", "understanding");
const finishedFile = (mediaId: string) => path.join(objectDir(dataDir, mediaId), "analysis", encodeURIComponent(analyserKey(understandingIdentity({ transcript: SUBTITLES, shots: SHOTS }))), "understanding.json");
const partsOf = (mediaId: string) => path.join(objectDir(dataDir, mediaId), "analysis", `.understanding-${understandingIdentity({ transcript: SUBTITLES, shots: SHOTS }).version}`);
const understood = async (mediaId: string) => {
  const media = registry();
  return readUnderstanding(media, (await media.get(mediaId))!, (await readAnalysis(media, mediaId))!);
};
const analysisDirs = (mediaId: string) => readdir(path.join(objectDir(dataDir, mediaId), "analysis"));

describe("understanding every collected video", () => {
  it("watches each once, keeps a picture of every moment, and never asks again", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    const { caller, calls } = model();
    const u = server(caller);
    await look(u);
    expect([u.of(a), u.of(b), calls.length]).toEqual([{ state: "understood", moments: 2 }, { state: "understood", moments: 2 }, 4]);
    const got = (await understood(a))!;
    expect(got.moments.map((m) => [m.id, m.startUs, m.endUs])).toEqual([["m0001", 0, 8 * S], ["m0002", 8 * S, 16 * S]]);
    const media = registry();
    expect(await readFile(picturePath(media, (await media.get(a))!, got.by, "m0002-1"), "utf-8")).toBe(`frame at ${got.moments[1].pictures[0].atUs}`);
    expect((await analysisDirs(a)).filter((n) => n.startsWith("."))).toEqual([]);
    expect(await ledger().spentUsd()).toBeCloseTo(1.8);
    const later = model();
    await look(server(later.caller), 2);
    expect(later.calls).toHaveLength(0);
  });

  it("tells a video who the ones before it established", async () => {
    const [first] = await films(SHOTS_A, 2);
    const { caller, calls } = model();
    await look(server(caller));
    const told = calls.filter((c) => c.includes("- Thom: red scarf (pilot)"));
    expect(told).toHaveLength(2);
    expect((await understood(first))!.story.people[0].name).toBe("Thom");
  });

  it("goes on after a stop from the last part it finished", async () => {
    const [a] = await films(numbered(600), 1);
    const first = model((call) => (call === 3 ? { status: "cancelled", costUsd: null, message: "stopped" } : null));
    const u = server(first.caller);
    u.wake();
    while (first.calls.length < 3) await new Promise((r) => setTimeout(r, 5));
    u.stop();
    await u.idle();
    expect(await understood(a)).toBeNull();
    const kept = (await analysisDirs(a)).find((n) => n.startsWith(".understanding-"))!;
    const parts = (await readdir(path.join(objectDir(dataDir, a), "analysis", kept))).filter((n) => /^part-.*json$/.test(n));
    expect(parts).toHaveLength(2);
    const second = model();
    const leads: number[] = [];
    await look(server(second.caller, { frames: async (file, times, width, dir, signal, sinceUs) => (width === 504 && leads.push(times[0] - sinceUs), frames!(file, times, width, dir, signal, sinceUs)) }));
    expect(second.calls.some((c) => c.includes("shots 1 to"))).toBe(false);
    // Read from where each part's first shot starts: its first picture is the middle of that shot.
    expect(leads).toEqual([1 * S, 1 * S]);
    expect(momentsFit((await understood(a))!.moments, (await understood(a))!.shots)).toBe(true);
  });

  it("does not ask for the whole again when only its pictures could not be made", async () => {
    const [a] = await films(SHOTS_A, 1);
    const { caller, calls } = model();
    let broken = true;
    const u = server(caller, { backoff: () => 60_000, frames: async (...args) => (args[2] === 640 && broken ? Promise.reject(new Error("full")) : frames!(...args)) });
    await look(u);
    expect([u.of(a).state, calls.length]).toEqual(["pending", 2]);
    broken = false;
    await u.resume();
    await u.idle();
    expect([u.of(a).state, calls.length]).toEqual(["understood", 2]);
  });

  it.each([
    ["cost nothing", FREE],
    ["gave no cost, as a hung one does not", HUNG],
  ])("holds a call that %s against no video, and waits at once before asking anything again", async (_, outcome) => {
    const ids = await films(SHOTS_A, 3);
    const { caller, calls } = model(() => outcome);
    const u = server(caller, { backoff: () => 60_000 });
    await look(u, 3);
    expect(calls).toHaveLength(1);
    // A call of unknown cost still counts at what it may have cost.
    expect(await ledger().spentUsd()).toBe(outcome.costUsd ?? 3);
    expect(u.trouble()?.message).toContain("signed in");
    expect(ids.map((id) => u.of(id).state)).toEqual(["pending", "pending", "pending"]);
  });

  it.each([
    ["not made", { ...FREE, account: "the plan did not carry it" }],
    ["stopped on its way", { ...HUNG, account: "the plan did not carry it" }],
  ])("tells the person why a call was %s when it was about their plan", async (_, outcome) => {
    await films(SHOTS_A, 1);
    const { caller, calls } = model(() => outcome);
    const u = server(caller, { backoff: () => 60_000 });
    await look(u);
    expect([calls.length, u.trouble()?.message]).toEqual([1, "the plan did not carry it"]);
  });

  it("asks a bounded number of times about one part, goes on with the others, and starts over when the person asks", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    let bad = true;
    const { caller, calls } = model((_, request) => (bad && request.content.length > 1 && !JSON.stringify(request.content).includes("- Thom") ? ok({ moments: [] }, 0.2) : null));
    // The first film has nobody known to it, so only it is answered badly once the second is done.
    const u = server(caller, { lanes: 1 });
    await look(u, 8);
    const states = [u.of(a).state, u.of(b).state];
    expect(states).toContain("attention");
    const asked = calls.length;
    await look(u, 3);
    expect(calls).toHaveLength(asked);
    expect((await ledger().entries()).filter((e) => e.mediaId === a && e.outcome === "failed").length).toBeLessThanOrEqual(MAX_CALLS);
    bad = false;
    u.retry([a, b]);
    await u.idle();
    expect([u.of(a).state, u.of(b).state]).toEqual(["understood", "understood"]);
  });

  it("stays paused across restarts, keeping the part in hand, until the person resumes it", async () => {
    const [a] = await films(numbered(600), 1);
    let u: Understandings | null = null;
    const { caller, calls } = model(async (call) => {
      if (call === 1) await u!.pause();
      return null;
    });
    u = server(caller);
    await look(u, 2);
    expect([calls.length, u.of(a).state]).toEqual([1, "pending"]);
    const next = server(caller);
    await look(next, 2);
    expect(calls).toHaveLength(1);
    await next.resume();
    await next.idle();
    expect(next.of(a).state).toBe("understood");
    expect(calls.filter((c) => c.includes("shots 1 to"))).toHaveLength(1);
  });

  it("makes no call for a folder the person paused, for a server where it is off, or without a transcript", async () => {
    const [a] = await films(SHOTS_A, 1);
    const { caller, calls } = model();
    await look(server(caller, { held: async () => new Set([a]) }));
    await look(server(caller, { enabled: false }));
    await rename(path.join(objectDir(dataDir, a), "analysis", encodeURIComponent(analyserKey(SUBTITLES))), path.join(work, "away"));
    const u = server(caller);
    await look(u);
    expect([calls.length, u.of(a).state]).toEqual([0, "waiting"]);
  });

  it("keeps an understanding made from an earlier transcript, and makes a new one only for other shots", async () => {
    const [a] = await films(SHOTS_A, 1);
    await look(server(model().caller));
    const analysis = path.join(objectDir(dataDir, a), "analysis");
    await rename(path.join(analysis, encodeURIComponent(analyserKey(SUBTITLES))), path.join(analysis, encodeURIComponent(`${SUBTITLES.id}@9`)));
    const same = model();
    await look(server(same.caller));
    expect([same.calls.length, (await understood(a))?.by]).toEqual([0, understandingIdentity({ transcript: SUBTITLES, shots: SHOTS })]);
    await writeFile(path.join(analysis, encodeURIComponent(analyserKey(SHOTS)), SHOTS_FILE), JSON.stringify({ threshold: 0.3, shots: shotsOf(6, 10) }));
    expect(await understood(a)).toBeNull();
  });
});

describe("what one viewing keeps (#539)", () => {
  it("watches by the cuts the stored shots miss, found once and kept, and leaves the stored shots as they are", async () => {
    const [a] = await films(SHOTS_A, 1);
    const storedFile = path.join(objectDir(dataDir, a), "analysis", encodeURIComponent(analyserKey(SHOTS)), SHOTS_FILE);
    const before = await readFile(storedFile, "utf-8");
    let found = 0;
    const cuts = async () => (found++, [2 * S, 8.1 * S, 13 * S]);
    const first = model((call) => (call === 2 ? FREE : null));
    await look(server(first.caller, { ...waits, cuts }));
    expect(first.calls[0]).toContain("[Shot 2, 0:02.0-0:04.0]");
    const { caller, calls } = model();
    await look(server(caller, { cuts }));
    // Neither the cuts nor the part is made again.
    expect([found, calls.length]).toEqual([1, 1]);
    const got = (await understood(a))!;
    expect(got.shots.map((s) => s.startUs / S)).toEqual([0, 2, 4, 8, 12, 13]);
    expect(got.moments.map((m) => [m.firstShotId, m.lastShotId, m.startUs, m.endUs])).toEqual([["v00001", "v00003", 0, 8 * S], ["v00004", "v00006", 8 * S, 16 * S]]);
    expect(await readFile(storedFile, "utf-8")).toBe(before);
  });

  it("asks again for a part whose shot numbers are not those of the shots any more", async () => {
    const [a] = await films(SHOTS_A, 1);
    await look(server(model((call) => (call === 2 ? FREE : null)).caller, waits));
    await writeFile(path.join(partsOf(a), "shots.json"), "damaged");
    const { caller, calls } = model();
    await look(server(caller, { cuts: async () => [14 * S] }));
    expect(calls.filter((c) => c.includes("shots 1 to 5."))).toHaveLength(1);
    expect((await understood(a))!.shots).toHaveLength(5);
  });

  it("keeps each part's answer as it was given, who says what, and a picture of every face and of every picture named", async () => {
    const [a] = await films(SHOTS_A, 1);
    const people = [{ who: "a pilot", basis: "unknown" }];
    const pictures = [2, 1].map((shot) => ({ shot, shows: `shot ${shot}`, use: ["cutaway"] }));
    const answer = `Here it is:\n${JSON.stringify({ moments: [moment(1, 2, { people, pictures, said: ["1-2 1"] }), moment(3, 4)], people: [{ who: "a pilot", self: false, look: "", known: "", face: { shot: 4, picture: 2 } }] })}`;
    const times: number[][] = [];
    const { caller } = model((call) => (call === 1 ? { status: "succeeded", output: answer, costUsd: 0.4 } : ok({ ...STORY, people: [{ name: "a stranger", named: false, notes: [] }, { ...STORY.people[0], notes: [1] }], statements: [{ lines: [2], who: "Thom", to: "", kind: "decision", serious: true, says: "They must go." }] })));
    await look(server(caller, { frames: async (...args) => (args[2] === 640 && times.push([...args[1]]), frames!(...args)) }));
    // Frames are read in one pass, so their times are given in order, though pictures are kept best first.
    expect(times).toEqual([[1, 5, 9, 15].map((s) => s * S)]);
    const got = (await understood(a))!;
    expect(got.moments[0].said.map((s) => [s.by, s.sure, s.wordIds.length])).toEqual([["Thom", true, 4], ["Thom", true, 6]]);
    expect(got.story.statements).toMatchObject([{ who: "Thom", to: null, sure: true, moments: ["m0001"] }]);
    const dir = path.dirname(finishedFile(a));
    expect(await readFile(path.join(dir, "part-0.txt"), "utf-8")).toBe(answer);
    expect((await readdir(path.join(dir, "pictures"))).sort()).toEqual(["m0001-1.jpg", "m0001-2.jpg", "m0002-1.jpg", "p2.jpg"]);
    const at = (name: string) => readFile(path.join(dir, "pictures", `${name}.jpg`), "utf-8");
    expect([await at("m0001-1"), await at("m0001-2"), await at("p2")]).toEqual([5, 1, 15].map((s) => `frame at ${s * S}`));
  });

  it("asks in the next part for what an answer left out, so that nothing is unwatched, in a bounded number of parts", async () => {
    const shots = numbered(600);
    const [a] = await films(shots, 1);
    // Every answer stops just past half of what it was shown.
    const { caller, calls } = model((_, request) => {
      const part = /shots (\d+) to (\d+)\./.exec(textOf(request));
      if (!part) return null;
      const [from, to] = [Number(part[1]), Number(part[2])];
      return ok({ moments: [moment(from, from + Math.ceil((to - from + 1) / 2) - 1)] });
    });
    await look(server(caller));
    const asked = calls.flatMap((c) => [...c.matchAll(/shots (\d+) to (\d+)\./g)].map((m) => [Number(m[1]), Number(m[2])]));
    expect(asked.slice(0, 3)).toEqual([[1, 240], [121, 360], [241, 480]]);
    // Two full parts of 240 and one of 120, each behind after at most nine.
    expect(asked.length).toBeLessThanOrEqual(3 * 9);
    // Each moment is what an answer said of those very shots, but for a few at the very end.
    const { moments } = (await understood(a))!;
    expect(moments.slice(0, -1).map((m) => m.seen)).toEqual(moments.slice(0, -1).map((m) => `Shots ${m.startUs / (2 * S) + 1} to ${m.endUs / (2 * S)}.`));
    expect(moments.at(-1)!.endUs).toBe(1_200 * S);
  });

  it("keeps the text of answers that could not be used, a few and no more of each than one can hold, and never takes one for a part", async () => {
    const [a] = await films(SHOTS_A, 1);
    let calls = 0;
    let bad = true;
    const { caller } = model(() => (bad ? { status: "succeeded", output: `answer ${++calls} ${"x".repeat(300 * 1024)}`, costUsd: 0.4 } : null));
    const u = server(caller);
    await look(u, 5);
    const refused = async () => (await readdir(partsOf(a))).filter((n) => n.includes("refused")).sort();
    const texts = async () => Promise.all((await refused()).map(async (n) => (await readFile(path.join(partsOf(a), n), "utf-8")).slice(0, 8)));
    expect([calls, await refused(), await texts()]).toEqual([MAX_CALLS, [1, 2, 3].map((n) => `part-0.refused-${n}.txt`), ["answer 1", "answer 2", "answer 3"]]);
    expect((await readFile(path.join(partsOf(a), "part-0.refused-1.txt"))).length).toBe(256 * 1024);
    // Asked for again by the person: the newest take the place of the oldest.
    u.retry([a]);
    await u.idle();
    expect([calls, await refused(), await texts()]).toEqual([2 * MAX_CALLS, [1, 2, 3].map((n) => `part-0.refused-${n}.txt`), ["answer 4", "answer 5", "answer 6"]]);
    bad = false;
    u.retry([a]);
    await u.idle();
    // They stay beside the understanding.
    expect(u.of(a).state).toBe("understood");
    expect((await readdir(path.dirname(finishedFile(a)))).filter((n) => n.includes("refused"))).toHaveLength(3);
  });

  it("asks again only for the part that is damaged, and not for the whole ones after it", async () => {
    const [a] = await films(numbered(600), 1);
    await look(server(model((_, request) => (/shots \d+ to/.test(textOf(request)) ? null : FREE)).caller, waits));
    const kept = (await readdir(partsOf(a))).filter((n) => n.endsWith(".json") && n !== "shots.json");
    expect(kept.length).toBeGreaterThan(2);
    await writeFile(path.join(partsOf(a), "part-0.json"), "damaged");
    const { caller, calls } = model();
    await look(server(caller));
    expect([calls.length, calls[0].includes("shots 1 to 240."), (await understood(a))!.moments.at(-1)!.endUs]).toEqual([2, true, 1_200 * S]);
  });

  it("keeps one answer, the surer, for a line that crosses the cut between two parts", async () => {
    const shots = numbered(600);
    const [a] = await films(shots, 1);
    // The second part starts at the 121st shot, half a second into the line.
    await says(a, [{ at: 239.5 * S, words: ["Look", "out,", "Celia!"] }]);
    const { caller, calls } = model((_, request) => {
      const part = /shots (\d+) to (\d+)\./.exec(textOf(request));
      if (!part || !textOf(request).includes("Line 1,")) return null;
      const [from, to] = [Number(part[1]), Number(part[2])];
      const middle = Math.floor((from + to) / 2);
      return ok({ moments: [moment(from, middle, { said: [from === 1 ? "1 a guard ?" : "1 a pilot"] }), moment(middle + 1, to)] });
    });
    await look(server(caller));
    expect(calls.filter((c) => c.includes("Line 1, at 3:59.5: Look out, Celia!"))).toHaveLength(2);
    expect((await understood(a))!.moments.flatMap((m) => m.said.map((s) => [m.id, s.by, s.sure]))).toEqual([["m0002", "a pilot", true]]);
    expect(calls.at(-1)).toContain("Everything said:\n1 [3:59.5] a pilot: Look out, Celia!");
  });

  it("makes the pictures of a long video some at a time, each time from the shot of the first", async () => {
    const [a] = await films(numbered(LAST_FRAMES), 1);
    const { caller } = model((call) => (call === 1 ? ok({ moments: Array.from({ length: LAST_FRAMES }, (_, i) => moment(i + 1, i + 1)) }) : null));
    const made: [number, number][] = [];
    await look(server(caller, { frames: async (...args) => (args[2] === 640 && made.push([args[1].length, args[5]]), frames!(...args)) }));
    expect(made).toEqual([[PART_FRAMES, 0], [LAST_FRAMES - PART_FRAMES, PART_FRAMES * 2 * S]]);
    expect((await understood(a))!.moments).toHaveLength(LAST_FRAMES);
  });
});

describe("the order videos are watched in (#539)", () => {
  /** A collection of videos with these file names, each of which says its place in the list and has one person, "Person n", and a "Host n" who appears as themselves. */
  async function series(...names: string[]): Promise<string[]> {
    const ids = names.map((_, i) => sceneMediaId(i + 1));
    for (const [i, id] of ids.entries()) {
      await film(id, SHOTS_A, names[i]);
      await says(id, [{ at: S, words: [`reel-${i}`] }]);
    }
    await filmCollection(dataDir, ids);
    return ids;
  }
  const reel = (text: string) => Number(/reel-(\d+)/.exec(text)![1]);
  const isPart = (text: string) => /shots \d+ to \d+\./.test(text);
  /** Who a part was told of, by number, in the order given. */
  const toldIn = (text: string) => [...text.matchAll(/^- ((?:Person|Host) \d+):/gm)].map((m) => m[1]);
  function crew(during: (request: UnderstandingRequest) => Promise<void> | void = () => undefined) {
    return model(async (_, request) => {
      await during(request);
      const text = textOf(request);
      if (isPart(text)) return ok({ moments: [moment(1, 4)], people: [{ who: `Host ${reel(text)}`, self: true, look: "", known: "a caption" }] });
      return ok({ ...STORY, people: ["Person", "Host"].map((who) => ({ ...STORY.people[0], name: `${who} ${reel(text)}` })) });
    });
  }

  it("goes by season and episode, then by name, and tells any video only of characters from episodes", async () => {
    const ids = await series("Making Of 10.mkv", "Harbour S02E01 Ebb.mkv", "Making Of 2.mkv", "Harbour 1x02 Tide.mkv", "Harbour.S01E10.Fog.mkv", "Harbour s01e01.mkv");
    const { caller, calls } = crew();
    const u = server(caller, { lanes: 1 });
    await look(u);
    expect(ids.map((id) => u.of(id).state)).toEqual(ids.map(() => "understood"));
    const parts = calls.filter(isPart);
    expect(parts.map(reel)).toEqual([5, 3, 4, 1, 2, 0]);
    // The nearest first, and nobody who appears as themselves.
    expect(parts.map(toldIn)).toEqual([[], ["Person 5"], ["Person 3", "Person 5"], ["Person 4", "Person 3", "Person 5"], ["Person 1", "Person 4", "Person 3", "Person 5"], ["Person 1", "Person 4", "Person 3", "Person 5"]]);
  });

  it("tells a video of a collection without episodes of the ones before it", async () => {
    await series("Making Of 1.mkv", "Making Of 2.mkv", "Making Of 3.mkv");
    const { caller, calls } = crew();
    await look(server(caller, { lanes: 1 }));
    expect(calls.filter(isPart).map(toldIn)).toEqual([[], ["Person 0"], ["Person 1", "Person 0"]]);
  });

  it("tells an episode added late of the episodes around it, the one before it first, and never of the other films", async () => {
    const ids = await series("Harbour S01E02.mkv", "Making Of.mkv", "Harbour S01E01.mkv", "Harbour S01E03.mkv", "Harbour S01E04.mkv");
    // The second episode has no preview copy yet.
    const proxy = path.join(objectDir(dataDir, ids[0]), "proxy.mp4");
    await rm(proxy);
    const { caller, calls } = crew();
    const u = server(caller, { lanes: 1 });
    await look(u);
    await writeFile(proxy, "a preview copy");
    u.wake(ids[0]);
    await u.idle();
    const last = calls.filter(isPart).at(-1)!;
    expect([reel(last), toldIn(last)]).toEqual([0, ["Person 2", "Person 3", "Person 4"]]);
  });

  it("watches the first three episodes one by one, or all of fewer, and then two videos at once", async () => {
    for (const [episodes, others] of [[2, 3], [4, 1]]) {
      const ids = await series(...Array.from({ length: others }, (_, i) => `Making Of ${i}.mkv`), ...Array.from({ length: episodes }, (_, i) => `Harbour S01E0${i + 1}.mkv`));
      let under = 0;
      /** The most videos under way while each was watched, by its place in the order. */
      const together: number[] = [];
      const started: number[] = [];
      const { caller } = crew(async (request) => {
        if (!isPart(textOf(request))) return;
        const place = started.push(reel(textOf(request))) - 1;
        under++;
        for (let i = 0; i < 20 && under < 2; i++) await new Promise((r) => setTimeout(r, 5));
        together[place] = under;
        await new Promise((r) => setTimeout(r, 5));
        under--;
      });
      const u = server(caller);
      await look(u);
      expect(ids.every((id) => u.of(id).state === "understood")).toBe(true);
      const alone = Math.min(3, episodes);
      expect(together.slice(0, alone)).toEqual(Array.from({ length: alone }, () => 1));
      expect(together.slice(alone, alone + 2)).toEqual([2, 2]);
      u.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe("what goes wrong around a paid call", () => {
  it("leaves a video in hand alone when it is woken, so that no other lane buys it again", async () => {
    const ids = await apart(SHOTS_A, shotsOf(4, 4), shotsOf(4, 4, 4));
    let u: Understandings | null = null;
    let started!: () => void;
    let release!: () => void;
    const underWay = new Promise<void>((r) => (started = r));
    const released = new Promise<void>((r) => (release = r));
    let first = true;
    const { caller, calls } = model(async (_, request) => {
      if (textOf(request).includes("shots 1 to 4.")) {
        // A second ask for the first video's part is another lane on it.
        if (!first) release();
        else {
          first = false;
          u!.wake(ids[0]);
          started();
          await released;
        }
      } else if (textOf(request).includes("shots 1 to 2.")) await underWay;
      // The lane the second video left went to the third.
      else if (textOf(request).includes("shots 1 to 3.")) release();
      return null;
    });
    u = server(caller);
    await look(u);
    expect(calls.filter((c) => c.includes("shots 1 to 4."))).toHaveLength(1);
    expect(ids.map((id) => u.of(id).state)).toEqual(["understood", "understood", "understood"]);
    expect(await understood(ids[0])).not.toBeNull();
  });

  it.skipIf(asRoot)("pays for nothing while a video's folder takes no file, and for one part at most MAX_CALLS times when answers cannot be kept", async () => {
    const [a] = await films(SHOTS_A, 1);
    const parts = partsOf(a);
    await mkdir(parts, { recursive: true });
    await chmod(parts, 0o500);
    const { caller, calls } = model(async () => (await chmod(parts, 0o500), null));
    const u = server(caller, waits);
    await goOn(u, 4);
    expect([calls.length, u.of(a), await ledger().entries()]).toEqual([0, { state: "attention", message: expect.stringContaining("index folder"), retrying: true }, []]);
    expect(u.trouble()).toBeNull();
    u.stop();
    // Now the folder takes a file until the call is made, and none once the answer is there.
    const next = server(caller, { ...waits, held: async () => (await chmod(parts, 0o700), new Set()) });
    await goOn(next, 8);
    await chmod(parts, 0o700);
    expect([calls.length, next.of(a)]).toEqual([MAX_CALLS, { state: "attention", message: expect.stringContaining("used or kept") }]);
  });

  it.skipIf(asRoot)("does not lose an answer whose call could not be settled", async () => {
    const [a] = await films(SHOTS_A, 1);
    await mkdir(books(), { recursive: true });
    const { caller, calls } = model(async () => (await chmod(books(), 0o500), null));
    const u = server(caller, waits);
    for (let i = 0; i < 3; i++) {
      await chmod(books(), 0o700);
      await goOn(u, 1);
    }
    // One call for the part and one for the whole, each counted at what it may have cost.
    expect([calls.length, u.of(a).state]).toEqual([2, "understood"]);
    expect((await ledger().entries()).map((e) => e.outcome)).toEqual(["uncertain", "uncertain"]);
    expect(await understood(a)).not.toBeNull();
  });

  it("makes no call when it is paused while the pictures are read", async () => {
    const [a] = await films(SHOTS_A, 1);
    const { caller, calls } = model();
    let u: Understandings | null = null;
    u = server(caller, { frames: async (...args) => (await u!.pause(), frames!(...args)) });
    await look(u);
    expect([calls.length, u.of(a).state, await ledger().entries()]).toEqual([0, "pending", []]);
  });

  it("takes a pause mark it cannot read for a pause", async () => {
    const [a] = await films(SHOTS_A, 1);
    await mkdir(path.join(books(), "paused"), { recursive: true });
    const { caller, calls } = model();
    const u = server(caller);
    await look(u);
    expect([await u.paused(), calls.length, u.of(a).state]).toEqual([true, 0, "pending"]);
  });

  it("stops after the call in hand when the video's folder is held, keeping the part", async () => {
    const [a] = await films(numbered(600), 1);
    let held = false;
    const { caller, calls } = model(() => ((held = true), null));
    const u = server(caller, { held: async () => new Set(held ? [a] : []) });
    await look(u);
    expect([calls.length, u.of(a).state]).toEqual([1, "pending"]);
    expect((await readdir(partsOf(a))).sort()).toEqual(["part-0.json", "part-0.txt", "shots.json"]);
  });

  it("stops after the call in hand when the other lane met a wait", async () => {
    const [a, b] = await apart(numbered(600), shotsOf(4, 4));
    let u: Understandings | null = null;
    let started!: () => void;
    const underWay = new Promise<void>((r) => (started = r));
    const { caller, calls } = model(async (_, request) => {
      if (textOf(request).includes("shots 1 to 2.")) {
        await underWay;
        return FREE;
      }
      started();
      while (!u!.trouble()) await new Promise((r) => setTimeout(r, 5));
      return null;
    });
    u = server(caller, waits);
    await look(u);
    expect([calls.length, u.of(a).state, u.of(b).state]).toEqual([2, "pending", "pending"]);
  });

  it("holds its lock until the calls under way have ended, whatever ends the round", async () => {
    const [a] = await films(SHOTS_A, 1);
    const locked: boolean[] = [];
    const { caller } = model(() => (locked.push(existsSync(path.join(books(), "run.lock"))), null));
    let asked = 0;
    // The second question is the loop's own, asked with the video's lane already under way.
    const held = async () => {
      if (++asked === 2) throw new Error("too many open files");
      return new Set<string>();
    };
    const u = server(caller, { held });
    await look(u);
    expect([locked, u.of(a).state]).toEqual([[true, true], "understood"]);
  });

  it("buys nothing for a finished understanding that is damaged, until the person asks again", async () => {
    const [a] = await films(SHOTS_A, 1);
    await look(server(model().caller));
    await writeFile(finishedFile(a), "");
    const { caller, calls } = model();
    const u = server(caller);
    await look(u, 2);
    expect([calls.length, u.of(a)]).toEqual([0, { state: "attention", message: expect.stringContaining("damaged") }]);
    u.retry([a]);
    await u.idle();
    expect([calls.length, u.of(a).state]).toEqual([2, "understood"]);
    expect(await understood(a)).not.toBeNull();
  });

  it("waits, buying nothing, for what was paid for and cannot be read: a finished understanding or a kept part", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    await mkdir(finishedFile(a), { recursive: true });
    await mkdir(path.join(partsOf(b), "part-0.json"), { recursive: true });
    const { caller, calls } = model();
    const u = server(caller, waits);
    await goOn(u, 4);
    const shown = { state: "attention", message: expect.stringContaining("index folder"), retrying: true };
    expect([calls.length, u.of(a), u.of(b), u.trouble()]).toEqual([0, shown, shown, null]);
  });

  it("leaves for the person a video without its preview copy, holding nothing up", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    const proxy = path.join(objectDir(dataDir, a), "proxy.mp4");
    const preview = await readFile(proxy);
    await rm(proxy);
    const u = server(model().caller);
    await look(u);
    expect([u.of(a), u.of(b).state, u.trouble()]).toEqual([{ state: "attention", message: "its preview copy is missing" }, "understood", null]);
    // Made after all, by a later try: it is watched without being asked for.
    await writeFile(proxy, preview);
    u.wake(a);
    await u.idle();
    expect(u.of(a).state).toBe("understood");
  });

  it.each([
    ["pictures", "its pictures could not be made"],
    ["cuts", "its pictures could not be made"],
    ["folder", "its index folder cannot be read or written"],
    ["refusal", "Claude refused its pictures or words"],
  ])("keeps one video's own trouble to itself, shows it, and goes on trying it until it heals: %s", async (kind, why) => {
    const [bad, second, third, elsewhere] = [1, 2, 3, 4].map(sceneMediaId);
    await film(bad, shotsOf(4, 4));
    for (const id of [second, third, elsewhere]) await film(id, SHOTS_A);
    await filmCollection(dataDir, [bad, second, third]);
    await filmCollection(dataDir, [elsewhere], "film-2");
    let broken = true;
    // Something stands where its parts folder goes.
    if (kind === "folder") await writeFile(partsOf(bad), "in the way");
    const { caller } = model((_, request) => (broken && kind === "refusal" && textOf(request).includes("shots 1 to 2.") ? REFUSED : null));
    const events: string[] = [];
    const counts: number[] = [];
    const u = server(caller, {
      log: (event) => events.push(event),
      backoff: (n) => (counts.push(n), 50),
      cuts: async (file) => (broken && kind === "cuts" && file.includes(bad) ? Promise.reject(new Error("no FFmpeg")) : []),
      frames: async (file, ...rest) => (broken && kind === "pictures" && file.includes(bad) ? Promise.reject(new Error("no FFmpeg")) : frames!(file, ...rest)),
    });
    await look(u);
    expect([second, third, elsewhere].map((id) => u.of(id).state)).toEqual(["understood", "understood", "understood"]);
    const soon = { timeout: 4_000, interval: 5 };
    await vi.waitFor(() => expect(counts.length).toBeGreaterThanOrEqual(5), soon);
    await vi.waitFor(() => expect(u.of(bad)).toEqual({ state: "attention", message: expect.stringContaining(why), retrying: true }), soon);
    // Tried again and again, its wait grew by its own count, and nothing else was ever made to wait, however often it failed.
    expect([counts.slice(0, 5), u.trouble(), events.includes("understanding_waiting")]).toEqual([[1, 2, 3, 4, 5], null, false]);
    broken = false;
    if (kind === "folder") await rm(partsOf(bad));
    // Nobody presses anything.
    await vi.waitFor(() => expect(u.of(bad).state).toBe("understood"), soon);
  });

  it.each([
    ["refused", REFUSED],
    ["answered at no cost every time", FREE],
  ])("lets no first video that is %s starve the others after a usage limit", async (_, always) => {
    const [, b, c] = await apart(shotsOf(4, 4), SHOTS_A, SHOTS_A);
    let limit = true;
    const { caller } = model((_, request) => (textOf(request).includes("shots 1 to 2.") ? always : limit ? FREE : null));
    const u = server(caller, { ...waits, lanes: 1 });
    await goOn(u, 3);
    limit = false;
    await goOn(u, 3);
    expect([u.of(b).state, u.of(c).state]).toEqual(["understood", "understood"]);
  });

  it("makes everything wait when Claude refuses one video after another, rather than trying every one", async () => {
    await films(SHOTS_A, 5);
    const { caller, calls } = model(() => REFUSED);
    const u = server(caller, waits);
    await look(u);
    expect([calls.length, u.trouble()?.message]).toEqual([3, expect.stringContaining("Claude refused the last requests")]);
  });

  it("lets videos Claude keeps refusing make everything wait once, not again at every try", async () => {
    const [a, b, c, healthy] = await apart(shotsOf(4, 4), shotsOf(4, 4), shotsOf(4, 4), SHOTS_A);
    const tries: number[] = [];
    let waitings = 0;
    const { caller } = model((_, request) => (textOf(request).includes("shots 1 to 2.") ? (tries.push(1), REFUSED) : null));
    const u = server(caller, { lanes: 1, backoff: () => 20, log: (event) => void (event === "understanding_waiting" && waitings++) });
    u.wake();
    await vi.waitFor(() => expect(tries.length).toBeGreaterThanOrEqual(15), { timeout: 20_000, interval: 5 });
    expect([waitings, u.of(healthy).state]).toEqual([1, "understood"]);
    expect([a, b, c].map((id) => u.of(id).state)).not.toContain("understood");
  });

  it("goes on after a wait that ends while the lane is being put away", async () => {
    const [a] = await films(SHOTS_A, 1);
    const { caller } = model((call) => (call <= 25 ? FREE : null));
    const u = server(caller, { backoff: () => 2 });
    u.wake();
    await vi.waitFor(() => expect(u.of(a).state).toBe("understood"), { timeout: 20_000, interval: 5 });
  });

  it("says why a video waits only while it waits", async () => {
    const [a] = await films(SHOTS_A, 1);
    const u = server(model().caller, { ...waits, frames: async () => Promise.reject(new Error("no FFmpeg")) });
    await goOn(u, 3);
    expect(u.of(a).state).toBe("attention");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    try {
      expect(u.of(a)).toEqual({ state: "pending" });
    } finally {
      clock.mockRestore();
    }
  });

  it("takes two lanes that meet the same outage for one", async () => {
    await apart(SHOTS_A, SHOTS_A);
    const counts: number[] = [];
    let both!: () => void;
    const underWay = new Promise<void>((r) => (both = r));
    const { caller } = model(async (call) => {
      if (call === 2) both();
      await underWay;
      return FREE;
    });
    await look(server(caller, { backoff: (n) => (counts.push(n), 60_000) }));
    expect(counts).toEqual([1, 1]);
  });

  it("gives a lane its next video when a wait is over, without waiting for the other lane to end", async () => {
    const [long, , c] = await apart(numbered(7), shotsOf(4, 4), SHOTS_A);
    let over!: () => void;
    const end = new Promise<void>((r) => (over = r));
    let failed = false;
    const { caller } = model(async (_, request) => {
      const text = textOf(request);
      if (text.includes("shots 1 to 7.")) await end;
      return text.includes("shots 1 to 2.") && !failed ? ((failed = true), FREE) : null;
    });
    const u = server(caller, { backoff: () => 30, recheckMs: 20 });
    u.wake();
    await vi.waitFor(() => expect(u.of(c).state).toBe("understood"), { timeout: 4_000, interval: 5 });
    expect(u.of(long).state).toBe("running");
    over();
    await u.idle();
  });

  it.skipIf(asRoot)("makes no pictures for a folder that takes no file", async () => {
    const [a] = await films(SHOTS_A, 1);
    await mkdir(partsOf(a), { recursive: true });
    await chmod(partsOf(a), 0o500);
    let made = 0;
    const u = server(model().caller, { ...waits, frames: async (...args) => (made++, frames!(...args)) });
    await look(u);
    await chmod(partsOf(a), 0o700);
    expect([made, u.of(a).state]).toEqual([0, "pending"]);
  });

  it("asks Try now to start a shown video's count and wait over", async () => {
    const [a] = await films(SHOTS_A, 1);
    let broken = true;
    let tries = 0;
    const u = server(model().caller, { ...waits, frames: async (...args) => (tries++, broken ? Promise.reject(new Error("no FFmpeg")) : frames!(...args)) });
    await goOn(u, 3);
    expect([tries, u.of(a).state]).toEqual([3, "attention"]);
    u.retry([a]);
    await u.idle();
    // Tried at once, and failed once since: waiting again, and no longer shown.
    expect([tries, u.of(a)]).toEqual([4, { state: "pending" }]);
    broken = false;
    await goOn(u, 1);
    expect(u.of(a).state).toBe("understood");
  });

  it("never sets a video aside for calls that failed, however many outages it meets with others answered between", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    let answers = 0;
    const { caller } = model(() => (answers-- > 0 ? null : FREE));
    const u = server(caller, { ...waits, lanes: 1 });
    await goOn(u, 8);
    // Claude is back long enough for a video added since, then gone again.
    const c = sceneMediaId(3);
    await film(c, SHOTS_A);
    await filmCollection(dataDir, [c], "film-2");
    answers = 2;
    await goOn(u, 1);
    expect(u.of(c).state).toBe("understood");
    await goOn(u, 8);
    expect([u.of(a).state, u.of(b).state]).toEqual(["pending", "pending"]);
    answers = Infinity;
    await goOn(u, 1);
    expect([u.of(a).state, u.of(b).state]).toEqual(["understood", "understood"]);
  });

  it("never sets a video aside for good for a drive that goes away while its pictures are read", async () => {
    const [a, b] = await films(SHOTS_A, 2);
    const preview = path.join(objectDir(dataDir, a), "proxy.mp4");
    let away = true;
    const u = server(model().caller, {
      ...waits,
      lanes: 1,
      // It goes once the preview copy was found: no picture is made and the copy cannot be read.
      frames: async (file, ...rest) => (away && file.includes(a) ? (await rm(preview), Promise.reject(new Error("gone"))) : frames!(file, ...rest)),
    });
    for (let i = 0; i < 6; i++) {
      await goOn(u, 1);
      await writeFile(preview, "a preview copy");
    }
    expect([u.of(a), u.of(b).state, u.trouble()]).toEqual([{ state: "attention", message: expect.stringContaining("index folder"), retrying: true }, "understood", null]);
    away = false;
    await goOn(u, 1);
    expect(u.of(a).state).toBe("understood");
  });

  it("asks about a short opening followed by long takes in parts the CLI takes", async () => {
    const shots = shotsOf(...Array.from({ length: 30 }, () => 4), ...Array.from({ length: 5 }, () => 600));
    const [a] = await films(shots, 1);
    const pictures: number[] = [];
    const { caller } = model((_, request) => (pictures.push(request.content.filter((c) => c.type === "image").length), null));
    const u = server(caller);
    await look(u);
    expect(Math.max(...pictures)).toBeLessThanOrEqual(LAST_FRAMES);
    expect(u.of(a).state).toBe("understood");
    expect(understandingFits((await understood(a))!, shots)).toBe(true);
  });

  it.each([
    ["for everything", FREE],
    ["of one video", REFUSED],
  ])("does not look again and again when a wait %s runs out while it is paused", async (_, outcome) => {
    await films(SHOTS_A, 1);
    let u: Understandings | null = null;
    const { caller } = model(async () => (await u!.pause(), outcome));
    u = server(caller, { backoff: () => 50 });
    await look(u);
    const reads = vi.spyOn(CollectionStore.prototype, "list");
    await new Promise((r) => setTimeout(r, 300));
    const looks = reads.mock.calls.length;
    reads.mockRestore();
    // At most the one look as the wait ends, and a wait that ran out is not reported.
    expect(looks).toBeLessThanOrEqual(1);
    expect(u!.trouble()).toBeNull();
  });

  it.each(["its collections cannot be listed", "its video's analyses are gone"])("does not look again and again after a wait when %s", async (why) => {
    const [a] = await films(SHOTS_A, 1);
    const u = server(model().caller, { backoff: () => 50, frames: async () => Promise.reject(new Error("no FFmpeg")) });
    await look(u);
    const reads = vi.spyOn(CollectionStore.prototype, "list");
    if (why.startsWith("its collections")) reads.mockRejectedValue(new Error("too many open files"));
    else {
      await rename(path.join(objectDir(dataDir, a), "analysis", encodeURIComponent(analyserKey(SUBTITLES))), path.join(work, "away"));
      u.wake(a);
    }
    await new Promise((r) => setTimeout(r, 400));
    const looks = reads.mock.calls.length;
    reads.mockRestore();
    // When it is woken, and as the wait ends, once more if the timer was a little early.
    expect(looks).toBeLessThanOrEqual(3);
  });

  it("never looks again by itself within a second, however short a wait is", async () => {
    await films(SHOTS_A, 1);
    const u = server(model(() => FREE).caller, { backoff: () => 100, leastMs: undefined });
    const reads = vi.spyOn(CollectionStore.prototype, "list");
    await look(u);
    const since = Date.now();
    await vi.waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(1), { timeout: 10_000, interval: 5 });
    reads.mockRestore();
    expect(Date.now() - since).toBeGreaterThanOrEqual(950);
  });

  it("makes no call while another server holds the library's lock", async () => {
    const [a] = await films(SHOTS_A, 1);
    const other = new SceneRunLock(books());
    expect(await other.acquire()).toBe("acquired");
    const { caller, calls } = model();
    const u = server(caller);
    await look(u);
    expect([calls.length, u.of(a).state, u.trouble()?.message]).toEqual([0, "pending", expect.stringContaining("another CreatorBrio")]);
    await other.release();
    await goOn(u, 1);
    expect(u.of(a).state).toBe("understood");
  });

  it("counts a call that a stopped server left unsettled at what it may have cost", async () => {
    const [a] = await films(SHOTS_A, 1);
    const version = understandingIdentity({ transcript: SUBTITLES, shots: SHOTS }).version;
    await ledger().reserve({ at: "2026-12-24T00:00:00.000Z", collectionId: "film", mediaId: a, analyser: `${version}#part-0`, capUsd: 3 });
    await look(server(model().caller));
    expect((await ledger().entries()).map((e) => e.outcome)).toEqual(["uncertain", "summarised", "summarised"]);
    expect(await ledger().spentUsd()).toBeCloseTo(3.9);
  });

  it.skipIf(asRoot)("says so when the folder of its record takes no file at all", async () => {
    await films(SHOTS_A, 1);
    await mkdir(books(), { recursive: true });
    await chmod(books(), 0o500);
    const { caller, calls } = model();
    const u = server(caller, waits);
    await look(u);
    await chmod(books(), 0o700);
    expect([calls.length, u.trouble()?.message]).toEqual([0, expect.stringContaining("record of what this costs")]);
  });

  it.skipIf(asRoot)("makes no call when what it may cost cannot be written down", async () => {
    const [a] = await films(SHOTS_A, 1);
    const { caller, calls } = model();
    const u = server(caller, { ...waits, frames: async (...args) => (await chmod(books(), 0o500), frames!(...args)) });
    await look(u);
    await chmod(books(), 0o700);
    expect([calls.length, u.of(a).state, u.trouble()?.message]).toEqual([0, "pending", expect.stringContaining("record of what this costs")]);
  });
});
