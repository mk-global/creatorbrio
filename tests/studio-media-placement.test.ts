/**
 * "Add to timeline" in the Studio's media bin (#150): one change set that
 * lists the media (only when the production does not yet) and places one
 * clip at the end of its Studio track, with a source range inside the media
 * and a whole-frame duration that agrees with it. Checked against the pure
 * engine and admission with a ledger, so "accepted" means what the store
 * would accept.
 */
import { describe, expect, it } from "vitest";

import { backgroundMediaId } from "@/lib/video/autopilot/materialize";
import { applyChangeSet } from "@/lib/video/production/changes";
import { newEditProduction, STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { durationMatchesSourceSpan } from "@/lib/video/production/time";
import type { LedgerMedia } from "@/lib/video/production/invariants";
import { libraryOrder } from "@/lib/video/studio/media-library";
import { mediaInProduction, mediaLabel, mediaName, musicByHand, placeMedia, planMusic, STILL_SECONDS, trackEnd, wholeFrames } from "@/lib/video/studio/media-placement";
import type { MediaView, ProductionOp } from "@/lib/video/studio/types";
import type { FrameRate, Production } from "@/types/production";

const hex = (c: string) => c.repeat(64);

function media(kind: MediaView["kind"], mediaId: string, durationUs?: number, originalName = `${kind}.bin`): MediaView {
  return {
    mediaId,
    kind,
    originalName,
    sizeBytes: 1,
    importedAt: "2026-11-06T00:00:00.000Z",
    facts: { kind, container: "synthetic", ...(durationUs === undefined ? {} : { durationUs }) },
    provenance: { origin: { kind: "local-file" }, rights: { status: "usable", basis: "person-supplied", licence: null, attribution: null, decidedBy: "person" } },
    derived: { state: "queued", attempts: 0, files: [] },
  };
}

const VIDEO = media("video", hex("a"), 2_016_000, "footage.mov");
const AUDIO = media("audio", hex("b"), 5_000_000, "music.m4a");
const IMAGE = media("image", hex("c"), undefined, "still.png");

const ledger = (...list: MediaView[]) => new Map<string, LedgerMedia>(list.map((m) => [m.mediaId, { kind: m.kind, durationUs: m.facts.durationUs }]));

function fresh(fps: FrameRate = 30): Production {
  const p = newEditProduction({ id: "placement", name: "Placement", at: "2026-01-01T00:00:00.000Z" });
  return { ...p, format: { ...p.format, fps }, deliverables: p.deliverables.map((d) => ({ ...d, format: { ...d.format, fps } })) };
}

let n = 0;
function commit(production: Production, ops: ProductionOp[], ...known: MediaView[]): Production {
  const result = applyChangeSet(
    production,
    { id: `cs-${++n}`, baseRevision: production.revision, at: "2026-01-02T00:00:00.000Z", by: "user", summary: "Add", ops },
    { ledger: ledger(...known) }
  );
  if (result.status !== "applied") throw new Error(JSON.stringify(result));
  return result.production;
}

function place(production: Production, m: MediaView, clipId: string): { summary: string; ops: ProductionOp[] } {
  const placed = placeMedia(production, m, clipId);
  if (!placed.ok) throw new Error(placed.reason);
  expect(placed.clipId).toBe(clipId);
  return placed;
}

const clipsOn = (p: Production, trackId: string) => p.timeline.tracks.find((t) => t.id === trackId)!.clips;

describe("using a file as music (#559)", () => {
  const SONG = media("audio", hex("d"), 90_000_000, "slow.m4a");
  const planned = (): Production => ({ ...fresh(), storyboard: { structure: { formula: "x", hook: "", payoff: "", cta: null }, scenes: [], approvedAt: null } as unknown as Production["storyboard"] });

  it("puts it in the plan for the whole video, and takes away what was placed by hand", () => {
    const { ops } = planMusic(planned(), SONG)!;
    expect(ops).toEqual([
      { op: "addMedia", media: { mediaId: SONG.mediaId, role: "music", label: "slow.m4a" } },
      { op: "setStoryStructure", structure: expect.objectContaining({ music: { mediaId: SONG.mediaId, level: "quiet", scenes: null } }) },
    ]);
    const OLDER = media("audio", hex("e"), 60_000_000, "older.m4a");
    const byHand = commit(fresh(), place(fresh(), OLDER, "mine").ops, OLDER);
    expect(clipsOn(byHand, STUDIO_TRACKS.music).map((c) => c.id)).toEqual(["mine"]);
    const plan = planMusic({ ...byHand, storyboard: planned().storyboard }, SONG)!;
    expect(plan.summary).toBe("Use as music, in place of the music there");
    expect(plan.ops).toContainEqual({ op: "removeClip", clipId: "mine", ripple: false });
    // A sound that is not music is no part of it: it stays, and the music goes on being fitted around nothing.
    const effect = commit(fresh(), place(fresh(), AUDIO, "slam").ops, AUDIO);
    expect(musicByHand(effect)).toBe(false);
    expect(planMusic({ ...effect, storyboard: planned().storyboard }, SONG)!.ops.map((op) => op.op)).toEqual(["addMedia", "setStoryStructure"]);
  });

  it("offers it only in a video with a plan, for a person's own file whose use is on record and that is long enough", () => {
    expect(planMusic(fresh(), SONG)).toBeNull();
    expect(planMusic(planned(), AUDIO)).toBeNull();
    expect(planMusic(planned(), VIDEO)).toBeNull();
    expect(planMusic(planned(), { ...SONG, provenance: { ...SONG.provenance, rights: { ...SONG.provenance.rights, status: "unknown" } } } as MediaView)).toBeNull();
    expect(planMusic(planned(), { ...SONG, provenance: { ...SONG.provenance, origin: { kind: "generated" } } } as unknown as MediaView)).toBeNull();
  });
});

describe("adding media to the timeline", () => {
  it("lists a video as a-roll and places it on the footage track over the whole media", () => {
    const { summary, ops } = place(fresh(), VIDEO, "c1");
    expect(summary).toBe("Add footage.mov");
    // 2.016 s at 30 fps is 60.48 frames: 60 whole frames, exactly 2 s of source.
    expect(ops).toEqual([
      { op: "addMedia", media: { mediaId: VIDEO.mediaId, role: "a-roll", label: "footage.mov" } },
      { op: "insertClip", trackId: STUDIO_TRACKS.footage, clip: { kind: "video", id: "c1", start: 0, duration: 60, source: { mediaId: VIDEO.mediaId, inUs: 0, outUs: 2_000_000 } } },
    ]);
    const after = commit(fresh(), ops, VIDEO);
    expect(clipsOn(after, STUDIO_TRACKS.footage)).toEqual([expect.objectContaining({ id: "c1", start: 0, duration: 60 })]);
  });

  it("puts a sound that is not music on a track of its own, made when it is first needed", () => {
    const { ops } = place(fresh(), AUDIO, "slam");
    expect(ops.map((op) => op.op)).toEqual(["addMedia", "addTrack", "insertClip"]);
    const once = commit(fresh(), ops, AUDIO);
    expect(clipsOn(once, STUDIO_TRACKS.music)).toEqual([]);
    expect(once.timeline.tracks.at(-1)).toMatchObject({ id: STUDIO_TRACKS.sounds, kind: "audio", role: "sfx", muted: false });
    const twice = place(once, AUDIO, "again");
    expect(twice.ops).toEqual([expect.objectContaining({ op: "insertClip", trackId: STUDIO_TRACKS.sounds, clip: expect.objectContaining({ start: 150 }) })]);
    // Nor is a take a narration engine made, however long it is.
    const take = { ...media("audio", hex("f"), 40_000_000, "take.wav"), provenance: { origin: { kind: "generated" }, rights: { status: "unknown" } } } as unknown as MediaView;
    expect(place(fresh(), take, "take").ops.at(-1)).toMatchObject({ trackId: STUDIO_TRACKS.sounds });
  });

  it("lists audio as music with an empty gain envelope, and an image as a three-second still", () => {
    const SONG = media("audio", hex("d"), 20_000_000, "music.m4a");
    const audio = place(fresh(), SONG, "m1").ops;
    expect(audio[0]).toEqual({ op: "addMedia", media: { mediaId: SONG.mediaId, role: "music", label: "music.m4a" } });
    expect(audio[1]).toEqual({ op: "insertClip", trackId: STUDIO_TRACKS.music, clip: { kind: "audio", id: "m1", start: 0, duration: 600, source: { mediaId: SONG.mediaId, inUs: 0, outUs: 20_000_000 }, gainDb: [] } });
    const image = place(fresh(), IMAGE, "s1").ops;
    expect(image).toEqual([
      { op: "addMedia", media: { mediaId: IMAGE.mediaId, role: "image", label: "still.png" } },
      { op: "insertClip", trackId: STUDIO_TRACKS.images, clip: { kind: "still", id: "s1", start: 0, duration: STILL_SECONDS * 30, mediaId: IMAGE.mediaId } },
    ]);
    const after = commit(commit(fresh(), audio, SONG), image, SONG, IMAGE);
    expect(after.media.map((m) => m.role)).toEqual(["music", "image"]);
  });

  it("places the next clip where the track's last clip ends and does not list the media twice", () => {
    let p = commit(fresh(), place(fresh(), VIDEO, "c1").ops, VIDEO);
    expect(trackEnd(p, STUDIO_TRACKS.footage)).toBe(60);
    expect(mediaInProduction(p, VIDEO.mediaId)).toBe(true);
    expect(mediaInProduction(p, AUDIO.mediaId)).toBe(false);
    const second = place(p, VIDEO, "c2").ops;
    expect(second).toEqual([expect.objectContaining({ op: "insertClip", clip: expect.objectContaining({ id: "c2", start: 60 }) })]);
    p = commit(p, second, VIDEO);
    expect(clipsOn(p, STUDIO_TRACKS.footage).map((c) => [c.id, c.start])).toEqual([["c1", 0], ["c2", 60]]);
    // Other tracks start from their own end, not the timeline's.
    expect(place(p, IMAGE, "s1").ops[1]).toMatchObject({ clip: { start: 0 } });
  });

  it("keeps the source range inside the media and in agreement with the duration at every rate", () => {
    const rates: FrameRate[] = [24, 25, 30, 60];
    const durations = [1, 33_333, 33_334, 41_667, 999_999, 1_000_000, 2_002_000, 7_777_777, 59_999_999, 3_600_000_001];
    for (const fps of rates) {
      for (const durationUs of durations) {
        const m = media("video", hex("d"), durationUs);
        const placed = placeMedia(fresh(fps), m, "c1");
        const frames = wholeFrames(durationUs, fps);
        if (frames < 1) {
          expect(placed).toEqual({ ok: false, reason: expect.stringContaining("shorter than one frame") });
          continue;
        }
        if (!placed.ok) throw new Error(placed.reason);
        const clip = (placed.ops[1] as Extract<ProductionOp, { op: "insertClip" }>).clip as { duration: number; source: { inUs: number; outUs: number } };
        expect(clip.duration).toBe(frames);
        expect(clip.source.inUs).toBe(0);
        expect(clip.source.outUs).toBeLessThanOrEqual(durationUs);
        expect(durationMatchesSourceSpan(clip.duration, 0, clip.source.outUs, fps)).toBe(true);
      }
    }
  });

  it("refuses media without a length and productions without the Studio's tracks", () => {
    expect(placeMedia(fresh(), media("audio", hex("e")), "c1")).toEqual({ ok: false, reason: expect.stringContaining("shorter than one frame") });
    const bare = { ...fresh(), timeline: { ...fresh().timeline, tracks: fresh().timeline.tracks.filter((t) => t.id !== STUDIO_TRACKS.music) } };
    expect(placeMedia(bare, media("audio", hex("d"), 20_000_000), "c1")).toEqual({ ok: false, reason: expect.stringContaining("no music track") });
  });

  it("labels media by file name within the document's limit", () => {
    expect(mediaLabel("clip.mov")).toBe("clip.mov");
    expect(mediaLabel("  tab\there.mov ")).toBe("tab here.mov");
    expect(mediaLabel("\u0007")).toBe("Untitled media");
    expect(mediaLabel("x".repeat(255))).toHaveLength(200);
    // A pair of surrogates is never cut in half.
    expect(mediaLabel("x".repeat(199) + "\u{1F3AC}" + "y")).toBe("x".repeat(199));
    const long = place(fresh(), media("video", hex("f"), 1_000_000, `${"long name ".repeat(10)}.mov`), "c1");
    expect(long.summary.length).toBeLessThanOrEqual(64);
    expect(long.summary.endsWith("…")).toBe(true);
  });
});

describe("the media bin's list (#499)", () => {
  const made = (kind: MediaView["kind"], mediaId: string, originalName: string): MediaView => ({
    ...media(kind, mediaId, 1_000_000, originalName),
    provenance: { ...media(kind, mediaId).provenance, origin: { kind: "generated", generator: "creatorbrio.synthetic", generatorVersion: "1", model: null, inputSha256: hex("0") } },
  });

  it("names a person's file by its name and a generated one by what it is", () => {
    expect(mediaName(VIDEO)).toBe("footage.mov");
    expect(mediaName(made("audio", hex("d"), "narration-auto-1-abc.wav"))).toBe("Narration");
    expect(mediaName(made("image", hex("e"), "background-abc.png"))).toBe("Background image");
    // So is the step that adds it, which Undo names, and its label in the production.
    const added = place(fresh(), made("audio", hex("d"), "narration-auto-1-abc.wav"), "c1");
    expect(added.summary).toBe("Add Narration");
    expect(added.ops[0]).toMatchObject({ op: "addMedia", media: { label: "Narration" } });
  });

  it("never makes a background the person adds the one automatic production draws its title cards on", () => {
    const other = made("image", hex("e"), "background-other.png");
    const production = commit(fresh(), place(fresh(), other, "c1").ops, other);
    expect(production.media.map((m) => m.mediaId)).toEqual([other.mediaId]);
    expect(backgroundMediaId(production)).toBeNull();
  });

  it("lists the person's files, then what was made for this production, then the rest, each as listed", () => {
    const other = made("audio", hex("d"), "narration-other.wav");
    const mine = made("audio", hex("e"), "narration-mine.wav");
    const production = commit(fresh(), place(fresh(), mine, "c1").ops, mine);
    expect(libraryOrder([other, mine, AUDIO, VIDEO], production)).toEqual([AUDIO, VIDEO, mine, other]);
  });
});
