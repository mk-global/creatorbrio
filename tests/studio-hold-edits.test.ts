/**
 * The Studio's held frames (#513): freezing a frame in place under narration
 * or with everything after it moving where the clip is heard, changing a hold,
 * placing a frame from Media and returning to motion. Every plan is applied by
 * the engine, admitted against a ledger and the capability catalog, compiled,
 * and undone in one step, so "planned" means what the store, the preview and
 * the export accept. Synthetic productions only.
 */
import { describe, expect, it } from "vitest";

import { layoutOps } from "@/lib/video/autopilot/materialize";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import type { MediaRecord } from "@/lib/video/media/registry";
import { applyToHistory, createHistory, MAX_OPS_PER_CHANGE_SET, realizationDigest, undo } from "@/lib/video/production/changes";
import type { InvariantContext } from "@/lib/video/production/invariants";
import { newEditProduction, STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import { compile } from "@/lib/video/render/compile";
import { INSTAGRAM_PROFILE } from "@/lib/video/render/profile";
import { channelAt } from "@/lib/video/picture/recipe";
import { findEdits } from "@/lib/video/picture/resolve";
import { starterOf } from "@/lib/video/picture/starters";
import { framingFor, motionOf } from "@/lib/video/still-motion";
import type { EffectRecipe, TransitionRecipe } from "@/types/picture";
import { planSplit, planTrim, type Edit } from "@/lib/video/studio/edits";
import {
  FREEZE_SECONDS,
  freezeOutcome,
  isSilent,
  momentOnScreen,
  pictureAt,
  planFreeze,
  planHoldMoment,
  planReturnToMotion,
  planStillLength,
  planStillMotion,
  planUseFrame,
  stillLengthRange,
  USE_FRAME_SECONDS,
  type HoldPlan,
} from "@/lib/video/studio/hold-edits";
import { frameIndexAt, frameStartUs, momentLabel, sourceFrames, stepFrameUs } from "@/lib/video/studio/source-frames";
import type { MediaView } from "@/lib/video/studio/types";
import type { AudioClip, Clip, GraphicsClip, Production, Scene, StillClip, VideoClip } from "@/types/production";
import { handBuiltProduction } from "./helpers/production-fixtures";

const FPS = 30;
const HOLD = FREEZE_SECONDS * FPS;
const PROV = { by: "user", changeSetId: "cs-0" } as const;
const hex = (c: string) => c.repeat(64);
const FILM = hex("a");
const MUTE_FILM = hex("b");
const OTHER = hex("c");
const TAKE = hex("e");
const PHOTO = hex("d");
const us = (frames: number) => framesToSourceSpanUs(frames, FPS);

const picture = (rate = { num: 30, den: 1 }) => ({ codec: "h264", width: 1920, height: 1080, rotation: 0, frameRate: rate, variableFrameRate: false, pixelFormat: "yuv420p", bitDepth: 8, color: { primaries: null, transfer: null, matrix: null, range: null }, dynamicRange: "sdr" }) as const;
const sound = { codec: "aac", sampleRate: 48_000, channels: 2 } as const;
const media = (mediaId: string, kind: MediaView["kind"], facts: Partial<MediaView["facts"]>): MediaView => ({
  mediaId,
  kind,
  originalName: `${mediaId.slice(0, 2)}.bin`,
  sizeBytes: 1,
  importedAt: "2026-11-06T00:00:00.000Z",
  facts: { kind, container: "synthetic", ...facts },
  provenance: { origin: { kind: "local-file" }, rights: { status: "usable", basis: "person-supplied", licence: null, attribution: null, decidedBy: "person" } },
  derived: { state: "succeeded", attempts: 1, files: ["proxy.mp4"] },
});
const LIBRARY = [
  media(FILM, "video", { durationUs: 60_000_000, video: picture(), audio: sound }),
  media(MUTE_FILM, "video", { durationUs: 60_000_000, video: picture() }),
  media(OTHER, "video", { durationUs: 20_000_000, video: picture({ num: 24_000, den: 1001 }), audio: sound }),
  media(TAKE, "audio", { durationUs: 60_000_000, audio: sound }),
  media(PHOTO, "image", { video: picture() }),
];
const CONTEXT: InvariantContext = { ledger: new Map(LIBRARY.map((m) => [m.mediaId, { kind: m.kind, durationUs: m.facts.durationUs }])), capabilities: DEFAULT_CATALOG };

const film = (id: string, start: number, duration: number, inFrame: number, extra: Partial<VideoClip> = {}): VideoClip => ({ kind: "video", id, start, duration, source: { mediaId: FILM, inUs: us(inFrame), outUs: us(inFrame) + us(duration) }, provenance: PROV, ...extra });
const MUTED = { gainDb: [{ frame: 0, value: -96 }] };
const muted = (id: string, start: number, duration: number, inFrame: number, extra: Partial<VideoClip> = {}) => film(id, start, duration, inFrame, { audio: MUTED, ...extra });
const take = (id: string, start: number, duration: number): AudioClip => ({ kind: "audio", id, start, duration, source: { mediaId: TAKE, inUs: 0, outUs: us(duration) }, gainDb: [], provenance: PROV });
const photo = (id: string, start: number, duration: number, extra: Partial<StillClip> = {}): StillClip => ({ kind: "still", id, start, duration, mediaId: PHOTO, provenance: PROV, ...extra });
const captions = (id: string, start: number, duration: number, cues: [number, number, string][]): GraphicsClip => ({
  kind: "graphics", id, start, duration, layer: "front", provenance: PROV,
  capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", cues: cues.map(([from, to, text]) => ({ start: from, end: to, text })) } },
});
const title = (id: string, start: number, duration: number): GraphicsClip => ({ kind: "graphics", id, start, duration, layer: "front", provenance: PROV, capability: { id: "graphics.title-card", version: "1.0.0", params: { title: "Hello", align: "center", scrim: true } } });

type Lanes = Partial<Record<keyof typeof STUDIO_TRACKS, Clip[]>>;
function production(lanes: Lanes, realized: string[] = []): Production {
  const p = newEditProduction({ id: "p1", name: "Holds", at: "2026-01-01T00:00:00.000Z" });
  p.workflow = "hybrid";
  p.format.maxDurationMs = 90_000;
  p.media = [
    { mediaId: FILM, role: "a-roll", label: "Film" },
    { mediaId: MUTE_FILM, role: "a-roll", label: "Silent film" },
    { mediaId: TAKE, role: "narration", label: "Narration" },
    { mediaId: PHOTO, role: "image", label: "Photo" },
  ];
  p.timeline.tracks.push({ id: STUDIO_TRACKS.narration, kind: "audio", role: "voice", muted: false, clips: [] });
  for (const track of p.timeline.tracks) {
    const key = (Object.keys(STUDIO_TRACKS) as (keyof typeof STUDIO_TRACKS)[]).find((k) => STUDIO_TRACKS[k] === track.id)!;
    (track.clips as Clip[]) = structuredClone(lanes[key] ?? []);
  }
  const scene: Scene = { ...handBuiltProduction().storyboard!.scenes[0], scriptLineIds: [] };
  p.storyboard = { id: "board", scenes: [scene], structure: null, status: "draft" };
  if (realized.length > 0) scene.realization = { clipIds: realized, materializedAtRevision: 0, fingerprint: realizationDigest(p, scene.id), diverged: false };
  return p;
}

const lane = (p: Production, key: keyof typeof STUDIO_TRACKS) => p.timeline.tracks.find((t) => t.id === STUDIO_TRACKS[key])!.clips as Clip[];
const placed = (p: Production, key: keyof typeof STUDIO_TRACKS) => lane(p, key).map((c) => [c.id, c.start, c.duration]);
const clipOf = <C extends Clip>(p: Production, id: string) => p.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === id) as C;
/** The timeline without who last changed each clip, which every edit stamps. */
const content = (p: Production) => p.timeline.tracks.map((t) => (t.clips as Clip[]).map((c) => ({ ...c, provenance: null })));
const editOf = (plan: HoldPlan): Edit => {
  if (!plan.ok) throw new Error(plan.reason);
  return plan.edit;
};
const reasonOf = (plan: HoldPlan) => (plan.ok ? null : plan.reason);

