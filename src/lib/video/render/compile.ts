/**
 * The compiler (#144): a pure function from an admitted production, the
 * registry records of its media and an export profile to a render plan. It
 * reads nothing and writes nothing, so the same inputs always give the same
 * plan; it reports every problem it finds, each with a JSON-pointer-like path
 * into the production, rather than stopping at the first.
 *
 * Semantics (the plan's own comments in `plan.ts` give the units):
 * - The output lasts until the end of the last clip on any track, hidden or
 *   muted tracks included, so the export is as long as the timeline the
 *   editor shows.
 * - Picture: video tracks bottom to top; a hidden video track draws nothing
 *   but its clips' own sound still plays. Every picture is cover-fitted to
 *   the canvas in upright pixels (`placement.ts`); where nothing covers a
 *   frame the output is black.
 * - Sound: an a-roll video clip's own sound is `voice` and a b-roll clip's is
 *   `b-roll`, whenever the media has an audio stream, at 0 dB unless the
 *   clip's `audio` says otherwise. Audio clips take their track's role. A
 *   muted audio track contributes nothing and is not checked. Gain envelopes
 *   are defined in `audio-envelope.ts`; music, sfx and ambience are ducked
 *   under every voice source.
 * - Graphics: front graphics in track order, then by start. A hidden graphics
 *   track is skipped entirely, and `Timeline.captions.hidden` skips every
 *   captions-kind clip, for the picture and the sidecars alike.
 * - A graphic laid over the whole picture that writes what is being said
 *   takes the place of the automatic caption that says it (#595): in the
 *   picture the caption is hidden while the graphic stands (`hidden`). The
 *   sidecars keep it.
 * - Narration (#345): `captionShown` in `production/narration.ts` is the
 *   rule. A captions clip that automatic production made (stamped `system`,
 *   in a scene of a production with a script) shows what its scene's script
 *   lines that may be narrated (`lineNarratable`) say now, in any run state,
 *   without a pass. A clip whose cues already say those words, in any timing,
 *   is compiled as stored, so a production nothing changed has the plan it
 *   always had and a person's re-timing is kept. Otherwise, in a scene exactly
 *   as its realization made it, the cues are made again from the script as
 *   realization makes them (the clip's own preset, position and accent kept,
 *   its timing from its own length), and nothing when no line may be narrated.
 *   In a scene edited by hand (a clip of it trimmed, split, nudged, re-timed or
 *   changed since the pass made them), an automatic caption keeps its words
 *   while they are still a run of the script's words (so no word of a held,
 *   deleted or rewritten line is shown); when a line it shows changes or is
 *   held it is made again from the scene's current lines if it is the scene's
 *   only captions clip (which can bring back words a trim cut away), and shows
 *   nothing if the scene has several. A line released or added later appears
 *   there only after the person undoes the edit or edits the caption. A
 *   move, a trim, a split or a re-timing writes no words, so it leaves a clip
 *   automatic (`keepAutomaticCaptions`). Any other captions clip (words a
 *   person or an agent wrote) shows as stored, except that while its scene has
 *   a held line it shows what the lines that may be narrated say if it is the
 *   scene's only captions clip, and nothing if there are several. Picture,
 *   sidecars and overlay alike. The production is not changed.
 * - Narration (#348): a `creatorbrio.narration` take is heard only in a
 *   scene whose lines that may be narrated now it says whole and in order
 *   (`takeSaysOnly`), or of which the clip plays only such lines, whole
 *   (#556: a line removed is left out of its take); any other is left out of the mix and named in the
 *   result's `notices`. In a scene with a take heard, an automatic captions
 *   clip shows what the takes play instead of the script rule (`remadeFrom`).
 * - Features with no export semantics yet are refused with
 *   `unsupported_feature` naming the clip, never ignored: `transitionIn`,
 *   clips on an `overlay` video track, non-empty `framing` of a moving clip,
 *   a still's `framing` that leaves its picture or is closer than
 *   `MAX_FRAMING_ZOOM` (#513), `speed` other than 1, `behind-subject`
 *   graphics, non-empty `effects`, and audio `processing` with any field set.
 * - Not rendered, by design: `sceneId` and `provenance` (beyond the
 *   narration rule above), `renderCacheKey`,
 *   `Timeline.markers` and `Timeline.captions.presetId` (caption styling is
 *   each captions capability's own parameters).
 */
