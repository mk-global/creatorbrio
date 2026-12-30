import { describe, expect, it } from "vitest";

import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { cuesOfText } from "@/lib/video/capabilities/captions";
import type { CapabilityCatalog, CapabilityDefinition } from "@/lib/video/capabilities/types";
import { realizationDigest } from "@/lib/video/production/changes";
import { captionShown, isAutomaticCaption, NARRATION_GENERATOR_ID, playedWords, sceneCaptionSource, wordCues } from "@/lib/video/production/narration";
import type { MediaRecord } from "@/lib/video/media/registry";
import { compile } from "@/lib/video/render/compile";
import { INSTAGRAM_PROFILE } from "@/lib/video/render/profile";
import type { GraphicsClip, Production } from "@/types/production";
import { footageProduction } from "./helpers/production-fixtures";

// Which words a captions clip shows (#345): an automatic caption (stamped
// `system`, in a scene of a production with a script) shows what the scene's
// lines that may be narrated say, and in a scene edited by hand keeps its words
// while they are still a run of the script's words; any other captions clip
// shows what it holds unless its scene has a held line. Hand-built productions, so each
// condition of the rule is its own case; the realistic runs are in
// `autopilot-script.test.ts`. 30 fps: a 90 frame clip is three seconds.

const FRAMES = 90;
const OK = "claim-ok";
const UNVERIFIED = "claim-unverified";

const OLD_LINE = "The line as it stood when the scene was realized.";
const NEW_LINE = "The line as the script says it now.";
const SECOND_LINE = "A second line that cites nothing.";

type Stamp = "system" | "user" | "agent";
interface Options {
  stamp?: Stamp;
  /** The words the clip holds. */
  stored?: string;
  /** The scene's lines, as `[id, text, claimIds]`. */
  lines?: Array<[string, string, string[]]>;
  /** The line ids the scene lists. */
  sceneLineIds?: string[];
  script?: boolean;
  scene?: boolean;
  /** The clip's capability, when it is not `captions.timed`. */
  capability?: { id: string; version: string };
  /** The params the clip stores; by default what realization writes for `stored`. */
  params?: Record<string, unknown>;
  /** The scene's realization is recorded, for the clip as it is: the scene is exactly as realization made it. */
  realized?: boolean;
  /** A second captions clip of the scene (as a split makes), holding these words after the first, stamped like the first unless `secondStamp` says otherwise. */
  second?: string;
  secondStamp?: Stamp;
}

function production(options: Options = {}): Production {
  const { stamp = "system", stored = OLD_LINE, script = true, scene = true } = options;
  const lines = options.lines ?? [["line-1", NEW_LINE, []]];
  const base = footageProduction();
  const clip = {
    kind: "graphics",
    id: "scene-1-cap",
    start: 0,
    duration: FRAMES,
    capability: {
      ...(options.capability ?? { id: "captions.timed", version: "1.0.0" }),
      params: options.params ?? { preset: "sentence", position: "lower", cues: cuesOfText(stored, FRAMES) },
    },
    layer: "front",
    sceneId: "scene-1",
    provenance: { by: stamp, changeSetId: "cs-1" },
  } as unknown as GraphicsClip;
  const sibling = options.second === undefined ? [] : [{ ...clip, id: "scene-1-cap-2", start: FRAMES, provenance: { by: options.secondStamp ?? stamp, changeSetId: "cs-2" }, capability: { ...clip.capability, params: { preset: "sentence", position: "lower", cues: cuesOfText(options.second, FRAMES) } } }];
  const doc = {
    ...base,
    format: { ...base.format, width: 1080, height: 1920, fps: 30 },
    media: [],
    research: {
      sources: [],
      claims: [
        { id: OK, text: "A claim the person asserts.", sourceIds: [], status: "user-asserted" },
        { id: UNVERIFIED, text: "A claim nothing has judged.", sourceIds: [], status: "sourced" },
      ],
    },
    script: script ? { origin: "generated", sections: [{ id: "sec-1", role: "point", lines: lines.map(([id, text, claimIds]) => ({ id, speaker: "narrator", text, claimIds })) }], status: "draft" } : null,
    storyboard: scene ? { id: "board", scenes: [{ id: "scene-1", title: "A scene", scriptLineIds: options.sceneLineIds ?? lines.map(([id]) => id), status: "realized", approvals: [], comments: [] }], structure: null, status: "draft" } : null,
    review: { comments: [] },
    timeline: {
      tracks: [{ id: "t-captions", kind: "graphics", hidden: false, clips: [clip, ...sibling] }],
      captions: { presetId: null, hidden: false },
      audio: { masterLufs: -14, ducking: { depthDb: 12, attackMs: 80, releaseMs: 300 } },
      markers: [],
    },
  } as unknown as Production;
  if (options.realized && doc.storyboard) {
    const [first] = doc.storyboard.scenes;
    first.realization = { clipIds: ["scene-1-cap"], materializedAtRevision: 1, fingerprint: realizationDigest(doc, "scene-1"), diverged: false };
  }
  return doc;
}

