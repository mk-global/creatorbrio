/**
 * The edits the assistant may make (#556): a short, closed list, each read
 * strictly from the model's answer and then worked into a draft of the plan.
 * A change says what a viewer would notice, never a clip or a frame. Footage
 * is asked for in words and found in the video's own library; quoted words
 * must be said there. What cannot be done is said back in words, so the
 * model can put it right or the person is told.
 */
import { SCRIPT_LIMITS } from "@/lib/video/autopilot/script-limits";
import { momentOf } from "@/lib/video/autopilot/scene-cut";
import { handMusic, mediaLabel, musicWithout } from "@/lib/video/studio/media-placement";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { MUSIC_LEVELS, NARRATION_TONES, FILM_SOUNDS, type Clip, type FilmSound, type MusicLevel, type NarrationTone, type PinnedFootage, type Production, type Scene, type SceneCut, type ScriptLine, type SourceRange, type SpokenAnchor, type VideoDirection } from "@/types/production";
import type { HeardFilm } from "@/lib/video/media/film-hearing";
import { coverage } from "@/lib/video/motion/coverage";
import { readMotionGraphic } from "@/lib/video/motion/design";
import { roomInWords, type RoomLeft } from "./delivered";
import { clipInWords } from "./digest";
import { changedScenes, flat, linesOf, type Draft } from "./draft";
import { heldBy } from "@/lib/video/production/changes";
import { needsPlace, wantsPlace, type Looks } from "@/lib/video/picture/catalogue";
import { findEdits, type FoundEdits } from "@/lib/video/picture/resolve";
import { layEdit } from "@/lib/video/picture/lay";
import type { ClipAnchor, EffectEdit, EffectOver, PictureEdit, TransitionEdit } from "@/types/picture";

/** Lengths a change may ask for, in seconds. */
export const SECONDS = { pause: { min: 0, max: 8 }, room: { min: 0, max: 3 }, moment: { min: 1.5, max: 20 }, hold: { min: 0, max: 8 }, fade: { min: 0, max: 4 }, transition: { min: 0.15, max: 3 } } as const;
export const STRENGTH = { min: 0.1, max: 1.5 } as const;
/** The most a motion graphic is asked for with (#615). */
export const WISH_CHARS = 400;
export const VOICE_LEVELS = { quieter: -5, normal: 0, louder: 3 } as const;
export type VoiceLevel = keyof typeof VOICE_LEVELS;
export const MAX_CHANGES = 40;

export type Change =
  | { do: "pause"; line: string; seconds: number }
  | { do: "room"; scene: string; before: number | null; after: number | null }
  | { do: "rewrite"; line: string; text: string; tone: NarrationTone | null }
  | { do: "tone"; line: string; tone: NarrationTone }
  | { do: "remove_line"; line: string }
  | { do: "add_line"; line: string; place: "before" | "after"; text: string; tone: NarrationTone | null }
  | { do: "footage"; line: string; find: string; still: boolean }
  | { do: "caption_words"; line: string; text: string }
  | { do: "graphic"; graphic: string }
  | { do: "add_graphic"; line: string; to: string | null; what: string }
  | { do: "transition"; into: string; look: string; seconds: number | null; why: string }
  | { do: "effect"; over: string; to: string | null; look: string; strength: number | null; at: string | null; why: string; /** Where `at` was found in the picture, by the server. */ point?: Point | null; /** `at` was past what one request looks for (#615). */ unsought?: true }
  | { do: "adjust"; treatment: string; look: string | null; seconds: number | null; strength: number | null; at: string | null; /** Why the other look, when there is one. */ why: string; point?: Point | null; unsought?: true }
  | { do: "remove_treatment"; treatment: string }
  | { do: "card"; line: string; text: string }
  | { do: "plain_picture"; line: string }
  | { do: "moment"; scene: string | null; find: string; seconds: number }
  | { do: "quote"; scene: string | null; words: string }
  | { do: "remove_scene"; scene: string }
  | { do: "move_scene"; scene: string; after: string | null }
  | { do: "title"; scene: string; text: string }
  | { do: "film_sound"; scene: string | null; level: FilmSound }
  | { do: "voice"; scene: string | null; level: VoiceLevel }
  | { do: "captions"; scene: string | null; show: boolean }
  | { do: "ending"; hold: number; fade: number }
  | { do: "episode_labels"; show: boolean }
  | { do: "music"; file: string | null; level: MusicLevel; scenes: string[] | null }
  | { do: "remove_clip"; clip: string };

export interface Point {
  x: number;
  y: number;
}

