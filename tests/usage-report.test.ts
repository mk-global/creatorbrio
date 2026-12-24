/**
 * The usage report (#514): the arithmetic of what a video is made of, over
 * compiled plans written by hand with synthetic media. Each fixture is a
 * timing whose answer is known without the code under test.
 */
import { describe, expect, it } from "vitest";

import { buildEnvelope } from "@/lib/video/render/audio-envelope";
import type { AudioSource, GraphicPlacement, VideoLayer } from "@/lib/video/render/plan";
import type { MediaRecord } from "@/lib/video/media/registry";
import { NARRATION_GENERATOR_ID } from "@/lib/video/production/narration";
import type { PlanSlice } from "@/lib/video/usage/measure";
import { originOf } from "@/lib/video/usage/origin";
import { speechOf } from "@/lib/video/usage/read";
import { targetsOf, usageReport } from "@/lib/video/usage/report";
import { PICTURE_USE_KEYS, SOUND_KEYS, type UsageMedia, type UsageReport, type UsageSpeech } from "@/lib/video/usage/types";
import type { Keyframe, Production } from "@/types/production";

const FPS = 30;
const S = 1_000_000;
const PLACEMENT = { scaledWidth: 1920, scaledHeight: 1080, offsetX: 0, offsetY: 0 };

/** Words of half a second said back to back over these seconds, each range one sentence. */
function says(...ranges: Array<[number, number]>): UsageSpeech {
  const words = ranges.flatMap(([from, to]) => Array.from({ length: Math.round((to - from) * 2) }, (_, i) => ({ startUs: (from + i / 2) * S, endUs: (from + (i + 1) / 2) * S })));
  return { words, sentenceEndsUs: ranges.map(([, to]) => to * S), exact: true };
}

interface SoundSpec {
  gainDb?: Keyframe<number>[];
  fadeIn?: number;
  duckedUnder?: Array<[number, number]>;
}
function sound(clipId: string, mediaId: string, from: number, to: number, sourceFrom = 0, spec: SoundSpec = {}): AudioSource {
  const [startFrame, durationFrames] = [from * FPS, (to - from) * FPS];
  const ducking = spec.duckedUnder && { depthDb: 12, attackMs: 80, releaseMs: 300, voice: spec.duckedUnder.map(([a, b]) => ({ startUs: a * S, endUs: b * S })) };
  const envelope = buildEnvelope({ fps: FPS, startFrame, durationFrames, gainDb: spec.gainDb ?? [], ...(spec.fadeIn ? { fadeInFrames: spec.fadeIn * FPS } : {}), ...(ducking ? { ducking } : {}) });
  return { clipId, trackId: "t-sound", role: "voice", mediaId, startFrame, durationFrames, sourceInUs: sourceFrom * S, envelope };
}
const MUTED: SoundSpec = { gainDb: [{ frame: 0, value: -96 }] };

const moving = (clipId: string, mediaId: string, from: number, to: number, sourceFrom = 0, trackIndex = 0): VideoLayer => ({
  clipId, trackId: `t-${trackIndex}`, trackIndex, kind: "video", mediaId, startFrame: from * FPS, durationFrames: (to - from) * FPS, sourceInUs: sourceFrom * S, placement: PLACEMENT,
});
/** A held frame of a video, or an image when no moment is given. */
const still = (clipId: string, mediaId: string, from: number, to: number, at?: number, trackIndex = 0): VideoLayer => ({
  clipId, trackId: `t-${trackIndex}`, trackIndex, kind: "still", mediaId, startFrame: from * FPS, durationFrames: (to - from) * FPS, ...(at === undefined ? {} : { sourceInUs: at * S }), placement: PLACEMENT,
});
const graphic = (id: string, from: number, to: number): GraphicPlacement => ({
  clipId: `${id}-${from}`, trackId: "t-graphics", trackIndex: 9, capability: { id, version: "1.0.0", params: {} }, startFrame: from * FPS, durationFrames: (to - from) * FPS,
});

function plan(seconds: number, parts: { video?: VideoLayer[]; audio?: AudioSource[]; graphics?: GraphicPlacement[] }): PlanSlice {
  return { canvas: { width: 1920, height: 1080, fps: FPS }, durationFrames: seconds * FPS, video: parts.video ?? [], audio: parts.audio ?? [], graphics: parts.graphics ?? [], inputs: [] };
}

