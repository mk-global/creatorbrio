import { describe, expect, it } from "vitest";

// Which stretch of film lies under a narrated passage, how loud, and where it begins again (#582). No media is read: how loud a stretch is comes from the test.
import { beginnings, freeStretches, LEVEL_STEP_S, roomPieces, roomUnder, songRanges, type FreeStretch, type RoomScene } from "@/lib/video/autopilot/room-tone";
import type { SceneShot } from "@/lib/video/autopilot/picture-layout";
import type { SourceRange, TranscriptWord } from "@/types/production";

const FPS = 30;
const S = 1_000_000;
const FILM = "a".repeat(64);
const OTHER = "b".repeat(64);
const VOICE_LUFS = -24;

const word = (from: number, to: number, kind: TranscriptWord["kind"] = "word"): TranscriptWord => ({ id: `w-${from}`, text: "word", startUs: from * S, endUs: to * S, kind });
const words = (...spans: Array<[number, number]>) => spans.map(([from, to]) => word(from, to));
const stretches = (durationS: number, said: TranscriptWord[], closed: Array<[number, number]> = []) =>
  freeStretches({ durationUs: durationS * S, words: said }, closed.map(([from, to]) => ({ inUs: from * S, outUs: to * S }))).map((s) => ({ ...s, from: Math.round(s.from * 100) / 100, to: Math.round(s.to * 100) / 100 }));
const film = (from: number, seconds: number, mediaId = FILM): SceneShot => ({ kind: "film", frames: seconds * FPS, source: { mediaId, inUs: from * S, outUs: (from + seconds) * S } });
const level = (db: number, range: SourceRange) => Array.from({ length: Math.floor((range.outUs - range.inUs) / S / LEVEL_STEP_S) }, () => db);

/** A scene of ten seconds over film at 100 s, with a silence of two seconds in its middle. */
const scene = (over: Partial<RoomScene> & { films?: Record<string, FreeStretch[]> } = {}): RoomScene => ({
  sound: "quiet",
  shots: [film(100, 10)],
  beside: [],
  voice: [{ from: 0, to: 4 }, { from: 6, to: 10 }],
  fps: FPS,
  voiceLufs: VOICE_LUFS,
  free: (id) => (over.films ?? { [FILM]: [{ from: 98, to: 112, edge: false }] })[id] ?? [],
  hear: async (range) => level(-50, range),
  ...over,
});
const bedOf = async (over: Parameters<typeof scene>[0]) => {
  const found = await roomUnder(scene(over));
  if (typeof found === "string") throw new Error(found);
  return found;
};

describe("the stretches a film has without words or named music (#582)", () => {
  it("are clear of every word, spoken or sung, with the room the film's words are given", () => {
    expect(stretches(30, words([1, 2], [5, 6], [6.5, 9], [20, 21]))).toEqual([{ from: 2.45, to: 4.65, edge: false }, { from: 9.45, to: 19.65, edge: false }, { from: 21.45, to: 30, edge: true }]);
    // A breath is no word, and a stretch too short to repeat is none.
    expect(stretches(12, [word(0, 1), word(3, 3.5, "breath"), word(7, 8), word(9.5, 12)])).toEqual([{ from: 1.45, to: 6.65, edge: false }]);
  });

  it("are the whole of a film nobody speaks in, less its titles and its named songs", () => {
    expect(stretches(40, [], [[10, 14], [30, 33]])).toEqual([{ from: 0, to: 10, edge: false }, { from: 14, to: 30, edge: false }, { from: 33, to: 40, edge: false }]);
    expect(stretches(20, words([0, 6], [7, 13], [14, 20]))).toEqual([]);
  });

  it("leave out a moment whose notes name a singer, a song or music, and not one with a surname that looks like it", () => {
    const moment = (over: { seen?: string; reading?: string; who?: string; by?: string }) => ({ startUs: 5 * S, endUs: 9 * S, seen: over.seen ?? "A man waits", reading: over.reading ?? "", people: over.who ? [{ who: over.who, known: "seen" as const }] : [], said: over.by ? [{ from: 0, to: 0, text: "la", by: over.by, sure: true }] : [] });
    const named = (over: Parameters<typeof moment>[0]) => songRanges(FILM, [moment(over)] as unknown as Parameters<typeof songRanges>[1]).length === 1;
    for (const over of [{ by: "the singer on the radio" }, { by: "song on the soundtrack" }, { seen: "A band plays while a woman sings" }, { reading: "Music swells over the empty room" }, { seen: "He sits down. Piano, alone" }]) expect(named(over), JSON.stringify(over)).toBe(true);
    for (const over of [{ by: "Singer" }, { who: "Dr. Singer" }, { seen: "Mrs Singer closes the door" }, { seen: "Someone uses a tool, passing it on" }]) expect(named(over), JSON.stringify(over)).toBe(false);
  });
});

