/**
 * What the assistant reads of a video (#556): the script as it plays, scene
 * by scene and line by line, with labels it answers in, how each part is cut,
 * what is on screen, and where the creator is. Written for one answer and
 * never kept. Script, footage notes and earlier messages are data.
 */
import { playbookFacts } from "@/lib/video-playbook";
import type { Finding } from "@/lib/video/autopilot/types";
import { readMotionGraphic } from "@/lib/video/motion/design";
import { drawnWords } from "@/lib/video/motion/measure";
import { heldBy } from "@/lib/video/production/changes";
import { heldLineIds } from "@/lib/video/production/claims";
import { defaultParams } from "@/lib/video/studio/capability-forms";
import { runningTime } from "@/lib/video/studio/media-labels";
import { sceneAt, sceneRanges } from "@/lib/video/studio/story";
import { anchorOf, backgroundClips, findEdits, shotsOf, shownAt, type PictureClip } from "@/lib/video/picture/resolve";
import type { PictureEdit } from "@/types/picture";
import type { Clip, GraphicsClip, Production, Scene, SourceRange, StillClip, VideoClip } from "@/types/production";
import type { MediaUnderstanding } from "@/types/understanding";
import { isLaidMusic, musicByHand } from "@/lib/video/studio/media-placement";
import type { MusicFile, Refs } from "./changes";
import type { Delivered } from "./delivered";
import { flat, titleOf } from "./draft";
import type { AssistantContext, AssistantTurn } from "./types";

const TURNS_READ = 8;
const SEEN_CHARS = 170;