const media = (entries: Record<string, Partial<UsageMedia>>) => new Map(Object.entries(entries).map(([id, m]) => [id, { origin: "source" as const, label: id, ...m }]));

/** Seconds of each part, and that the parts are the whole. */
function secondsOf(report: UsageReport) {
  const of = <K extends string>(keys: readonly K[], from: Record<K, { frames: number }>) => {
    expect(keys.reduce((sum, k) => sum + from[k].frames, 0)).toBe(report.durationFrames);
    return Object.fromEntries(keys.map((k) => [k, from[k].frames / FPS]).filter(([, s]) => s !== 0));
  };
  return { sound: of(SOUND_KEYS, report.sound), picture: of(PICTURE_USE_KEYS, report.picture) };
}

describe("sound", () => {
  /** Five minutes: 255 s of narrator, 30 s of the film's own words, 15 s in which nobody speaks. */
  const five = (narratorTo = 255) =>
    usageReport(
      plan(300, {
        video: [moving("quote", "film", 255, 285, 100), still("end", "brand", 285, 300)],
        audio: [sound("voice", "take", 0, narratorTo), sound("quote", "film", 255, 285, 100)],
      }),
      media({ take: { origin: "narration", speech: says([0, 255]) }, film: { speech: says([100, 130]) }, brand: { origin: "graphic" } })
    );

  it("divides 255 s of narrator, 30 s of dialogue and 15 s without speech as 85, 10 and 5 percent", () => {
    const report = five();
    expect(secondsOf(report).sound).toEqual({ narrator: 255, dialogue: 30, none: 15 });
    const share = (frames: number) => (frames * 100) / report.durationFrames;
    expect([share(report.sound.narrator.frames), share(report.sound.dialogue.frames), share(report.withoutSpeech.frames)]).toEqual([85, 10, 5]);
    expect(report.sound.narrator.basis).toBe("measured");
    expect(report.sound.dialogue.basis).toBe("measured");
    expect(report.notes).toEqual([]);
  });

  it("changes with an edit of the timeline alone", () => {
    expect(secondsOf(five(240)).sound).toEqual({ narrator: 240, dialogue: 30, none: 30 });
  });

  it("counts a short gap between words as speech and a longer one as a pause, wherever the clip is cut", () => {
    const words = says([0, 2], [2.5, 4], [6, 8]);
    const facts = media({ film: { speech: words } });
    const whole = usageReport(plan(8, { audio: [sound("a", "film", 0, 8)] }), facts);
    expect(secondsOf(whole).sound).toEqual({ dialogue: 6, otherSource: 2 });
    // Split inside the short gap: the same words are said, so the same numbers.
    const split = usageReport(plan(8, { audio: [sound("a", "film", 0, 2.2), sound("b", "film", 2.2, 8, 2.2)] }), facts);
    expect(split.sound).toEqual(whole.sound);
    expect(split.quotes).toEqual({ ...whole.quotes });
    // A pause in a narration take is quiet, not another sound.
    expect(secondsOf(usageReport(plan(8, { audio: [sound("v", "take", 0, 8)] }), media({ take: { origin: "narration", speech: words } }))).sound).toEqual({ narrator: 6, none: 2 });
  });

  it("counts the narrator over the film's words once, as the narrator, and says for how long", () => {
    const report = usageReport(
      plan(10, { video: [moving("f", "film", 0, 10)], audio: [sound("v", "take", 0, 6), sound("f", "film", 0, 10)] }),
      media({ take: { origin: "narration", speech: says([0, 6]) }, film: { speech: says([0, 10]) } })
    );
    expect(secondsOf(report)).toEqual({ sound: { narrator: 6, dialogue: 4 }, picture: { moving: 6, dialogue: 4 } });
    expect(report.overlapFrames).toBe(6 * FPS);
  });

  it("estimates when film has no transcript, or only subtitle times, and says for which", () => {
    const audio = [sound("f", "film", 0, 10)];
    const without = usageReport(plan(10, { video: [moving("f", "film", 0, 10)], audio }), media({ film: { label: "Example film" } }));
    expect(secondsOf(without).sound).toEqual({ otherSource: 10 });
    expect(without.sound.otherSource.basis).toBe("estimated");
    expect(without.sound.dialogue.basis).toBe("estimated");
    expect(without.picture.moving.basis).toBe("estimated");
    // That it is film is certain, whatever is said in it.
    expect(without.sourcePicture).toEqual({ frames: 10 * FPS, basis: "measured" });
    expect(without.notes).toEqual([{ kind: "no_transcript", labels: ["Example film"] }]);

    const subtitled = usageReport(plan(10, { audio }), media({ film: { speech: { ...says([0, 10]), exact: false } } }));
    expect(subtitled.sound.dialogue).toEqual({ frames: 10 * FPS, basis: "estimated" });
    expect(subtitled.notes.map((n) => n.kind)).toEqual(["subtitle_times"]);
    // Film nobody can hear needs no transcript.
    expect(usageReport(plan(10, { audio: [sound("f", "film", 0, 10, 0, MUTED)] }), media({ film: {} })).notes).toEqual([]);
  });

  it("hears a ducked sound, not a muted one, and a fade only once it is loud enough", () => {
    const facts = media({ song: { origin: "own" } });
    const heard = (spec: SoundSpec) => usageReport(plan(10, { audio: [sound("m", "song", 0, 10, 0, spec)] }), facts).sound.otherSound.frames;
    expect(heard({ gainDb: [{ frame: 0, value: -18 }], duckedUnder: [[0, 10]] })).toBe(10 * FPS);
    expect(heard(MUTED)).toBe(0);
    // A ten-second fade in reaches -50 dB, 0.316% of full level, in its first 32 ms: one frame is asked before that.
    expect(heard({ fadeIn: 10 })).toBe(10 * FPS - 1);
    // Down at five seconds and up again at seven, both at once.
    expect(heard({ gainDb: [{ frame: 0, value: 0 }, { frame: 5 * FPS, value: -96, ease: "hold" }, { frame: 7 * FPS, value: 0, ease: "hold" }] })).toBe(8 * FPS);
  });

  it("puts music under a pause apart from quiet, and under speech counts only the speech", () => {
    const report = usageReport(
      plan(12, { audio: [sound("v", "take", 0, 4), sound("m", "song", 2, 8, 0, { duckedUnder: [[0, 4]] })] }),
      media({ take: { origin: "narration", speech: says([0, 4]) }, song: { origin: "own" } })
    );
    expect(secondsOf(report).sound).toEqual({ narrator: 4, otherSound: 4, none: 4 });
    // Nothing listens to the person's own sound for words, so how long nobody speaks is an estimate, and it says why.
    expect(report.withoutSpeech).toEqual({ frames: 8 * FPS, basis: "estimated" });
    expect(report.notes).toEqual([{ kind: "own_sound", labels: ["song"] }]);
    const under = usageReport(plan(4, { audio: [sound("v", "take", 0, 4), sound("m", "song", 0, 4)] }), media({ take: { origin: "narration", speech: says([0, 4]) }, song: { origin: "own" } }));
    expect(under).toMatchObject({ withoutSpeech: { frames: 0, basis: "measured" }, notes: [] });
  });
});