describe("the steady sound under a passage (#582)", () => {
  it("is one stretch at one level, turned down to lie under the narrator", async () => {
    const bed = await bedOf({});
    expect(bed).toEqual({ source: { mediaId: FILM, inUs: 99 * S, outUs: 111 * S }, gainDb: -3, at: [0] });
  });

  it("turns a loud stretch down, and plays a very quiet one as it is, never louder than the film", async () => {
    expect((await bedOf({ hear: async (r) => level(-20, r) })).gainDb).toBe(-33);
    expect((await bedOf({ hear: async (r) => level(-68, r) })).gainDb).toBe(0);
    expect((await bedOf({ sound: "present", hear: async (r) => level(-20, r) })).gainDb).toBe(-27);
    // One loud moment is held down too.
    expect((await bedOf({ hear: async (r) => [...level(-50, r).slice(1), -30] })).gainDb).toBe(-9);
  });

  it("takes an even stretch before a nearer one that jumps", async () => {
    const films = { [FILM]: [{ from: 96, to: 108, edge: false }, { from: 130, to: 142, edge: false }] };
    const uneven = async (r: SourceRange) => (r.inUs < 120 * S ? level(-50, r).map((db, i) => (i % 9 === 0 ? -20 : db)) : level(-50, r));
    expect((await bedOf({ films })).source.inUs).toBeLessThan(120 * S);
    expect((await bedOf({ films, hear: uneven })).source.inUs).toBe(130 * S);
  });

  it("takes the stretch nearest the picture shown in the longest silence", async () => {
    const films = { [FILM]: [{ from: 98, to: 112, edge: false }], [OTHER]: [{ from: 498, to: 512, edge: false }] };
    const shots = [film(100, 5), film(500, 5, OTHER)];
    expect((await bedOf({ films, shots, voice: [{ from: 0, to: 1 }, { from: 3, to: 10 }] })).source.mediaId).toBe(FILM);
    expect((await bedOf({ films, shots, voice: [{ from: 0, to: 7 }, { from: 9, to: 10 }] })).source.mediaId).toBe(OTHER);
  });

  it("takes the film before its first word or after its last only when there is nothing else, and never one without any sound", async () => {
    const films = { [FILM]: [{ from: 98, to: 112, edge: true }, { from: 700, to: 706, edge: false }] };
    expect((await bedOf({ films })).source.inUs).toBe(700 * S);
    const silent = async (r: SourceRange) => level(r.inUs > 600 * S ? -100 : -50, r);
    expect((await bedOf({ films, hear: silent })).source.inUs).toBeLessThan(120 * S);
    expect(await roomUnder(scene({ hear: async () => [] }))).toBe("none");
  });

  it("listens to another part of a long stretch where the nearest has a noise in it, or no sound at all", async () => {
    const films = { [FILM]: [{ from: 0, to: 600, edge: false }] };
    const hear = async (r: SourceRange) => level(r.inUs < 105 * S && r.outUs > 105 * S ? -100 : -50, r);
    const { source } = await bedOf({ films, hear });
    expect(Math.abs(source.inUs / S - 105)).toBeLessThan(30);
    expect(source.outUs - source.inUs).toBe(12 * S);
  });

  it("takes the film of the scenes beside it when its own has nothing, the nearest first", async () => {
    const films = { [FILM]: [], [OTHER]: [{ from: 0, to: 20, edge: false }] };
    const third = "c".repeat(64);
    expect((await bedOf({ films: { ...films, [third]: [{ from: 0, to: 20, edge: false }] }, beside: [[film(5, 4, OTHER)], [film(5, 4, third)]] })).source.mediaId).toBe(OTHER);
    expect(await roomUnder(scene({ films, beside: [[film(5, 4)]] }))).toBe("none");
  });

  it("waits for a film of its own that cannot be read, unless another of its own does", async () => {
    const films = { [FILM]: [{ from: 98, to: 112, edge: false }], [OTHER]: [{ from: 0, to: 20, edge: false }] };
    const hear = async (r: SourceRange) => (r.mediaId === FILM ? null : level(-50, r));
    expect(await roomUnder(scene({ films, hear, beside: [[film(5, 4, OTHER)]] }))).toBe("unread");
    expect((await bedOf({ films, hear, shots: [film(100, 5), film(5, 5, OTHER)] })).source.mediaId).toBe(OTHER);
  });

  it("finds a stretch wherever it begins, however its ends are rounded", async () => {
    for (let i = 0; i < 200; i++) {
      const from = i * 7.1000001 + 0.45;
      expect(await roomUnder(scene({ films: { [FILM]: [{ from, to: from + 1.5 + i / 9, edge: false }] } })), String(from)).not.toBe("none");
    }
  });

  it("listens to a few stretches of a film with hundreds", async () => {
    let heard = 0;
    const many = Array.from({ length: 300 }, (_, i) => ({ from: i * 10, to: i * 10 + 6, edge: false }));
    const hear = async () => ((heard += 1), []);
    expect(await roomUnder(scene({ films: { [FILM]: many, [OTHER]: many }, beside: [[film(5, 4, OTHER)]], hear }))).toBe("none");
    expect(heard).toBe(12);
  });
});