const run = (p: Production, catalog: CapabilityCatalog = DEFAULT_CATALOG) => {
  const result = compile(p, new Map(), { profile: INSTAGRAM_PROFILE, catalog });
  if (!result.ok) throw new Error(`expected a plan, got ${JSON.stringify(result.issues)}`);
  return result.plan;
};
const shown = (p: Production, catalog?: CapabilityCatalog) => run(p, catalog).captions.map((c) => c.text).join(" ");
const clipOf = (p: Production) => p.timeline.tracks[0].clips[0] as GraphicsClip;

describe("an automatic caption", () => {
  it("shows what the scene's lines say now, whatever words the clip still holds", () => {
    const p = production();
    expect(isAutomaticCaption(p, clipOf(p))).toBe(true);
    expect(shown(p)).toBe(NEW_LINE);
    expect(shown(p)).not.toContain(OLD_LINE);
  });

  it("shows only the lines that may be narrated, and nothing when none may", () => {
    const some = production({ lines: [["line-1", NEW_LINE, [UNVERIFIED]], ["line-2", SECOND_LINE, []]] });
    expect(shown(some)).toBe(SECOND_LINE);
    const none = production({ lines: [["line-1", NEW_LINE, [UNVERIFIED]]] });
    expect(shown(none)).toBe("");
    expect(run(none).graphics).toEqual([]);
    // A line citing a claim the person asserts may be narrated.
    expect(shown(production({ lines: [["line-1", NEW_LINE, [OK]]] }))).toBe(NEW_LINE);
  });

  it("shows nothing once the scene has no line at all, never the words of the lines it had", () => {
    const p = production({ sceneLineIds: [], lines: [["line-9", "A line no scene uses.", []]] });
    expect(captionShown(p, clipOf(p), 1)).toEqual({ kind: "derived", text: "", alone: true });
    expect(shown(p)).toBe("");
    expect(run(p).graphics).toEqual([]);
  });

  it("is left exactly as stored when its cues already are the script's, so the plan does not change", () => {
    const p = production({ stored: NEW_LINE });
    const graphic = run(p).graphics[0];
    // The stored parameters, without the accent a rewrite would add, and the same cues.
    expect(graphic.capability).toEqual(clipOf(p).capability);
    expect(JSON.stringify(run(p))).toBe(JSON.stringify(run(production({ stamp: "user", stored: NEW_LINE }))));
    // A long caption is several cues, and untouched ones are left as stored too.
    const long = Array.from({ length: 30 }, (_, i) => `Word${i} of a long line.`).join(" ");
    const many = production({ stored: long, lines: [["line-1", long, []]] });
    expect((clipOf(many).capability.params as { cues: unknown[] }).cues.length).toBeGreaterThan(1);
    expect(JSON.stringify(run(many))).toBe(JSON.stringify(run(production({ stamp: "user", stored: long, lines: [["line-1", long, []]] }))));
  });

  it("keeps the timing of cues that already say the script's words, whatever the spacing, and is written again only for other words", () => {
    const params = { preset: "sentence", position: "lower", cues: [{ start: 0, end: 30, text: "First part." }, { start: 30, end: 90, text: "Second part." }] };
    const timing = (p: Production) => run(p).captions.map((c) => [c.startFrame, c.endFrame, c.text]);
    // The script's words are the cues' words, so the person's boundary at frame 30 stays.
    expect(timing(production({ params, lines: [["line-1", "First part. Second part.", []]] }))).toEqual([[0, 30, "First part."], [30, 90, "Second part."]]);
    expect(timing(production({ params, lines: [["line-1", "First  part.   Second part.", []]] }))).toEqual([[0, 30, "First part."], [30, 90, "Second part."]]);
    expect(JSON.stringify(run(production({ params, lines: [["line-1", "First part. Second part.", []]] })).graphics[0].capability)).toBe(JSON.stringify({ id: "captions.timed", version: "1.0.0", params }));
    // Another word: the cues are made again from the script over the clip's length.
    expect(timing(production({ params, lines: [["line-1", "First part. Second part, changed.", []]] }))).toEqual([[0, 90, "First part. Second part, changed."]]);
  });

  it("is written again, keeping its preset, position and accent, when the script differs", () => {
    const p = production({ params: { preset: "kinetic", position: "center", accent: "#112233", cues: cuesOfText(OLD_LINE, FRAMES) } });
    const graphic = run(p).graphics[0];
    expect(graphic.capability.params).toEqual({ preset: "kinetic", position: "center", accent: "#112233", cues: cuesOfText(NEW_LINE, FRAMES) });
  });

  it("takes its timing from its own length, not the scene's", () => {
    const p = production({ params: { preset: "sentence", position: "lower", cues: cuesOfText(OLD_LINE, 45) } });
    (clipOf(p) as { duration: number }).duration = 45;
    expect(run(p).captions).toEqual([{ clipId: "scene-1-cap", startFrame: 0, endFrame: 45, text: NEW_LINE }]);
  });

  it("shows nothing, never its stored words, when its capability cannot be written again", () => {
    const stored: CapabilityDefinition<{ cues: Array<{ startFrame: number; endFrame: number; text: string }> }> = {
      id: "captions.stored-only",
      version: "1.0.0",
      kind: "captions",
      describe: "Captions that cannot be written again.",
      parse: (params) => ({ ok: true, value: params as never }),
      captionCues: (value) => value.cues,
      emit: () => ({ css: "", html: "" }),
    };
    const catalog: CapabilityCatalog = { get: (id, version) => (id === stored.id && version === stored.version ? (stored as CapabilityDefinition) : undefined), list: () => [stored as CapabilityDefinition] };
    const p = production({ capability: { id: stored.id, version: stored.version }, params: { cues: [{ startFrame: 0, endFrame: FRAMES, text: OLD_LINE }] } });
    expect(shown(p, catalog)).toBe("");
  });
});