/** Applies one plan as one change set and proves it: admitted, still compiled, and one undo puts the timeline back. */
function apply(p: Production, plan: HoldPlan | Edit | null): Production {
  const edit = plan && "ok" in plan ? editOf(plan) : plan;
  if (!edit) throw new Error("nothing was planned");
  const made = createHistory(p, CONTEXT);
  if (!made.ok) throw new Error(JSON.stringify(made.result));
  const base = made.history.current;
  const outcome = applyToHistory(made.history, { id: "cs-1", baseRevision: base.revision, at: "2026-12-01T00:00:00.000Z", by: "user", summary: edit.summary, ops: edit.ops }, CONTEXT);
  if (outcome.result.status !== "applied") throw new Error(JSON.stringify(outcome.result));
  const after = outcome.history.current;
  const records = new Map(LIBRARY.map((m) => [m.mediaId, m as unknown as MediaRecord]));
  const compiled = compile(after, records, { profile: INSTAGRAM_PROFILE, catalog: DEFAULT_CATALOG });
  expect(compiled.ok ? [] : compiled.issues).toEqual([]);
  const back = undo(outcome.history, { changeSetId: "cs-undo", at: "2026-12-01T00:01:00.000Z" }, CONTEXT);
  expect(back.result.status).toBe("applied");
  expect(back.history.current.timeline).toEqual(base.timeline);
  expect(back.history.current.media).toEqual(base.media);
  return structuredClone(after) as Production;
}

/** The source frame of the film on screen at a timeline frame, from the footage lane. */
function sourceFrameAt(p: Production, key: keyof typeof STUDIO_TRACKS, frame: number): number | null {
  const clip = lane(p, key).find((c) => c.start <= frame && c.start + c.duration > frame);
  if (clip?.kind === "video") return Math.round((clip.source.inUs * FPS) / 1e6) + frame - clip.start;
  return clip?.kind === "still" && clip.frameUs !== undefined ? Math.round((clip.frameUs * FPS) / 1e6) : null;
}

const NARRATED: Lanes = {
  footage: [muted("shot", 30, 300, 600, { sceneId: "scene-1" }), muted("next", 330, 90, 0)],
  narration: [take("voice", 30, 280)],
  captions: [captions("cap", 30, 300, [[0, 100, "One idea."], [100, 300, "Another idea."]])],
  titles: [title("card", 200, 60)],
};