const clipsOf = (doc: Production): Clip[] => doc.timeline.tracks.flatMap((t): Clip[] => t.clips);
const secondsAt = (frame: number, doc: Production) => Math.round((frame / doc.format.fps) * 10) / 10;
/** "1:23.4", exact enough to place a silence. */
export const clock = (frame: number, doc: Production): string => {
  const s = secondsAt(frame, doc);
  return `${runningTime(Math.floor(s) * 1_000_000)}.${Math.round((s % 1) * 10) % 10}`;
};
/** Words that may run over several lines, set in from the edge for the same reason. */
const inset = (text: string) => text.replace(/\s*[\n\r\u2028\u2029]\s*/g, "\n  ");
const cutAt = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, "")}…`);

/** Every stretch of film the video shows now, so none is offered again. */
export function filmShown(doc: Production): SourceRange[] {
  const clips = clipsOf(doc).flatMap((c): SourceRange[] => (c.kind === "video" ? [{ ...c.source }] : c.kind === "still" && c.frameUs !== undefined ? [{ mediaId: c.mediaId, inUs: c.frameUs, outUs: c.frameUs + 1 }] : []));
  const planned = (doc.storyboard?.scenes ?? []).flatMap((s) => [...(s.cut?.moment ? [s.cut.moment] : []), ...(s.cut?.footage ?? []).map((f) => ({ mediaId: f.source.mediaId, inUs: f.atUs, outUs: f.atUs + 1 }))]);
  return [...clips, ...planned];
}

/** What is seen in a stretch of film, from the library's notes; empty when it was not watched. */
function seenIn(watched: ReadonlyMap<string, MediaUnderstanding>, range: SourceRange): string {
  const middle = (range.inUs + range.outUs) / 2;
  const m = watched.get(range.mediaId)?.moments.find((x) => middle >= x.startUs && middle < x.endUs);
  if (!m) return "";
  const near = [...m.pictures].filter((p) => p.shows !== "").sort((a, b) => Math.abs(a.atUs - middle) - Math.abs(b.atUs - middle))[0];
  return cutAt(flat(near && Math.abs(near.atUs - middle) < 4_000_000 ? near.shows : m.seen), SEEN_CHARS);
}

export function refsOf(doc: Production, context: AssistantContext, music: readonly MusicFile[] = []): Refs {
  const scenes = doc.storyboard?.scenes ?? [];
  let l = 0;
  return {
    scenes: new Map(scenes.map((s, i) => [`S${i + 1}`, s.id])),
    lines: new Map(scenes.flatMap((s) => s.scriptLineIds.map((id): [string, string] => [`L${++l}`, id]))),
    clips: new Map([...placedByHand(doc).map((c, i): [string, string] => [`C${i + 1}`, c.id]), ...(clipsOf(doc).some((c) => c.id === context.clipId && !c.sceneId) ? [["selected", context.clipId!] as [string, string]] : [])]),
    music: new Map(music.map((m, i) => [`M${i + 1}`, m])),
    graphics: new Map(graphicsOnScreen(doc).map((id, i) => [`G${i + 1}`, id])),
    shots: new Map(shotsSeen(doc).map((c, i) => [`P${i + 1}`, anchorOf(c)])),
    treatments: new Map((doc.timeline.picture ?? []).map((e, i) => [`T${i + 1}`, e.id])),
  };
}

/** The pictures a viewer sees, in the order they come: each clip that is on top at some time, without the plain background. */
function shotsSeen(doc: Production): PictureClip[] {
  const shots = shotsOf(doc);
  const plain = backgroundClips(doc);
  return shots.filter((s) => !plain.has(s.clip.id) && [s.clip.start, s.clip.start + (s.clip.duration >> 1), s.clip.start + s.clip.duration - 1].some((f) => shownAt(shots, f) === s)).map((s) => s.clip);
}

/** The transitions and effects the video has, with where each lies now. */
function treatmentsInWords(doc: Production, refs: Refs): string[] {
  const { transitions, effects, idle } = findEdits(doc);
  const shotLabel = (clipId: string | undefined) => [...(refs.shots ?? [])].find(([, a]) => a.clipId === clipId)?.[0];
  const about = (e: PictureEdit) => `${nameOf(refs.treatments ?? new Map(), e.id)} ${flat(e.from?.name ?? e.recipe.name)}`;
  const by = (e: PictureEdit) => `${{ user: "the creator's own", agent: "yours", system: "chosen by automatic production" }[e.by]}${e.why ? `, because ${flat(e.why).replace(/[.]$/, "")}` : ""}`;
  return [
    ...transitions.map((t) => `${about(t.edit)}: transition into ${"scene" in t.edit.into ? nameOf(refs.scenes, t.edit.into.scene) : (shotLabel(t.into.clip.id) ?? "a shot")} at ${clock(t.into.clip.start, doc)}, ${t.edit.seconds ?? t.edit.recipe.seconds} s (${by(t.edit)})`),
    ...effects.map((e) => `${about(e.edit)}: over ${"video" in e.edit.over ? "the whole video" : e.shot ? (shotLabel(e.shot.clip.id) ?? "a shot") : "scenes"} ${clock(e.startFrame, doc)}-${clock(e.startFrame + e.durationFrames, doc)}${e.edit.strength ? `, strength ${e.edit.strength}` : ""} (${by(e.edit)})`),
    ...idle.map(({ edit, why }) => `${about(edit)}: on nothing now, because ${why}`),
  ];
}

/** The motion graphics of the plan that are on the timeline, in the order they come. */
function graphicsOnScreen(doc: Production): string[] {
  const planned = new Set((doc.storyboard?.structure?.graphics ?? []).flatMap((g) => (g.removed ? [] : [g.id])));
  return clipsOf(doc).filter((c) => c.kind === "graphics" && planned.has(c.id)).sort((a, b) => a.start - b.start).map((c) => c.id);
}

/** How many clips placed by hand the model is told of. */
const PLACED_READ = 40;

/** What a person placed on the timeline outside every scene, as it plays: the plan does not hold it, so it is only seen here. */
const placedByHand = (doc: Production): Clip[] =>
  clipsOf(doc)
    .filter((c) => !c.sceneId && c.provenance.by !== "system")
    .sort((a, b) => a.start - b.start)
    .slice(0, PLACED_READ);

/** The words a new title, name or caption starts with, which nobody meant to show. */
const FILLER = new Set((["title-card", "lower-third", "captions"] as const).flatMap((kind) => writtenOn(defaultParams(kind, 1))));

/** The words a graphic shows, from its parameters. */
function writtenOn(params: unknown): string[] {
  const p = params as { title?: unknown; subtitle?: unknown; cues?: unknown } | null;
  return [p?.title, p?.subtitle, ...(Array.isArray(p?.cues) ? p.cues.map((c: { text?: unknown }) => c?.text) : [])].filter((t): t is string => typeof t === "string" && t !== "");
}

/** What a title, a name, an episode's label or a motion graphic of a scene says on screen; nothing for captions, which are the script's. */
function wordsShown(clip: GraphicsClip, doc: Production): string {
  const { id, params } = clip.capability;
  if (id === "graphics.title-card" || id === "graphics.lower-third") return writtenOn({ ...(params as object), cues: undefined }).join(", ");
  if (id === "graphics.episode-label") return String((params as { text?: unknown }).text ?? "");
  if (id !== "graphics.motion") return "";
  const graphic = readMotionGraphic(params);
  return graphic.ok ? drawnWords(graphic.value, doc.format).map((w) => w.lines.join(" ")).join(" / ") : "";
}

/** Whether a graphic shows only the words a new one starts with, so taking it away loses nothing anyone made. */
export const neverWrittenOver = (clip: Clip): boolean => {
  const words = clip.kind === "graphics" ? writtenOn(clip.capability.params) : [];
  return words.length > 0 && words.every((w) => FILLER.has(w));
};

/** What a clip is, in words: what it shows or says. */
export function clipInWords(clip: Clip): string {
  if (clip.kind === "audio") return "a sound";
  if (clip.kind === "still") return "a still";
  if (clip.kind === "video") return "a piece of footage";
  const words = writtenOn(clip.capability.params);
  const what = clip.capability.id.startsWith("captions") ? "a caption" : "a graphic";
  return words.length > 0 ? `${what} that reads “${cutAt(flat(words.join(" ")), 120)}”${neverWrittenOver(clip) ? " (the words a new one starts with, never written over)" : ""}` : what;
}

const nameOf = (map: ReadonlyMap<string, string>, id: string | null | undefined) => [...map].find(([, v]) => v === id)?.[0] ?? null;

/** When each word group of a line is heard is not stored with the production, so a line's time is its share of its scene's voice, by length. */
function lineTimes(doc: Production, scene: Scene, range: { start: number; end: number } | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!range) return out;
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines.map((x) => [x.id, x])));
  const pauses = new Map((scene.cut?.pauses ?? []).map((p) => [p.lineId, (p.ms / 1000) * doc.format.fps]));
  const chars = scene.scriptLineIds.map((id) => lines.get(id)?.text.length ?? 0);
  const spoken = Math.max(1, range.end - range.start - scene.scriptLineIds.reduce((n, id) => n + (pauses.get(id) ?? 0), 0));
  const all = Math.max(1, chars.reduce((a, b) => a + b, 0));
  let at = range.start;
  scene.scriptLineIds.forEach((id, i) => {
    out.set(id, at);
    at += (chars[i] / all) * spoken + (pauses.get(id) ?? 0);
  });
  return out;
}

export interface DigestInput {
  /** The production as its words are judged: with the shorter length its footage bears, where it bears no more (`madeTo`). */
  doc: Production;
  /** The length the person asked for, whatever the footage bears. */
  askedMs: Production["brief"]["targetDurationMs"];
  context: AssistantContext;
  refs: Refs;
  watched: readonly MediaUnderstanding[];
  turns: readonly AssistantTurn[];
  findings: readonly Finding[];
  asked: string;
  /** What was counted in the cut, for a review of it (#557). */
  measured?: readonly string[];
  /** What a viewer really gets of the plan (#603), in place of what was asked for. */
  delivered?: Delivered;
  /** Earlier changes of the assistant's that are not in the video any more, and why (#603). */
  gone?: readonly string[];
  /** The transitions, effects and editing techniques that can be used (#615), as they are read. */
  library?: string;
  /** Whether the video is made from source footage that can be searched. */
  footage: boolean;
  /** Whether the video's voice says a line in a tone. */
  tones: boolean;
  /** The lines the creator wrote themselves. */
  typed: ReadonlySet<string>;
  /** Whose the last change to the video is: the assistant's, automatic production's, or one the creator made by hand; null when there is none. */
  last: "yours" | "automatic" | "by hand" | null;
}

/** Where the creator is, as shown beside their message: "1:23, The apology". */
export function aboutOf(doc: Production, context: AssistantContext): string | null {
  if (context.frame === undefined) return null;
  const scene = doc.storyboard?.scenes.find((s) => s.id === sceneAt(sceneRanges(doc), context.frame!));
  return `${runningTime(Math.floor(context.frame / doc.format.fps) * 1_000_000)}${scene ? `, ${scene.title}` : ""}`;
}

export function digest({ doc, askedMs, context, refs, watched, turns, findings, asked, footage, tones, typed, last, measured, delivered, gone, library }: DigestInput): string {
  const scenes = doc.storyboard?.scenes ?? [];
  const ranges = sceneRanges(doc);
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines.map((x) => [x.id, x])));
  const notes = new Map(watched.map((w) => [w.mediaId, w]));
  const silent = new Set(heldLineIds(doc));
  const structure = doc.storyboard?.structure;
  const end = Math.max(0, ...clipsOf(doc).map((c) => c.start + c.duration));
  const target = doc.brief.targetDurationMs;
  const out: string[] = [];
  const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`;

  out.push(`THE VIDEO: "${flat(doc.name)}", ${clock(end, doc)} long; it was asked to be ${seconds(askedMs.min)} to ${seconds(askedMs.max)}.${target.min === askedMs.min ? "" : ` Its footage was judged to bear about ${seconds(target.min)} to ${seconds(target.max)}, so it is made to that; longer is fine, up to the ${seconds(askedMs.max)} asked for, where there is something to say.`}`);
  if (doc.brief.objective) out.push(`WHAT IT WAS ASKED TO BE:\n${inset(cutAt(doc.brief.objective.value, 2_500))}`);
  const rules = playbookFacts(doc.brief.playbook, target, footage);
  if (rules) out.push(`HOW THIS CREATOR'S VIDEOS ARE MADE:\n${cutAt(JSON.stringify(rules), 6_000)}`);
  if (structure?.plan) out.push(`THE STORY AS PLANNED:\n${cutAt(JSON.stringify({ question: structure.plan.question, angle: structure.plan.angle, beats: structure.plan.beats.map((b) => b.beat), ending: structure.plan.ending }), 2_500)}`);
  const direction = structure?.direction;
  out.push(`THE WHOLE CUT: ${direction ? `film sound under the narrator ${direction.filmSound}; the film's words ${direction.dialogueCaptions ? "captioned" : "not captioned"}; ${direction.ending ? `the last picture holds ${seconds(direction.ending.holdMs)} and fades over ${seconds(direction.ending.fadeMs)}` : "it ends on the last word"}${direction.episodes ? "; the season and episode are named on screen when the story moves to another one" : ""}` : "made before film sound, dialogue captions and endings could be directed, so it has none of them"}.${footage ? "" : " It has no source footage to search."}${tones ? "" : " The narrator's voice says nothing in a tone, so leave tones out."}`);

  const pieces = [...refs.music].map(([label, m]) => `${label} "${cutAt(flat(m.name), 120)}" (${runningTime(Math.round(m.seconds) * 1_000_000)})`);
  const playing = structure?.music;
  const placed = musicByHand(doc) ? "music placed by hand on the timeline" : playing ? `${nameOf(new Map([...refs.music].map(([l, m]) => [l, m.mediaId])), playing.mediaId) ?? "a piece that is not among those below"}, ${playing.level}, under ${playing.scenes ? playing.scenes.map((id) => nameOf(refs.scenes, id)).filter(Boolean).join(", ") || "scenes that are gone" : "every narrated scene"}` : "none";
  out.push(`MUSIC: now ${placed}. The creator's own pieces that can be used: ${pieces.length > 0 ? pieces.join("; ") : "none yet"}.`);

  const plain = backgroundClips(doc);
  const script: string[] = [];
  let chapter: string | null = null;
  const chapterOf = new Map((doc.script?.chapters ?? []).flatMap((c) => c.sectionIds.flatMap((id) => (doc.script?.sections.find((s) => s.id === id)?.lines ?? []).map((l) => [l.id, c.title] as const))));
  for (const scene of scenes) {
    const range = ranges.get(scene.id);
    const title: string | null = chapterOf.get(scene.scriptLineIds[0] ?? "") ?? chapter;
    if (title !== chapter) script.push(`-- chapter: ${flat(title ?? "")}`);
    chapter = title;
    const own = scene.scriptLineIds.flatMap((id) => lines.get(id) ?? []);
    const kind = own.length === 0 ? "a moment of film by itself" : own.some((l) => l.spoken) ? "the film's own words" : "narrator";
    const held = heldBy(doc, scene);
    const more = [
      ...(delivered?.marks.get(scene.id) ?? []),
      // Asked for, not what the film leaves: printed only where that could not be read.
      scene.cut?.room && !delivered?.marks.has(scene.id) ? `room ${seconds(scene.cut.room.beforeMs)} before, ${seconds(scene.cut.room.afterMs)} after` : null,
      scene.cut?.filmSound ? `film sound ${scene.cut.filmSound}` : null,
      scene.cut?.voiceDb ? `narrator ${scene.cut.voiceDb < 0 ? "quieter" : "louder"} than usual` : null,
      scene.captions.hidden ? "captions hidden" : null,
      typed.has(titleOf(scene.id)) ? `titled "${flat(scene.title)}" by the creator` : null,
      held ? `HAND-EDITED (${held})` : null,
    ].filter(Boolean);
    script.push(`${nameOf(refs.scenes, scene.id)} ${range ? `${clock(range.start, doc)}-${clock(range.end, doc)}` : "not placed yet"} [${kind}]${more.length > 0 ? ` (${more.join("; ")})` : ""}`);
    const times = lineTimes(doc, scene, range);
    for (const line of own) {
      const begins = delivered?.begins.get(line.id);
      const picture = scene.visual.pictures?.find((p) => p.lineId === line.id);
      const pause = scene.cut?.pauses?.find((p) => p.lineId === line.id);
      const marks = [
        line.delivery?.tone ? `tone ${line.delivery.tone}` : null,
        picture ? (picture.kind === "card" ? `card on screen "${flat(picture.text ?? "")}"` : "a still is held") : null,
        typed.has(line.id) ? "THE CREATOR'S OWN WORDS" : null,
        silent.has(line.id) ? "NOT SPOKEN: what it cites is not supported" : null,
        delivered?.pictures.get(line.id) ?? null,
      ].filter(Boolean);
      const at = times.get(line.id);
      const when = begins !== undefined ? ` ${clock(begins, doc)}` : at === undefined ? "" : ` ~${clock(Math.round(at), doc)}`;
      script.push(`  ${nameOf(refs.lines, line.id)}${when}${marks.length > 0 ? ` {${marks.join("; ")}}` : ""}: ${flat(line.text)}${pause ? ` [then ${seconds(pause.ms)} of silence]` : ""}`);
    }
    const labels = refs.shots;
    const seen = new Map(labels ? shotsSeen(doc).map((c, i) => [c.id, `P${i + 1}`]) : []);
    const shown = clipsOf(doc)
      .filter((c): c is VideoClip | StillClip => c.sceneId === scene.id && (c.kind === "video" || (labels !== undefined && c.kind === "still" && seen.has(c.id))))
      .sort((a, b) => a.start - b.start)
      .map((c) => {
        const what = c.kind === "video" ? seenIn(notes, c.source) : c.frameUs === undefined ? (plain.has(c.id) ? "a plain background with the scene's title on it, and nothing else to look at" : "a picture") : `held: ${seenIn(notes, { mediaId: c.mediaId, inUs: c.frameUs, outUs: c.frameUs + 1 }) || "a frame of film"}`;
        const label = seen.get(c.id);
        return { at: label ? `${label} ${clock(c.start, doc)} (${secondsAt(c.duration, doc)} s)` : clock(c.start, doc), seen: what || (label ? "not described" : "") };
      })
      .filter((s) => s.seen !== "");
    const written = clipsOf(doc).filter((c) => c.sceneId === scene.id && c.kind === "graphics").sort((a, b) => a.start - b.start).flatMap((c) => {
      const text = c.kind === "graphics" ? wordsShown(c, doc) : "";
      return text ? [`${clock(c.start, doc)}-${clock(c.start + c.duration, doc)} ${c.kind === "graphics" && c.capability.id === "graphics.motion" ? `a motion graphic${nameOf(refs.graphics ?? new Map(), c.id) ? ` ${nameOf(refs.graphics!, c.id)}` : ""}: ` : ""}"${cutAt(flat(text), 160)}"`] : [];
    });
    if (written.length > 0) script.push(`  written on screen: ${written.join(" | ")}`);
    if (shown.length > 0) script.push(`  on screen: ${shown.map((s) => `${s.at} ${s.seen}`).join(" | ")}`);
    const said = delivered?.said.get(scene.id);
    if (said) script.push(`  the film's people say there, or right beside it: ${said}`);
  }
  out.push(`THE VIDEO AS IT PLAYS (S = scene, L = line${refs.graphics?.size ? ", G = motion graphic" : ""}${refs.shots?.size ? ", P = shot" : ""}; ~ times inside a scene are estimates):\n${script.join("\n")}`);

  const treated = refs.treatments ? treatmentsInWords(doc, refs) : [];
  if (treated.length > 0) out.push(`TRANSITIONS AND EFFECTS THE VIDEO HAS (T = treatment):\n${treated.join("\n")}`);
  const wishes = doc.storyboard?.structure?.wishes ?? [];
  if (refs.shots && wishes.length > 0) out.push(`MOTION GRAPHICS ASKED FOR IN WORDS, which automatic production makes where it can:\n${wishes.map((w) => `- under ${nameOf(refs.lines, w.fromLineId) ?? "a line that is gone"}: ${flat(w.what)}`).join("\n")}`);
  if (library) out.push(`WHAT YOU CAN PUT ON THE PICTURE:\n${library}`);

  const byHand = placedByHand(doc);
  if (byHand.length > 0) out.push(`PLACED BY HAND, OUTSIDE THE SCENES (C = clip):\n${byHand.map((c) => `${nameOf(refs.clips, c.id)} ${clock(c.start, doc)}-${clock(c.start + c.duration, doc)} ${clipInWords(c)}`).join("\n")}`);

  const counted = [...(measured ?? []), ...(measured ? (delivered?.counted ?? []) : [])];
  if (counted.length > 0) out.push(`COUNTED IN THE CUT:\n${counted.map((m) => `- ${m}`).join("\n")}`);

  if (gone && gone.length > 0) out.push(`CHANGED BY YOU EARLIER, AND NOT IN THE VIDEO NOW:\n${gone.map((g) => `- ${flat(g)}`).join("\n")}`);

  const open = findings.filter((f) => f.severity === "material").slice(0, 8);
  if (open.length > 0) out.push(`WHAT AUTOMATIC PRODUCTION REPORTS:\n${open.map((f) => `- ${cutAt(flat(f.message), 300)}`).join("\n")}`);

  if (turns.length > 0) {
    out.push(
      `THE CONVERSATION SO FAR (labels are those of now, not of then):\n${turns
        .slice(-TURNS_READ)
        .map((t) => `CREATOR${t.about ? ` (at ${flat(t.about)})` : ""}: ${inset(t.asked)}\nYOU: ${[t.reply && inset(t.reply), ...(t.review?.ideas ?? []).map((i, n) => flat(`Idea ${n + 1}, "${i.title}"${i.made ? " (made)" : ""}: ${i.problem} ${i.fix}`)), t.asks && flat(t.asks), ...t.changes.map((c) => `- ${flat(c)}`)].filter(Boolean).join("\n") || (t.error ?? "")}${t.undone ? "\n(The creator took this back.)" : t.state === "declined" ? "\n(The creator said no to this, so it was not done.)" : t.state === "asking" ? "\n(Waiting for the creator's yes; not done.)" : ""}`)
        .join("\n\n")}`
    );
  }

  if (last) out.push(`THE LAST CHANGE TO THE VIDEO: ${{ yours: "yours, so undo takes it back", automatic: "automatic production's own, so undo is refused", "by hand": "made by the creator by hand after anything of yours, so undo is refused: to bring back something you changed, change it back" }[last]}.`);

  const where: string[] = [];
  if (context.frame !== undefined) {
    const scene = scenes.find((s) => s.id === sceneAt(ranges, context.frame!));
    const times = scene ? [...lineTimes(doc, scene, ranges.get(scene.id))].filter(([, at]) => at <= context.frame!) : [];
    where.push(`The video is at ${clock(context.frame, doc)}${scene ? `, in ${nameOf(refs.scenes, scene.id)}${times.length > 0 ? `, about line ${nameOf(refs.lines, times[times.length - 1][0])}` : ""}` : ""}.`);
  }
  const clip = context.clipId ? clipsOf(doc).find((c) => c.id === context.clipId) : undefined;
  if (clip) where.push(`Selected (label "selected"): ${clip.kind === "audio" ? "a sound clip" : clip.kind === "graphics" ? `an on-screen ${clip.capability.id.startsWith("captions") ? "caption" : "graphic"}` : clip.kind === "still" ? "a still" : "a piece of footage"} at ${clock(clip.start, doc)}-${clock(clip.start + clip.duration, doc)}${clip.sceneId ? ` in ${nameOf(refs.scenes, clip.sceneId) ?? "no scene"}` : isLaidMusic(clip) ? ", a piece of the video's music" : ", placed by hand outside the scenes"}${clip.kind === "video" ? `, showing: ${seenIn(notes, clip.source) || "not described"}` : ""}.`);
  if (context.words) where.push(`Highlighted words: "${flat(context.words)}"`);
  out.push(`WHERE THE CREATOR IS:\n${where.join("\n") || "Nowhere in particular."}`);
  out.push(`THE CREATOR ASKS:\n${asked}`);
  return out.join("\n\n");
}