describe("where the steady sound begins again (#582)", () => {
  const spoken = (voice: Array<{ from: number; to: number }>, frame: number) => voice.some((v) => frame - 2 >= v.from * FPS && frame + 2 <= v.to * FPS);

  it("is under the voice, in as few places as fill the scene", () => {
    const voice = [{ from: 0, to: 3 }, { from: 5, to: 7.5 }, { from: 9, to: 14 }];
    const at = beginnings(14 * FPS, 5 * FPS, voice, FPS);
    // One fewer would begin again in the silence after the third second.
    expect(at).toHaveLength(4);
    expect(Math.min(...at.slice(1).map((frame, i) => frame - at[i]))).toBeGreaterThan(2 * FPS);
    for (const frame of at.slice(1)) expect(spoken(voice, frame), String(frame)).toBe(true);
    expect(beginnings(4 * FPS, 5 * FPS, voice, FPS)).toEqual([0]);
  });

  it("is in a silence only when that lasts longer than the stretch", () => {
    const voice = [{ from: 0, to: 2 }, { from: 7, to: 12 }];
    const long = beginnings(12 * FPS, 6 * FPS, voice, FPS);
    for (const frame of long.slice(1)) expect(spoken(voice, frame), String(frame)).toBe(true);
    const short = beginnings(12 * FPS, 3 * FPS, voice, FPS);
    expect(short.slice(1).filter((frame) => !spoken(voice, frame))).toHaveLength(1);
  });

  it("fills every scene without a gap, a piece longer than the stretch, or one too short to hear", () => {
    for (let frames = 1; frames < 900; frames += 13) {
      for (const whole of [45, 71, 200, 360]) {
        const at = beginnings(frames, whole, [{ from: 0, to: 6 }, { from: 6.9, to: 14 }, { from: 17, to: 28 }], FPS);
        expect(at[0]).toBe(0);
        const lengths = at.map((a, i) => (at[i + 1] ?? frames) - a);
        expect(Math.max(...lengths), `${frames} by ${whole}`).toBeLessThanOrEqual(whole);
        if (frames > 15) expect(Math.min(...lengths), `${frames} by ${whole}`).toBeGreaterThanOrEqual(15);
        const bed = { source: { mediaId: FILM, inUs: 7 * S, outUs: 7 * S + Math.ceil((whole * S) / FPS) }, gainDb: 0, at };
        for (const piece of roomPieces(bed, frames, FPS)) expect(piece.source.outUs).toBeLessThanOrEqual(bed.source.outUs);
      }
    }
  });
});