describe("an automatic caption in a scene someone trimmed, split or re-timed", () => {
  const FULL = "First part. Second part. Third part.";
  const lines: Array<[string, string, string[]]> = [["line-1", FULL, []]];
  const asUser = (p: Production) => {
    for (const track of p.timeline.tracks) for (const clip of track.clips) (clip.provenance as { by: Stamp }).by = "user";
    return p;
  };
  const texts = (p: Production) => run(p).captions.map((c) => c.text);

  it("keeps a clip whose words are a run of the script's words as stored, in a scene edited by hand, which leaves out the lines it was cut from", () => {
    // The scene's realization is not recorded for these clips, so someone shaped them; its words are the end of the script's.
    const p = production({ stored: "Second part. Third part.", lines });
    expect(captionShown(p, clipOf(p), 1)).toEqual({ kind: "stored" });
    expect(texts(p)).toEqual(["Second part. Third part."]);
    expect(JSON.stringify(run(p))).toBe(JSON.stringify(run(asUser(production({ stored: "Second part. Third part.", lines })))));
    // In the middle, too, and not by character: half a word is not a run.
    expect(texts(production({ stored: "Second part.", lines }))).toEqual(["Second part."]);
    expect(texts(production({ stored: "econd part.", lines }))).toEqual([FULL]);
  });

  it("makes the cues again, in a scene exactly as its realization made it, since nobody cut anything", () => {
    const p = production({ stored: "Second part. Third part.", lines, realized: true });
    expect(captionShown(p, clipOf(p), 1)).toEqual({ kind: "derived", text: FULL, alone: true });
    expect(texts(p)).toEqual([FULL]);
  });

  it("shows a line added at the edge of an untouched caption at once, and not in one whose words are still a run of the script's in a scene edited by hand", () => {
    const added: Array<[string, string, string[]]> = [["line-1", "First part. Second part.", []], ["line-2", "A line added at the edge.", []]];
    expect(texts(production({ stored: "First part. Second part.", lines: added, realized: true }))).toEqual(["First part. Second part. A line added at the edge."]);
    expect(texts(production({ stored: "First part. Second part.", lines: added }))).toEqual(["First part. Second part."]);
  });

  it("makes a clip again when it is the scene's only captions clip and its words are not a run, and shows nothing when the scene has others", () => {
    const stale = "Second part. Words nobody wrote.";
    expect(texts(production({ stored: stale, lines }))).toEqual([FULL]);
    // A split leaves a second captions clip: the stale half shows nothing, the other half is kept.
    const split = production({ stored: stale, lines, second: "Third part." });
    expect(captionShown(split, clipOf(split), 2)).toEqual({ kind: "derived", text: FULL, alone: false });
    expect(texts(split)).toEqual(["Third part."]);
    // Neither half shows a word of a line that is held, or gone.
    const gone = production({ stored: "First part.", lines: [["line-1", "Second part.", []]], second: "Third part." });
    expect(texts(gone)).toEqual([]);
  });

  it("leaves a caption cuesOfText cut short exactly as stored, alone or among others", () => {
    const long = Array.from({ length: 30 }, (_, i) => `Word${i} of a long line.`).join(" ");
    const params = { preset: "sentence", position: "lower", cues: cuesOfText(long, 3) };
    expect(params.cues).toHaveLength(1);
    expect(params.cues[0].text.length).toBeLessThan(long.length);
    for (const variant of [{}, { second: "Another clip." }, { realized: true }]) {
      const p = production({ params, lines: [["line-1", long, []]], ...variant });
      (clipOf(p) as { duration: number }).duration = 3;
      if (variant.hasOwnProperty("second")) (p.timeline.tracks[0].clips[1] as { start: number }).start = 3;
      const stored = production({ params, lines: [["line-1", long, []]], ...variant });
      (clipOf(stored) as { duration: number }).duration = 3;
      if (variant.hasOwnProperty("second")) (stored.timeline.tracks[0].clips[1] as { start: number }).start = 3;
      const mine = run(p).graphics.filter((g) => g.clipId === "scene-1-cap");
      const theirs = run(asUser(stored)).graphics.filter((g) => g.clipId === "scene-1-cap");
      expect(JSON.stringify(mine)).toBe(JSON.stringify(theirs));
      expect(JSON.stringify(mine)).toContain(params.cues[0].text.slice(0, 40));
    }
  });
});