describe("freezing silent footage in place", () => {
  it("holds the frame at the playhead and carries on from it, moving nothing else", () => {
    const p = production(NARRATED);
    const after = apply(p, planFreeze(p, "shot", 130, LIBRARY));
    expect(placed(after, "footage")).toEqual([["shot", 30, 100], ["shot-hold", 130, HOLD], ["shot-2", 220, 110], ["next", 330, 90]]);
    // The held frame is the one on screen, for the whole hold, and motion resumes from it.
    expect([129, 130, 219, 220, 221].map((f) => sourceFrameAt(after, "footage", f))).toEqual([699, 700, 700, 700, 701]);
    expect(clipOf<StillClip>(after, "shot-hold")).toMatchObject({ kind: "still", mediaId: FILM, frameUs: us(700), sceneId: "scene-1" });
    for (const key of ["narration", "captions", "titles"] as const) expect(lane(after, key)).toEqual(lane(p, key));
  });

  it("keeps the resumed footage muted, in its scene, with its exit fade", () => {
    const p = production({ footage: [muted("shot", 0, 300, 0, { sceneId: "scene-1", audio: { ...MUTED, fadeInFrames: 5, fadeOutFrames: 10 } })] });
    const after = apply(p, planFreeze(p, "shot", 100, LIBRARY));
    expect(clipOf(after, "shot-2")).toMatchObject({ sceneId: "scene-1", audio: { gainDb: [{ frame: 0, value: -96 }], fadeOutFrames: 10 } });
    expect(clipOf<VideoClip>(after, "shot").audio).toEqual({ ...MUTED, fadeInFrames: 5 });
    expect(isSilent(clipOf(after, "shot-2"), LIBRARY)).toBe(true);
  });

  it("runs the hold to the clip's end when less than half a second of motion would be left", () => {
    const p = production(NARRATED);
    // 104 frames are left at 226: after 90 held, 14 would be a sliver; at 225, 15 are half a second.
    expect(placed(apply(p, planFreeze(p, "shot", 226, LIBRARY)), "footage")).toEqual([["shot", 30, 196], ["shot-hold", 226, 104], ["next", 330, 90]]);
    expect(freezeOutcome(p, "shot", 225, LIBRARY)).toMatchObject({ frames: HOLD, resumes: true });
    expect(freezeOutcome(p, "shot", 226, LIBRARY)).toMatchObject({ frames: 104, resumes: false, moves: false });
  });

  it("holds the first frame, and a whole short clip under its own id", () => {
    const p = production({ footage: [muted("shot", 30, 300, 600)] });
    const first = apply(p, planFreeze(p, "shot", 30, LIBRARY));
    expect(placed(first, "footage")).toEqual([["shot-hold", 30, HOLD], ["shot", 120, 210]]);
    expect(sourceFrameAt(first, "footage", 120)).toBe(600);
    // Listed by its scene's realization, the clip may not disappear: the hold takes its id.
    const short = production({ footage: [muted("shot", 30, 60, 600, { sceneId: "scene-1" })] }, ["shot"]);
    const whole = apply(short, planFreeze(short, "shot", 30, LIBRARY));
    expect(lane(whole, "footage")).toMatchObject([{ kind: "still", id: "shot", start: 30, duration: 60 }]);
  });

  it("counts footage without a sound stream as silent, and a level that rises as heard", () => {
    const quiet = film("quiet", 0, 300, 0, { source: { mediaId: MUTE_FILM, inUs: 0, outUs: us(300) } });
    expect(isSilent(quiet, LIBRARY)).toBe(true);
    expect(isSilent(film("loud", 0, 300, 0), LIBRARY)).toBe(false);
    expect(isSilent(film("ramp", 0, 300, 0, { audio: { gainDb: [{ frame: 0, value: -96 }, { frame: 100, value: -20 }] } }), LIBRARY)).toBe(false);
    expect(isSilent(film("loud", 0, 300, 0), [])).toBeNull();
    const p = production({ footage: [quiet] });
    expect(freezeOutcome(p, "quiet", 100, LIBRARY)).toMatchObject({ ok: true, moves: false });
  });

  it("says why it cannot be done", () => {
    const p = production({ footage: [muted("shot", 30, 300, 600), film("loud", 330, 60, 0)], images: [photo("pic", 0, 30)] });
    expect(reasonOf(planFreeze(p, null, 40, LIBRARY))).toMatch(/Select a moving clip/);
    expect(reasonOf(planFreeze(p, "pic", 10, LIBRARY))).toMatch(/Select a moving clip/);
    expect(reasonOf(planFreeze(p, "shot", 10, LIBRARY))).toMatch(/Move the playhead inside this clip/);
    expect(reasonOf(planFreeze(p, "shot", 330, LIBRARY))).toMatch(/Move the playhead inside this clip/);
    expect(reasonOf(planFreeze(p, "loud", 340, []))).toMatch(/still being read/);
    const held = apply(p, planFreeze(p, "shot", 130, LIBRARY));
    expect(reasonOf(planFreeze(held, "shot-hold", 140, LIBRARY))).toBe("This frame is already held.");
  });
});

const DIALOGUE: Lanes = {
  footage: [film("talk", 0, 200, 300, { sceneId: "scene-1" }), film("reply", 200, 100, 900)],
  images: [photo("pic", 210, 30)],
  music: [{ ...take("bed", 0, 300), id: "bed" }],
  narration: [take("before", 0, 40), take("voice", 220, 60)],
  captions: [captions("cap", 0, 200, [[0, 60, "First words."], [60, 120, "Middle words."], [120, 200, "Last words."]]), captions("cap-2", 200, 100, [[0, 100, "A reply."]])],
  titles: [title("card", 50, 45), title("later", 100, 40)],
};

describe("freezing a clip that is heard", () => {
  it("inserts the hold and moves everything from the playhead on later by its length, on every track", () => {
    const p = production(DIALOGUE);
    expect(freezeOutcome(p, "talk", 90, LIBRARY)).toMatchObject({ ok: true, moves: true });
    const after = apply(p, planFreeze(p, "talk", 90, LIBRARY));
    expect(placed(after, "footage")).toEqual([["talk", 0, 90], ["talk-hold", 90, HOLD], ["talk-2", 180, 110], ["reply", 290, 100]]);
    expect(placed(after, "images")).toEqual([["pic", 300, 30]]);
    expect(placed(after, "narration")).toEqual([["before", 0, 40], ["voice", 310, 60]]);
    expect(placed(after, "titles")).toEqual([["card", 50, 45], ["later", 190, 40]]);
    // What spans the playhead stays where it is.
    expect(placed(after, "music")).toEqual([["bed", 0, 300]]);
    // No source frame is lost or repeated around the hold.
    expect([89, 90, 179, 180, 289].map((f) => sourceFrameAt(after, "footage", f))).toEqual([389, 390, 390, 390, 499]);
  });

  it("leaves the plan's own music for automatic production to fit again, and moves what the person laid (#559)", () => {
    const laid = { ...take("music-2", 200, 100), provenance: { by: "system" as const, changeSetId: "cs-0" } };
    const p = production({ ...DIALOGUE, music: [laid] });
    const after = apply(p, planFreeze(p, "talk", 90, LIBRARY));
    expect(placed(after, "music")).toEqual([["music-2", 200, 100]]);
    expect(clipOf<AudioClip>(after, "music-2").provenance.by).toBe("system");
    const theirs = production({ ...DIALOGUE, music: [take("music-2", 200, 100)] });
    expect(placed(apply(theirs, planFreeze(theirs, "talk", 90, LIBRARY)), "music")).toEqual([["music-2", 200 + HOLD, 100]]);
  });

  it("keeps a caption over the cut in step: it starts where it did, and its later cues move with the speech", () => {
    const p = production(DIALOGUE);
    const after = apply(p, planFreeze(p, "talk", 90, LIBRARY));
    expect(placed(after, "captions")).toEqual([["cap", 0, 290], ["cap-2", 290, 100]]);
    const params = clipOf<GraphicsClip>(after, "cap").capability.params as { cues: { start: number; end: number }[] };
    expect(params.cues.map((c) => [c.start, c.end])).toEqual([[0, 60], [60, 210], [210, 290]]);
  });

  it("keeps the level of both halves where the gain changes over the clip", () => {
    const p = production({ footage: [film("talk", 0, 200, 0, { audio: { gainDb: [{ frame: 0, value: -20 }, { frame: 200, value: 0 }] } })] });
    const after = apply(p, planFreeze(p, "talk", 100, LIBRARY));
    expect(clipOf<VideoClip>(after, "talk").audio!.gainDb).toEqual([{ frame: 0, value: -20 }, { frame: 100, value: -10 }]);
    expect(clipOf<VideoClip>(after, "talk-2").audio!.gainDb).toEqual([{ frame: 0, value: -10 }, { frame: 100, value: 0 }]);
  });

  it("refuses while narration plays across the playhead, and not when that track is muted or the take only touches it", () => {
    const over = production({ ...DIALOGUE, narration: [take("voice", 50, 100)] });
    const plan = planFreeze(over, "talk", 90, LIBRARY);
    expect(reasonOf(plan)).toMatch(/^Narration plays at this moment, and a hold would put it out of step\./);
    expect(planFreeze(over, "talk", 150, LIBRARY).ok).toBe(true);
    const track = over.timeline.tracks.find((t) => t.id === STUDIO_TRACKS.narration)!;
    if (track.kind === "audio") track.muted = true;
    expect(planFreeze(over, "talk", 90, LIBRARY).ok).toBe(true);
  });

  it("refuses a change set the store would find too long, rather than half of it", () => {
    const withPictures = (count: number) => production({ footage: [film("talk", 0, 200, 0)], images: Array.from({ length: count }, (_, i) => photo(`pic-${i}`, 100 + i, 1)) });
    expect(reasonOf(planFreeze(withPictures(MAX_OPS_PER_CHANGE_SET + 1), "talk", 90, LIBRARY))).toMatch(/Too many clips would move/);
    // A long video's clips all fit in one.
    expect(planFreeze(withPictures(1_200), "talk", 90, LIBRARY).ok).toBe(true);
  });
});