const FIELDS: Record<Change["do"], readonly string[]> = {
  pause: ["line", "seconds"],
  room: ["scene", "before", "after"],
  rewrite: ["line", "text", "tone"],
  tone: ["line", "tone"],
  remove_line: ["line"],
  add_line: ["line", "place", "text", "tone"],
  footage: ["line", "find", "still"],
  caption_words: ["line", "text"],
  graphic: ["graphic"],
  add_graphic: ["line", "to", "what"],
  transition: ["into", "look", "seconds", "why"],
  effect: ["over", "to", "look", "strength", "at", "why"],
  adjust: ["treatment", "look", "seconds", "strength", "at", "why"],
  remove_treatment: ["treatment"],
  card: ["line", "text"],
  plain_picture: ["line"],
  moment: ["scene", "find", "seconds"],
  quote: ["scene", "words"],
  remove_scene: ["scene"],
  move_scene: ["scene", "after"],
  title: ["scene", "text"],
  film_sound: ["scene", "level"],
  voice: ["scene", "level"],
  captions: ["scene", "show"],
  ending: ["hold", "fade"],
  episode_labels: ["show"],
  music: ["file", "level", "scenes"],
  remove_clip: ["clip"],
};
/** Changes that name no scene when they are about the whole video, and those that then come first. */
const WHOLE: ReadonlySet<string> = new Set(["film_sound", "voice", "captions", "moment", "quote"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const CONTROL = /[\x00-\x1f\x7f\u200b-\u200f\u2028-\u202e\u2060-\u2069]/;
const spoken = (v: unknown, max: number): string | null => {
  const text = typeof v === "string" ? v.trim() : "";
  return text !== "" && text.length <= max && !CONTROL.test(text) ? text : null;
};

/** One change as the model wrote it, or what is wrong with it. */
export function readChange(value: unknown): { ok: true; change: Change } | { ok: false; message: string } {
  const no = (message: string) => ({ ok: false as const, message });
  if (!isRecord(value) || typeof value.do !== "string" || !Object.hasOwn(FIELDS, value.do)) return no(`a change must have "do" as one of: ${Object.keys(FIELDS).join(", ")}`);
  const kind = value.do as Change["do"];
  const out: Record<string, unknown> = { do: kind };
  for (const field of FIELDS[kind]) {
    const v = value[field];
    const wrong = (rule: string) => no(`${kind}: "${field}" ${rule}`);
    switch (field) {
      case "line":
      case "clip":
      case "graphic":
      case "scene":
      case "after":
        if (field === "after" && kind === "room") {
          if (v !== undefined && v !== null && !(typeof v === "number" && v >= SECONDS.room.min && v <= SECONDS.room.max)) return wrong(`is seconds from ${SECONDS.room.min} to ${SECONDS.room.max}, or null`);
          out.after = v ?? null;
          break;
        }
        if (typeof v === "string") out[field] = v.trim();
        else if ((v === null || v === undefined) && (field === "after" || (field === "scene" && WHOLE.has(kind)))) out[field] = null;
        else return wrong("names a part of the video by its label");
        break;
      case "into":
      case "over":
      case "treatment":
        if (typeof v !== "string" || v.trim() === "") return wrong("names a part of the video by its label");
        out[field] = v.trim();
        break;
      case "to":
        out.to = typeof v === "string" && v.trim() !== "" ? v.trim() : null;
        break;
      case "look":
        if (typeof v === "string" && v.trim() !== "") out.look = v.trim();
        else if (kind === "adjust") out.look = null;
        else return wrong("names one of the looks printed, exactly as it is");
        break;
      case "strength":
        if (v !== null && v !== undefined && !(typeof v === "number" && v >= STRENGTH.min && v <= STRENGTH.max)) return wrong(`is a number from ${STRENGTH.min} to ${STRENGTH.max}, 1 being as designed, or null`);
        out.strength = v ?? null;
        break;
      case "at":
        out.at = v === null || v === undefined || v === "" ? null : spoken(v, 200);
        if (out.at === null && typeof v === "string" && v !== "") return wrong("says in a few words what in the picture it is about, or is null");
        break;
      case "why":
        out.why = spoken(v, 300) ?? "";
        break;
      case "what": {
        const what = spoken(v, WISH_CHARS);
        if (!what) return wrong(`says in up to ${WISH_CHARS} characters what the graphic shows and what for`);
        out.what = what;
        break;
      }
      case "before":
        if (v !== undefined && v !== null && !(typeof v === "number" && v >= SECONDS.room.min && v <= SECONDS.room.max)) return wrong(`is seconds from ${SECONDS.room.min} to ${SECONDS.room.max}, or null`);
        out.before = v ?? null;
        break;
      case "seconds":
      case "hold":
      case "fade": {
        if (kind === "transition" || kind === "adjust") {
          const { min, max } = SECONDS.transition;
          if (v !== null && v !== undefined && !(typeof v === "number" && v >= min && v <= max)) return wrong(`is a number of seconds from ${min} to ${max}, or null for as it was designed`);
          out.seconds = v ?? null;
          break;
        }
        const { min, max } = SECONDS[field === "seconds" ? (kind as "pause" | "moment") : field];
        if (typeof v !== "number" || !(v >= min && v <= max)) return wrong(`is a number of seconds from ${min} to ${max}`);
        out[field] = v;
        break;
      }
      case "text": {
        const max = kind === "card" || kind === "title" ? 60 : SCRIPT_LIMITS.line;
        const text = spoken(v, max);
        if (!text) return wrong(`is one line of 1 to ${max} characters`);
        out.text = text;
        break;
      }
      case "find":
      case "words": {
        const text = spoken(v, 400);
        if (!text) return wrong("is 1 to 400 characters");
        out[field] = text;
        break;
      }
      case "tone":
        if (v === null || v === undefined) {
          if (kind === "tone") return wrong(`is one of: ${NARRATION_TONES.join(", ")}`);
          out.tone = null;
        } else if (!(NARRATION_TONES as readonly unknown[]).includes(v)) return wrong(`is one of: ${NARRATION_TONES.join(", ")}`);
        else out.tone = v;
        break;
      case "place":
        if (v !== "before" && v !== "after") return wrong('is "before" or "after"');
        out.place = v;
        break;
      case "still":
        out.still = v === true;
        break;
      case "show":
        if (typeof v !== "boolean") return wrong("is true or false");
        out.show = v;
        break;
      case "level": {
        const levels: readonly string[] = kind === "voice" ? Object.keys(VOICE_LEVELS) : kind === "music" ? MUSIC_LEVELS : FILM_SOUNDS;
        // Music taken away has no level.
        if (kind === "music" && out.file === null) out.level = "quiet";
        else if (!levels.includes(v as string)) return wrong(`is one of: ${levels.join(", ")}`);
        else out.level = v;
        break;
      }
      case "file":
        if (v !== null && typeof v !== "string") return wrong("names one of the creator's pieces by its label, or is null for no music");
        out.file = typeof v === "string" ? v.trim() : null;
        break;
      case "scenes":
        if (v !== null && v !== undefined && !(Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string"))) return wrong("is a list of scene labels, or null for every narrated scene");
        out.scenes = Array.isArray(v) ? v.map((x: string) => x.trim()) : null;
        break;
    }
  }
  if (kind === "ending" && (out.fade as number) > (out.hold as number)) out.hold = out.fade;
  return { ok: true, change: out as Change };
}

/** The labels the model reads, and what each stands for. */
export interface Refs {
  scenes: ReadonlyMap<string, string>;
  lines: ReadonlyMap<string, string>;
  clips: ReadonlyMap<string, string>;
  /** The creator's own pieces of music that can be used (#559). */
  music: ReadonlyMap<string, MusicFile>;
  /** The motion graphics of the plan that are on screen (#603), by the id of their entry and clip. */
  graphics?: ReadonlyMap<string, string>;
  /** The shots a viewer sees (#615), each found again by the film it shows. */
  shots?: ReadonlyMap<string, ClipAnchor>;
  /** The transitions and effects the video has, by their id. */
  treatments?: ReadonlyMap<string, string>;
}

export interface MusicFile {
  mediaId: string;
  name: string;
  seconds: number;
}

/** A moment of film found for some words. */
export interface FoundFilm {
  source: SourceRange;
  atUs: number;
  /** What is seen there, for the person. */
  shows: string;
  /** Why the search thinks it answers. */
  why?: string;
}

/** What needs the library: finding footage and the film's own words. */
export interface Finder {
  /** The moments that answer, the best first, whatever the video shows already. */
  film(find: string): Promise<FoundFilm[]>;
  /** What the searches made so far used, in US dollars; one that did not say counts as the most it may cost, and leaves the sum not `known`. */
  spent?(): { usd: number; known: boolean };
  /** The stretch around a found moment that can play by itself, about `ms` long, clear of `avoid` and of film without a picture in it (#581). */
  wordless(found: FoundFilm, ms: number, avoid: readonly SourceRange[]): Promise<SourceRange | null>;
  /** Whether a stretch given by `wordless` could not be checked for black or empty pictures (#581). */
  unsure?(source: SourceRange): boolean;
  /**
   * Where some words are said: at the place nearest the film `there` shows, or in the videos `near` first, or anywhere.
   * With `only`, nowhere but there (#603): common words are said in many scenes, and only one of them is meant.
   */
  words(said: string, near: readonly string[], there?: { film: readonly SourceRange[]; only: boolean }): Promise<{ text: string; spoken: SpokenAnchor; range: SourceRange } | null>;
  /** What is said where some film is, sentence by sentence (#603). */
  saidThere?(film: readonly SourceRange[]): Promise<string[]>;
  /** What the film leaves around some of its words when that much room is asked for (#603); null when it cannot be told. */
  room?(quoted: readonly SpokenAnchor[], asked: { beforeMs: number; afterMs: number }): Promise<RoomLeft | null>;
  /** What is heard in a stretch of film, or null when it cannot be told here. */
  heard?(source: SourceRange): Promise<HeardFilm | null>;
  /** Why other words may not be shown for a line of the film, or null when they are what is said there as far as can be told. */
  misheard?(spoken: SpokenAnchor, text: string): Promise<string | null>;
}

export interface Worked {
  /** One plain sentence for each change made. */
  changes: string[];
  /** What the model must put right: labels that do not exist, words nobody says, no footage found. */
  problems: string[];
  /** The changes that could not be made, by their place in the list. */
  failed: number[];
  /** The changes that leave the video as it already is, by their place in the list, with what each would have done: never told as done (#603). */
  idle: Array<{ at: number; said: string }>;
  /** Which later change took away what an earlier one was made on, both by their place in the list. */
  undone: Array<{ by: number; of: number }>;
}

const short = (text: string, max = 60): string => {
  const chars = Array.from(flat(text));
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max).join("").replace(/\s+\S*$/, "")}…`;
};

/** Why a thing in a shot has no place. */
const noPlace = (at: string, unsought?: true): string => `"${short(at)}" ${unsought ? "was not looked for, as one request looks for at most eight things" : "could not be found in that shot, or does not stay in one place"}`;
const NO_TONES = "this video's voice says nothing in a tone, so nothing would be heard differently; use silence, the level or other words, or leave it out";
const quoted = (text: string) => `“${short(text)}”`;
/** A line before and after, from where it first differs when its beginning is the same. */
const reworded = (from: string, to: string): string => {
  const [a, b] = [from.split(/\s+/), to.split(/\s+/)];
  let same = 0;
  while (same < a.length - 1 && same < b.length - 1 && a[same] === b[same]) same++;
  if (a.slice(0, same).join(" ").length <= 30) return `${quoted(from)} is now ${quoted(to)}`;
  return `In “${short(from, 30)}”: ${quoted(a.slice(same).join(" "))} is now ${quoted(b.slice(same).join(" "))}`;
};
const secs = (s: number) => `${Math.round(s * 10) / 10} ${s === 1 ? "second" : "seconds"}`;
const ms = (s: number) => Math.round(s * 1000);
const NOTHING: VideoDirection = { filmSound: "off", dialogueCaptions: false, ending: null };

/** Less room than this more or less is not noticed, and pictures nearer to each other than this are the same one. */
const NOTICED_MS = 100;
const SAME_PICTURE_US = 500_000;
/** A graphic that hides the film for at least this much of a line leaves no picture under it to choose. */
const HIDES = 0.6;

const stateOf = ({ sections, chapters, scenes, structure, clips, media, picture }: Draft): string => JSON.stringify([sections, chapters, scenes, structure, [...clips], [...media], picture]);
const label = (refs: ReadonlyMap<string, string> | undefined, id: string): string => [...(refs ?? [])].find(([, v]) => v === id)?.[0] ?? "there";

/** The motion graphic of the plan that hides the film for most of the time a line is said, `lineMs`, by its id; null when none does. */
function graphicOver(draft: Draft, line: ScriptLine, lineMs: number): string | null {
  const { doc } = draft;
  const ids = draft.scenes.find((s) => s.scriptLineIds.includes(line.id))?.scriptLineIds ?? [];
  for (const entry of draft.structure?.graphics ?? []) {
    const [from, to, at] = [entry.fromLineId, entry.toLineId, line.id].map((id) => ids.indexOf(id));
    if (entry.removed || from < 0 || at < from || at > to) continue;
    const clip = doc.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === entry.id);
    const graphic = clip?.kind === "graphics" ? readMotionGraphic(clip.capability.params) : null;
    if (!clip || !graphic?.ok) continue;
    const hidden = coverage(graphic.value, { durationFrames: clip.duration, fps: doc.format.fps, canvas: doc.format });
    if (hidden && hidden.toFrame - hidden.fromFrame >= (HIDES * lineMs * doc.format.fps) / 1000) return entry.id;
  }
  return null;
}

/** The film a scene shows, and what its plan holds of it. */
const filmOf = (doc: Production, scene: Scene): SourceRange[] => [
  ...doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).flatMap((c) => (c.sceneId === scene.id && c.kind === "video" ? [c.source] : []))),
  ...(scene.cut?.moment ? [scene.cut.moment] : []),
  ...(scene.cut?.footage ?? []).map((f) => f.source),
];

/** The film picked for each change that asked for some, by its place in the list; a change without a pick found nothing that serves. */
export type Picks = ReadonlyMap<number, FoundFilm>;

/** Works the changes into the draft, in order. `usedFilm` is what the video shows now. */
export async function work(draft: Draft, changes: readonly Change[], refs: Refs, picks: Picks, finder: Finder, { newId, usedFilm, speechMs, tones, momentSound = false, review = false, looks, graphics = false }: { newId(prefix: string): string; usedFilm: readonly SourceRange[]; speechMs(text: string): number; /** Whether the video's voice says a line in a tone. */ tones: boolean; /** Whether a moment of film has a sound of its own to set, as in a run made by the rules of #603. */ momentSound?: boolean; /** Whether these are a review's own ideas, and not what a person asked for. */ review?: boolean; /** The transitions and effects that can be used (#615). */ looks?: Looks; /** Whether automatic production chooses motion graphics for this video, so one can be asked for (#615). */ graphics?: boolean }): Promise<Worked> {
  const done: string[] = [];
  const problems: string[] = [];
  const failed: number[] = [];
  const idle: Worked["idle"] = [];
  const undone: Worked["undone"] = [];
  /** The lines and scenes each change was made on, while they are in the draft. */
  let madeOn: Array<{ at: number; id: string }> = [];
  const used = [...usedFilm];
  // A label names a part as it was read, so scenes and lines added on the way have none.
  const sceneOf = (ref: string | null): Scene | null => draft.scenes.find((s) => s.id === refs.scenes.get(ref ?? "")) ?? null;
  const holder = (lineId: string) => draft.scenes.find((s) => s.scriptLineIds.includes(lineId)) ?? null;
  const cut = (scene: Scene, patch: Partial<SceneCut>) => {
    const next = Object.fromEntries(Object.entries({ ...scene.cut, ...patch }).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0))) as SceneCut;
    if (Object.keys(next).length > 0) scene.cut = next;
    else delete scene.cut;
  };
  const directed = (patch: Partial<VideoDirection>): boolean => {
    if (!draft.structure) return false;
    const { episodes, ...next } = { ...(draft.structure.direction ?? NOTHING), ...patch };
    draft.structure.direction = { ...next, ...(episodes ? { episodes } : {}) };
    return true;
  };
  /** Forgets what a scene's plan says of a line that is not in it any more. */
  const forget = (scene: Scene, lineId: string) => {
    if (scene.cut) cut(scene, { pauses: scene.cut.pauses?.filter((p) => p.lineId !== lineId), footage: scene.cut.footage?.filter((f) => f.lineId !== lineId) });
    unpicture(scene, lineId);
  };
  const unpicture = (scene: Scene, lineId: string): boolean => {
    const left = scene.visual.pictures?.filter((p) => p.lineId !== lineId) ?? [];
    if (left.length === (scene.visual.pictures?.length ?? 0)) return false;
    scene.visual = { ...scene.visual, pictures: left };
    if (left.length === 0) delete scene.visual.pictures;
    return true;
  };
  const removeScene = (scene: Scene): boolean => {
    if (draft.scenes.length === 1) return false;
    const lines = new Set(scene.scriptLineIds);
    draft.scenes = draft.scenes.filter((s) => s !== scene);
    for (const section of draft.sections) section.lines = section.lines.filter((l) => !lines.has(l.id));
    if (draft.structure?.hookSceneId === scene.id) draft.structure.hookSceneId = draft.scenes[0].id;
    return true;
  };
  const newScene = (title: string, lineIds: string[], lengthMs: number, extra: Pick<Scene, "cut">): Scene => ({
    id: newId("scene"),
    title,
    purpose: "point",
    scriptLineIds: lineIds,
    durationTargetMs: { min: lengthMs, max: lengthMs },
    visual: { mode: "title-card", description: "Chosen in the conversation beside the editor", layers: [] },
    audio: { sfx: [] },
    captions: { emphasisWordIds: [] },
    slots: [],
    frames: [],
    status: "proposed",
    approvals: [],
    comments: [],
    provenance: { by: "user", changeSetId: "draft" },
    ...extra,
  });
  /** Adds a scene after one, or first; a scene with lines gets a section of its own, in the chapter of the scene before it. */
  const place = (at: number, scene: Scene, after: Scene | null, lines: ScriptLine[]) => {
    madeOn.push({ at, id: scene.id });
    draft.scenes.splice(after ? draft.scenes.indexOf(after) + 1 : 0, 0, scene);
    if (lines.length === 0) return;
    // The section of the nearest scene before it that has one: a moment says nothing, so it has none.
    const before = draft.scenes.slice(0, draft.scenes.indexOf(scene)).reverse().flatMap((s) => s.scriptLineIds).map((id) => draft.sections.findIndex((x) => x.lines.some((l) => l.id === id))).find((i) => i >= 0) ?? -1;
    const section = { id: newId("sec"), role: "point" as const, lines };
    draft.sections.splice(before + 1, 0, section);
    if (draft.chapters.length === 0) return;
    const chapter = (before >= 0 && draft.chapters.find((c) => c.sectionIds.includes(draft.sections[before].id))) || draft.chapters[0];
    chapter.sectionIds.splice(before >= 0 ? chapter.sectionIds.indexOf(draft.sections[before].id) + 1 : 0, 0, section.id);
  };
  const narrates = (line: ScriptLine) => line.speaker === "narrator" && !line.spoken;
  const toned = (line: ScriptLine, tone: NarrationTone | null) => {
    if (tone && tones) line.delivery = { ...(line.delivery ?? { rate: 1 }), tone };
  };

  /** The timeline as it is, with some treatments on it. */
  const found = (edits: readonly PictureEdit[]): FoundEdits => findEdits(draft.doc, edits);
  /** Puts a transition or an effect in the video, with what it took the place of in words; or why it cannot lie there. */
  const lays = (edit: PictureEdit, at: number): { why: string } | { instead: string } => {
    const laid = layEdit(draft.doc, draft.picture, edit);
    if (!laid.ok) return laid;
    const gone = draft.picture.filter((e) => !laid.edits.some((x) => x.id === e.id)).map((e) => e.from?.name ?? e.recipe.name);
    draft.picture = laid.edits;
    madeOn.push({ at, id: edit.id });
    return { instead: gone.length === 0 ? "" : `, in place of ${gone.join(" and ")} there before` };
  };
  /** The words said where a treatment lies, to tell a person which one is meant. */
  const nearLine = (edit: PictureEdit): string | null => {
    const at = found([edit]);
    const sceneId = at.transitions[0]?.into.clip.sceneId ?? at.effects[0]?.shot?.clip.sceneId;
    const scene = draft.scenes.find((s) => s.id === sceneId);
    return scene ? (linesOf(draft.sections).get(scene.scriptLineIds[0])?.text ?? scene.title) : null;
  };

  /** Notes what the change before took away of what those before it were made on. */
  const tookAway = (by: number) => {
    const there = new Set([...linesOf(draft.sections).keys(), ...draft.scenes.map((s) => s.id), ...draft.picture.map((e) => e.id)]);
    undone.push(...madeOn.filter((m) => !there.has(m.id) && m.at !== by).map((m) => ({ by, of: m.at })));
    madeOn = madeOn.filter((m) => there.has(m.id));
  };

  for (const [at, change] of changes.entries()) {
    if (at > 0) tookAway(at - 1);
    const lines = linesOf(draft.sections);
    const bad = (message: string) => {
      problems.push(`${change.do}: ${message}`);
      failed.push(at);
    };
    let line: ScriptLine | null = null;
    let scene: Scene | null = null;
    if ("line" in change) {
      line = lines.get(refs.lines.get(change.line) ?? "") ?? null;
      scene = line && holder(line.id);
      if (!line || !scene) {
        bad(`there is no line ${change.line} in the video`);
        continue;
      }
      if (!narrates(line) && change.do === "add_graphic") {
        bad(`${change.line} is the film's own words, and nothing is drawn over them; put it on a line of the narrator's`);
        continue;
      }
      if (!narrates(line) && change.do !== "remove_line" && change.do !== "pause" && change.do !== "caption_words") {
        bad(`${change.line} is the film's own words, which cannot be changed this way; quote other words, remove it, change the scene's room, or correct what its caption shows with caption_words`);
        continue;
      }
    }
    if ("scene" in change && change.scene !== null) {
      scene = sceneOf(change.scene);
      if (!scene) {
        bad(`there is no scene ${change.scene} in the video`);
        continue;
      }
    }
    const before = stateOf(draft);
    const said = done.length;
    // What is taken away stays taken away, whatever goes after it, and a line that is added is what counts, not the one beside it.
    if (change.do !== "remove_line" && change.do !== "remove_scene" && change.do !== "add_line" && change.do !== "moment" && change.do !== "quote") {
      const on = line?.id ?? scene?.id;
      if (on) madeOn.push({ at, id: on });
    }
    switch (change.do) {
      case "pause": {
        if (!narrates(line!)) {
          bad(`${change.line} is the film's own words; give its scene room after it instead`);
          break;
        }
        cut(scene!, { pauses: [...(scene!.cut?.pauses ?? []).filter((p) => p.lineId !== line!.id), { lineId: line!.id, ms: ms(change.seconds) }] });
        done.push(change.seconds === 0 ? `No pause after ${quoted(line!.text)}` : `${secs(change.seconds)} of quiet after ${quoted(line!.text)}`);
        break;
      }
      case "room": {
        if (!scene!.scriptLineIds.some((id) => lines.get(id)?.spoken)) {
          bad(`${change.scene} quotes no film, so it has no room to give; use a pause`);
          break;
        }
        const now = scene!.cut?.room ?? { beforeMs: 500, afterMs: 1_100 };
        const room = { beforeMs: change.before === null ? now.beforeMs : ms(change.before), afterMs: change.after === null ? now.afterMs : ms(change.after) };
        const what = quoted(lines.get(scene!.scriptLineIds[0])?.text ?? scene!.title);
        const anchors = scene!.scriptLineIds.flatMap((id) => lines.get(id)?.spoken ?? []);
        const [was, then] = finder.room ? [await finder.room(anchors, now), await finder.room(anchors, room)] : [null, null];
        // What the film leaves is what a viewer gets: it stops at the words beside these, and a sentence is never cut (#603).
        if (was && then && Math.abs(was.beforeMs - then.beforeMs) < NOTICED_MS && Math.abs(was.afterMs - then.afterMs) < NOTICED_MS) {
          bad(`nothing would change: ${roomInWords(then)}. ${then.alsoBefore || then.alsoAfter ? "The whole sentence is always played; quote other words to have less of it" : "Hold the scene after it with a pause or a moment of film, or leave it"}`);
          break;
        }
        cut(scene!, { room });
        done.push(then ? `The film plays ${secs(Math.max(0, then.beforeMs) / 1000)} before and ${secs(Math.max(0, then.afterMs) / 1000)} after ${what}${room.beforeMs - then.beforeMs > 300 || room.afterMs - then.afterMs > 300 ? ", as far as nobody else speaks" : ""}` : `The film plays up to ${secs(room.beforeMs / 1000)} before and ${secs(room.afterMs / 1000)} after ${what}`);
        break;
      }
      case "rewrite": {
        const old = line!.text;
        if (old === change.text && !tones) {
          bad(NO_TONES);
          break;
        }
        line!.text = change.text;
        line!.estimatedMs = speechMs(change.text);
        toned(line!, change.tone);
        done.push(old === change.text ? `${quoted(old)} is said in a ${change.tone ?? "new"} tone` : reworded(old, change.text));
        break;
      }
      case "tone":
        if (!tones) {
          bad(NO_TONES);
          break;
        }
        toned(line!, change.tone);
        done.push(`${quoted(line!.text)} is said in a ${change.tone} tone`);
        break;
      case "remove_line": {
        const text = line!.text;
        if (scene!.scriptLineIds.length === 1) {
          if (!removeScene(scene!)) {
            bad("the last scene of a video cannot be removed");
            break;
          }
        } else {
          scene!.scriptLineIds = scene!.scriptLineIds.filter((id) => id !== line!.id);
          for (const section of draft.sections) section.lines = section.lines.filter((l) => l.id !== line!.id);
          forget(scene!, line!.id);
        }
        done.push(`Removed ${quoted(text)}`);
        break;
      }
      case "add_line": {
        const section = draft.sections.find((s) => s.lines.some((l) => l.id === line!.id))!;
        if (section.lines.length >= SCRIPT_LIMITS.linesPerSection) {
          bad(`the scene of ${change.line} has all the lines it can hold; rewrite one of them`);
          break;
        }
        // It says no more than the line beside it rests on.
        const added: ScriptLine = { id: newId("line"), speaker: "narrator", text: change.text, claimIds: [...line!.claimIds], estimatedMs: speechMs(change.text) };
        toned(added, change.tone);
        const step = change.place === "after" ? 1 : 0;
        section.lines.splice(section.lines.findIndex((l) => l.id === line!.id) + step, 0, added);
        const ids = [...scene!.scriptLineIds];
        ids.splice(ids.indexOf(line!.id) + step, 0, added.id);
        scene!.scriptLineIds = ids;
        madeOn.push({ at, id: added.id });
        done.push(`Added ${quoted(change.text)}`);
        break;
      }
      case "footage": {
        const found = picks.get(at);
        if (!found) {
          bad(`no footage in the source videos answers "${short(change.find, 80)}"; describe something else that would serve, or leave the picture`);
          break;
        }
        const there = scene!.cut?.footage?.find((f) => f.lineId === line!.id);
        if (there && there.source.mediaId === found.source.mediaId && Math.abs(there.atUs - found.atUs) < SAME_PICTURE_US && (there.hold ?? false) === change.still && !scene!.visual.pictures?.some((p) => p.lineId === line!.id)) {
          bad(`that picture is under ${change.line} already, so nothing would change: ask for another one, hold it with "still", or leave it`);
          break;
        }
        const over = graphicOver(draft, line!, line!.estimatedMs || speechMs(line!.text));
        if (over) {
          bad(`the motion graphic ${label(refs.graphics, over)} fills the picture while ${change.line} is said, so nobody would see the footage: take the graphic away with it, or leave the picture`);
          break;
        }
        const pin: PinnedFootage = { lineId: line!.id, source: found.source, atUs: found.atUs, ...(change.still ? { hold: true } : {}) };
        used.push(found.source);
        // Chosen footage gives way to a picture on the same line, so asking for footage takes the picture away.
        unpicture(scene!, line!.id);
        cut(scene!, { footage: [...(scene!.cut?.footage ?? []).filter((f) => f.lineId !== line!.id), pin] });
        done.push(`New ${change.still ? "still" : "footage"} under ${quoted(line!.text)}: ${short(found.shows, 110)}`);
        break;
      }
      case "caption_words": {
        if (!line!.spoken) {
          bad(`${change.line} is the narrator's, whose captions are the words said; rewrite the line instead`);
          break;
        }
        const why = finder.misheard ? await finder.misheard(line!.spoken, change.text) : "its words could not be looked up in the source videos";
        if (why) {
          bad(`${why}, so the caption stays; if it is wrong, say so instead`);
          break;
        }
        const old = line!.text;
        line!.text = change.text;
        done.push(`The caption of the film's words: ${reworded(old, change.text)}`);
        break;
      }
      case "graphic": {
        const id = refs.graphics?.get(change.graphic);
        const entry = draft.structure?.graphics?.find((g) => g.id === id && !g.removed);
        if (!id || !entry) {
          bad(`there is no motion graphic ${change.graphic} in the video`);
          break;
        }
        // Out of the plan, so it is never laid again, and off the timeline, which is how the plan learns it from a person.
        draft.structure!.graphics = draft.structure!.graphics!.map((g) => (g === entry ? { ...g, removed: true as const } : g));
        draft.clips.add(id);
        done.push(`The motion graphic under ${quoted(lines.get(entry.fromLineId)?.text ?? "a line that is gone")} is gone`);
        break;
      }
      case "add_graphic": {
        const last = change.to === null ? line! : (lines.get(refs.lines.get(change.to) ?? "") ?? null);
        const ids = scene!.scriptLineIds;
        const [from, to] = [ids.indexOf(line!.id), last ? ids.indexOf(last.id) : -1];
        if (!last || to < from) {
          bad(`"to" is a later line of the same scene as ${change.line}, or null`);
          break;
        }
        if (!draft.structure || !graphics) {
          bad("this video was made before motion graphics were chosen for videos, so none can be asked for; the creator can add one by hand from Motion Graphics");
          break;
        }
        const held = heldBy(draft.doc, scene!);
        if (held) {
          bad("the creator made or changed this scene by hand, so nothing is put in it by itself; they can add a graphic there from Motion Graphics");
          break;
        }
        const over = new Set(ids.slice(from, to + 1));
        if ([...over].some((id) => lines.get(id)?.spoken)) {
          bad("the film's own words lie between those lines, and nothing is drawn over them");
          break;
        }
        // What was there gives way: two graphics never share a line. It is remembered, for when no design can show what is asked.
        const instead: string[] = [];
        draft.structure.graphics = draft.structure.graphics?.map((g) => {
          const at = [ids.indexOf(g.fromLineId), ids.indexOf(g.toLineId)];
          if (g.removed || at[0] < 0 || at[1] < from || at[0] > to) return g;
          draft.clips.add(g.id);
          instead.push(g.id);
          return { ...g, removed: true as const };
        });
        if (!draft.structure.graphics) delete draft.structure.graphics;
        const asked = draft.structure.wishes ?? [];
        const [before, others] = [asked.filter((w) => over.has(w.fromLineId) || over.has(w.toLineId)), asked.filter((w) => !over.has(w.fromLineId) && !over.has(w.toLineId))];
        // A request that was not answered yet may itself stand for a graphic: that one is remembered by the request after it.
        const spanOf = (id: string) => draft.structure!.graphics?.filter((g) => g.id === id).map((g) => [ids.indexOf(g.fromLineId), ids.indexOf(g.toLineId)])[0];
        for (const id of before.flatMap((w) => w.instead ?? [])) {
          const span = spanOf(id);
          const meets = (other: string) => spanOf(other)![0] <= span![1] && spanOf(other)![1] >= span![0];
          if (span && !instead.some(meets) && !draft.structure.graphics?.some((g) => !g.removed && meets(g.id))) instead.push(id);
        }
        draft.structure.wishes = [...others, { id: newId("wish"), fromLineId: line!.id, toLineId: last.id, what: change.what, ...(instead.length > 0 ? { instead } : {}) }];
        done.push(`A motion graphic is asked for under ${quoted(line!.text)}: ${short(change.what, 120)}`);
        break;
      }
      case "transition": {
        const look = looks?.get(change.look);
        if (!look || look.recipe.kind !== "transition") {
          bad(`there is no transition ${change.look}; use one that is printed, or leave the cut`);
          break;
        }
        const target = refs.scenes.get(change.into) !== undefined ? sceneOf(change.into) : null;
        const shot = refs.shots?.get(change.into);
        if (!target && !shot) {
          bad(`there is no scene or shot ${change.into} in the video`);
          break;
        }
        const edit: TransitionEdit = { id: newId("look"), kind: "transition", into: target ? { scene: target.id } : { clip: shot! }, recipe: structuredClone(look.recipe), ...(change.seconds !== null && change.seconds !== look.recipe.seconds ? { seconds: change.seconds } : {}), by: "agent", ...(change.why ? { why: change.why } : {}), from: { id: look.id, name: look.name } };
        const laid = lays(edit, at);
        if ("why" in laid) {
          bad(`${laid.why}, so there is no transition there`);
          break;
        }
        done.push(`${look.name} into ${quoted(target ? (lines.get(target.scriptLineIds[0])?.text ?? target.title) : (nearLine(edit) ?? "that shot"))}${laid.instead}`);
        break;
      }
      case "effect": {
        const look = looks?.get(change.look);
        if (!look || look.recipe.kind !== "effect") {
          bad(`there is no effect ${change.look}; use one that is printed, or leave the film as it is`);
          break;
        }
        const shot = refs.shots?.get(change.over);
        const [first, last] = [sceneOf(change.over), change.to === null ? null : sceneOf(change.to)];
        if (change.over !== "all" && !shot && (!first || (change.to !== null && !last))) {
          bad(`"over" is a shot, a scene (with "to" for the last of several) or "all"`);
          break;
        }
        if (needsPlace(look.recipe) && (!shot || !change.point)) {
          bad(shot ? `${change.at ? noPlace(change.at, change.unsought) : `${look.name} is about one thing in the picture: say what with "at"`}; choose another shot or another look, or leave it` : `${look.name} is about one thing in one shot, so it goes over a shot`);
          break;
        }
        const over: EffectOver = change.over === "all" ? { video: true } : shot ? { clip: shot } : { scenes: { from: first!.id, to: (last ?? first!).id } };
        const edit: EffectEdit = { id: newId("look"), kind: "effect", over, recipe: structuredClone(look.recipe), ...(change.strength !== null && change.strength !== 1 ? { strength: change.strength } : {}), ...(shot && change.point ? { point: change.point } : {}), by: "agent", ...(change.why ? { why: change.why } : {}), from: { id: look.id, name: look.name } };
        const laid = lays(edit, at);
        if ("why" in laid) {
          bad(`${laid.why}, so there is nothing to put it on`);
          break;
        }
        done.push(`${look.name} over ${change.over === "all" ? "the whole video" : shot ? `the shot at ${quoted(nearLine(edit) ?? "that moment")}` : last && last !== first ? `${draft.scenes.indexOf(last) - draft.scenes.indexOf(first!) + 1} scenes from ${quoted(lines.get(first!.scriptLineIds[0])?.text ?? first!.title)}` : `the scene that begins ${quoted(lines.get(first!.scriptLineIds[0])?.text ?? first!.title)}`}${laid.instead}`);
        break;
      }
      case "adjust":
      case "remove_treatment": {
        const id = refs.treatments?.get(change.treatment);
        const was = draft.picture.find((e) => e.id === id);
        if (!was) {
          bad(`there is no treatment ${change.treatment} in the video`);
          break;
        }
        const name = was.from?.name ?? was.recipe.name;
        const where = nearLine(was);
        const placed = where ? ` at ${quoted(where)}` : "";
        if (change.do === "remove_treatment") {
          draft.picture = draft.picture.filter((e) => e !== was);
          done.push(`${name}${placed} is gone`);
          break;
        }
        const look = change.look === null ? null : looks?.get(change.look);
        if (look === undefined || (look && look.recipe.kind !== was.kind)) {
          bad(`there is no ${was.kind} ${change.look}; use one that is printed`);
          break;
        }
        const next = structuredClone(was) as PictureEdit;
        if (look) {
          next.recipe = structuredClone(look.recipe) as typeof next.recipe;
          next.from = { id: look.id, name: look.name };
          delete next.strength;
          if (next.kind === "transition") delete next.seconds;
          // The reason was the other look's, and the editor shows it as why this one is there.
          delete next.why;
          if (change.why) next.why = change.why;
        }
        if (change.seconds !== null) {
          if (next.kind !== "transition") {
            bad("an effect lasts as long as what it lies on; its strength can be changed");
            break;
          }
          next.seconds = change.seconds;
        }
        if (change.strength !== null) next.strength = change.strength;
        if (change.at !== null) {
          if (!wantsPlace(next.recipe)) {
            bad(`${next.from?.name ?? next.recipe.name} is about the whole picture, so "at" changes nothing; leave "at" null`);
            break;
          }
          if (!change.point) {
            bad(noPlace(change.at, change.unsought));
            break;
          }
          next.point = change.point;
        }
        if (needsPlace(next.recipe) && !next.point) {
          bad(`${next.from?.name ?? next.recipe.name} is about one thing in the picture: say what with "at"`);
          break;
        }
        draft.picture = draft.picture.map((e) => (e === was ? next : e));
        done.push(look ? `${look.name} in place of ${name}${placed}` : `${name}${placed} is ${[change.seconds !== null ? `${secs(change.seconds)} long` : null, change.strength !== null ? (change.strength > (was.strength ?? 1) ? "stronger" : "gentler") : null, change.at !== null ? `on ${short(change.at)}` : null].filter(Boolean).join(" and ") || "as it was"}`);
        break;
      }
      case "card":
        unpicture(scene!, line!.id);
        scene!.visual = { ...scene!.visual, pictures: [...(scene!.visual.pictures ?? []), { kind: "card", lineId: line!.id, text: change.text }] };
        done.push(`The words ${quoted(change.text)} on screen under ${quoted(line!.text)}`);
        break;
      case "plain_picture": {
        const had = unpicture(scene!, line!.id);
        const pinned = scene!.cut?.footage?.some((f) => f.lineId === line!.id) ?? false;
        if (!had && !pinned) {
          bad(`${change.line} has no card, still or chosen footage to take away`);
          break;
        }
        if (pinned) cut(scene!, { footage: scene!.cut!.footage!.filter((f) => f.lineId !== line!.id) });
        done.push(`Took the ${had ? "card or still" : "chosen footage"} away from ${quoted(line!.text)}`);
        break;
      }
      case "moment": {
        const found = picks.get(at);
        const source = found && await finder.wordless(found, ms(change.seconds), used);
        if (!found || !source) {
          bad(`no moment without talking, not shown already, answers "${short(change.find, 80)}"; describe another, or leave it out`);
          break;
        }
        // Film without the picture it was chosen for is another moment than the one asked for (#603).
        if (source.mediaId !== found.source.mediaId || found.atUs < source.inUs || found.atUs >= source.outUs) {
          bad(`the film cannot play by itself where this is seen: ${short(found.shows, 110)}. People speak or sing there, or the video shows it already; put it under a line as footage, describe another moment, or leave it out`);
          break;
        }
        used.push(source);
        const sound = (await finder.heard?.(source)) ?? null;
        const lengthMs = Math.round((source.outUs - source.inUs) / 1000);
        place(at, newScene("A moment of film", [], lengthMs, { cut: { moment: source } }), scene, []);
        done.push(`${secs(lengthMs / 1000)} of film by itself ${scene ? "after" : "before everything else, ahead of"} ${quoted((scene ? [...scene.scriptLineIds].reverse() : (draft.scenes[1]?.scriptLineIds ?? [])).map((id) => lines.get(id)?.text).find(Boolean) ?? (scene ?? draft.scenes[1])?.title ?? "the opening")}: ${short(found.shows, 110)}${sound?.kind === "music" ? " (what is heard in it is a song or a score)" : ""}${finder.unsure?.(source) ? " (it could not be checked for black pictures)" : ""}`);
        break;
      }
      case "quote": {
        const near = [...new Set(draft.scenes.flatMap((s) => [...s.scriptLineIds.flatMap((id) => lines.get(id)?.spoken?.mediaId ?? []), ...(s.cut?.moment ? [s.cut.moment.mediaId] : [])]))];
        // What a review has the film say belongs to the scene it follows, or to the one it leads to.
        const beside = scene ? [scene, draft.scenes[draft.scenes.indexOf(scene) + 1]] : [];
        const film = beside.flatMap((s) => (s ? filmOf(draft.doc, s) : []));
        const only = review && film.length > 0;
        const found = await finder.words(change.words, near, { film, only });
        if (!found) {
          const there = (await finder.saidThere?.(film)) ?? [];
          bad(`nobody says "${short(change.words, 80)}" word for word ${only ? "in the film this scene shows" : "in the source videos"}; give at least four of the exact words, or leave it out${there.length > 0 ? `. What is said there: ${there.join(" ")}` : ""}`);
          break;
        }
        if (found.text.length > SCRIPT_LIMITS.line) {
          bad("the quotation is too long");
          break;
        }
        const lengthMs = Math.round((found.range.outUs - found.range.inUs) / 1000);
        const said: ScriptLine = { id: newId("line"), speaker: "on-camera", text: found.text, claimIds: [], estimatedMs: Math.max(1, lengthMs), spoken: found.spoken };
        used.push(found.range);
        place(at, newScene("The film's own words", [said.id], lengthMs, {}), scene, [said]);
        done.push(`The film says ${quoted(found.text)}${scene ? "" : " first of all"}`);
        break;
      }
      case "remove_scene": {
        const what = scene!.scriptLineIds.map((id) => lines.get(id)?.text).find(Boolean) ?? scene!.title;
        if (removeScene(scene!)) done.push(`Removed the scene that begins ${quoted(what)}`);
        else bad("the last scene of a video cannot be removed");
        break;
      }
      case "move_scene": {
        const after = change.after === null ? null : sceneOf(change.after);
        if (change.after !== null && (!after || after === scene)) {
          bad(`there is no other scene ${change.after} to move it after`);
          break;
        }
        draft.scenes = draft.scenes.filter((s) => s !== scene);
        draft.scenes.splice(after ? draft.scenes.indexOf(after) + 1 : 0, 0, scene!);
        if (draft.structure && !after) draft.structure.hookSceneId = scene!.id;
        const what = lines.get(scene!.scriptLineIds[0])?.text ?? scene!.title;
        done.push(`${quoted(what)} now ${after ? `comes after ${quoted(lines.get([...after.scriptLineIds].reverse()[0])?.text ?? after.title)}` : "opens the video"}`);
        break;
      }
      case "title":
        scene!.title = change.text;
        done.push(`The title ${quoted(change.text)}`);
        break;
      case "film_sound": {
        const moment = scene ? momentOf(scene) !== null : false;
        if (moment && !momentSound) {
          bad(`${change.scene} is film by itself, which plays with its own sound in this video; remove it or choose another moment`);
          break;
        }
        if (scene?.scriptLineIds.some((id) => lines.get(id)?.spoken)) {
          bad(`${change.scene} is the film's own words, which are heard as they are; film_sound is for the sound under the narrator${momentSound ? " and for a moment of film" : ""}`);
          break;
        }
        if (moment) {
          cut(scene!, { filmSound: change.level });
          done.push(`The moment of film plays ${{ off: "without its own sound", quiet: "with its own sound turned down", present: "with its own sound" }[change.level]}`);
          break;
        }
        if (scene) cut(scene, { filmSound: change.level });
        else if (!directed({ filmSound: change.level })) {
          bad("this video has no plan to change");
          break;
        }
        done.push(`The film's own sound ${change.level === "off" ? "is off" : change.level === "quiet" ? "is quiet" : "is clearly heard"} under the narrator ${scene ? "in this scene" : "throughout"}`);
        break;
      }
      case "voice": {
        const db = VOICE_LEVELS[change.level];
        for (const s of scene ? [scene] : draft.scenes.filter((x) => x.scriptLineIds.some((id) => lines.get(id) && narrates(lines.get(id)!)))) cut(s, { voiceDb: db === 0 ? undefined : db });
        done.push(`The narrator is ${change.level === "normal" ? "back to the usual level" : change.level} ${scene ? "in this scene" : "throughout"}`);
        break;
      }
      case "captions": {
        const quotes = scene?.scriptLineIds.some((id) => lines.get(id)?.spoken) ?? false;
        if (change.show && quotes && !draft.structure?.direction?.dialogueCaptions) {
          bad("the film's own words are captioned in the whole video or not at all; show captions with scene null");
          break;
        }
        for (const s of scene ? [scene] : draft.scenes) {
          s.captions = { ...s.captions, hidden: true };
          if (change.show) delete s.captions.hidden;
        }
        // Shown throughout means the film's own words too, also in a video made before they could be captioned.
        if (!scene && (change.show || draft.structure?.direction)) directed({ dialogueCaptions: change.show });
        done.push(`Captions ${change.show ? "shown" : "hidden"} ${scene ? "in this scene" : change.show && [...lines.values()].some((l) => l.spoken) ? "throughout, also for the film's own words" : "throughout"}`);
        break;
      }
      case "ending":
        if (!directed({ ending: change.hold === 0 ? null : { holdMs: ms(change.hold), fadeMs: ms(change.fade) } })) {
          bad("this video has no plan to change");
          break;
        }
        done.push(change.hold === 0 ? "The video ends on its last word" : `The last picture stays ${secs(change.hold)}${change.fade > 0 ? ` and fades over ${secs(change.fade)}` : ""}`);
        break;
      case "episode_labels":
        if (!directed({ episodes: change.show ? true : undefined })) {
          bad("this video has no plan to change");
          break;
        }
        done.push(change.show ? "The season and episode are named on screen when the story moves to another one" : "The season and episode are no longer named on screen");
        break;
      case "music": {
        if (!draft.structure) {
          bad("this video has no plan to change");
          break;
        }
        const piece = change.file === null ? null : refs.music.get(change.file);
        if (piece === undefined) {
          bad(refs.music.size === 0 ? "the creator has no music in the media library; they import a file they may use in the Media tab first" : `there is no music ${change.file}; the creator has ${[...refs.music.keys()].join(", ")}`);
          break;
        }
        const scenes = change.scenes?.map((ref) => ({ ref, scene: sceneOf(ref) })) ?? null;
        const unknown = scenes?.filter((s) => !s.scene).map((s) => s.ref) ?? [];
        if (unknown.length > 0) {
          bad(`there is no scene ${unknown.join(", ")} in the video`);
          break;
        }
        const narrated = (scenes ? scenes.map((s) => s.scene!) : draft.scenes).filter((s) => !momentOf(s) && !s.scriptLineIds.some((id) => lines.get(id)?.spoken));
        if (piece && narrated.length === 0) {
          bad(`music plays only under the narrator, and ${scenes ? "nobody narrates in the scenes named" : "no scene is narrated"}`);
          break;
        }
        const had = draft.structure.music !== undefined || draft.doc.timeline.tracks.some((t) => t.id === STUDIO_TRACKS.music && t.clips.length > 0);
        if (!piece && !had) {
          bad("the video has no music to take away");
          break;
        }
        // Music laid by hand gives way, so that what is asked for here is the music the video has.
        const byHand = handMusic(draft.doc).length > 0;
        const all = draft.scenes.filter((s) => !momentOf(s) && !s.scriptLineIds.some((id) => lines.get(id)?.spoken)).map((s) => s.id);
        if (!piece && scenes) {
          const music = draft.structure.music;
          if (!music || byHand) {
            bad(`${byHand ? "the music there was placed by hand" : "the video has no music to take away"}, so it cannot be taken out of some scenes; name its clip instead`);
            break;
          }
          const playing = music.scenes ?? all;
          const left = playing.filter((id) => !scenes.some((s) => s.scene!.id === id));
          if (left.length === playing.length) {
            bad("no music plays in the scenes named");
            break;
          }
          if (left.length > 0) draft.structure.music = { ...music, scenes: left };
          else delete draft.structure.music;
          done.push(left.length > 0 ? `No music in ${scenes.length === 1 ? "that scene" : `those ${scenes.length} scenes`}` : "The music is gone");
          break;
        }
        if (byHand) for (const t of draft.doc.timeline.tracks) if (t.id === STUDIO_TRACKS.music) for (const c of t.clips) draft.clips.add(c.id);
        if (piece) {
          draft.structure.music = { mediaId: piece.mediaId, level: change.level, scenes: scenes && scenes.map((s) => s.scene!.id) };
          draft.media.set(piece.mediaId, mediaLabel(piece.name));
        } else delete draft.structure.music;
        done.push(piece ? `${quoted(mediaLabel(piece.name))} plays ${change.level === "quiet" ? "quietly " : ""}under the narrator ${scenes ? `in ${narrated.length === 1 ? "one scene" : `${narrated.length} scenes`}` : "throughout"}${byHand ? ", in place of the music placed by hand" : ""}` : "The music is gone");
        break;
      }
      case "remove_clip": {
        const clipId = refs.clips.get(change.clip);
        if (!clipId) {
          bad(`there is no clip ${change.clip}; clips placed by hand outside the scenes have a label, and so has the selected one`);
          break;
        }
        const clip = draft.doc.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === clipId);
        if (!clip) {
          bad("that clip is not in the video any more");
          break;
        }
        draft.clips.add(clipId);
        // A piece of the plan's music leaves the plan too, or the next pass would lay it again (#559).
        const music = draft.structure?.music?.mediaId === draft.doc.storyboard?.structure?.music?.mediaId ? musicWithout(draft.doc, draft.clips) : undefined;
        if (music) draft.structure!.music = { ...draft.structure!.music!, scenes: music.scenes };
        else if (music === null) delete draft.structure!.music;
        done.push(music === undefined ? `Removed ${clipInWords(clip).replace(/ \(.*\)$/, "")}` : music ? "The music is gone there" : "The music is gone");
        break;
      }
    }
    // Asked for again though it is there: nothing would be seen or heard of it, so it is not told as done (#603).
    if (done.length > said && stateOf(draft) === before) {
      idle.push({ at, said: done.splice(said).join(", ") });
    }
  }
  tookAway(changes.length - 1);
  return { changes: done, problems, failed, idle, undone };
}

/** What the draft asks of the narrator's voice: every scene whose spoken words or tone are new is said again whole, because a take is a scene's; taking a line away uses the take there is. */
export function narrationFor(draft: Draft): { scenes: string[]; characters: number } {
  const was = linesOf(draft.doc.script?.sections ?? []);
  const now = linesOf(draft.sections);
  const stored = new Map((draft.doc.storyboard?.scenes ?? []).map((s) => [s.id, s]));
  const changed = changedScenes(draft);
  const out = draft.scenes.filter((scene) => {
    if (stored.has(scene.id) && !changed.has(scene.id)) return false;
    return scene.scriptLineIds.some((id) => {
      const line = now.get(id);
      if (!line || line.spoken || line.speaker !== "narrator") return false;
      const old = was.get(id);
      return !old || !stored.get(scene.id)?.scriptLineIds.includes(id) || old.text !== line.text || old.delivery?.tone !== line.delivery?.tone;
    });
  });
  return { scenes: out.map((s) => s.id), characters: out.reduce((sum, s) => sum + s.scriptLineIds.reduce((n, id) => n + (now.get(id)?.spoken ? 0 : Array.from(now.get(id)?.text ?? "").length + 1), 0), 0) };
}