describe("any other captions clip", () => {
  it.each<Stamp>(["user", "agent"])("shows what a clip %s changed holds, whatever the script says", (stamp) => {
    const p = production({ stamp });
    expect(isAutomaticCaption(p, clipOf(p))).toBe(false);
    expect(captionShown(p, clipOf(p), 1)).toEqual({ kind: "stored" });
    expect(shown(p)).toBe(OLD_LINE);
  });

  it("shows the text once while a line is held: in the scene's only captions clip, and in none of several", () => {
    const held: Array<[string, string, string[]]> = [["line-1", NEW_LINE, [UNVERIFIED]], ["line-2", SECOND_LINE, []]];
    const texts = (p: Production) => run(p).captions.map((c) => c.text);
    // One clip a person wrote shows what the scene's other lines say.
    expect(texts(production({ stamp: "user", lines: held }))).toEqual([SECOND_LINE]);
    // Two clips they wrote each showing it would repeat it in the picture and the sidecars: neither shows it.
    for (const stamp of ["user", "agent"] as const) {
      const two = production({ stamp, lines: held, second: "Words the clip holds." });
      expect(captionShown(two, clipOf(two), 2)).toEqual({ kind: "derived", text: SECOND_LINE, alone: false });
      expect(texts(two)).toEqual([]);
    }
    // One automatic and one of their own: the automatic one that already says the text shows it, and theirs shows nothing.
    expect(texts(production({ stamp: "user", lines: held, second: SECOND_LINE, secondStamp: "system" }))).toEqual([SECOND_LINE]);
    expect(texts(production({ stamp: "system", lines: held, second: "Words the clip holds.", secondStamp: "user" }))).toEqual([]);
    // Clips whose words are the text keep them, so nothing is lost by counting.
    expect(texts(production({ stamp: "user", stored: SECOND_LINE, lines: held, second: SECOND_LINE }))).toEqual([SECOND_LINE, SECOND_LINE]);
  });

  it.each<Stamp>(["user", "agent"])("shows the scene's other lines while a line is held, and nothing when none may be", (stamp) => {
    expect(shown(production({ stamp, lines: [["line-1", NEW_LINE, [UNVERIFIED]], ["line-2", SECOND_LINE, []]] }))).toBe(SECOND_LINE);
    expect(shown(production({ stamp, lines: [["line-1", NEW_LINE, [UNVERIFIED]]] }))).toBe("");
  });

  it("is a system caption left as stored when the production has no script or no such scene", () => {
    for (const p of [production({ script: false }), production({ scene: false })]) {
      expect(isAutomaticCaption(p, clipOf(p))).toBe(false);
      expect(shown(p)).toBe(OLD_LINE);
    }
  });

  it("is a system caption of no scene, left as stored", () => {
    const p = production();
    delete (clipOf(p) as { sceneId?: string }).sceneId;
    expect(isAutomaticCaption(p, clipOf(p))).toBe(false);
    expect(shown(p)).toBe(OLD_LINE);
  });

  it("is left alone when captions are hidden, or when the clip is not captions", () => {
    const hidden = production();
    hidden.timeline.captions = { presetId: null, hidden: true };
    expect(run(hidden).captions).toEqual([]);
    const title = production({ capability: { id: "graphics.title-card", version: "1.0.0" }, params: { title: OLD_LINE, align: "center", scrim: false } });
    // Its parameters are no cues, so it is never made again from words.
    expect(captionShown(title, clipOf(title), 1)).toEqual({ kind: "stored" });
    expect(sceneCaptionSource(title, { id: "scene-1" }, () => false)).toBe("none");
    expect(run(title).captions).toEqual([]);
    expect(JSON.stringify(run(title).graphics[0].capability.params)).toContain(OLD_LINE);
  });
});

