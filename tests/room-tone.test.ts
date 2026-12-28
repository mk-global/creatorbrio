import { describe, expect, it } from "vitest";

// Which stretch of film lies under a narrated passage, how loud, and where it begins again (#582). No media is read: how loud a stretch is comes from the test.
import { beginnings, freeStretches, LEVEL_STEP_S, roomPieces, roomUnder, songRanges, type FreeStretch, type Heard, type RoomScene } from "@/lib/video/autopilot/room-tone";
import { TONE_PIECE_S, TONE_STEP_S } from "@/lib/video/autopilot/tonal";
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
/** What is heard of a stretch: its levels, and how tonal each piece of it is, among notes and among beeps, that of a plain room unless the test says otherwise by when it begins in the film. */
const sound = (levels: number[], range: SourceRange, tone: (atS: number) => number = () => 6, beep: (atS: number) => number = () => 8): Heard => {
  const pieces = (measure: (atS: number) => number) => Array.from({ length: Math.floor(((range.outUs - range.inUs) / S - TONE_PIECE_S + 0.001) / TONE_STEP_S) + 1 }, (_, i) => measure(range.inUs / S + i * TONE_STEP_S));
  return { levels, tones: pieces(tone), beeps: pieces(beep) };
};
const room = (db: number, range: SourceRange, tone?: (atS: number) => number) => sound(level(db, range), range, tone);
const SCORE = 20;

/** A scene of ten seconds over film at 100 s, with a silence of two seconds in its middle. */
const scene = (over: Partial<RoomScene> & { films?: Record<string, FreeStretch[]> } = {}): RoomScene => ({
  sound: "quiet",
  shots: [film(100, 10)],
  beside: [],
  voice: [{ from: 0, to: 4 }, { from: 6, to: 10 }],
  fps: FPS,
  voiceLufs: VOICE_LUFS,
  free: (id) => (over.films ?? { [FILM]: [{ from: 98, to: 112, edge: false }] })[id] ?? [],
  hear: async (range) => room(-50, range),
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
    for (const over of [{ by: "the singer on the radio" }, { by: "song on the soundtrack" }, { by: "Singer (radio)" }, { by: "Singer in the bar" }, { by: "a vocalist" }, { by: "Vocals, off screen" }, { who: "Singer at the piano bar" }, { seen: "A band plays while a woman sings" }, { reading: "Music swells over the empty room" }, { seen: "He sits down. Piano, alone" }]) expect(named(over), JSON.stringify(over)).toBe(true);
    for (const over of [{ by: "Singer" }, { who: "Dr. Singer" }, { by: "Singer, on the phone" }, { seen: "Mrs Singer closes the door" }, { seen: "Singer closes the door" }, { seen: "Someone uses a tool, passing it on" }]) expect(named(over), JSON.stringify(over)).toBe(false);
  });
});