describe("picture", () => {
  it("is all film when muted film runs under narration for the whole video, with no dialogue heard", () => {
    const report = usageReport(
      plan(60, { video: [moving("f", "film", 0, 60)], audio: [sound("v", "take", 0, 60), sound("f", "film", 0, 60, 0, MUTED)] }),
      media({ take: { origin: "narration", speech: says([0, 60]) }, film: { speech: says([0, 60]) } })
    );
    expect(secondsOf(report)).toEqual({ sound: { narrator: 60 }, picture: { moving: 60 } });
    expect(report.sourcePicture.frames).toBe(report.durationFrames);
    expect(report.sound.dialogue).toEqual({ frames: 0, basis: "measured" });
    expect(report.quotes).toEqual({ count: 0, distinctUs: 0, longest: null });
  });

  it("counts a held frame, cropped and moving or not, as a still of the film", () => {
    const held: VideoLayer = { ...still("h", "film", 5, 9, 40), framing: [{ frame: 0, x: 0, y: 0, width: 1920, height: 1080 }, { frame: 120, x: 200, y: 100, width: 960, height: 540 }] };
    const report = usageReport(plan(10, { video: [moving("f", "film", 0, 5), held, still("bg", "brand", 9, 10)] }), media({ film: {}, brand: { origin: "graphic" } }));
    expect(secondsOf(report).picture).toEqual({ moving: 5, stills: 4, graphics: 1 });
    expect(report.sourcePicture.frames).toBe(9 * FPS);
  });

  it("counts a frame of the film inside a graphic once, and not where the film itself is seen around it (#528)", () => {
    const framed = (covers: boolean): GraphicPlacement => ({ ...graphic("graphics.motion", 2, 6), pictures: [{ mediaId: "film", frameUs: 90 * S }], ...(covers ? { covers: { startFrame: 2 * FPS, endFrame: 6 * FPS } } : {}) });
    const facts = media({ film: {} });
    const video = [moving("f", "film", 0, 10)];
    const plain = usageReport(plan(10, { video }), facts);
    const over = usageReport(plan(10, { video, graphics: [framed(false)] }), facts);
    expect(secondsOf(over).picture).toEqual({ moving: 10 });
    expect(over.excerpts).toEqual(plain.excerpts);
    // One that hides the film, or stands on its own, is the still.
    const hides = usageReport(plan(10, { video, graphics: [framed(true)] }), facts);
    expect(secondsOf(hides).picture).toEqual({ moving: 6, stills: 4 });
    expect(hides.excerpts.count).toBeGreaterThan(plain.excerpts.count);
    expect(secondsOf(usageReport(plan(6, { graphics: [framed(false)] }), facts)).picture).toEqual({ black: 2, stills: 4 });
  });

  it("is never erased by captions, lower thirds, title cards or a see-through picture over film", () => {
    const facts = media({ film: {}, logo: { origin: "own", seeThrough: true, label: "logo" }, photo: { origin: "own" } });
    const video = [moving("f", "film", 0, 10)];
    const graphics = ["captions.timed", "graphics.lower-third", "graphics.title-card"].map((id) => graphic(id, 0, 10));
    expect(secondsOf(usageReport(plan(10, { video, graphics }), facts)).picture).toEqual({ moving: 10 });
    const under = usageReport(plan(10, { video: [...video, still("l", "logo", 0, 10, undefined, 1)] }), facts);
    expect(under.sourcePicture).toEqual({ frames: 10 * FPS, basis: "estimated" });
    expect(under.notes).toEqual([{ kind: "see_through", labels: ["logo"] }]);
    // A whole picture in front of the film does hide it.
    expect(secondsOf(usageReport(plan(10, { video: [...video, still("p", "photo", 4, 10, undefined, 1)] }), facts)).picture).toEqual({ moving: 4, other: 6 });
  });

  it("tells a title card on its own from black, and says what has no recorded origin", () => {
    const report = usageReport(
      plan(12, { video: [moving("x", "mystery", 0, 3)], graphics: [graphic("graphics.title-card", 3, 6), graphic("captions.timed", 0, 12)] }),
      media({ mystery: { origin: "unknown", label: "clip 7" } })
    );
    expect(secondsOf(report).picture).toEqual({ unknown: 3, graphics: 3, black: 6 });
    expect(report.sourcePicture.frames).toBe(0);
    expect(report.notes).toEqual([{ kind: "unknown_origin", labels: ["clip 7"] }]);
    // A media the report was told nothing about is unknown too, never guessed.
    expect(secondsOf(usageReport(plan(3, { video: [moving("x", "nothing", 0, 3)] }), new Map())).picture).toEqual({ unknown: 3 });
  });

  it("needs the film's own sound in step with its picture to call it dialogue", () => {
    const facts = media({ film: { speech: says([0, 100]) } });
    const at = (soundFrom: number) => usageReport(plan(10, { video: [moving("f", "film", 0, 10, 20)], audio: [sound("s", "film", 0, 10, soundFrom)] }), facts);
    expect(secondsOf(at(20)).picture).toEqual({ dialogue: 10 });
    expect(secondsOf(at(60)).picture).toEqual({ moving: 10 });
  });
});

