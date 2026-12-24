/**
 * Who says what in a watched part (#539): the answer's short strings read over
 * the transcript's own words, and nothing lost by a wrong one but itself.
 */
import { describe, expect, it } from "vitest";

import { sentencesOf } from "@/lib/video/library/scenes";
import { oneAnswerEach, saidIn, wordsSaid, type SaidLine } from "@/lib/video/library/understanding/said";
import { partFromAnswer } from "@/lib/video/library/understanding/watch";
import { S, shotsOf, transcript } from "./helpers/scene-fixtures";

const SENTENCES = sentencesOf(
  transcript("m", [
    { at: 1 * S, words: ["Hand", "me", "the", "rope."] },
    { at: 3 * S, words: ["Not", "on", "Tuesday.", "Why", "not", "then?"] },
    { at: 6 * S, words: ["Don't\u2026", "ask."] },
    { at: 9 * S, words: ["We", "sail", "at", "dawn."] },
    { at: 13 * S, words: ["Aye."] },
  ])
);
const LINES = SENTENCES.map((s, i) => ({ ...s, n: i + 1 }));
const read = wordsSaid(SENTENCES, true);
const TIMES = [0, 4, 8, 12].map((s) => ({ startUs: s * S, endUs: (s + 4) * S }));
const people = [{ who: "Thom", basis: "named" }, { who: "a woman in a grey coat", basis: "unknown" }];
/** What an answer whose moments say these comes to, as "words | by > to", a "?" for doubt. */
const heard = (...said: unknown[][]) => saidIn(TIMES, TIMES.map((_, i) => ({ people, said: said[i] ?? [] })), LINES).map((m) => m.map((s) => `${s.line} ${read(s)} | ${s.by} > ${s.to}${s.sure ? "" : " ?"}`));
/** The same for line 1 alone. */
const first = (said: unknown) => heard([said])[0].find((s) => s.startsWith("1 "))!.split(" | ")[1];

describe("who says a line", () => {
  it("reads runs, people by number, someone only heard, a group and the camera", () => {
    expect(heard(["1-2 1>2"], ["lines 3 a voice on the radio>all"], ["4 2>Viewer"], ["5 1"])).toEqual([
      ["1 Hand me the rope. | Thom > a woman in a grey coat", "2 Not on Tuesday. Why not then? | Thom > a woman in a grey coat"],
      ["3 Don't\u2026 ask. | a voice on the radio > all"],
      ["4 We sail at dawn. | a woman in a grey coat > viewer"],
      ["5 Aye. | Thom > null"],
    ]);
  });

  it.each([
    ["1 1>2 ?", "Thom > a woman in a grey coat ?"],
    ["1 1>2?", "Thom > a woman in a grey coat ?"],
    ["1 1?>2", "Thom > a woman in a grey coat ?"],
    ["1 ?>1", "null > Thom ?"],
    ["1 ?", "null > null ?"],
    ["1 1>?", "Thom > null"],
    ["1 1 > ?", "Thom > null"],
    ["1 Dr. Vale ?", "Dr. Vale > null ?"],
    ["1 7>2", "null > a woman in a grey coat ?"],
    ["1 1,2>2", "null > a woman in a grey coat ?"],
    // Written a little differently.
    ["1 1>2 (?)", "Thom > a woman in a grey coat ?"],
    ["1 1>2 (maybe?)", "Thom > a woman in a grey coat ?"],
    ["1 (?)1>2", "Thom > a woman in a grey coat ?"],
    ["1 1>2 ?!", "Thom > null ?"],
    ["1 1>? ?", "Thom > null ?"],
    ["1 1>(?)", "Thom > null"],
    ["1: 1>2", "Thom > a woman in a grey coat"],
    ["1, 1>2", "Thom > a woman in a grey coat"],
    ["1. P1>p2", "Thom > a woman in a grey coat"],
    ["1 #1>#2", "Thom > a woman in a grey coat"],
    ["1 P1,P2>all", "null > all ?"],
    ["1/2 1>2", "null > a woman in a grey coat ?"],
    ["1 and 2 1>2", "null > null ?"],
    ["1 perhaps Thom>2", "perhaps Thom > a woman in a grey coat ?"],
    ["1 possibly Thom>2", "possibly Thom > a woman in a grey coat ?"],
    ["1 Thom, most likely>2", "Thom, most likely > a woman in a grey coat ?"],
    ["1 unknown>2", "unknown > a woman in a grey coat ?"],
    ["1 might be Thom>2", "might be Thom > a woman in a grey coat ?"],
    ["1 1>apparently the guard", "Thom > apparently the guard ?"],
    // Two answers in one say nothing for certain.
    ["1 1>2 2>1", "Thom > null ?"],
  ])("keeps doubt as doubt, and a number that is nobody as nobody: %s", (said, expected) => expect(first(said)).toBe(expected));

  it("takes a run of any length, and a number of any size, without counting through it", () => {
    const talk = sentencesOf(transcript("m", Array.from({ length: 450 }, (_, i) => ({ at: i * S, words: ["Aye."] })))).map((s, i) => ({ ...s, n: i + 1 }));
    const said = saidIn([{ startUs: 0, endUs: 450 * S }], [{ people, said: ["100000000000000000 1>2", "100000000000000000-100000000000000000000000 2>1", "1-450 1>2"] }], talk)[0];
    expect([said.length, said.every((s) => s.by === "Thom" && s.sure)]).toEqual([450, true]);
  });

  it("splits a line only where both openings are its own words, in order", () => {
    const second = (...said: string[]) => heard(said)[0].filter((s) => s.startsWith("2 "));
    expect(second('2 1>2 "not on tuesday"', "2 2>1 \u201cWhy not then\u201d")).toEqual(["2 Not on Tuesday. | Thom > a woman in a grey coat", "2 Why not then? | a woman in a grey coat > Thom"]);
    // Words before the first opening are nobody's.
    expect(second('2 2>1 "Why not"')).toEqual(["2 Not on Tuesday. | null > null ?", "2 Why not then? | a woman in a grey coat > Thom"]);
    const whole = ["2 Not on Tuesday. Why not then? | Thom > a woman in a grey coat ?"];
    expect(second('2 1>2 "Not on Tuesday"', '2 2>1 "And why not"')).toEqual(whole);
    expect(second('2 1>2 "Not on Tuesday"', "2 2>1")).toEqual(whole);
    expect(second('2 1>2 ""')).toEqual(whole);
    // The same answer twice is one answer; two different ones are doubt.
    expect(second("2 1>2", "2 1>2")).toEqual([whole[0].slice(0, -2)]);
    expect(second("2 1>2", "2 2>1")).toEqual(whole);
  });

  it("gives a line to the moment heard in or the one beside it, and leaves one nobody answers for in doubt where it is heard", () => {
    // Line 4 is heard in the third moment and belongs to the talk of the fourth; the first is too far away for line 5.
    expect(heard(["5 1>2", "9 1>2", "x", null, "1000-2 1>2", "1, 2 1>2"], [], [], ["4 1>2"])).toEqual([
      ["1 Hand me the rope. | null > null ?", "2 Not on Tuesday. Why not then? | null > null ?"],
      ["3 Don't\u2026 ask. | null > null ?"],
      [],
      ["4 We sail at dawn. | Thom > a woman in a grey coat", "5 Aye. | null > null ?"],
    ]);
  });
});