describe("the steady sound under a passage (#582)", () => {
  it("is one stretch at one level, as long as the scene where it can be, turned down to lie under the narrator", async () => {
    const bed = await bedOf({});
    expect(bed).toEqual({ source: { mediaId: FILM, inUs: 99 * S, outUs: 109 * S }, gainDb: -3, at: [0] });
  });

  it("turns a loud stretch down, and plays a very quiet one as it is, never louder than the film", async () => {
    expect((await bedOf({ hear: async (r) => room(-40, r) })).gainDb).toBe(-13);
    expect((await bedOf({ hear: async (r) => room(-68, r) })).gainDb).toBe(0);
    expect((await bedOf({ sound: "present", hear: async (r) => room(-40, r) })).gainDb).toBe(-7);
    // One loud moment is held down too, where a part without it would be too short.
    expect((await bedOf({ films: { [FILM]: [{ from: 100, to: 103, edge: false }] }, hear: async (r) => sound([...level(-50, r).slice(0, 15), -30, ...level(-50, r).slice(16)], r) })).gainDb).toBe(-9);
  });

  it("takes an even stretch before a nearer one that jumps", async () => {
    const films = { [FILM]: [{ from: 96, to: 108, edge: false }, { from: 130, to: 142, edge: false }] };
    const uneven = async (r: SourceRange) => (r.inUs < 120 * S ? sound(level(-50, r).map((db, i) => (i % 9 === 0 ? -32 : db)), r) : room(-50, r));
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
    const silent = async (r: SourceRange) => room(r.inUs > 600 * S ? -100 : -50, r);
    expect((await bedOf({ films, hear: silent })).source.inUs).toBeLessThan(120 * S);
    expect(await roomUnder(scene({ hear: async () => ({ levels: [], tones: [], beeps: [] }) }))).toBe("none");
  });

  it("listens to another part of a long stretch where the nearest has a noise in it, or no sound at all", async () => {
    const films = { [FILM]: [{ from: 0, to: 600, edge: false }] };
    const hear = async (r: SourceRange) => room(r.inUs < 105 * S && r.outUs > 105 * S ? -100 : -50, r);
    const { source } = await bedOf({ films, hear });
    expect(Math.abs(source.inUs / S - 105)).toBeLessThan(30);
    expect(source.outUs - source.inUs).toBe(10 * S);
  });

  it("takes the film of the scenes beside it when its own has nothing, the nearest first", async () => {
    const films = { [FILM]: [], [OTHER]: [{ from: 0, to: 20, edge: false }] };
    const third = "c".repeat(64);
    expect((await bedOf({ films: { ...films, [third]: [{ from: 0, to: 20, edge: false }] }, beside: [[film(5, 4, OTHER)], [film(5, 4, third)]] })).source.mediaId).toBe(OTHER);
    expect(await roomUnder(scene({ films, beside: [[film(5, 4)]] }))).toBe("none");
  });

  it("waits for a film of its own that cannot be read, unless another of its own does", async () => {
    const films = { [FILM]: [{ from: 98, to: 112, edge: false }], [OTHER]: [{ from: 0, to: 20, edge: false }] };
    const hear = async (r: SourceRange) => (r.mediaId === FILM ? null : room(-50, r));
    expect(await roomUnder(scene({ films, hear, beside: [[film(5, 4, OTHER)]] }))).toBe("unread");
    expect((await bedOf({ films, hear, shots: [film(100, 5), film(5, 5, OTHER)] })).source.mediaId).toBe(OTHER);
  });

  it("asks a film that does not answer once, and then listens to another of its own", async () => {
    // The film without an answer has many stretches nearer the picture than the other's only one.
    const films = { [FILM]: [{ from: 0, to: 600, edge: false }], [OTHER]: [{ from: 900, to: 920, edge: false }] };
    const asked: string[] = [];
    const hear = async (r: SourceRange) => (asked.push(r.mediaId), r.mediaId === FILM ? null : room(-50, r));
    expect((await bedOf({ films, hear, shots: [film(100, 5), film(5, 5, OTHER)] })).source.mediaId).toBe(OTHER);
    expect(asked.filter((id) => id === FILM)).toHaveLength(1);
  });

  it("never takes a stretch that sounds like music while there is a plain one, however long, even and near it is", async () => {
    const films = { [FILM]: [{ from: 98, to: 112, edge: false }, { from: 900, to: 904, edge: false }], [OTHER]: [{ from: 0, to: 20, edge: false }] };
    const scored = (r: SourceRange) => r.mediaId === FILM && r.inUs < 200 * S;
    const hear = async (r: SourceRange) => (scored(r) ? room(-54, r, () => SCORE) : sound(level(-40, r).map((db, i) => db + (i % 7)), r));
    expect((await bedOf({ films, hear })).source.inUs).toBe(900 * S);
    // Its own film has only music: the film beside it is heard, and without that nothing is played.
    const only = { ...films, [FILM]: films[FILM].slice(0, 1) };
    expect((await bedOf({ films: only, hear, beside: [[film(5, 4, OTHER)]] })).source.mediaId).toBe(OTHER);
    expect(await roomUnder(scene({ films: only, hear }))).toBe("none");
  });

  it("ends before a score comes in, and keeps clear of the first moment of a note", async () => {
    const films = { [FILM]: [{ from: 100, to: 112, edge: false }] };
    // Music from 106.8 s on shows only in a piece that holds enough of it: the one that ends at 107 s holds its first moment and does not show it.
    const hear = async (r: SourceRange) => room(-50, r, (at) => (at + TONE_PIECE_S > 107 ? SCORE : 6));
    const { source } = await bedOf({ films, hear });
    expect(source.inUs).toBe(100 * S);
    expect(source.outUs / S).toBeGreaterThan(105);
    expect(source.outUs / S).toBeLessThanOrEqual(106.8);
  });

  it("takes a quiet stretch before a longer loud one as near and as even", async () => {
    const films = { [FILM]: [{ from: 98, to: 110, edge: false }, { from: 111, to: 116, edge: false }] };
    const hear = async (r: SourceRange) => room(r.inUs < 110.5 * S ? -36 : -52, r);
    expect((await bedOf({ films, hear })).source.inUs).toBe(111 * S);
  });

  it("looks past a scored passage for the next stretch it listens to", async () => {
    // Forty stretches in one scored passage around the picture, and the plain film beyond it.
    const films = { [FILM]: [...Array.from({ length: 40 }, (_, i) => ({ from: 100 + i * 4, to: 103.9 + i * 4, edge: false })), { from: 3000, to: 3012, edge: false }] };
    const hear = async (r: SourceRange) => room(-50, r, () => (r.inUs < 600 * S ? SCORE : 6));
    expect((await bedOf({ films, hear, shots: [film(180, 10)] })).source.inUs).toBe(3000 * S);
  });

  it("prefers a scene beside it to a sound of its own that is nearly none, and marks one that has to do", async () => {
    const films = { [FILM]: [{ from: 98, to: 112, edge: false }], [OTHER]: [{ from: 0, to: 20, edge: false }] };
    const beside = [[film(5, 4, OTHER)]];
    const hear = (other: number) => async (r: SourceRange) => room(r.mediaId === FILM ? -72 : other, r);
    const better = await bedOf({ films, beside, hear: hear(-50) });
    expect([better.source.mediaId, better.faint]).toEqual([OTHER, undefined]);
    const same = await bedOf({ films, beside, hear: hear(-70) });
    expect([same.source.mediaId, same.faint]).toEqual([FILM, true]);
    expect((await bedOf({})).faint).toBeUndefined();
    // A narrator so quiet that this is what was asked for.
    expect((await bedOf({ voiceLufs: -34, hear: async (r) => room(-55, r) })).faint).toBeUndefined();
  });

  it("prefers a scene beside it to a stretch so short that it comes round like a beat", async () => {
    const films = { [FILM]: [{ from: 98, to: 100, edge: false }], [OTHER]: [{ from: 0, to: 20, edge: false }] };
    expect((await bedOf({ films, beside: [[film(5, 4, OTHER)]] })).source.mediaId).toBe(OTHER);
    expect((await bedOf({ films })).source.mediaId).toBe(FILM);
  });

  it("never uses a stretch that must be turned down far, as a crowd must: a scene beside it is asked, and without one nothing is played", async () => {
    const films = { [FILM]: [{ from: 98, to: 112, edge: false }], [OTHER]: [{ from: 0, to: 20, edge: false }] };
    const beside = [[film(5, 4, OTHER)]];
    const hear = (own: number) => async (r: SourceRange) => room(r.mediaId === FILM ? own : -50, r);
    expect((await bedOf({ films, beside, hear: hear(-24) })).source.mediaId).toBe(OTHER);
    expect(await roomUnder(scene({ films, hear: hear(-24) }))).toBe("none");
    // The narrator is at -24, so the sound is wanted at -53: what is 20 dB over that is still used, and not what is further.
    expect((await bedOf({ films, hear: hear(-33) })).gainDb).toBe(-20);
    expect(await roomUnder(scene({ films, hear: hear(-32.9) }))).toBe("none");
  });

  it("never uses a stretch with one loud burst in it, which would come round: a scene beside it is asked, and without one nothing is played", async () => {
    // Three seconds with a burst in their middle, so no part long enough is without it.
    const films = { [FILM]: [{ from: 100, to: 103, edge: false }], [OTHER]: [{ from: 0, to: 20, edge: false }] };
    const beside = [[film(5, 4, OTHER)]];
    const hear = (burst: number) => async (r: SourceRange) => (r.mediaId === FILM ? sound(level(-56, r).map((db, i) => (i === 14 || i === 15 ? burst : db)), r) : room(-50, r));
    expect((await bedOf({ films, beside, hear: hear(-30) })).source.mediaId).toBe(OTHER);
    expect(await roomUnder(scene({ films, hear: hear(-30) }))).toBe("none");
    // A step in a room is no burst.
    expect((await bedOf({ films, beside, hear: hear(-40) })).source.mediaId).toBe(FILM);
  });

  it("uses the even part of a stretch that has a burst at its end", async () => {
    const films = { [FILM]: [{ from: 100, to: 110, edge: false }] };
    const { source } = await bedOf({ films, hear: async (r) => sound(level(-56, r).map((db, i) => (i >= 90 ? -30 : db)), r) });
    expect([source.inUs, source.outUs]).toEqual([100 * S, 109 * S]);
  });

  it("never uses a stretch with a beep in it: another of its film is taken, or a scene beside it, and without either nothing is played", async () => {
    const beeping = (r: SourceRange) => r.mediaId === FILM && r.inUs < 200 * S;
    const hear = async (r: SourceRange) => sound(level(-50, r), r, () => 6, () => (beeping(r) ? 19 : 8));
    const own = { from: 98, to: 112, edge: false };
    const films = { [FILM]: [own, { from: 900, to: 912, edge: false }], [OTHER]: [{ from: 0, to: 20, edge: false }] };
    expect((await bedOf({ films, hear })).source.inUs).toBe(900 * S);
    const only = { ...films, [FILM]: [own] };
    expect((await bedOf({ films: only, hear, beside: [[film(5, 4, OTHER)]] })).source.mediaId).toBe(OTHER);
    expect(await roomUnder(scene({ films: only, hear }))).toBe("none");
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
    const hear = async () => ((heard += 1), { levels: [], tones: [], beeps: [] });
    expect(await roomUnder(scene({ films: { [FILM]: many, [OTHER]: many }, beside: [[film(5, 4, OTHER)]], hear }))).toBe("none");
    expect(heard).toBe(36);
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