describe("passages", () => {
  const facts = media({ film: {}, other: {}, photo: { origin: "own" }, brand: { origin: "graphic" } });
  const of = (video: VideoLayer[], seconds: number) => usageReport(plan(seconds, { video }), facts);

  it("are not hidden by splits, small trims, a hold on the frame the motion stopped at, or a flash of something else", () => {
    const cut = of([moving("a", "film", 0, 10), moving("b", "film", 10, 20, 10.4), still("h", "film", 20, 25, 20.4), moving("c", "film", 25, 35, 20.4), still("p", "photo", 35, 35.2), moving("d", "film", 35.2, 45.2, 30.4)], 46);
    expect(cut.excerpts.count).toBe(1);
    expect(cut.excerpts.longest).toEqual({ startFrame: 0, endFrame: 45.2 * FPS, mediaId: "film", clipId: "a" });
    // 0 to 10 and 10.4 to 40.4 of the film; the hold shows nothing new.
    expect(cut.excerpts.distinctUs).toBe(40 * S);
  });

  it("run on past a flash of other film, or of another moment of the same film", () => {
    for (const flash of [moving("x", "other", 30, 30.3), still("x", "film", 30, 30.3, 500)]) {
      const report = of([moving("a", "film", 0, 30), flash, moving("b", "film", 30.3, 60, 30.3)], 60);
      expect(report.excerpts).toMatchObject({ count: 2, longest: { startFrame: 0, endFrame: 60 * FPS, clipId: "a" } });
    }
  });

  it("end where the film really jumps, another film starts, or something else takes the screen", () => {
    expect(of([moving("a", "film", 0, 10), moving("b", "film", 10, 20, 50)], 20).excerpts.count).toBe(2);
    expect(of([moving("a", "film", 0, 10), moving("b", "other", 10, 20, 10)], 20).excerpts.count).toBe(2);
    expect(of([moving("a", "film", 0, 10), still("p", "photo", 10, 14), moving("b", "film", 14, 20, 10)], 20).excerpts.count).toBe(2);
  });

  it("do not count overlapping clips twice", () => {
    const report = of([moving("a", "film", 0, 10), moving("b", "other", 4, 8, 0, 1)], 10);
    expect(report.sourcePicture.frames).toBe(10 * FPS);
    expect(report.excerpts).toMatchObject({ count: 3, distinctUs: 10 * S });
  });

  it("count a repeated shot and a frame held twice once in the footage used, and point at the repeat", () => {
    const report = of([moving("a", "film", 0, 10, 100), still("p", "photo", 10, 12), moving("b", "film", 12, 18, 104), still("bg", "brand", 18, 20), still("h1", "film", 20, 23, 300), still("bg2", "brand", 23, 25), still("h2", "film", 25, 28, 300)], 28);
    expect(report.excerpts.count).toBe(4);
    expect(report.excerpts.distinctUs).toBe(10 * S + 33_333);
    expect(report.suggestions.filter((s) => s.kind === "repeat").map((s) => [s.frame / FPS, s.clipId])).toEqual([[12, "b"], [25, "h2"]]);
    expect(report.suggestions[0].text).toBe("The picture at 0:12 was already shown at 0:04.");
  });

  it("join a quotation over a cut and a short breath, and not one taken from elsewhere", () => {
    const speech = says([0, 5], [6, 12], [60, 66]);
    const report = usageReport(plan(24, { audio: [sound("a", "film", 0, 8), sound("b", "film", 8, 12, 8), sound("c", "film", 14, 20, 60)] }), media({ film: { speech } }));
    expect(report.quotes).toMatchObject({ count: 2, longest: { startFrame: 0, endFrame: 12 * FPS, clipId: "a" }, distinctUs: 17 * S });
  });
});