import type { CapabilityCatalog, CapabilityDefinition, MediaPicture } from "@/lib/video/capabilities/types";
import type { MediaRecord } from "@/lib/video/media/registry";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { captionShown, directsCut, isAutomaticCaption, NARRATION_GENERATOR_ID, phrasedAs, playedWords, sceneLines, takeSaysOnly, wordCues, type CaptionShown, type TakeWord, type TakeWords, type TimedWord } from "@/lib/video/production/narration";
import { narratableClaimIds } from "@/lib/video/production/claims";
import { graphicShown } from "@/lib/video/production/planned-graphics";
import { isPlanned } from "@/lib/video/production/scene-span";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import type { AudioClip, FrameRate, GraphicsClip, Keyframe, LaidTake, MediaKind, Production, StillClip, Track, VideoClip } from "@/types/production";
import { backgroundClips, besideCut, findEdits, handleKey, shotsOf, type FilmHandles, type FoundEdits, type PictureClip } from "@/lib/video/picture/resolve";
import { placeTransition } from "@/lib/video/picture/place";
import { buildEnvelope, type Interval } from "./audio-envelope";
import { coverPlacement, displaySize, framingWindows } from "./placement";
import {
  PLAN_VERSION,
  type AudioSource,
  type CaptionCue,
  type CompileIssue,
  type CompileNotice,
  type CompileIssueCode,
  type CompileResult,
  type GraphicPlacement,
  type PlanEffect,
  type PlanInput,
  type PlanPicture,
  type VideoLayer,
} from "./plan";
import type { ExportProfile } from "./profile";

/**
 * Bumped whenever the plan compiled from the same production, media and
 * profile would change (placement, sound, envelope sampling, refusals), and
 * recorded in the render manifest. `PLAN_VERSION` is the plan's shape.
 */
export const COMPILER_VERSION = 7;

export interface CompileOptions {
  profile: ExportProfile;
  catalog: CapabilityCatalog;
  /** What each narration take says, by media id (`takeWordsOf`); a take with no words here is not heard (#348). */
  narration?: TakeWords;
  /** How far film can be shown beyond the cuts that have a transition (`filmHandles`, #615); where it is not known, a picture stands still there. */
  handles?: FilmHandles;
}

type VideoTrack = Extract<Track, { kind: "video" }>;
type AudioTrack = Extract<Track, { kind: "audio" }>;

const DUCKED_ROLES: ReadonlySet<AudioSource["role"]> = new Set(["music", "sfx", "ambience"]);

/** A sound found on the timeline, before its envelope (which needs every voice source) is built. */
interface Sound extends Omit<AudioSource, "envelope"> {
  gainDb: readonly Keyframe<number>[];
  fadeInFrames?: number;
  fadeOutFrames?: number;
}

/** Whether a sound is never heard, as the film of a moment that holds only a score (#600): the room under it is then not lowered for it. */
const isSilent = ({ gainDb }: Sound) => gainDb.length > 0 && gainDb.every((k) => k.value <= SILENT_DB);
const SILENT_DB = -90;

export function compile(production: Production, media: ReadonlyMap<string, MediaRecord>, options: CompileOptions): CompileResult {
  const c = new Compilation(production, media, options);
  c.checkFormat();
  production.timeline.tracks.forEach((track, index) => c.track(track, index));
  if (c.issues.length > 0) return { ok: false, issues: c.issues };
  c.captionsGiveWay();

  const { width, height, fps } = production.format;
  const picture = c.picture();
  const notices = c.notices();
  return {
    ok: true,
    ...(notices.length > 0 ? { notices } : {}),
    plan: {
      version: PLAN_VERSION,
      productionId: production.id,
      revision: production.revision,
      profile: options.profile.id,
      canvas: { width, height, fps },
      durationFrames: c.durationFrames,
      video: c.video,
      ...(picture ? { picture } : {}),
      audio: c.mix(),
      graphics: c.graphics,
      captions: c.captions.sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame),
      inputs: [...c.inputs.values()],
      loudness: { targetLufs: production.timeline.audio.masterLufs },
    },
  };
}