describe("a line in two parts", () => {
  const piece = (line: number, by: string | null, sure: boolean, startUs = 0): SaidLine => ({ line, wordIds: ["w"], startUs, endUs: startUs + 1, by, to: null, sure });

  it("keeps the surer answer, once, in order", () => {
    const got = oneAnswerEach([{ said: [piece(1, null, false), piece(2, "Thom", true, 5)] }, { said: [piece(2, "Celia", false, 5), piece(1, "Celia", false, 2)] }]);
    expect(got.map((m) => m.said.map((s) => [s.line, s.by]))).toEqual([[[2, "Thom"]], [[1, "Celia"]]]);
    expect(oneAnswerEach([{ said: [piece(3, "Thom", true, 9), piece(2, "Thom", true, 1)] }])[0].said.map((s) => s.line)).toEqual([2, 3]);
  });

  it("is not sure of a line that both give to different speakers, each being sure", () => {
    const both = (...by: string[]) => oneAnswerEach(by.map((who) => ({ said: [piece(1, who, true), piece(who === "Celia" ? 2 : 3, who, true)] }))).flatMap((m) => m.said.map((s) => [s.line, s.by, s.sure]));
    expect(both("Thom", "Celia")).toEqual([[1, "Thom", false], [3, "Thom", true], [2, "Celia", true]]);
    expect(both("Thom", "Thom")[0]).toEqual([1, "Thom", true]);
  });

  it("keeps what was said before the cut to a moment that is left to the next part", () => {
    const moment = (firstShot: number, lastShot: number, said: string[]) => ({ firstShot, lastShot, seen: "They talk.", people, said });
    // The third moment is watched again, by a part that is not shown line 3, which ended before it.
    const part = partFromAnswer({ moments: [moment(1, 1, ["1-2 1>2"]), moment(2, 2, []), moment(3, 3, ["3-4 2>1"])] }, shotsOf(4, 4, 4, 4), 0, 3, LINES);
    expect([part.next, part.moments.map((m) => m.said.map((s) => [s.line, s.by]))]).toEqual([2, [[[1, "Thom"], [2, "Thom"]], [[3, "a woman in a grey coat"]]]]);
  });
});

it("reads what was said by its words, or by when it was heard once the transcript is another", () => {
  const said = { ...saidIn(TIMES, [], LINES)[2][0], wordIds: ["w000001"] };
  expect([wordsSaid(SENTENCES, true)(said), wordsSaid(SENTENCES, false)(said)]).toEqual(["Hand", "We sail at dawn."]);
  // Another transcript hears the same words a little earlier or later.
  const heardAt = (shiftUs: number) => wordsSaid(SENTENCES.map((s) => ({ ...s, words: s.words.map((w) => ({ ...w, startUs: w.startUs + shiftUs, endUs: w.endUs + shiftUs })) })), false)(said);
  expect([heardAt(-80_000), heardAt(80_000)]).toEqual(["We sail at dawn.", "We sail at dawn."]);
});