describe("returning to motion", () => {
  it("restores a frozen silent clip exactly, whatever the hold's length was changed to", () => {
    for (const at of [30, 130, 226]) {
      const p = production(NARRATED, ["shot"]);
      const frozen = apply(p, planFreeze(p, "shot", at, LIBRARY));
      expect(frozen.storyboard!.scenes[0].realization!.diverged).toBe(true);
      const { plan, how, moves } = planReturnToMotion(frozen, "shot-hold", LIBRARY);
      expect({ how, moves }).toEqual({ how: "join", moves: false });
      const back = apply(frozen, plan);
      expect(content(back)).toEqual(content(p));
      expect(back.storyboard!.scenes[0].realization!.diverged).toBe(false);
    }
    const p = production(NARRATED);
    let held = apply(p, planFreeze(p, "shot", 130, LIBRARY));
    held = apply(held, planStillLength(held, "shot-hold", 30, LIBRARY));
    held = apply(held, planHoldMoment(held, "shot-hold", us(1200)));
    expect(content(apply(held, planReturnToMotion(held, "shot-hold", LIBRARY).plan))).toEqual(content(p));
  });

  it("restores a heard clip exactly, moving everything after the hold back", () => {
    for (const at of [0, 90]) {
      const p = production({ ...DIALOGUE, narration: [take("voice", 220, 60)] });
      const frozen = apply(p, planFreeze(p, "talk", at, LIBRARY));
      const { plan, how, moves } = planReturnToMotion(frozen, "talk-hold", LIBRARY);
      expect({ how, moves }).toEqual({ how: "join", moves: true });
      expect(content(apply(frozen, plan))).toEqual(content(p));
    }
  });

  it("puts a changing level and the exit fade back over the joined clip", () => {
    const p = production({ footage: [film("talk", 0, 200, 0, { audio: { gainDb: [{ frame: 0, value: -20 }, { frame: 200, value: 0 }], fadeOutFrames: 12 } })] });
    const frozen = apply(p, planFreeze(p, "talk", 100, LIBRARY));
    const back = apply(frozen, planReturnToMotion(frozen, "talk-hold", LIBRARY).plan);
    // The level at the cut stays as a point on the same line.
    expect(clipOf<VideoClip>(back, "talk")).toMatchObject({ duration: 200, audio: { gainDb: [{ frame: 0, value: -20 }, { frame: 100, value: -10 }, { frame: 200, value: 0 }], fadeOutFrames: 12 } });
  });

  it("refuses to close the time over narration or a clip placed during the hold", () => {
    const p = production({ footage: DIALOGUE.footage, titles: [title("later", 100, 40)] });
    const frozen = apply(p, planFreeze(p, "talk", 90, LIBRARY));
    const spoken = structuredClone(frozen);
    lane(spoken, "narration").push(take("comment", 100, 60));
    expect(reasonOf(planReturnToMotion(spoken, "talk-hold", LIBRARY).plan)).toMatch(/^Narration plays during this held frame/);
    const covered = structuredClone(frozen);
    lane(covered, "titles").push(title("over", 100, 60));
    expect(reasonOf(planReturnToMotion(covered, "talk-hold", LIBRARY).plan)).toMatch(/Something else is placed over this held frame/);
  });

  it("plays the source from the held moment, muted, where no clip carries on around it", () => {
    const p = production({ images: [photo("hold", 10, 120, { mediaId: FILM, frameUs: us(500), sceneId: "scene-1" })] }, ["hold"]);
    const { plan, how } = planReturnToMotion(p, "hold", LIBRARY);
    expect(how).toBe("play");
    const after = apply(p, plan);
    expect(clipOf(after, "hold")).toMatchObject({ kind: "video", start: 10, duration: 120, source: { mediaId: FILM, inUs: us(500), outUs: us(620) }, audio: MUTED, sceneId: "scene-1" });
    // The source ends first: as much as there is, and none at its last instant.
    const near = production({ images: [photo("hold", 10, 120, { mediaId: FILM, frameUs: 59_000_000 })] });
    expect(clipOf(apply(near, planReturnToMotion(near, "hold", LIBRARY).plan), "hold").duration).toBe(30);
    const last = production({ images: [photo("hold", 10, 120, { mediaId: FILM, frameUs: 59_999_000 })] });
    expect(reasonOf(planReturnToMotion(last, "hold", LIBRARY).plan)).toMatch(/The source ends at this frame/);
  });

  it("joins the motion again when the hold is automatic production's own", () => {
    const own = { sceneId: "scene-1" };
    const p = production({ images: [muted("a", 0, 60, 0, own), photo("h", 60, 90, { mediaId: FILM, frameUs: us(60), ...own }), muted("b", 150, 60, 60, own)] }, ["a", "h", "b"]);
    const after = apply(p, planReturnToMotion(p, "h", LIBRARY).plan);
    expect(placed(after, "images")).toEqual([["a", 0, 210]]);
    // The scene lists only what is left, and stays the person's.
    expect(after.storyboard!.scenes.find((s) => s.id === "scene-1")!.realization).toMatchObject({ clipIds: ["a"], diverged: true });
    for (let f = 0; f < 210; f += 7) expect(sourceFrameAt(after, "images", f)).toBe(f);
    expect(lane(after, "images").every((c) => isSilent(c as VideoClip, LIBRARY))).toBe(true);
  });

  it("is only for held frames", () => {
    const p = production({ images: [photo("pic", 0, 30)] });
    expect(planReturnToMotion(p, "pic", LIBRARY).plan.ok).toBe(false);
  });
});