describe("suggestions", () => {
  const speech = says([0, 9], [10, 14], [15, 24], [100, 104], [200, 204]);
  const quoting = (seconds: number, extra: AudioSource[] = []) => usageReport(plan(60, { audio: [sound("q1", "film", 0, seconds), ...extra] }), media({ film: { speech } }));

  it("point into a long quotation at the end of a sentence, never in the middle of a word", () => {
    const [long, ...rest] = quoting(24).suggestions;
    expect(rest).toEqual([]);
    expect(long).toMatchObject({ kind: "long_quote", frame: 14 * FPS, clipId: "q1" });
    expect(long.text).toBe("The quotation at 0:00 runs 24 s.");
    expect(long.action).toContain("a sentence ends at 0:14");
  });

  it("mention a quotation that is short enough only when it stands out from the others", () => {
    expect(quoting(14).suggestions).toEqual([]);
    const beside = quoting(14, [sound("q2", "film", 30, 34, 100), sound("q3", "film", 40, 44, 200)]).suggestions;
    expect(beside).toHaveLength(1);
    expect(beside[0].text).toBe("The quotation at 0:00 runs 14 s, and the others are about 4 s.");
  });

  it("mention film that stays on screen for over a minute with nothing else, and not when a card breaks it up", () => {
    const facts = media({ film: {}, brand: { origin: "graphic" } });
    const long = usageReport(plan(90, { video: [moving("f", "film", 5, 80)] }), facts).suggestions;
    expect(long.map((s) => [s.kind, s.frame, s.clipId])).toEqual([["long_stretch", 5 * FPS, "f"]]);
    expect(usageReport(plan(90, { video: [moving("f", "film", 5, 80), still("bg", "brand", 40, 44, undefined, 1)] }), facts).suggestions).toEqual([]);
  });

  it("find the end of a sentence that falls inside the last frame before a pause", () => {
    // The words stop 12 ms after the middle of the last frame they are heard in.
    const end = 9 * S + 12_000;
    const words = [{ startUs: 0, endUs: end }, { startUs: 11 * S, endUs: 24 * S }];
    const report = usageReport(plan(24, { audio: [sound("q", "film", 0, 24)] }), media({ film: { speech: { words, sentenceEndsUs: [end, 24 * S], exact: true } } }));
    expect(report.suggestions[0]).toMatchObject({ kind: "long_quote", clipId: "q", frame: 9 * FPS });
  });

  it("do not ask for a picture where one that may be see-through already breaks up the film", () => {
    const facts = media({ film: {}, card: { origin: "own", seeThrough: true } });
    const report = usageReport(plan(90, { video: [moving("f", "film", 0, 90), still("c", "card", 40, 50, undefined, 1)] }), facts);
    expect(report.suggestions.filter((s) => s.kind === "long_stretch")).toEqual([]);
  });

  it("say when a target is missed by a wide margin, in the kind there is too much of", () => {
    const targets = { sound: { narrator: 85, dialogue: 10, withoutSpeech: 5 }, pictures: { dialogue: 10, moving: 25, stills: 30, graphics: 20, other: 15 } };
    const facts = media({ film: {}, take: { origin: "narration", speech: says([0, 51]) }, brand: { origin: "graphic" } });
    const video = [moving("f", "film", 0, 30), still("bg", "brand", 30, 60)];
    const found = usageReport(plan(60, { video, audio: [sound("v", "take", 0, 60)] }), facts, targets);
    expect(found.targets).toEqual(targets);
    expect(found.suggestions).toHaveLength(1);
    expect(found.suggestions[0]).toMatchObject({ kind: "target", frame: 30 * FPS, clipId: "bg" });
    expect(found.suggestions[0].text).toBe("Original cards and drawings are on screen for 50% of this video, and its playbook aims for 20%. The longest stretch starts at 0:30.");
    expect(usageReport(plan(60, { video }), facts).suggestions).toEqual([]);
  });

  it("are few, each with somewhere to go, and never speak of rights or safety", () => {
    const video = Array.from({ length: 12 }, (_, i) => moving(`f${i}`, "film", i * 10, i * 10 + 10, i % 2 ? 0 : 50));
    const audio = Array.from({ length: 6 }, (_, i) => sound(`q${i}`, "film", i * 20, i * 20 + 17, i * 100));
    const report = usageReport(plan(120, { video, audio }), media({ film: { speech: says(...Array.from({ length: 6 }, (_, i): [number, number] => [i * 100, i * 100 + 17])) } }), { sound: { narrator: 85, dialogue: 10, withoutSpeech: 5 }, pictures: { dialogue: 0, moving: 0, stills: 50, graphics: 50, other: 0 } });
    expect(report.suggestions.length).toBeGreaterThan(3);
    expect(report.suggestions.length).toBeLessThanOrEqual(6);
    for (const s of report.suggestions) {
      expect(s.frame).toBeGreaterThanOrEqual(0);
      expect(s.frame).toBeLessThan(report.durationFrames);
      expect(`${s.text} ${s.action}`).not.toMatch(/copyright|fair use|legal|safe|risk|score|claim|must/i);
    }
  });
});

