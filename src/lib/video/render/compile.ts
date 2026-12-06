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
 * - Narration (#348): an audio clip whose media the registry records as made
 *   by automatic production's narration (`creatorbrio.narration`) is a take.
 *   It is heard only when it is in a scene and `takeSaysOnly` holds: every
 *   word it says (from `options.narration`, the transcripts kept beside the
 *   production) is a word of the scene's lines that may be narrated now,
 *   whole lines in order. Otherwise it is left out of the mix, so a held,
 *   deleted or rewritten line is never heard, in any run state; a take the
 *   compiler has no words for is left out too; each take left out is named,
 *   with why, in the result's `notices` (`narration_not_heard`), which never
 *   stop an export. In a scene with a take heard, the automatic captions
 *   clips show the words the scene's heard takes play (each word whose start
 *   lies in its clip's source range) instead of the script rule above, so the
 *   captions are always what is said: each word in the captions clip whose
 *   window holds the frame it is said at, or else the nearest one. A clip
 *   whose cues hold exactly its words, in any timing, is compiled as stored,
 *   so a person's re-timing is kept; otherwise its cues are made again at the
 *   frames the words are said, grouped by `wordCues`, each frame kept within
 *   the clip's window so a clip moved off its words drops none, and one whose
 *   words cannot all be shown within the captions limits shows nothing. Other
 *   captions clips keep the rule above.
 * - Features with no export semantics yet are refused with
 *   `unsupported_feature` naming the clip, never ignored: `transitionIn`,
 *   clips on an `overlay` video track, non-empty `framing`, `speed` other
 *   than 1, `behind-subject` graphics, non-empty `effects`, and audio
 *   `processing` with any field set.
 * - Not rendered, by design: `sceneId` and `provenance` (beyond the
 *   narration rule above), `renderCacheKey`,
 *   `Timeline.markers` and `Timeline.captions.presetId` (caption styling is
 *   each captions capability's own parameters).
 */
import type { CapabilityCatalog, CapabilityDefinition } from "@/lib/video/capabilities/types";
import type { MediaRecord } from "@/lib/video/media/registry";
import { captionShown, isAutomaticCaption, NARRATION_GENERATOR_ID, playedWords, sceneLines, takeSaysOnly, wordCues, type CaptionShown, type TakeWords, type TimedWord } from "@/lib/video/production/narration";
import { narratableClaimIds } from "@/lib/video/production/claims";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import type { AudioClip, FrameRate, GraphicsClip, Keyframe, MediaKind, Production, StillClip, Track, VideoClip } from "@/types/production";
import { buildEnvelope, type Interval } from "./audio-envelope";
import { coverPlacement, displaySize } from "./placement";
import {
  PLAN_VERSION,
  type AudioSource,
  type CaptionCue,
  type CompileIssue,
  type CompileNotice,
  type CompileIssueCode,
  type CompileResult,
  type GraphicPlacement,
  type PlanInput,
  type VideoLayer,
} from "./plan";
import type { ExportProfile } from "./profile";

/**
 * Bumped whenever the plan compiled from the same production, media and
 * profile would change (placement, sound, envelope sampling, refusals), and
 * recorded in the render manifest. `PLAN_VERSION` is the plan's shape.
 */
export const COMPILER_VERSION = 2;

export interface CompileOptions {
  profile: ExportProfile;
  catalog: CapabilityCatalog;
  /** What each narration take says, by media id (`takeWordsOf`); a take with no words here is not heard (#348). */
  narration?: TakeWords;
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

export function compile(production: Production, media: ReadonlyMap<string, MediaRecord>, options: CompileOptions): CompileResult {
  const c = new Compilation(production, media, options);
  c.checkFormat();
  production.timeline.tracks.forEach((track, index) => c.track(track, index));
  if (c.issues.length > 0) return { ok: false, issues: c.issues };

  const { width, height, fps } = production.format;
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

/** Whether a caption's cues say exactly these words, in order, whatever their timing (#348). */
function sameWords(cues: ReadonlyArray<{ text: string }>, words: readonly TimedWord[]): boolean {
  const stored = cues.flatMap((c) => c.text.normalize("NFC").split(/\s+/).filter(Boolean));
  return stored.length === words.length && stored.every((w, i) => w === words[i].text);
}

/** Whether two parsed parameter sets of one captions capability carry the same cues, which is what a caption shows. */
function sameCues(definition: CapabilityDefinition, a: unknown, b: unknown): boolean {
  if (!definition.captionCues) return false;
  return JSON.stringify(definition.captionCues(a)) === JSON.stringify(definition.captionCues(b));
}

class Compilation {
  readonly issues: CompileIssue[] = [];
  readonly inputs = new Map<string, PlanInput>();
  readonly video: VideoLayer[] = [];
  readonly graphics: GraphicPlacement[] = [];
  readonly captions: CaptionCue[] = [];
  readonly durationFrames: number;
  /** The claims that may be narrated now, worked out the first time a captions clip needs them. */
  private narratable: ReadonlySet<string> | undefined;
  /** How many captions clips each scene owns, hidden tracks included, worked out the first time one needs it. */
  private captionClips: ReadonlyMap<string, number> | undefined;
  /** The words each scene's heard takes play, and the take clips left out of the mix with why, worked out the first time one is needed (#348). */
  private takes: { heard: ReadonlyMap<string, TimedWord[]>; silent: ReadonlyMap<string, CompileNotice> } | undefined;
  /** Which of its scene's automatic captions clips shows each word its takes play, by clip id (#348). */
  private narratedWords: ReadonlyMap<string, TimedWord[]> | undefined;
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
    if (clip.framing && clip.framing.length > 0) refuse("framing", "framing");
    if (clip.effects && clip.effects.length > 0) refuse("effects", "clip effects");
    if (clip.kind === "video" && clip.speed !== undefined && clip.speed !== 1) refuse("speed", "speed changes");

    const isVideo = clip.kind === "video";
    const mediaId = isVideo ? clip.source.mediaId : clip.mediaId;
    const record = this.record(mediaId, isVideo ? `${path}/source/mediaId` : `${path}/mediaId`, clip.id, isVideo ? ["video"] : ["image"]);
    if (!record || track.role === "overlay") return;

    if (!track.hidden) {
      const picture = record.facts.video;
      if (!picture) {
        this.issue("media_kind_mismatch", isVideo ? `${path}/source/mediaId` : `${path}/mediaId`, "the registered media has no picture", clip.id);
        return;
      }
      const { width, height } = this.production.format;
      this.use(record);
      this.video.push({
        clipId: clip.id,
        trackId: track.id,
        trackIndex,
        kind: clip.kind,
        mediaId,
        startFrame: clip.start,
        durationFrames: clip.duration,
        ...(isVideo ? { sourceInUs: clip.source.inUs } : {}),
        placement: coverPlacement(displaySize(picture), { width, height }),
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
    let capability = clip.capability;
    let value = parsed.value;
    const said = definition.kind === "captions" ? this.saidIn(clip) : undefined;
    if (said !== undefined) {
      // A narrated scene's automatic captions are what its takes say (#348): as stored while they hold exactly those words, in any timing a person gave them.
      if (said.length === 0 || !definition.captionCues) return;
      if (!sameWords(definition.captionCues(value), said)) {
        // Otherwise made again at the frames the words are said, every word within the clip's window, so a moved clip drops none.
        const last = clip.start + clip.duration - 1;
        const timed = wordCues(
          said.map((w) => ({ text: w.text, frame: Math.min(last, Math.max(clip.start, w.frame)) })),
          clip.start,
          clip.start + clip.duration
        );
        if (timed === null || timed.length === 0 || !definition.retime) return;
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
    this.graphics.push({
      clipId: clip.id,
      trackId,
      trackIndex,
      capability: structuredClone(capability),
      startFrame: clip.start,
      durationFrames: clip.duration,
    });
  }

  /** What a captions clip shows (`captionShown`): as stored, or made again from its scene's text. */
  private shown(clip: GraphicsClip): CaptionShown {
    if (!this.production.script || clip.sceneId === undefined) return { kind: "stored" };
    this.narratable ??= narratableClaimIds(this.production);
    this.captionClips ??= this.countCaptionClips();
    return captionShown(this.production, clip, this.captionClips.get(clip.sceneId) ?? 1, this.narratable);
  }

  /**
   * The words an automatic captions clip of a narrated scene shows (#348):
   * of the words its scene's heard takes play, those it is the clip for. Each
   * word belongs to the captions clip whose window holds the frame it is said
   * at, or else to the nearest one (the earlier on a tie), so every word is
   * shown once and a clip moved off its words keeps them. Undefined when the
   * clip is not automatic or its scene has no take heard, and the script
   * rule decides.
   */
  private saidIn(clip: GraphicsClip): TimedWord[] | undefined {
    if (!this.production.script || clip.sceneId === undefined || !isAutomaticCaption(this.production, clip)) return undefined;
    if (!this.narrationTakes().heard.has(clip.sceneId)) return undefined;
    this.narratedWords ??= this.assignWords();
    return this.narratedWords.get(clip.id) ?? [];
  }

  private assignWords(): ReadonlyMap<string, TimedWord[]> {
    const byScene = new Map<string, GraphicsClip[]>();
    for (const track of this.production.timeline.tracks) {
      if (track.kind !== "graphics" || track.hidden) continue;
      for (const clip of track.clips) {
        if (clip.sceneId === undefined || this.options.catalog.get(clip.capability.id, clip.capability.version)?.kind !== "captions") continue;
        if (!isAutomaticCaption(this.production, clip)) continue;
        byScene.set(clip.sceneId, [...(byScene.get(clip.sceneId) ?? []), clip]);
      }
    }
    const assigned = new Map<string, TimedWord[]>();
    for (const [sceneId, words] of this.narrationTakes().heard) {
      const clips = (byScene.get(sceneId) ?? []).sort((a, b) => a.start - b.start);
      if (clips.length === 0) continue;
      const distance = (c: GraphicsClip, frame: number) => (frame < c.start ? c.start - frame : frame >= c.start + c.duration ? frame - (c.start + c.duration) + 1 : 0);
      for (const word of words) {
        const clip = clips.reduce((best, c) => (distance(c, word.frame) < distance(best, word.frame) ? c : best));
        assigned.set(clip.id, [...(assigned.get(clip.id) ?? []), word]);
      }
    }
    return assigned;
  }

  /** Which takes are heard, by the narration rule, and the words each scene's heard takes play (#348). */
  private narrationTakes(): { heard: ReadonlyMap<string, TimedWord[]>; silent: ReadonlyMap<string, CompileNotice> } {
    if (this.takes) return this.takes;
    const heard = new Map<string, TimedWord[]>();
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
            : !takeSaysOnly(words, sceneLines(this.production, scene, this.narratable).shown)
              ? "it says words its scene's lines no longer say, or a line held from narration"
              : null;
        if (why) {
          silent.set(clip.id, { code: "narration_not_heard", path: pointer("timeline", "tracks", trackIndex, "clips", clipIndex), message: `this narration is not heard: ${why}`, clipId: clip.id });
          return;
        }
        if (!track.muted) heard.set(scene!.id, [...(heard.get(scene!.id) ?? []), ...playedWords(clip, words!, this.fps)]);
      });
    });
    for (const words of heard.values()) words.sort((a, b) => a.frame - b.frame);
    return (this.takes = { heard, silent });
  }

  /** What the plan leaves out that does not stop the export: the narration takes not heard, with why (#348). */
  notices(): CompileNotice[] {
    return [...this.narrationTakes().silent.values()];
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
      ...(record.facts.durationUs !== undefined ? { durationUs: record.facts.durationUs } : {}),
    });
  }

  /** Every sound with its envelope; ducked roles are lowered under the union of the voice sources. */
  mix(): AudioSource[] {
    const voice: Interval[] = this.sounds
      .filter((s) => s.role === "voice")
      .map((s) => ({ startUs: framesToSourceSpanUs(s.startFrame, this.fps), endUs: framesToSourceSpanUs(s.startFrame + s.durationFrames, this.fps) }));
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
        ...(DUCKED_ROLES.has(source.role) ? { ducking: { ...policy, voice } } : {}),
      }),
    }));
  }
}