describe("a still's length", () => {
  it("trades frames with silent footage that carries on after it, whose end stays put", () => {
    const p = production(NARRATED);
    const frozen = apply(p, planFreeze(p, "shot", 130, LIBRARY));
    // The film has plenty more source; at least half a second of motion stays.
    expect(stillLengthRange(frozen, "shot-hold", LIBRARY)).toEqual({ min: 1, max: 90 + 110 - 15, moves: false });
    const longer = apply(frozen, planStillLength(frozen, "shot-hold", 150, LIBRARY));
    expect(placed(longer, "footage")).toEqual([["shot", 30, 100], ["shot-hold", 130, 150], ["shot-2", 280, 50], ["next", 330, 90]]);
    const shorter = apply(frozen, planStillLength(frozen, "shot-hold", 45, LIBRARY));
    expect(placed(shorter, "footage")).toEqual([["shot", 30, 100], ["shot-hold", 130, 45], ["shot-2", 175, 155], ["next", 330, 90]]);
    for (const q of [longer, shorter]) {
      const resumed = clipOf<VideoClip>(q, "shot-2");
      expect(resumed.source.inUs).toBe(us(700));
      expect(isSilent(resumed, LIBRARY)).toBe(true);
      expect(lane(q, "narration")).toEqual(lane(p, "narration"));
    }
    // Asked for more than there is, it takes what there is.
    expect(clipOf(apply(frozen, planStillLength(frozen, "shot-hold", 5_000, LIBRARY)), "shot-hold").duration).toBe(185);
  });

  it("gives back no more than the source has", () => {
    const p = production({ footage: [muted("shot", 0, 300, 1490)] });
    const held = apply(p, planFreeze(p, "shot", 100, LIBRARY));
    // The film's 1800 frames end 10 after the clip's own end; 90 were cut off.
    expect(stillLengthRange(held, "shot-hold", LIBRARY)!.min).toBe(1);
    lane(held, "footage").splice(2, 1, muted("shot-2", 190, 200, 1590));
    expect(stillLengthRange(held, "shot-hold", LIBRARY)!.min).toBe(80);
  });

  it("moves everything after a hold in heard footage, both ways", () => {
    const p = production({ ...DIALOGUE, narration: [take("voice", 220, 60)] });
    const frozen = apply(p, planFreeze(p, "talk", 90, LIBRARY));
    expect(stillLengthRange(frozen, "talk-hold", LIBRARY)).toEqual({ min: 1, max: null, moves: true });
    const longer = apply(frozen, planStillLength(frozen, "talk-hold", 150, LIBRARY));
    expect(placed(longer, "footage")).toEqual([["talk", 0, 90], ["talk-hold", 90, 150], ["talk-2", 240, 110], ["reply", 350, 100]]);
    expect(placed(longer, "narration")).toEqual([["voice", 370, 60]]);
    expect(content(apply(longer, planStillLength(longer, "talk-hold", HOLD, LIBRARY)))).toEqual(content(frozen));
    const spoken = structuredClone(frozen);
    lane(spoken, "narration").unshift(take("comment", 100, 100));
    expect(stillLengthRange(spoken, "talk-hold", LIBRARY)).toMatchObject({ min: HOLD, max: HOLD, reason: expect.stringMatching(/^Narration plays across/) });
    expect(reasonOf(planStillLength(spoken, "talk-hold", 100, LIBRARY))).toMatch(/^Narration plays across/);
  });

  it("is bounded by the free space for any other still, and its named motion plays over the new length", () => {
    const size = { width: 1920, height: 1080 };
    const canvas = { width: 1080, height: 1920 };
    const push = { move: "push-in", closeness: "closer", focus: { x: 0.8, y: 0.2 } } as const;
    const p = production({ images: [photo("pic", 0, 60, { framing: framingFor(push, size, canvas, 60) }), photo("wall", 100, 30)] });
    expect(stillLengthRange(p, "pic", LIBRARY)).toEqual({ min: 1, max: 100, moves: false });
    expect(stillLengthRange(p, "wall", LIBRARY)).toEqual({ min: 1, max: null, moves: false });
    const after = clipOf<StillClip>(apply(p, planStillLength(p, "pic", 500, LIBRARY)), "pic");
    expect(after.duration).toBe(100);
    expect(after.framing).toEqual(framingFor(push, size, canvas, 100));
    expect(planStillLength(p, "pic", 60, LIBRARY).ok).toBe(false);
    expect(stillLengthRange(production(NARRATED), "shot", LIBRARY)).toBeNull();
  });
});