describe("an empty timeline", () => {
  it("is measured as nothing", () => {
    expect(usageReport(plan(0, {}), new Map())).toMatchObject({ durationFrames: 0, suggestions: [], excerpts: { count: 0, longest: null } });
  });
});

describe("targets", () => {
  const mix = { dialogueSeconds: 30, breathingSeconds: 15 };
  const production = (workflow: Production["workflow"], playbook?: unknown) => ({ workflow, brief: { playbook } }) as unknown as Production;

  it("are the video's own playbook's, in percents, with its pictures when it has them", () => {
    expect(targetsOf(production("hybrid", { mix }), new Map())).toEqual({ sound: { narrator: 85, dialogue: 10, withoutSpeech: 5 } });
    const pictures = { dialogue: 10, moving: 25, stills: 30, graphics: 20, other: 15 };
    expect(targetsOf(production("hybrid", { mix: { ...mix, pictures } }), new Map())?.pictures).toEqual(pictures);
  });

  it("are none without a mix, or for a video that has no film in it", () => {
    expect(targetsOf(production("hybrid"), new Map())).toBeNull();
    expect(targetsOf(production("script", { mix }), media({ brand: { origin: "graphic" } }))).toBeNull();
    expect(targetsOf(production("script", { mix }), media({ film: {} }))).not.toBeNull();
  });
});

