import { describe, expect, it } from "vitest";

// What is measured on the finished file and said of it (#603), on a made-up production whose sound is told by numbers.
import { picturesShown } from "@/lib/video/assistant/watch";
import { JOIN_US, lastFacts, takenBack, wordCut, type LastFileInput } from "@/lib/video/autopilot/last-file";
import { newAutopilotProduction, STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { Production } from "@/types/production";
import type { MediaUnderstanding } from "@/types/understanding";

const S = 1_000_000;
const [FILM, TAKE] = ["a".repeat(64), "c".repeat(64)];

/** A narrated scene cut from one take in two places, a quotation and a moment of film, ten seconds each. */
function video(): Production {
  const base = newAutopilotProduction({ id: "prod-diner", name: "The diner", instruction: "Why it never closes.", brandId: "default", format: "youtube", at: "2026-12-29T10:00:00.000Z", fromCollection: true } as never);
  const scene = (id: string, lines: string[], cut?: object) => ({ id, title: id, scriptLineIds: lines, durationTargetMs: { min: 1, max: 1 }, visual: { layers: [] }, captions: { emphasisWordIds: [] }, ...(cut ? { cut } : {}) });
  const film = (id: string, sceneId: string, start: number, inS: number) => ({ kind: "video", id, sceneId, start: start * 30, duration: 300, source: { mediaId: FILM, inUs: inS * S, outUs: (inS + 10) * S } });
  const voice = (id: string, start: number, seconds: number, inS: number) => ({ kind: "audio", id, sceneId: "s-1", start: start * 30, duration: seconds * 30, source: { mediaId: TAKE, inUs: inS * S, outUs: (inS + seconds) * S }, gainDb: [] });
  return {
    ...base,
    script: { sections: [{ id: "sec", role: "point", lines: [{ id: "l-1", speaker: "narrator", text: "It never closes.", claimIds: [] }, { id: "l-2", speaker: "on-camera", text: "You can keep the light on all night, Ruth.", claimIds: [] }] }] },
    storyboard: { id: "b", status: "draft", structure: null, scenes: [scene("s-1", ["l-1"], { pauses: [{ lineId: "l-1", ms: 500 }] }), scene("s-2", ["l-2"]), scene("s-3", [], { moment: { mediaId: FILM, inUs: 40 * S, outUs: 50 * S } })] },
    timeline: { tracks: [
      { id: STUDIO_TRACKS.footage, kind: "video", clips: [film("s-1-film", "s-1", 0, 0), film("s-2-dialogue", "s-2", 10, 20), film("s-3-moment", "s-3", 20, 40)] },
      // The second piece follows a pause that was taken out, the third goes on where the second ends.
      { id: STUDIO_TRACKS.narration, kind: "audio", clips: [voice("s-1-voice", 0, 3, 0), voice("s-1-voice-2", 3, 3, 4), voice("s-1-voice-3", 6, 3, 7)] },
    ] },
  } as unknown as Production;
}
const LEVEL = Array(60).fill(-20) as number[];
const said = "you can keep the light on all night ruth".split(" ");
const input = (over: Partial<LastFileInput> = {}): LastFileInput => ({ doc: video(), levels: { db: LEVEL, everyS: 0.5 }, take: async () => -70, says: async () => said, watched: [], ...over });
const codes = async (over: Partial<LastFileInput>, only?: ReadonlySet<string>) => (await lastFacts(input(over), only)).facts.map((f) => [f.code, f.sceneId]);

describe("what is measured on the finished file", () => {
  it("says nothing of a video that came out well", async () => {
    expect(await lastFacts(input())).toEqual({ facts: [], unmeasured: [] });
  });

  it("finds a join with the voice on both sides of it, listening only where the take is cut", async () => {
    const asked: number[][] = [];
    const take = async (r: { inUs: number; outUs: number }) => (asked.push([r.inUs, r.outUs]), -25);
    expect((await lastFacts(input({ take }))).facts).toEqual([{ code: "voiced_join", sceneId: "s-1", message: "At 0:03 the narration is joined while the narrator is still speaking." }]);
    expect(asked).toEqual([[3 * S - JOIN_US, 3 * S], [4 * S, 4 * S + JOIN_US]]);
    // A voice on one side only is a sentence that ends or begins there.
    expect(await codes({ take: async (r) => (r.inUs < 3.5 * S ? -25 : -60) })).toEqual([]);
  });

  it("finds the first or the last word of a quotation that is not heard, and is not misled by one heard wrongly", async () => {
    expect((await lastFacts(input({ says: async () => said.slice(0, -1) }))).facts).toEqual([{ code: "word_cut", sceneId: "s-2", message: 'At 0:20 the last word of the quotation, "ruth", is not heard: the cut may have taken it.' }]);
    expect(wordCut("You can keep the light on.", ["can", "keep", "the", "light", "on"])).toEqual({ word: "you", at: "first" });
    expect(wordCut("You can keep the light on.", ["Who", "can", "keep", "the", "light", "on"])).toBeNull();
    expect(wordCut("You can keep the light on.", [])).toBeNull();
    expect(wordCut("Not tonight.", ["tonight"])).toBeNull();
  });

  it("finds a moment without its picture, and a song at full level", async () => {
    const watched = (atUs: number) => [{ mediaId: FILM, moments: [{ startUs: 30 * S, endUs: 48 * S, pictures: [{ atUs }] }] }] as unknown as MediaUnderstanding[];
    expect(await codes({ watched: watched(35 * S) })).toEqual([["picture_missed", "s-3"]]);
    expect(await codes({ watched: watched(45 * S) })).toEqual([]);
    const hearing = { heard: async () => ({ kind: "music" as const, lufs: -14 }), cues: async () => null };
    expect(await codes({ hearing })).toEqual([["song_played", "s-3"]]);
    const quiet = video();
    Object.assign(quiet.timeline.tracks[0].clips[2], { audio: { gainDb: [{ frame: 0, value: -9 }] } });
    expect(await codes({ doc: quiet, hearing })).toEqual([]);
  });

  it("finds a jump in level against what was said before, and lets film by itself be quiet", async () => {
    const levels = (one: number, two: number, three: number) => ({ levels: { db: [one, two, three].flatMap((db) => Array(20).fill(db) as number[]), everyS: 0.5 } });
    expect(await codes(levels(-20, -11, -30))).toEqual([["level_jump", "s-2"]]);
    expect(await codes(levels(-20, -30, -31))).toEqual([["level_jump", "s-2"]]);
    expect(await codes(levels(-20, -20, -12))).toEqual([["level_jump", "s-3"]]);
    expect(await codes(levels(-20, -20, -34))).toEqual([]);
    expect(await codes(levels(-20, -11, -30), new Set(["s-1"]))).toEqual([]);
  });

  it("names what could not be measured, and goes on without it", async () => {
    expect(await lastFacts(input({ levels: null, take: async () => null, says: async () => null }))).toEqual({ facts: [], unmeasured: ["how loud it is", "the joins of its narration", "the ends of its quotations"] });
  });
});

describe("taking back what the last look changed", () => {
  const withPause = (ms: number | null) => {
    const doc = video();
    doc.storyboard!.scenes[0] = { ...doc.storyboard!.scenes[0], cut: ms === null ? undefined : { pauses: [{ lineId: "l-1", ms }] } } as never;
    return doc;
  };
  const scenes = new Set(["s-1", "s-2"]);

  it("gives a scene the plan it had, and only where nobody changed it since", () => {
    const look = { before: withPause(500), after: withPause(1_600) };
    expect(takenBack(withPause(1_600), look, scenes)).toEqual({ ops: [{ op: "editScene", sceneId: "s-1", patch: { cut: { pauses: [{ lineId: "l-1", ms: 500 }] } } }], scenes: ["s-1"] });
    expect(takenBack(withPause(1_600), { ...look, before: withPause(null) }, scenes).ops).toEqual([{ op: "editScene", sceneId: "s-1", patch: { cut: null } }]);
    expect(takenBack(withPause(700), look, scenes)).toEqual({ ops: [], scenes: [] });
    expect(takenBack(withPause(1_600), look, new Set(["s-2"]))).toEqual({ ops: [], scenes: [] });
  });
});

describe("how many pictures a look is shown", () => {
  it("is one every second and a half up to a quarter of an hour and more, and no more than that in a longer video", () => {
    expect([60, 15 * 60, 16 * 60, 30 * 60].map(picturesShown)).toEqual([40, 600, 640, 640]);
  });
});