// Found with #513: the next scene's footage can carry on from the very moment a scene's last picture holds.
describe("a hold at the edge of its scene", () => {
  const one = { sceneId: "scene-1" };
  const two = { sceneId: "scene-2" };
  /** Two scenes of five seconds, each filled to its end by its take. */
  function scenes(images: Clip[]): Production {
    const p = production({ images, narration: [{ ...take("voice-1", 0, 150), ...one }, { ...take("voice-2", 150, 150), ...two }] });
    p.storyboard!.scenes.push({ ...p.storyboard!.scenes[0], id: "scene-2" });
    return p;
  }
  const of = (p: Production, sceneId: string) => p.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === sceneId));
  const held = (start: number, duration: number, inFrame: number, scene = one) => photo("h", start, duration, { mediaId: FILM, frameUs: us(inFrame), ...scene });
  // The hold ends scene 1, and scene 2 opens on the film from exactly the held moment.
  const ENDS = [muted("a", 0, 60, 0, one), held(60, 90, 60), muted("b", 150, 150, 60, two)];

  it("changes length inside its scene only, as far as the next scene's first clip", () => {
    const p = scenes(ENDS);
    expect(layoutOps(p).moved).toEqual([]);
    expect(stillLengthRange(p, "h", LIBRARY)).toEqual({ min: 1, max: 90, moves: false });
    expect(reasonOf(planStillLength(p, "h", 150, LIBRARY))).toBe("It already has that length.");

    const shorter = apply(p, planStillLength(p, "h", 45, LIBRARY));
    expect(placed(shorter, "images")).toEqual([["a", 0, 60], ["h", 60, 45], ["b", 150, 150]]);
    const longer = apply(shorter, planStillLength(shorter, "h", 5_000, LIBRARY));
    expect(placed(longer, "images")).toEqual([["a", 0, 60], ["h", 60, 90], ["b", 150, 150]]);
    for (const q of [shorter, longer]) {
      expect(of(q, "scene-2")).toEqual(of(p, "scene-2"));
      expect(layoutOps(q)).toMatchObject({ ops: [], moved: [], apart: [], blocked: [] });
    }
  });

  it("returns to the motion before it, without joining the next scene's clip on", () => {
    const p = scenes(ENDS);
    const { plan, how, moves } = planReturnToMotion(p, "h", LIBRARY);
    expect({ how, moves }).toEqual({ how: "join", moves: false });
    const after = apply(p, plan);
    expect(placed(after, "images")).toEqual([["a", 0, 150], ["b", 150, 150]]);
    expect(of(after, "scene-2")).toEqual(of(p, "scene-2"));
    expect(layoutOps(after)).toMatchObject({ ops: [], moved: [], apart: [], blocked: [] });
  });

  it("plays the source in its own scene where only the next scene's clip follows it", () => {
    const p = scenes([held(0, 150, 60), muted("b", 150, 150, 60, two)]);
    const { plan, how } = planReturnToMotion(p, "h", LIBRARY);
    expect(how).toBe("play");
    const after = apply(p, plan);
    expect(clipOf(after, "h")).toMatchObject({ kind: "video", start: 0, duration: 150, source: { mediaId: FILM, inUs: us(60) }, audio: MUTED, sceneId: "scene-1" });
    expect(of(after, "scene-2")).toEqual(of(p, "scene-2"));
    expect(layoutOps(after)).toMatchObject({ ops: [], moved: [], apart: [], blocked: [] });
  });

  it("takes nothing from the scene before it either, where it opens its scene", () => {
    // Scene 1's footage ends at the held moment; scene 2 opens on that frame, then plays on.
    const p = scenes([muted("a", 0, 150, 0, one), held(150, 60, 150, two), muted("b", 210, 90, 150, two)]);
    const after = apply(p, planReturnToMotion(p, "h", LIBRARY).plan);
    expect(placed(after, "images")).toEqual([["a", 0, 150], ["b", 150, 150]]);
    expect(of(after, "scene-1")).toEqual(of(p, "scene-1"));
    expect(layoutOps(after)).toMatchObject({ ops: [], moved: [], apart: [], blocked: [] });
  });
});

describe("a still's motion and moment", () => {
  const size = { width: 1920, height: 1080 };
  const canvas = { width: 1080, height: 1920 };
  const push = { move: "push-in", closeness: "close", focus: { x: 0.2, y: 0.8 } } as const;

  it("frames images and held frames alike, reads the choice back, and takes it away again", () => {
    for (const extra of [{}, { mediaId: FILM, frameUs: us(10) }]) {
      const p = production({ images: [photo("pic", 0, 90, extra)] });
      const moved = apply(p, planStillMotion(p, "pic", push, size));
      expect(motionOf(clipOf<StillClip>(moved, "pic").framing, size, canvas, 90)).toEqual(push);
      expect(planStillMotion(moved, "pic", push, size)).toBeNull();
      const still = apply(moved, planStillMotion(moved, "pic", { ...push, move: "none" }, size));
      expect(clipOf<StillClip>(still, "pic").framing).toEqual([]);
    }
    const p = production(NARRATED);
    expect(planStillMotion(p, "shot", push, size)).toBeNull();
  });

  it("holds another moment under the same id, keeping place, length, motion and scene", () => {
    const framing = framingFor(push, size, canvas, 90);
    const p = production({ images: [photo("h", 30, 90, { mediaId: FILM, frameUs: us(10), framing, sceneId: "scene-1" })] }, ["h"]);
    const after = apply(p, planHoldMoment(p, "h", us(11)));
    expect({ ...clipOf(after, "h"), provenance: null }).toEqual({ ...clipOf(p, "h"), frameUs: us(11), provenance: null });
    expect(planHoldMoment(p, "h", us(10))).toBeNull();
    expect(planHoldMoment(production({ images: [photo("pic", 0, 30)] }), "pic", 5)).toBeNull();
  });
});