describe("where a media came from", () => {
  const ID = "a".repeat(64);
  const usable = { status: "usable", basis: "person-supplied", licence: null, attribution: null, decidedBy: "person" };
  const record = (over: object = {}) => ({ mediaId: ID, provenance: { origin: { kind: "local-file" }, rights: usable }, ...over }) as unknown as MediaRecord;
  const generated = (generator: string) => record({ provenance: { origin: { kind: "generated", generator }, rights: { ...usable, status: "unknown", basis: "none", decidedBy: "none" } } });
  const production = (over: object = {}) => ({ workflow: "footage", script: null, media: [{ mediaId: ID, role: "a-roll", label: "My clip" }], ...over }) as unknown as Production;
  const quoting = { sections: [{ lines: [{ speaker: "on-camera", spoken: { mediaId: ID, fromWordId: "w1", toWordId: "w2" } }] }] };

  it("is read from its record and the production, and is unknown when neither says", () => {
    expect(originOf(record({ collection: { id: "shorts", at: "2026-12-01T00:00:00.000Z" } }), production())).toBe("source");
    expect(originOf(record(), production({ media: [{ mediaId: ID, role: "b-roll", label: "Source footage 2" }] }))).toBe("source");
    expect(originOf(record(), production({ workflow: "hybrid", script: quoting }))).toBe("source");
    // In a footage production the on-camera lines are the person's own recording.
    expect(originOf(record(), production({ script: quoting }))).toBe("own");
    expect(originOf(record(), production({ media: [{ mediaId: ID, role: "narration", label: "My voice" }] }))).toBe("narration");
    expect(originOf(generated(NARRATION_GENERATOR_ID), production())).toBe("narration");
    expect(originOf(generated("creatorbrio.brand-background"), production())).toBe("graphic");
    expect(originOf(generated("creatorbrio.something-new"), production())).toBe("unknown");
    expect(originOf(record({ provenance: { origin: { kind: "local-file" }, rights: { ...usable, status: "restricted" } } }), production())).toBe("unknown");
    expect(originOf(undefined, production())).toBe("unknown");
  });
});

describe("a transcript's words", () => {
  const word = (id: string, startUs: number, endUs: number, kind = "word") => ({ id, text: id, startUs, endUs, kind });
  const transcript = (words: unknown[], utterances: unknown[] = []) => ({ mediaId: "m", engine: "test", language: "en", words, utterances, corrections: [] }) as never;

  it("leave breaths out, know where sentences end, and are exact only when they were listened to", () => {
    const t = transcript([word("w1", 0, 10), word("w2", 10, 20, "breath"), word("w3", 20, 30)], [{ id: "s1", wordIds: ["w1", "w2", "w3"] }]);
    expect(speechOf({ transcript: t, transcriptOrigin: "speech-recognition" })).toEqual({ words: [word("w1", 0, 10), word("w3", 20, 30)], sentenceEndsUs: [30], exact: true });
    expect(speechOf({ transcript: t, transcriptOrigin: "subtitles" })?.exact).toBe(false);
  });

  it("are none when the file does not hold times", () => {
    expect(speechOf({ transcript: transcript([word("w1", 5, 2)]), transcriptOrigin: "subtitles" })).toBeNull();
    expect(speechOf({ transcript: {} as never, transcriptOrigin: "subtitles" })).toBeNull();
  });
});