describe("an automatic caption in a scene made into a moment of film (#554)", () => {
  const FILM = "f".repeat(64);
  const MOMENT = { mediaId: FILM, inUs: 8_000_000, outUs: 11_000_000 };
  const film = { version: 2, mediaId: FILM, kind: "video", originalName: "film.mp4", extension: ".mp4", sizeBytes: 1, importedAt: "2026-11-06T00:00:00.000Z", facts: { kind: "video", container: "mp4", durationUs: 24_000_000, video: { codec: "h264", width: 1920, height: 1080, rotation: 0, dynamicRange: "sdr" }, audio: { codec: "aac", sampleRate: 48000, channels: 2 } }, provenance: { origin: { kind: "upload" }, rights: { status: "unknown" } } } as unknown as MediaRecord;
  const HELD: Options = { stored: NEW_LINE, lines: [["line-1", NEW_LINE, [UNVERIFIED]]], sceneLineIds: [] };
  const clipOn = (id: string, mediaId: string, inUs: number) => ({ id, start: 0, duration: FRAMES, source: { mediaId, inUs, outUs: inUs + 3_000_000 }, sceneId: "scene-1", provenance: { by: "system", changeSetId: "cs-1" } });

  /** The scene with its cut naming a moment, and what it still holds or already plays. */
  function moment(options: Options, plays: { film?: number; narration?: boolean } = {}) {
    const p = production(options);
    p.storyboard!.scenes[0].cut = { moment: MOMENT };
    if (plays.film !== undefined) p.timeline.tracks.push({ id: "t-footage", kind: "video", role: "a-roll", hidden: false, clips: [{ kind: "video", ...clipOn("scene-1-moment", FILM, plays.film) }] } as never);
    if (plays.narration) p.timeline.tracks.push({ id: "t-voice", kind: "audio", role: "voice", muted: false, clips: [{ kind: "audio", ...clipOn("scene-1-voice", FILM, 0), gainDb: [] }] } as never);
    const result = compile(p, new Map([[FILM, film]]), { profile: INSTAGRAM_PROFILE, catalog: DEFAULT_CATALOG });
    if (!result.ok) throw new Error(`expected a plan, got ${JSON.stringify(result.issues)}`);
    return result.plan.captions.map((c) => c.text);
  }

  it("shows no line it narrated or held before it plays its moment, as made or edited by hand", () => {
    for (const realized of [true, false]) {
      expect(moment({ ...HELD, realized }), `realized ${realized}`).toEqual([]);
      // Still narrated, beside footage of the film elsewhere in it, or with the narration left under the film: not yet the moment.
      expect(moment({ ...HELD, realized }, { narration: true })).toEqual([]);
      expect(moment({ ...HELD, realized }, { film: 0 })).toEqual([]);
      expect(moment({ ...HELD, realized }, { film: MOMENT.inUs, narration: true })).toEqual([]);
    }
  });

  it("shows the film's words as stored once it plays its moment, and a person's own words either way", () => {
    for (const realized of [true, false]) expect(moment({ stored: "Words the film says.", sceneLineIds: [], realized }, { film: MOMENT.inUs })).toEqual(["Words the film says."]);
    expect(moment({ ...HELD, stamp: "user", stored: "My own words." })).toEqual(["My own words."]);
  });
});