describe("using a frame from Media", () => {
  const LENGTH = USE_FRAME_SECONDS * FPS;
  const other = LIBRARY[2];

  it("places a silent held frame at the playhead on the images track and lists its video", () => {
    const p = production({ footage: NARRATED.footage, narration: NARRATED.narration });
    const after = apply(p, planUseFrame(p, other, 1_234_567, 60, "clip-new"));
    expect(after.media.at(-1)).toEqual({ mediaId: OTHER, role: "b-roll", label: "cc.bin" });
    expect(lane(after, "images")).toMatchObject([{ kind: "still", id: "clip-new", start: 60, duration: LENGTH, mediaId: OTHER, frameUs: 1_234_567, sceneId: "scene-1" }]);
    expect(lane(after, "footage")).toEqual(lane(p, "footage"));
    expect(lane(after, "narration")).toEqual(lane(p, "narration"));
    // Listed already: only the clip is added. Over nothing: no scene.
    const again = editOf(planUseFrame(after, other, 0, 2_000, "clip-3"));
    expect(again.ops).toEqual([{ op: "insertClip", trackId: STUDIO_TRACKS.images, clip: { kind: "still", id: "clip-3", start: 2_000, duration: LENGTH, mediaId: OTHER, frameUs: 0 } }]);
  });

  it("lets a clip that spans it carry on afterwards as if it had kept running", () => {
    const p = production({ images: [muted("shot", 0, 300, 600, { sceneId: "scene-1" })] }, ["shot"]);
    const after = apply(p, planUseFrame(p, other, 0, 60, "clip-new"));
    expect(placed(after, "images")).toEqual([["shot", 0, 60], ["clip-new", 60, 120], ["shot-2", 180, 120]]);
    expect([59, 180, 299].map((f) => sourceFrameAt(after, "images", f))).toEqual([659, 780, 899]);
    expect(isSilent(clipOf(after, "shot-2"), LIBRARY)).toBe(true);
  });

  it("cuts back what it partly covers and removes what it covers", () => {
    const p = production({ images: [muted("a", 0, 100, 0), photo("b", 100, 30), muted("c", 130, 100, 300), photo("d", 230, 30)] });
    const after = apply(p, planUseFrame(p, other, 0, 60, "clip-new"));
    expect(placed(after, "images")).toEqual([["a", 0, 60], ["clip-new", 60, 120], ["c", 180, 50], ["d", 230, 30]]);
    expect(sourceFrameAt(after, "images", 180)).toBe(350);
    expect(isSilent(clipOf(after, "c"), LIBRARY)).toBe(true);
  });

  it("cuts a moving still where it is, so its motion runs on past the frame", () => {
    const framing = [{ frame: 0, value: { x: 0, y: 0, width: 600, height: 1000 } }, { frame: 300, value: { x: 300, y: 0, width: 600, height: 1000 } }];
    const p = production({ images: [photo("pic", 0, 300, { framing })] });
    const after = apply(p, planUseFrame(p, other, 0, 60, "clip-new"));
    const crops = (id: string) => clipOf<StillClip>(after, id).framing!.map((k) => [k.frame, k.value.x]);
    expect(crops("pic")).toEqual([[0, 0], [60, 60]]);
    expect(crops("pic-2")).toEqual([[0, 180], [120, 300]]);
  });

  it("covers clips automatic production made for its whole length", () => {
    const own = { sceneId: "scene-1" };
    const p = production({ images: [muted("a", 0, 60, 0, own), muted("b", 60, 50, 60, own), muted("c", 110, 50, 110, own), muted("d", 160, 90, 160, own)] }, ["a", "b", "c", "d"]);
    const after = apply(p, planUseFrame(p, other, 0, 30, "clip-new"));
    expect(placed(after, "images")).toEqual([["a", 0, 30], ["clip-new", 30, 120], ["c", 150, 10], ["d", 160, 90]]);
    const two = apply(p, planUseFrame(p, other, 0, 55, "clip-new"));
    expect(placed(two, "images")).toEqual([["a", 0, 55], ["clip-new", 55, 120], ["d", 175, 75]]);
    expect(clipOf(two, "clip-new")).toMatchObject({ kind: "still", mediaId: OTHER, sceneId: "scene-1" });
  });

  it("ends with the scene of the picture under the playhead, so laying the scenes out again moves nothing", () => {
    const one = { sceneId: "scene-1" };
    const two = { sceneId: "scene-2" };
    // Scene 1 ends at 150, where its narration does: its picture ends a little before.
    const p = production({
      images: [muted("a", 0, 140, 0, one), muted("b", 150, 150, 300, two)],
      narration: [{ ...take("voice-1", 0, 150), ...one }, { ...take("voice-2", 150, 150), ...two }],
      captions: [{ ...captions("cap-1", 0, 150, [[0, 150, "One idea."]]), ...one }, { ...captions("cap-2", 150, 150, [[0, 150, "Another idea."]]), ...two }],
    });
    p.storyboard!.scenes.push({ ...p.storyboard!.scenes[0], id: "scene-2" });
    const second = (d: Production) => d.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === "scene-2"));
    expect(layoutOps(p).moved).toEqual([]);

    // One second before the scene's end: the frame lasts that second, not four.
    const after = apply(p, planUseFrame(p, other, 0, 120, "clip-new"));
    expect(placed(after, "images")).toEqual([["a", 0, 120], ["clip-new", 120, 30], ["b", 150, 150]]);
    expect(clipOf(after, "clip-new")).toMatchObject({ sceneId: "scene-1" });
    expect(second(after)).toEqual(second(p));
    expect(layoutOps(after)).toMatchObject({ ops: [], moved: [], apart: [], blocked: [] });
  });

  it("says why it cannot be placed", () => {
    const p = production({});
    expect(reasonOf(planUseFrame(p, LIBRARY[4], 0, 0, "x"))).toMatch(/Only a video/);
    expect(reasonOf(planUseFrame(p, other, 20_000_000, 0, "x"))).toMatch(/ends before this moment/);
    p.timeline.tracks = p.timeline.tracks.filter((t) => t.id !== STUDIO_TRACKS.images);
    expect(reasonOf(planUseFrame(p, other, 0, 0, "x"))).toMatch(/no images track/);
  });

  it("opens the picker on the moment on screen", () => {
    const p = production({ footage: [muted("shot", 30, 300, 600)], images: [photo("h", 100, 30, { mediaId: FILM, frameUs: 7 })] });
    expect(momentOnScreen(p, FILM, 40)).toBe(us(610));
    expect(momentOnScreen(p, FILM, 110)).toBe(7);
    expect(momentOnScreen(p, OTHER, 40)).toBe(0);
    expect(pictureAt(p, 110)!.id).toBe("h");
    expect(pictureAt(p, 500)).toBeNull();
  });
});

// Found with #513: a freeze leaves muted footage in several pieces, and the engine drops the keyframe a cut leaves behind.
describe("splitting and trimming muted footage", () => {
  it("keeps every piece muted", () => {
    const p = production({ footage: [muted("shot", 0, 300, 0)] });
    const split = apply(p, planSplit(p, "shot", 100));
    expect(isSilent(clipOf(split, "shot-2"), LIBRARY)).toBe(true);
    const trimmed = apply(p, planTrim(p, "shot", "in", 100, 60_000_000));
    expect(isSilent(clipOf(trimmed, "shot"), LIBRARY)).toBe(true);
    // Nothing is cut away at the other end, so nothing more is sent.
    expect(planTrim(p, "shot", "out", 200, 60_000_000)!.ops).toHaveLength(1);
  });
});