/** A JSON pointer from fixed keys and indexes. */
const pointer = (...parts: (string | number)[]) => parts.map((p) => `/${String(p).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

/** A track's clips in timeline order, with their indexes in the document for paths. */
function inTimelineOrder<C extends { start: number }>(clips: readonly C[]): { clip: C; index: number }[] {
  return clips.map((clip, index) => ({ clip, index })).sort((a, b) => a.clip.start - b.clip.start || a.index - b.index);
}

/** A word said at a timeline frame, with the word of its take it is. */
type SpokenWord = TimedWord & { from: TakeWord };

/** What a narrated scene's heard takes say (#348): their words at the frames they are said, the scene's take as made, and whether a person moved a take. */
interface SceneSpeech {
  /** The words the scene's heard takes play, by frame. */
  words: SpokenWord[];
  take: readonly TakeWord[];
  moved: boolean;
  /** How this scene's captions are broken when made again, as realization breaks them (#554). */
  phrased: { fps: number } | null;
  /** How realization laid this take, when its scene records it (#554). */
  laid?: LaidTake;
}

/** Whether two parsed parameter sets of one captions capability carry the same cues, which is what a caption shows. */
function sameCues(definition: CapabilityDefinition, a: unknown, b: unknown): boolean {
  if (!definition.captionCues) return false;
  return JSON.stringify(definition.captionCues(a)) === JSON.stringify(definition.captionCues(b));
}

/** How long a caption has to stand before or after a graphic that says its words, in seconds, to be worth showing there. */
const CAPTION_WORTH_SECONDS = 0.6;

/** The words of a text as they are compared: without case and punctuation. */
const heardWords = (text: string): string[] => text.normalize("NFC").replace(/[’]/g, "'").toLowerCase().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean);

/** Ranges of frames in order, those that meet or overlap as one. */
function mergedRanges(ranges: ReadonlyArray<{ startFrame: number; endFrame: number }>): Array<{ startFrame: number; endFrame: number }> {
  const out: Array<{ startFrame: number; endFrame: number }> = [];
  for (const r of [...ranges].sort((a, b) => a.startFrame - b.startFrame)) {
    const last = out[out.length - 1];
    if (last && r.startFrame <= last.endFrame) last.endFrame = Math.max(last.endFrame, r.endFrame);
    else out.push({ ...r });
  }
  return out;
}

class Compilation {
  readonly issues: CompileIssue[] = [];
  readonly inputs = new Map<string, PlanInput>();
  readonly video: VideoLayer[] = [];
  readonly graphics: GraphicPlacement[] = [];
  readonly captions: CaptionCue[] = [];
  private readonly withheld: CompileNotice[] = [];
  readonly durationFrames: number;
  /** The claims that may be narrated now, worked out the first time a captions clip needs them. */
  private narratable: ReadonlySet<string> | undefined;
  /** How many captions clips each scene owns, hidden tracks included, worked out the first time one needs it. */
  private captionClips: ReadonlyMap<string, number> | undefined;
  /** What each scene's heard takes say, and the take clips left out of the mix with why, worked out the first time one is needed (#348). */
  private takes: { heard: ReadonlyMap<string, SceneSpeech>; silent: ReadonlyMap<string, CompileNotice> } | undefined;
  private idleEdits: FoundEdits["idle"] = [];
  private readonly sounds: Sound[] = [];
  private readonly fps: FrameRate;

  constructor(
    private readonly production: Production,
    private readonly media: ReadonlyMap<string, MediaRecord>,
    private readonly options: CompileOptions
  ) {
    this.fps = production.format.fps;
    let end = 0;
    for (const track of production.timeline.tracks) for (const clip of track.clips) end = Math.max(end, clip.start + clip.duration);
    this.durationFrames = end;
  }

  private issue(code: CompileIssueCode, path: string, message: string, clipId?: string): void {
    this.issues.push(clipId === undefined ? { code, path, message } : { code, path, message, clipId });
  }

  checkFormat(): void {
    const { profile } = this.options;
    const format = this.production.format;
    if (!profile.canvases.includes(`${format.width}x${format.height}`)) {
      this.issue("profile_mismatch", "/format", `the ${profile.label} profile does not take a ${format.width}x${format.height} canvas`);
    }
    if (!profile.frameRates.includes(format.fps)) {
      this.issue("profile_mismatch", "/format/fps", `the ${profile.label} profile does not take ${format.fps} fps`);
    }
    if (this.durationFrames === 0) {
      this.issue("empty_timeline", "/timeline/tracks", "the timeline has no clips to export");
    } else if ((this.durationFrames * 1000) / format.fps > format.maxDurationMs) {
      this.issue("duration_exceeds_profile", "/format/maxDurationMs", `the timeline is longer than this production's limit of ${format.maxDurationMs} ms`);
    }
  }

  track(track: Track, trackIndex: number): void {
    const path = pointer("timeline", "tracks", trackIndex);
    switch (track.kind) {
      case "video":
        if (track.role === "overlay") {
          for (const clip of track.clips) {
            this.issue("unsupported_feature", `${path}/role`, "clips on an overlay video track cannot be exported yet", clip.id);
          }
        }
        for (const { clip, index } of inTimelineOrder(track.clips)) this.visual(track, trackIndex, clip, `${path}/clips/${index}`);
        return;
      case "graphics":
        if (track.hidden) return;
        for (const { clip, index } of inTimelineOrder(track.clips)) this.graphic(track.id, trackIndex, clip, `${path}/clips/${index}`);
        return;
      case "audio":
        if (track.muted) return;
        for (const { clip, index } of inTimelineOrder(track.clips)) this.sound(track.id, track.role, clip, `${path}/clips/${index}`);
        return;
    }
  }

  private visual(track: VideoTrack, trackIndex: number, clip: VideoClip | StillClip, path: string): void {
    const refuse = (field: string, what: string) => this.issue("unsupported_feature", `${path}/${field}`, `${what} cannot be exported yet`, clip.id);
    if (clip.transitionIn) refuse("transitionIn", "transitions");
    if (clip.kind === "video" && clip.framing && clip.framing.length > 0) refuse("framing", "framing of a moving clip");
    if (clip.effects && clip.effects.length > 0) refuse("effects", "clip effects");
    if (clip.kind === "video" && clip.speed !== undefined && clip.speed !== 1) refuse("speed", "speed changes");

    const isVideo = clip.kind === "video";
    // A frame of a video held still (#513): drawn from the video itself, and silent, because a still has no sound.
    const heldUs = clip.kind === "still" ? clip.frameUs : undefined;
    const mediaId = isVideo ? clip.source.mediaId : clip.mediaId;
    const record = this.record(mediaId, isVideo ? `${path}/source/mediaId` : `${path}/mediaId`, clip.id, isVideo || heldUs !== undefined ? ["video"] : ["image"]);
    if (!record || track.role === "overlay") return;

    if (!track.hidden) {
      const picture = record.facts.video;
      if (!picture) {
        this.issue("media_kind_mismatch", isVideo ? `${path}/source/mediaId` : `${path}/mediaId`, "the registered media has no picture", clip.id);
        return;
      }
      const { width, height } = this.production.format;
      const display = displaySize(picture);
      const placement = coverPlacement(display, { width, height });
      const framing = clip.kind === "still" && clip.framing && clip.framing.length > 0 ? framingWindows(clip.framing, display, { width, height }, placement) : null;
      if (framing && "problem" in framing) {
        this.issue("unsupported_feature", `${path}/framing`, framing.problem, clip.id);
        return;
      }
      this.use(record);
      this.video.push({
        clipId: clip.id,
        trackId: track.id,
        trackIndex,
        kind: clip.kind,
        mediaId,
        startFrame: clip.start,
        durationFrames: clip.duration,
        ...(isVideo ? { sourceInUs: clip.source.inUs } : heldUs !== undefined ? { sourceInUs: heldUs } : {}),
        placement,
        ...(framing ? { framing } : {}),
      });
    }
    if (isVideo && record.facts.audio) {
      this.use(record);
      this.sounds.push({
        clipId: clip.id,
        trackId: track.id,
        role: track.role === "a-roll" ? "voice" : "b-roll",
        mediaId,
        startFrame: clip.start,
        durationFrames: clip.duration,
        sourceInUs: clip.source.inUs,
        gainDb: clip.audio?.gainDb ?? [],
        fadeInFrames: clip.audio?.fadeInFrames,
        fadeOutFrames: clip.audio?.fadeOutFrames,
      });
    }
  }

  /** The video's transitions and effects where they lie now (#615). */
  picture(): PlanPicture | null {
    const found = findEdits(this.production);
    this.idleEdits = found.idle;
    const layers = new Map(this.video.map((l) => [l.clipId, l]));
    const frames = (us: number) => Math.floor((us * this.fps) / 1_000_000 + 1e-6);
    /** How many more frames of a clip's film can be shown beyond a cut. */
    const room = (clip: PictureClip, side: "after" | "before"): number => {
      if (clip.kind === "still") return Infinity;
      return frames(this.options.handles?.get(handleKey(clip.source.mediaId, side, side === "after" ? clip.source.outUs : clip.source.inUs)) ?? 0);
    };
    const shots = shotsOf(this.production);
    const transitions = found.transitions.flatMap(({ edit, into, after }): PlanPicture["transitions"] => {
      const beside = besideCut(shots, { into, after });
      const wanted = Math.max(1, Math.round((edit.seconds ?? edit.recipe.seconds) * this.fps));
      const free = { out: after ? room(after.clip, "after") : 0, in: room(into.clip, "before") };
      const placed = placeTransition(edit.recipe, wanted, { out: after?.clip.duration ?? null, in: into.clip.duration }, free, beside);
      if (!placed) {
        this.idleEdits.push({ edit, why: "the shots beside this cut are too short for it" });
        return [];
      }
      return [
        {
          id: edit.id,
          trackIndex: beside.trackIndex,
          startFrame: into.clip.start - placed.before,
          durationFrames: placed.before + placed.after,
          recipe: edit.recipe,
          strength: edit.strength ?? 1,
          ...(edit.point ? { point: edit.point } : {}),
          from: after ? { clipId: after.clip.id, until: after.clip.duration - 1 + Math.min(free.out, placed.after) } : null,
          to: { clipId: into.clip.id, since: 0 - Math.min(free.in, placed.before) },
        },
      ];
    });
    const plain = backgroundClips(this.production);
    const tracks = [...new Set(this.video.map((l) => l.trackIndex))];
    const effects = found.effects.flatMap(({ edit, shot, startFrame, durationFrames }): PlanEffect[] => {
      const base = { id: edit.id, startFrame, durationFrames, recipe: edit.recipe, strength: edit.strength ?? 1, ...(edit.point ? { point: edit.point } : {}) };
      if (shot) return layers.has(shot.clip.id) ? [{ ...base, trackIndex: shot.trackIndex, clipId: shot.clip.id }] : [];
      return tracks.map((trackIndex) => {
        const not = this.video.filter((l) => l.trackIndex === trackIndex && plain.has(l.clipId)).map((l) => l.clipId);
        return { ...base, trackIndex, ...(not.length > 0 ? { not } : {}) };
      });
    });
    return transitions.length + effects.length > 0 ? { transitions, effects } : null;
  }

  private graphic(trackId: string, trackIndex: number, clip: GraphicsClip, path: string): void {
    const { id, version, params } = clip.capability;
    const definition = this.options.catalog.get(id, version);
    if (definition?.kind === "captions" && this.production.timeline.captions?.hidden === true) return;

    if (clip.transitionIn) this.issue("unsupported_feature", `${path}/transitionIn`, "transitions cannot be exported yet", clip.id);
    if (clip.layer === "behind-subject") this.issue("unsupported_feature", `${path}/layer`, "behind-subject graphics cannot be exported yet", clip.id);
    if (!definition) {
      this.issue("capability_unavailable", `${path}/capability`, `no capability ${id} at version ${version} is available`, clip.id);
      return;
    }
    const { width, height } = this.production.format;
    const frame = { durationFrames: clip.duration, fps: this.fps, canvas: { width, height } };
    const parsed = definition.parse(params, frame);
    if (!parsed.ok) {
      for (const problem of parsed.issues) {
        this.issue("invalid_capability_params", `${path}/capability/params${problem.path}`, problem.message, clip.id);
      }
      return;
    }
    if (isPlanned(clip)) {
      // Its words were checked against what its lines and their claims said then (#531): it is drawn only while that holds.
      this.narratable ??= narratableClaimIds(this.production);
      const allowed = graphicShown(this.production, clip, this.narratable);
      if (!allowed.shown) {
        this.withheld.push({ code: "graphic_withheld", path, message: `this graphic is not shown: ${allowed.why}`, clipId: clip.id });
        return;
      }
    }
    let capability = clip.capability;
    let value = parsed.value;
    const said = definition.kind === "captions" ? this.saidIn(clip) : undefined;
    if (said !== undefined) {
      // A narrated scene's automatic captions are what its takes say (#348).
      if (!definition.captionCues || !definition.retime) return;
      const words = this.remadeFrom(clip, definition.captionCues(value), said);
      if (words) {
        const timed = wordCues(words, clip.start, clip.start + clip.duration, phrasedAs(clip, said.phrased));
        if (timed === null || timed.length === 0) return;
        const again = { ...clip.capability, params: definition.retime(value, timed) };
        const reparsed = definition.parse(again.params, frame);
        if (!reparsed.ok) return;
        capability = again;
        value = reparsed.value;
      }
      this.cues(definition, value, clip, path);
    } else if (definition.kind === "captions") {
      // The script decides what an automatic caption shows, and no clip shows a held line, whatever words it still holds (#345).
      const shown = this.shown(clip);
      if (shown.kind === "derived") {
        // Nothing may be shown, or these captions cannot be written again: they show nothing.
        if (shown.text === "" || !definition.recaption) return;
        const again = { ...clip.capability, params: definition.recaption(value, shown.text, clip.duration) };
        const reparsed = definition.parse(again.params, frame);
        if (!reparsed.ok) return;
        // The cues it holds are the cues the script gives (a long text is cut where words are lost): leave the clip as stored.
        if (!sameCues(definition, value, reparsed.value)) {
          // A scene with several captions clips shows nothing here, rather than the whole text in each.
          if (!shown.alone) return;
          capability = again;
          value = reparsed.value;
        }
      }
      this.cues(definition, value, clip, path);
    }
    const pictures = this.pictures(definition.pictures?.(value) ?? [], clip.id, `${path}/capability/params`);
    if (!pictures) return;
    const covers = definition.covers?.(value, frame);
    this.graphics.push({
      clipId: clip.id,
      trackId,
      trackIndex,
      capability: structuredClone(capability),
      startFrame: clip.start,
      durationFrames: clip.duration,
      ...(pictures.length > 0 ? { pictures } : {}),
      ...(covers ? { covers: { startFrame: clip.start + covers.fromFrame, endFrame: clip.start + covers.toFrame } } : {}),
    });
  }

  /** The pictures a graphic shows (#528), with their media read like any clip's; null when one cannot be. */
  private pictures(pictures: MediaPicture[], clipId: string, path: string): MediaPicture[] | null {
    let whole = true;
    for (const { mediaId, frameUs } of pictures) {
      const record = this.record(mediaId, path, clipId, [frameUs === undefined ? "image" : "video"]);
      if (!record) whole = false;
      else if (frameUs !== undefined && record.facts.durationUs !== undefined && frameUs > record.facts.durationUs) {
        this.issue("invalid_capability_params", path, "a picture's moment is after the end of its video", clipId);
        whole = false;
      } else this.use(record);
    }
    return whole ? pictures : null;
  }

  /** What a captions clip shows (`captionShown`): as stored, or made again from its scene's text. */
  private shown(clip: GraphicsClip): CaptionShown {
    if (!this.production.script || clip.sceneId === undefined) return { kind: "stored" };
    this.narratable ??= narratableClaimIds(this.production);
    this.captionClips ??= this.countCaptionClips();
    return captionShown(this.production, clip, this.captionClips.get(clip.sceneId) ?? 1, this.narratable);
  }

  /** What the takes of an automatic captions clip's scene say, or undefined when the clip is not automatic or no take of its scene is heard and the script rule decides (#348). */
  private saidIn(clip: GraphicsClip): SceneSpeech | undefined {
    if (!this.production.script || clip.sceneId === undefined || !isAutomaticCaption(this.production, clip)) return undefined;
    return this.narrationTakes().heard.get(clip.sceneId);
  }

  /** The words a narrated scene's automatic caption is made again from, or null when it is compiled as stored (#348; `docs/architecture/video-rendering.md`). */
  private remadeFrom(clip: GraphicsClip, cues: ReadonlyArray<{ startFrame: number; endFrame: number; text: string }>, said: SceneSpeech): readonly TimedWord[] | null {
    const stored = cues.flatMap((c) => c.text.normalize("NFC").split(/\s+/).filter(Boolean));
    // Where the clip's words begin in a list of words, at every place a take says them more than once.
    const startsIn = (words: ReadonlyArray<{ text: string }>) => words.flatMap((_, i) => (stored.every((w, j) => words[i + j]?.text === w) ? [i] : []));
    const played = startsIn(said.words);
    if (played.length === 0) return said.words;
    if (!said.moved) return null;
    const end = clip.start + clip.duration;
    // Realization's words with the take's start at `origin`: in the pieces it was laid in, whatever became of their clips
    // since (#554), else whole.
    const { laid } = said;
    const realizedAt = (origin: number) =>
      laid
        ? laid.pieces.flatMap((p) => this.spoken({ start: origin + p.at, source: p }, said.take, "clip"))
        : this.spoken({ start: origin, source: { inUs: 0, outUs: Number.POSITIVE_INFINITY } }, said.take, null);
    // Realization's cues for this window: of the take laid from the clip's start, or, for the later half of a clip split
    // where a cue began, of the take laid so that half's first word is said at its start (#366).
    // Each layout names the take's word its window begins with.
    const whole = realizedAt(0);
    const origins = [{ origin: clip.start, first: said.take[0] }, ...startsIn(whole).filter((i) => i > 0).map((i) => ({ origin: clip.start - whole[i].frame, first: whole[i].from }))];
    const own = JSON.stringify(cues.map((c) => ({ start: c.startFrame, end: c.endFrame, text: c.text })));
    const phrased = phrasedAs(clip, laid ? { fps: this.fps } : null);
    const realized = origins.find(({ origin }) => JSON.stringify(wordCues(realizedAt(origin), clip.start, end, phrased)) === own);
    if (!realized) return null;
    // This clip's words are where that word is played now; when it no longer begins them, the place said nearest the clip's start.
    const at =
      played.find((i) => said.words[i].from === realized.first) ??
      played.reduce((best, i) => (Math.abs(said.words[i].frame - clip.start) < Math.abs(said.words[best].frame - clip.start) ? i : best));
    return said.words.slice(at, at + stored.length).map((w) => ({ text: w.text, frame: Math.min(Math.max(w.frame, clip.start), end - 1), ...(w.until !== undefined ? { until: w.until } : {}) }));
  }

  /** The words of a take that a clip plays, each with the word of the take it is. */
  private spoken(clip: Parameters<typeof playedWords>[0], take: readonly TakeWord[], until: "clip" | null): SpokenWord[] {
    return take.flatMap((from) => playedWords(clip, [from], this.fps, until).map((w) => ({ ...w, from })));
  }

  /**
   * Whether what is heard of a take is only lines that may be narrated now, each whole: all it says, all of it this clip
   * plays, or all of it its scene plays, however a person split the clip.
   */
  private saysOnly(clip: AudioClip, words: readonly TakeWord[], lines: readonly string[]): boolean {
    const played = (clips: readonly AudioClip[]) => words.filter((w) => clips.some((c) => w.startUs >= c.source.inUs && w.startUs < c.source.outUs));
    if (takeSaysOnly(words, lines) || takeSaysOnly(played([clip]), lines)) return true;
    const beside = this.production.timeline.tracks.flatMap((t) => (t.kind === "audio" ? t.clips.filter((c) => c.sceneId === clip.sceneId && c.source.mediaId === clip.source.mediaId) : []));
    return beside.length > 1 && takeSaysOnly(played(beside), lines);
  }

  /** Which takes are heard, by the narration rule, and the words each scene's heard takes play (#348). */
  private narrationTakes(): { heard: ReadonlyMap<string, SceneSpeech>; silent: ReadonlyMap<string, CompileNotice> } {
    if (this.takes) return this.takes;
    const heard = new Map<string, SceneSpeech>();
    const silent = new Map<string, CompileNotice>();
    const said = this.options.narration ?? new Map();
    this.production.timeline.tracks.forEach((track, trackIndex) => {
      if (track.kind !== "audio") return;
      track.clips.forEach((clip, clipIndex) => {
        const origin = this.media.get(clip.source.mediaId)?.provenance.origin;
        if (origin?.kind !== "generated" || origin.generator !== NARRATION_GENERATOR_ID) return;
        const scene = clip.sceneId === undefined ? undefined : this.production.storyboard?.scenes.find((s) => s.id === clip.sceneId);
        const words = said.get(clip.source.mediaId);
        this.narratable ??= narratableClaimIds(this.production);
        const why = !scene
          ? "it is not in a scene, so what it says cannot be checked against the script"
          : !words || !this.production.script
            ? "CreatorBrio has no word timings for it, so what it says cannot be checked against the script"
            : !this.saysOnly(clip, words, sceneLines(this.production, scene, this.narratable).shown)
              ? "it says words its scene's lines no longer say, or a line held from narration"
              : null;
        if (why) {
          silent.set(clip.id, { code: "narration_not_heard", path: pointer("timeline", "tracks", trackIndex, "clips", clipIndex), message: `this narration is not heard: ${why}`, clipId: clip.id });
          return;
        }
        if (track.muted) return;
        const directed = directsCut(this.production, scene!);
        const speech: SceneSpeech = heard.get(scene!.id) ?? { words: [], take: words!, moved: false, phrased: directed ? { fps: this.fps } : null, laid: scene!.realization?.take?.mediaId === clip.source.mediaId ? scene!.realization.take : undefined };
        speech.words.push(...this.spoken(clip, words!, directed ? "clip" : null));
        // A person moved it if its words are no longer said from where its scene's other clips begin, or, for a take
        // laid in pieces, from where its piece was laid after them: a trim, a split or a fade leaves that as it was (#554).
        const begins = Math.min(...this.production.timeline.tracks.flatMap((t) => t.clips.filter((c) => c.sceneId === scene!.id && c !== clip && !isPlanned(c)).map((c) => c.start)));
        const frameOf = (us: number) => Math.round((us * this.fps) / 1_000_000);
        const piece = speech.laid?.pieces.findLast((p) => p.inUs <= clip.source.inUs);
        speech.moved ||= clip.provenance.by !== "system" && clip.start - frameOf(clip.source.inUs) !== begins + (piece ? piece.at - frameOf(piece.inUs) : 0);
        heard.set(scene!.id, speech);
      });
    });
    for (const speech of heard.values()) speech.words.sort((a, b) => a.frame - b.frame);
    return (this.takes = { heard, silent });
  }

  /** What the plan leaves out that does not stop the export: the narration takes not heard (#348) and the graphics not shown (#531), with why. */
  notices(): CompileNotice[] {
    const picture = this.production.timeline.picture ?? [];
    const idle = this.idleEdits.map(({ edit, why }): CompileNotice => ({ code: "picture_edit_idle", path: pointer("timeline", "picture", picture.indexOf(edit)), message: `"${edit.recipe.name}" is not drawn: ${why}`, clipId: edit.id }));
    return [...this.narrationTakes().silent.values(), ...this.withheld, ...idle];
  }

  private countCaptionClips(): ReadonlyMap<string, number> {
    const counts = new Map<string, number>();
    for (const track of this.production.timeline.tracks) {
      if (track.kind !== "graphics") continue;
      for (const clip of track.clips) {
        if (clip.sceneId === undefined || this.options.catalog.get(clip.capability.id, clip.capability.version)?.kind !== "captions") continue;
        counts.set(clip.sceneId, (counts.get(clip.sceneId) ?? 0) + 1);
      }
    }
    return counts;
  }

  /**
   * Hides each automatic caption while a graphic over the whole picture stands that writes the words it says (#595), so
   * they are not on screen twice. Words said over two captions hide both, and what would be left of a caption for a
   * moment only is hidden with it. Only what is drawn changes: the cues the sidecars are written from stay whole, and a
   * caption a person or an agent wrote stays, as does one under a graphic that hides the film, and the caption with it.
   */
  captionsGiveWay(): void {
    const canvas = { width: this.production.format.width, height: this.production.format.height };
    const read = ({ capability, durationFrames }: GraphicPlacement) => {
      const definition = this.options.catalog.get(capability.id, capability.version);
      const frame = { durationFrames, fps: this.fps, canvas };
      const parsed = definition?.parse(capability.params, frame);
      return definition && parsed?.ok ? { definition, value: parsed.value, frame } : null;
    };
    const automatic = new Set(this.production.timeline.tracks.flatMap((t) => (t.kind === "graphics" ? t.clips.filter((c) => isAutomaticCaption(this.production, c)).map((c) => c.id) : [])));
    if (automatic.size === 0) return;
    const over = this.graphics.flatMap((g) => {
      if (g.covers) return [];
      const drawn = read(g);
      const words = heardWords(drawn?.definition.writesOver?.(drawn.value, drawn.frame) ?? "");
      return words.length > 0 ? [{ from: g.startFrame, to: g.startFrame + g.durationFrames, words }] : [];
    });
    if (over.length === 0) return;
    const flash = CAPTION_WORTH_SECONDS * this.fps;
    for (const g of this.graphics) {
      const caption = automatic.has(g.clipId) ? read(g) : null;
      const cues = (caption?.definition.captionCues?.(caption.value) ?? []).map((c) => ({ from: g.startFrame + c.startFrame, to: g.startFrame + c.endFrame, text: c.text }));
      const said = cues.flatMap((cue) => heardWords(cue.text).map((word) => ({ word, cue })));
      const hidden = cues.flatMap((cue) => {
        const gaps = over.filter((o) => o.from < cue.to && o.to > cue.from && said.some((_, i) => o.words.every((w, k) => said[i + k]?.word === w) && said.slice(i, i + o.words.length).some((s) => s.cue === cue))).sort((a, b) => a.from - b.from);
        if (gaps.length === 0) return [];
        // From one gap to the next, and before the first and after the last, unless the caption would only flash there.
        const out: Array<{ startFrame: number; endFrame: number }> = [];
        let shownFrom = cue.from;
        for (const { from, to } of [...gaps, { from: cue.to, to: cue.to }]) {
          const start = from - shownFrom >= flash ? from : shownFrom;
          const end = Math.min(Math.max(to, shownFrom), cue.to);
          if (end > start) out.push({ startFrame: start, endFrame: end });
          shownFrom = end;
        }
        return out;
      });
      if (hidden.length > 0) g.hidden = mergedRanges(hidden);
    }
  }

  private cues(definition: CapabilityDefinition, value: unknown, clip: GraphicsClip, path: string): void {
    if (!definition.captionCues) {
      this.issue("capability_unavailable", `${path}/capability`, `capability ${definition.id} does not provide caption cues`, clip.id);
      return;
    }
    const end = clip.start + clip.duration;
    for (const cue of definition.captionCues(value)) {
      const startFrame = Math.max(clip.start, clip.start + cue.startFrame);
      const endFrame = Math.min(end, clip.start + cue.endFrame);
      if (endFrame > startFrame) this.captions.push({ clipId: clip.id, startFrame, endFrame, text: cue.text });
    }
  }

  private sound(trackId: string, role: AudioTrack["role"], clip: AudioClip, path: string): void {
    if (clip.speed !== undefined && clip.speed !== 1) this.issue("unsupported_feature", `${path}/speed`, "speed changes cannot be exported yet", clip.id);
    if (clip.processing && Object.keys(clip.processing).length > 0) {
      this.issue("unsupported_feature", `${path}/processing`, "audio processing cannot be exported yet", clip.id);
    }
    const record = this.record(clip.source.mediaId, `${path}/source/mediaId`, clip.id, ["video", "audio"]);
    if (!record) return;
    if (!record.facts.audio) {
      this.issue("no_audio_stream", `${path}/source/mediaId`, "the media has no sound", clip.id);
      return;
    }
    // A take that would say what the scene's lines that may be narrated do not say now is not heard (#348).
    if (this.narrationTakes().silent.has(clip.id)) return;
    this.use(record);
    this.sounds.push({
      clipId: clip.id,
      trackId,
      role,
      mediaId: clip.source.mediaId,
      startFrame: clip.start,
      durationFrames: clip.duration,
      sourceInUs: clip.source.inUs,
      gainDb: clip.gainDb,
      fadeInFrames: clip.fadeInFrames,
      fadeOutFrames: clip.fadeOutFrames,
    });
  }

  private record(mediaId: string, path: string, clipId: string, kinds: readonly MediaKind[]): MediaRecord | null {
    const record = this.media.get(mediaId);
    if (!record) {
      this.issue("media_not_registered", path, "the media is not in the media registry", clipId);
      return null;
    }
    if (!kinds.includes(record.kind)) {
      this.issue("media_kind_mismatch", path, `this clip needs ${kinds.join(" or ")} media but the registry records ${record.kind}`, clipId);
      return null;
    }
    return record;
  }

  private use(record: MediaRecord): void {
    if (this.inputs.has(record.mediaId)) return;
    const picture = record.facts.video;
    this.inputs.set(record.mediaId, {
      mediaId: record.mediaId,
      kind: record.kind,
      ...(picture ? { display: displaySize(picture) } : {}),
      rotation: picture?.rotation ?? 0,
      dynamicRange: picture?.dynamicRange ?? "sdr",
      hasAudio: record.facts.audio !== undefined,
      ...(record.facts.audio?.track ? { audioTrack: record.facts.audio.track } : {}),
      ...(record.facts.durationUs !== undefined ? { durationUs: record.facts.durationUs } : {}),
    });
  }

  /** Whether two sounds are one stretch of film cut in two (#600): heard before its picture comes, or after it is gone. Neither is lowered for the other, or the film would drop at the cut. */
  private goesOn(a: Omit<Sound, "gainDb" | "fadeInFrames" | "fadeOutFrames">, b: Sound): boolean {
    const then = (first: typeof a, second: typeof a) => first.startFrame + first.durationFrames === second.startFrame && first.sourceInUs + framesToSourceSpanUs(first.durationFrames, this.fps) === second.sourceInUs;
    return a.mediaId === b.mediaId && (then(a, b) || then(b, a));
  }

  /** Every sound with its envelope; ducked roles are lowered under the union of the voice sources. */
  mix(): AudioSource[] {
    const voice: Array<Interval & { sound: Sound }> = this.sounds
      .filter((s) => s.role === "voice")
      .map((s) => ({ sound: s, startUs: framesToSourceSpanUs(s.startFrame, this.fps), endUs: framesToSourceSpanUs(s.startFrame + s.durationFrames, this.fps) }));
    const policy = this.production.timeline.audio.ducking;
    return this.sounds.map(({ gainDb, fadeInFrames, fadeOutFrames, ...source }) => ({
      ...source,
      envelope: buildEnvelope({
        fps: this.fps,
        startFrame: source.startFrame,
        durationFrames: source.durationFrames,
        gainDb,
        fadeInFrames,
        fadeOutFrames,
        ...(DUCKED_ROLES.has(source.role) ? { ducking: { ...policy, voice: voice.filter((v) => !this.goesOn(source, v.sound) && !(source.trackId === STUDIO_TRACKS.room && isSilent(v.sound))) } } : {}),
      }),
    }));
  }
}