describe("where a scene's caption comes from", () => {
  const isCaptions = () => true;
  it("is the script when every captions clip it owns is automatic, its own when one is not, and none when it owns none", () => {
    const p = production();
    expect(sceneCaptionSource(p, { id: "scene-1" }, isCaptions)).toBe("script");
    (clipOf(p) as { provenance: { by: Stamp } }).provenance.by = "user";
    expect(sceneCaptionSource(p, { id: "scene-1" }, isCaptions)).toBe("own");
    expect(sceneCaptionSource(p, { id: "scene-2" }, isCaptions)).toBe("none");
    expect(sceneCaptionSource(p, { id: "scene-1" }, () => false)).toBe("none");
  });
});

// A narrated scene (#348): its automatic captions are what its take says (`remadeFrom`).
describe("an automatic caption in a narrated scene", () => {
  const TAKE = "take-1".padEnd(64, "0");
  const words = (text: string) => text.split(" ").map((w, i) => ({ text: w, startUs: i * 300_000, endUs: i * 300_000 + 250_000 }));
  const take: MediaRecord = {
    version: 2,
    mediaId: TAKE,
    kind: "audio",
    originalName: "narration.wav",
    extension: ".wav",
    sizeBytes: 1,
    importedAt: "2026-11-06T00:00:00.000Z",
    facts: { kind: "audio", container: "wav", durationUs: 3_000_000, audio: { codec: "pcm_s16le", sampleRate: 48000, channels: 1 } },
    provenance: { origin: { kind: "generated", generator: NARRATION_GENERATOR_ID, generatorVersion: "1", model: "stand-in", inputSha256: "0".repeat(64) }, rights: { status: "unknown" } },
  } as MediaRecord;

  /** The production with a take on a narration track; it says NEW_LINE unless told otherwise. */
  function narrated(options: Options & { says?: string | null; inScene?: boolean } = {}) {
    const p = production(options);
    p.media = [{ mediaId: TAKE, role: "narration", label: "Narration" }] as Production["media"];
    const clip = { kind: "audio", id: "scene-1-voice", start: 0, duration: FRAMES, source: { mediaId: TAKE, inUs: 0, outUs: 3_000_000 }, gainDb: [{ frame: 0, value: 0 }], provenance: { by: "system", changeSetId: "cs-1" }, ...(options.inScene === false ? {} : { sceneId: "scene-1" }) };
    p.timeline.tracks.push({ id: "t-voice", kind: "audio", role: "voice", muted: false, clips: [clip] } as never);
    const says = options.says === undefined ? NEW_LINE : options.says;
    return { p, narration: new Map(says === null ? [] : [[TAKE, words(says)]]) };
  }
  const compiled = (n: ReturnType<typeof narrated>) => {
    const result = compile(n.p, new Map([[TAKE, take]]), { profile: INSTAGRAM_PROFILE, catalog: DEFAULT_CATALOG, narration: n.narration });
    if (!result.ok) throw new Error(`expected a plan, got ${JSON.stringify(result.issues)}`);
    return result;
  };
  const cuesAt = (n: ReturnType<typeof narrated>) => compiled(n).plan.captions.map((c) => ({ start: c.startFrame, end: c.endFrame, text: c.text }));
  const TWO = "First thing here. Then the second thing comes.";
  /** The cues realization writes for a caption `frames` long with the take at its start, as `desiredClips` does. */
  const realized = (says: string, frames = FRAMES) => wordCues(playedWords({ start: 0, source: { inUs: 0, outUs: 3_000_000 } }, words(says), 30), 0, frames)!;
  /** A scene that says TWO, its caption as realization made it (or `cues`), its take moved to `voiceAt` by `by`. */
  function two(cues = realized(TWO), voiceAt = 0, by = "user") {
    const n = narrated({ lines: [["line-1", TWO, []]], says: TWO, params: { preset: "sentence", position: "lower", cues } });
    Object.assign(n.p.timeline.tracks[1].clips[0], { start: voiceAt, provenance: { by, changeSetId: "cs-move" } });
    return n;
  }

  it("keeps a person's re-timing of the words the take says, in preview and render", () => {
    // The take says "script" at frame 36; the person shows it from frame 20.
    const stored = [
      { start: 0, end: 20, text: "The line as the" },
      { start: 20, end: FRAMES, text: "script says it now." },
    ];
    for (const voiceAt of [0, 6]) {
      const n = narrated({ params: { preset: "sentence", position: "lower", cues: stored } });
      Object.assign(n.p.timeline.tracks[1].clips[0], { start: voiceAt, provenance: { by: "user", changeSetId: "cs-move" } });
      expect(cuesAt(n)).toEqual(stored.map((c) => ({ start: c.start, end: c.end, text: c.text })));
      expect(compiled(n).plan.graphics[0].capability.params).toMatchObject({ cues: stored });
    }
  });

  it("follows the take a person moved: each phrase from the frame it is said now", () => {
    const at0 = realized(TWO);
    expect(at0.map((c) => c.start)).toEqual([0, 27]);
    expect(cuesAt(two(at0, 6))).toEqual([{ start: 0, end: 33, text: "First thing here." }, { start: 33, end: FRAMES, text: "Then the second thing comes." }]);
    // Moved by automatic production with its scene, or not at all, the caption is as stored.
    expect(cuesAt(two(at0, 0, "system"))).toEqual(at0);
  });

  it("shows a trimmed take's last caption to the end of its clip, as it always did, in a video without a direction (#554)", () => {
    const n = two(realized(TWO), 0, "system");
    const [voice] = n.p.timeline.tracks[1].clips as Array<{ duration: number; source: { outUs: number } }>;
    voice.duration = 45;
    voice.source.outUs = 1_500_000;
    expect(cuesAt(n).at(-1)!.end).toBe(FRAMES);
  });

  it("follows a moved take in the later half of a split at a cue boundary, even when that half's words are said twice (#366)", () => {
    const TWICE = "Sleep well. Wake up. Sleep well. Wake up.";
    const cues = realized(TWICE);
    expect(cues.map((c) => c.text)).toEqual(["Sleep well.", "Wake up.", "Sleep well.", "Wake up."]);
    // Split where the third cue begins: the later half holds the last two cues, whose words the take also says first.
    const at = cues[2].start;
    // The person moves the take later, by less or more than half the gap between where it says them: each half's words follow it,
    // said where that half was made from, even when the take's first saying of them is now nearer its start.
    for (const move of [6, 19, 24]) {
      const n = narrated({ lines: [["line-1", TWICE, []]], says: TWICE, params: { preset: "sentence", position: "lower", cues: cues.slice(0, 2) }, second: "Sleep well. Wake up." });
      clipOf(n.p).duration = at;
      Object.assign(n.p.timeline.tracks[0].clips[1], { start: at, duration: FRAMES - at, capability: { ...clipOf(n.p).capability, params: { preset: "sentence", position: "lower", cues: cues.slice(2).map((c) => ({ ...c, start: c.start - at, end: c.end - at })) } } });
      Object.assign(n.p.timeline.tracks[1].clips[0], { start: move, provenance: { by: "user", changeSetId: "cs-move" } });
      const shown = (clipId: string) => compiled(n).plan.captions.filter((c) => c.clipId === clipId).map((c) => [c.startFrame, c.endFrame, c.text]);
      const wakes = Math.min(cues[1].start + move, at - 1);
      expect(shown("scene-1-cap"), `moved ${move}`).toEqual([[0, wakes, "Sleep well."], [wakes, at, "Wake up."]]);
      expect(shown("scene-1-cap-2"), `moved ${move}`).toEqual([[at, cues[3].start + move, "Sleep well."], [cues[3].start + move, FRAMES, "Wake up."]]);
    }
  });

  it("shows a word said just outside its window at its edge when a person moves the take", () => {
    for (const [voiceAt, at] of [[0, 6], [5, 6], [30, 0]]) {
      const n = two(realized(TWO, FRAMES - at), voiceAt);
      Object.assign(clipOf(n.p), { start: at, duration: FRAMES - at });
      expect(cuesAt(n).map((c) => c.text)).toEqual(["First thing here.", "Then the second thing comes."]);
    }
  });

  it("carries its words with it when only the caption clip is moved, even after a person changed the take without moving it", () => {
    for (const by of ["system", "user"]) {
      const n = two(realized(TWO), 0, by);
      n.p.timeline.tracks.push({ ...n.p.timeline.tracks[0], id: "t-titles", clips: [{ ...clipOf(n.p), id: "scene-1-title", capability: { id: "graphics.title-card", version: "1.0.0", params: { title: "A scene", align: "center", scrim: false } } }] } as never);
      clipOf(n.p).start = 6;
      expect(cuesAt(n)).toEqual(realized(TWO).map((c) => ({ start: c.start + 6, end: c.end + 6, text: c.text })));
    }
  });

  it("shows only the words said inside a trimmed automatic clip, and none of a person's half of a split", () => {
    const trimmed = two([{ start: 0, end: 27, text: "First thing here." }], 0, "system");
    clipOf(trimmed.p).duration = 27;
    expect(cuesAt(trimmed).map((c) => c.text)).toEqual(["First thing here."]);
    const split = narrated({ lines: [["line-1", TWO, []]], says: TWO, params: { preset: "sentence", position: "lower", cues: [{ start: 0, end: 27, text: "First thing here." }] }, second: "My own words for the rest.", secondStamp: "user" });
    clipOf(split.p).duration = 27;
    Object.assign(split.p.timeline.tracks[0].clips[1], { start: 27, duration: 63, capability: { ...clipOf(split.p).capability, params: { preset: "sentence", position: "lower", cues: [{ start: 0, end: 63, text: "My own words for the rest." }] } } });
    expect(compiled(split).plan.captions.map((c) => [c.clipId, c.text])).toEqual([["scene-1-cap", "First thing here."], ["scene-1-cap-2", "My own words for the rest."]]);
  });

  it("is made again from the take, at the frames its words are said, when its words differ", () => {
    const n = narrated({ stored: OLD_LINE });
    expect(cuesAt(n).map((c) => c.text).join(" ")).toBe(NEW_LINE);
    expect(cuesAt(n)[0].start).toBe(0);
  });

  it("is made again from the take, in each automatic clip's own window, when its words are not the take's", () => {
    const n = narrated({ params: { preset: "sentence", position: "lower", cues: cuesOfText(OLD_LINE, 45) }, second: SECOND_LINE });
    clipOf(n.p).duration = 45;
    Object.assign(n.p.timeline.tracks[0].clips[1], { start: 45, duration: 45, capability: { ...clipOf(n.p).capability, params: { preset: "sentence", position: "lower", cues: cuesOfText(SECOND_LINE, 45) } } });
    expect(compiled(n).plan.captions.map((c) => [c.clipId, c.text])).toEqual([["scene-1-cap", "The line as the script"], ["scene-1-cap-2", "says it now."]]);
  });

  it("names a take it does not play, and why, without stopping the export", () => {
    expect(compiled(narrated()).notices).toBeUndefined();
    const cases: Array<[ReturnType<typeof narrated>, string]> = [
      [narrated({ says: OLD_LINE }), "no longer say"],
      [narrated({ says: null }), "no word timings"],
      [narrated({ inScene: false }), "not in a scene"],
    ];
    for (const [n, why] of cases) {
      const result = compiled(n);
      expect(result.plan.audio.some((a) => a.mediaId === TAKE), why).toBe(false);
      expect(result.notices, why).toEqual([expect.objectContaining({ code: "narration_not_heard", clipId: "scene-1-voice", path: "/timeline/tracks/1/clips/0", message: expect.stringContaining(why) })]);
    }
  });
});

