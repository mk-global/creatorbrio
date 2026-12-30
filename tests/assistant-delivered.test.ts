import { describe, expect, it } from "vitest";

// What a review of a video reads of what was really made of it (#603): the room the film leaves, what is said where it is
// shown, for how long a chosen picture is seen, how a moment sounds, who is named, and what became of earlier changes.
import { deliveredFacts, roomInWords, roomLeft } from "@/lib/video/assistant/delivered";
import { changesGone, oftenCorrected } from "@/lib/video/assistant/lasted";
import type { AssistantTurn } from "@/lib/video/assistant/types";
import { captionFits, changesMeaning, shownWords } from "@/lib/video/autopilot/caption-words";
import { desiredClips } from "@/lib/video/autopilot/materialize";
import type { HistoryStep } from "@/lib/video/production/changes";
import { newAutopilotProduction, STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { Production } from "@/types/production";
import type { MediaUnderstanding } from "@/types/understanding";
import { FOOTAGE } from "./helpers/source-space";
import { STORY } from "./helpers/understanding-fixtures";

const { library, CLIP } = FOOTAGE;
const film = library.analysis(CLIP)!;
const S = 1_000_000;
const TAKE = "c".repeat(64);
const wordOf = (text: string) => film.transcript.words.find((w) => w.text === text)!;

/** One narrated scene of ten words over ten seconds, the film's own words, and a moment of film, each ten seconds long. */
function video(): Production {
  const base = newAutopilotProduction({ id: "prod-light", name: "The lighthouse", instruction: "Why they keep it lit.", brandId: "default", format: "youtube", at: "2026-12-29T10:00:00.000Z", fromCollection: true, voice: { voiceId: "v", engine: "local", model: "m", defaultDirection: { rate: 1 }, lexiconId: null } } as never);
  const scene = (id: string, lines: string[], cut?: object) => ({ id, title: id, scriptLineIds: lines, durationTargetMs: { min: 1, max: 1 }, visual: { layers: [] }, captions: { emphasisWordIds: [] }, ...(cut ? { cut } : {}) });
  const clip = (id: string, sceneId: string, start: number, seconds: number, inUs: number) => ({ kind: "video", id, sceneId, start: start * 30, duration: seconds * 30, source: { mediaId: CLIP, inUs, outUs: inUs + seconds * S } });
  return {
    ...base,
    script: { sections: [{ id: "sec", role: "point", lines: [
      { id: "l-1", speaker: "narrator", text: "Mara keeps the light on.", claimIds: [] },
      { id: "l-2", speaker: "narrator", text: "Theo would rather not know.", claimIds: [] },
      { id: "l-3", speaker: "on-camera", text: "Open the door, Theo.", claimIds: [], spoken: { mediaId: CLIP, fromWordId: wordOf("Open").id, toWordId: wordOf("Theo.").id } },
    ] }] },
    storyboard: { id: "b", status: "draft", structure: null, scenes: [scene("s-1", ["l-1", "l-2"], { footage: [{ lineId: "l-1", source: { mediaId: CLIP, inUs: 0, outUs: 4 * S }, atUs: 1 * S }] }), scene("s-2", ["l-3"], { room: { beforeMs: 1_500, afterMs: 3_000 } }), scene("s-3", [], { moment: { mediaId: CLIP, inUs: 14 * S, outUs: 16 * S } })] },
    timeline: { tracks: [
      // The picture chosen for the first line is seen for two of its five seconds, and the rest is another shot.
      { id: STUDIO_TRACKS.footage, kind: "video", clips: [clip("a", "s-1", 0, 2, 1 * S), clip("b", "s-1", 2, 8, 8 * S), clip("c", "s-2", 10, 2, 12_300_000), clip("d", "s-3", 12, 2, 14 * S)] },
      { id: STUDIO_TRACKS.narration, kind: "audio", clips: [{ kind: "audio", id: "n", sceneId: "s-1", start: 0, duration: 300, source: { mediaId: TAKE, inUs: 0, outUs: 10 * S } }] },
    ] },
  } as unknown as Production;
}
const takes = new Map([[TAKE, "Mara keeps the light on. Theo would rather not know.".split(" ").map((text, i) => ({ text, startUs: i * S, endUs: i * S + 800_000 }))]]);
const watched = [{ mediaId: CLIP, shots: film.shots, moments: [{ said: [{ by: "Mara", to: null, sure: true, wordIds: [], startUs: 12_400_000, endUs: 13_700_000 }] }], story: { ...STORY, people: [{ name: "Mara Quill", named: true }, { name: "Theo Quill", named: true }] } }] as unknown as MediaUnderstanding[];

describe("a moment of film as it is laid out", () => {
  it("plays quietly or silently where that was asked for it, and as it is otherwise", () => {
    const doc = video();
    const source = { mediaId: CLIP, inUs: 14 * S, outUs: 16 * S };
    const gain = (sound?: "quiet" | "off") => {
      const [{ clip }] = desiredClips(doc, doc.storyboard!.scenes[2], "bg", 0, null, { kind: "moment", source, ...(sound ? { sound } : {}) });
      return clip.kind === "video" ? Math.max(...(clip.audio?.gainDb.length ? clip.audio.gainDb : [{ value: 0 }]).map((k) => k.value)) : null;
    };
    expect(gain()).toBe(0);
    expect(gain("quiet")).toBe(-9);
    expect(gain("off")).toBeLessThanOrEqual(-60);
  });
});

describe("the captions of the film's own words", () => {
  it("leave out a word the clip ends at the beginning of", () => {
    const doc = structuredClone(video());
    doc.timeline.tracks.push({ id: STUDIO_TRACKS.captions, kind: "graphics", clips: [] } as never);
    const said = [["Open", 0], ["the", 400_000], ["door,", 700_000], ["Theo.", 1_100_000], ["I", 1_960_000]] as const;
    const words = said.map(([text, at]) => ({ text, startUs: 12 * S + at, endUs: 12 * S + at + 300_000 }));
    const clips = desiredClips(doc, doc.storyboard!.scenes[1], "bg", 0, null, { kind: "dialogue", source: { mediaId: CLIP, inUs: 12 * S, outUs: 14 * S }, words, whole: true });
    const caption = clips.map((c) => c.clip).find((c) => c.kind === "graphics" && c.capability.id === "captions.timed");
    const { cues } = (caption?.kind === "graphics" && caption.capability.params) as unknown as { cues: Array<{ text: string }> };
    expect(cues.map((c) => c.text).join(" ")).toBe("Open the door, Theo.");
  });
});

describe("what a viewer gets of the plan", () => {
  // From 0 to 10 s the narrator at -20 dB, then the film's words, then a moment 8 dB louder.
  const db = [...Array(20).fill(-20), ...Array(4).fill(-18), ...Array(4).fill(-12)];
  const facts = deliveredFacts({ doc: video(), library, watched, takes, chosen: new Map(), heard: new Map([["s-3", { kind: "music", lufs: -14 }]]), levels: { db, everyS: 0.5 } });

  it("tells the room a quotation really has, and that the next words begin at once", () => {
    expect(facts.marks.get("s-2")).toEqual([expect.stringMatching(/^the film really plays 0\.1 s before and 0\.\d s after the quoted words/)]);
    const crowded = roomLeft(film, { inUs: 100_000, outUs: 1_920_000 }, { inUs: wordOf("signal").startUs, outUs: wordOf("signal").endUs });
    expect(roomInWords(crowded)).toContain("somebody speaks right before them and somebody speaks at once after them");
    expect(crowded).toMatchObject({ alsoBefore: "The", alsoAfter: "came back at dawn." });
  });

  it("tells what is heard in a moment and how loud it is beside the narrator", () => {
    expect(facts.marks.get("s-3")).toEqual(["heard in it: a song or a score, and little else, 8 dB louder than the narrator"]);
  });

  it("tells for how much of its line a chosen picture is seen, and when each line begins", () => {
    expect(facts.pictures).toEqual(new Map([["l-1", "the picture chosen for it is seen for 2 s of its 5 s, then other film"]]));
    expect([...facts.begins]).toEqual([["l-1", 0], ["l-2", 150]]);
  });

  it("prints what the film says where it is shown, with who says it where that is sure, and never the quoted words again", () => {
    expect(facts.said.get("s-3")).toContain("Mara: “Open the door, Theo.”");
    expect(facts.said.get("s-2")).not.toContain("Open the door");
  });

  it("names the people the narrator names, scene by scene", () => {
    expect(facts.counted).toEqual(["People the narrator names, and in which scenes: Mara Quill S1; Theo Quill S1."]);
  });

  it("says nothing it could not read", () => {
    const none = deliveredFacts({ doc: video(), library: null, watched: [], takes: new Map(), chosen: new Map(), heard: new Map() });
    expect([none.marks.size, none.said.size, none.pictures.size, none.begins.size, none.counted]).toEqual([0, 0, 0, 0, []]);
  });
});

describe("a caption put right", () => {
  it("is taken when it is another hearing of the same sounds, and not when it is other words", () => {
    expect(captionFits("I have the thing about it", "I have to think about it")).toBe(true);
    expect(captionFits("We row the bow to morrow.", "We row the boat tomorrow.")).toBe(true);
    expect(captionFits("Open the door, Theo.", "Open the door, Theo!")).toBe(true);
    expect(captionFits("Open the door, Theo.", "Close every window, Theo.")).toBe(false);
    // An anchor that names the words beside its own since the transcript was made again.
    expect(captionFits("the door, Theo. If", "Open the door, Theo.")).toBe(false);
    expect(captionFits("Open the door, Theo.", "")).toBe(false);
    // As near as a mishearing, and another statement.
    for (const [heard, shown] of [["I did row it", "I didn't row it"], ["I can steer", "I can’t steer"], ["I never rowed", "I ever rowed"], ["It is fifteen miles", "It is fifty miles"], ["It is 15 miles", "It is 50 miles"]]) expect(changesMeaning(heard, shown), shown).toBe(true);
    for (const [heard, shown] of [["We row the bow to morrow.", "We row the boat tomorrow."], ["I didn’t row it", "I didn't tow it"], ["It is fifteen miles", "It was fifteen miles"]]) expect(changesMeaning(heard, shown), shown).toBe(false);
  });

  it("is shown at the times its words are said", () => {
    const heard = ["I", "have", "the", "thing"].map((text, i) => ({ text, startUs: i * S, endUs: i * S + 900_000 }));
    const shown = shownWords(heard, "I have to think");
    expect(shown.map((w) => w.text)).toEqual(["I", "have", "to", "think"]);
    expect(shown.slice(0, 2)).toEqual(heard.slice(0, 2));
    expect([shown[2].startUs, shown[3].endUs]).toEqual([2 * S, 3_900_000]);
  });
});

describe("what became of earlier changes", () => {
  const at = (text: string | null) => ({ ...video(), script: { sections: [{ id: "sec", lines: text === null ? [] : [{ id: "l-1", speaker: "narrator", text, claimIds: [] }] }] } }) as unknown as Production;
  const step = (before: string, after: string | null, id: string, runId: string | null = "svc-1") => ({ label: id, changeSetIds: [id], runId, before: at(before), after: at(after) }) as HistoryStep;
  const turns = [{ id: "t", changeSetId: "cs-look", state: "changed" }] as unknown as AssistantTurn[];

  it("tells what a line it wrote says now and why, and nothing of one that stands or that it changed itself", () => {
    const gone = changesGone(at("She waits."), [step("She sits.", "She has given up.", "cs-look"), step("She has given up.", "She waits.", "cs-repair")], turns, [{ lineId: "l-1", was: "She has given up.", why: "Nothing shows that she gave up." }], () => "L1");
    expect(gone).toEqual(["You wrote “She has given up.”. It reads “She waits.” now (L1), because its chapter's review found: Nothing shows that she gave up."]);
    expect(changesGone(at(null), [step("She sits.", "She has given up.", "cs-look"), step("She has given up.", null, "cs-cut")], turns, [], () => null)[0]).toContain("The line was taken out, because automatic production corrected it");
    expect(changesGone(at("She has given up."), [step("She sits.", "She has given up.", "cs-look")], turns, [], () => "L1")).toEqual([]);
    expect(changesGone(at("She stays."), [step("She sits.", "She waits.", "cs-look"), step("She waits.", "She stays.", "cs-look")], turns, [], () => "L1")).toEqual([]);
  });

  it("counts the lines corrected again and again, and not what the creator typed", () => {
    const steps = [step("A", "B", "cs-look"), step("B", "C", "cs-repair"), step("C", "D", "cs-hand", null)];
    expect(oftenCorrected(at("D"), steps, turns, () => "L1")).toEqual(["Lines corrected twice or more already: L1 (2 times)."]);
    expect(oftenCorrected(at("D"), steps.slice(1), turns, () => "L1")).toEqual([]);
  });
});