describe("a source video's own frames", () => {
  const frames = sourceFrames(LIBRARY[2], FPS)!;

  it("steps by the video's rate, not the timeline's, and stops at its ends", () => {
    expect(frames.rate).toEqual({ num: 24_000, den: 1001 });
    for (const i of [0, 1, 2, 23, 24, 100, 479]) expect(frameIndexAt(frames, frameStartUs(frames, i))).toBe(i);
    expect(stepFrameUs(frames, 0, 1)).toBe(41_708);
    expect(stepFrameUs(frames, 41_708, -1)).toBe(0);
    // A held time between two frames shows the earlier one, and steps from it.
    expect(stepFrameUs(frames, 60_000, 1)).toBe(83_417);
    expect(stepFrameUs(frames, 0, -1)).toBeNull();
    expect(frameStartUs(frames, frames.last)).toBeLessThan(20_000_000);
    expect(frameStartUs(frames, frames.last + 1)).toBeGreaterThanOrEqual(20_000_000);
    expect(stepFrameUs(frames, frameStartUs(frames, frames.last), 1)).toBeNull();
  });

  it("uses the timeline's rate when the video's is unknown, and answers nothing without a length", () => {
    const unknown = media(OTHER, "video", { durationUs: 1_000_000, video: { ...picture(), frameRate: null } });
    expect(sourceFrames(unknown, FPS)).toEqual({ rate: { num: 30, den: 1 }, last: 29 });
    expect(sourceFrames(media(OTHER, "video", { video: picture() }), FPS)).toBeNull();
    expect(sourceFrames(undefined, FPS)).toBeNull();
  });

  it("writes a moment as a time", () => {
    expect([0, 1_234_567, 61_500_000, 3_723_040_000].map(momentLabel)).toEqual(["0:00.00", "0:01.23", "1:01.50", "1:02:03.04"]);
  });
});

describe("a held frame in a shot that is treated (#615)", () => {
  const push = starterOf("starter-push-in")!.recipe as EffectRecipe;
  const dissolve = starterOf("starter-dissolve")!.recipe as TransitionRecipe;
  const treated = (lanes: Lanes = NARRATED): Production => {
    const p = production(lanes);
    p.timeline.picture = [
      { id: "look-1", kind: "effect", by: "user", over: { clip: { clipId: "shot", sceneId: "scene-1" } }, recipe: push },
      { id: "look-2", kind: "transition", by: "user", into: { clip: { clipId: "shot", sceneId: "scene-1" } }, recipe: dissolve },
    ];
    return p;
  };
  const looks = (p: Production) => {
    const found = findEdits(p);
    return { into: found.transitions.map((t) => t.into.clip.id), effects: found.effects.map((e) => [e.startFrame, e.durationFrames]).sort((a, b) => a[0] - b[0]), idle: found.idle.length };
  };
  const zoom = (r: EffectRecipe, t: number) => channelAt(r.layer.channels.zoom, 1, t);

  it("keeps the look its moment had for as long as it is held, and has the whole look back when motion returns", () => {
    const p = treated();
    const held = apply(p, planFreeze(p, "shot", 130, LIBRARY));
    const at = (id: string) => clipOf(held, id);
    const hold = lane(held, "footage").find((c) => c.kind === "still")!;
    expect(looks(held)).toEqual({ into: ["shot"], effects: [[30, 100], [130, HOLD], [130 + HOLD, 200 - HOLD]], idle: 0 });
    const still = findEdits(held).effects.find((e) => e.shot!.clip.id === hold.id)!.edit.recipe;
    expect([still.comes, still.leaves, zoom(still, 0), zoom(still, 1)]).toEqual([0, 0, expect.closeTo(zoom(push, 100 / 299), 5), expect.closeTo(zoom(push, 100 / 299), 5)]);
    expect(at("shot").duration).toBe(100);
    const back = apply(held, planReturnToMotion(held, hold.id, LIBRARY).plan);
    expect(looks(back)).toMatchObject({ into: ["shot"], idle: 0 });
    expect(back.timeline.picture).toHaveLength(2);
    expect(findEdits(back).effects).toHaveLength(1);
    const again = findEdits(back).effects[0].edit.recipe;
    expect([again.comes, again.leaves]).toEqual([push.comes, push.leaves]);
    expect([zoom(again, 0), zoom(again, 1)]).toEqual([expect.closeTo(zoom(push, 0), 5), expect.closeTo(zoom(push, 1), 5)]);
  });

  it("begins with the transition and the look of its shot when its first frame is held", () => {
    const p = treated();
    const held = apply(p, planFreeze(p, "shot", 30, LIBRARY));
    const hold = lane(held, "footage").find((c) => c.kind === "still")!;
    expect(looks(held)).toMatchObject({ into: [hold.id], idle: 0 });
    expect(looks(held).effects.map(([start]) => start)).toEqual([30, 30 + HOLD]);
    const back = apply(held, planReturnToMotion(held, hold.id, LIBRARY).plan);
    expect(looks(back)).toMatchObject({ into: ["shot"], idle: 0 });
    expect(back.timeline.picture).toHaveLength(2);
  });

  it("goes on into a hold that lasts to the end of its shot", () => {
    const p = treated();
    const held = apply(p, planFreeze(p, "shot", 325, LIBRARY));
    expect(looks(held)).toEqual({ into: ["shot"], effects: [[30, 295], [325, 5]], idle: 0 });
  });
});

it("freezes and plays on a shot whose transition comes out of a locked scene, which it leaves as it was (#626)", () => {
  const p = production({ footage: [muted("theirs", 0, 60, 300, { sceneId: "scene-1" }), muted("shot", 60, 120, 900)] }, ["theirs"]);
  p.storyboard!.scenes[0].status = "locked";
  p.timeline.picture = [{ id: "look-1", kind: "transition", by: "user", into: { clip: { clipId: "shot" } }, recipe: starterOf("starter-dissolve")!.recipe as TransitionRecipe }];
  const cut = (doc: Production) => findEdits(doc).transitions.map((t) => [t.after?.clip.id, t.into.clip.start]);
  expect(cut(p)).toEqual([["theirs", 60]]);
  // `apply` throws where the engine refuses.
  const frozen = apply(p, planFreeze(p, "shot", 60, LIBRARY));
  expect(cut(frozen)).toEqual([["theirs", 60]]);
  const hold = lane(frozen, "footage").find((c) => c.kind === "still")!;
  expect(cut(apply(frozen, planReturnToMotion(frozen, hold.id, LIBRARY).plan))).toEqual([["theirs", 60]]);
  // The transition itself is part of the locked scene's picture, and stays.
  expect(() => apply(p, { summary: "Remove", ops: [{ op: "setPictureEdits", edits: [] }] } as unknown as Edit)).toThrow("is locked");
});