describe("all that is said in a quotation's film (#600)", () => {
  const line = { id: "line-1", text: "He never sent it.", author: { by: "system" }, spoken: { mediaId: "m", fromWordId: "w1", toWordId: "w4" } };
  /** A quotation of one line of what its film says, laid with a track for the film's sound at cuts or without one. */
  const quotation = (stored: string, { laid = true, author = "system" } = {}) => {
    const doc = production({ stored, lines: [["line-1", line.text, []]], realized: true });
    Object.assign(doc.script!.sections[0].lines[0], { spoken: line.spoken, author: { by: author } });
    doc.storyboard!.scenes[0].cut = {};
    if (laid) doc.timeline.tracks.push({ id: "t-beside", kind: "audio", role: "ambience", muted: false, clips: [] });
    const clip = doc.timeline.tracks.flatMap((t): readonly { id: string }[] => t.clips).find((c) => c.id === "scene-1-cap")!;
    return captionShown(doc, clip as GraphicsClip, 1).kind;
  };
  it("stays as it was laid while it holds the quoted line, and not in a video made before it", () => {
    expect(quotation("Look at me. He never sent it. Did he?")).toBe("stored");
    expect(quotation("Look at me. He never sent it. Did he?", { laid: false })).toBe("derived");
    expect(quotation("Look at me. He never sent the letter.")).toBe("derived");
    // Also where a person had a word of it put right: the line is what they made it, and the film says it.
    expect(quotation("Look at me. He never sent it.", { author: "user" })).toBe("stored");
  });
});
