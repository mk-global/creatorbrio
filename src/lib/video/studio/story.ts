/**
 * What the Story tab says about a script on the timeline (#499): when each
 * scene plays, which scene the playhead is in, where a chapter begins, and
 * whether a line is the narrator's or the film's own words, with the place in
 * the film its footage is from. Pure, read from the stored production.
 */
import { isPlanned } from "@/lib/video/production/scene-span";
import { mediaLabel, runningTime } from "@/lib/video/studio/media-labels";
import type { MediaView } from "@/lib/video/studio/types";
import type { Clip, Production, Scene, ScriptLine, StoryPlan } from "@/types/production";

/** Frames on the timeline, `end` exclusive. */
export interface FrameRange {
  start: number;
  end: number;
}

/** When each scene plays: from its first clip to the end of its last, but for the plan's motion graphics (`sceneSpan`, #531). A scene with no clip on the timeline has no range. */
export function sceneRanges(production: Pick<Production, "timeline">): Map<string, FrameRange> {
  const ranges = new Map<string, FrameRange>();
  for (const clip of production.timeline.tracks.flatMap((t): Clip[] => t.clips)) {
    if (!clip.sceneId || isPlanned(clip)) continue;
    const range = ranges.get(clip.sceneId);
    const end = clip.start + clip.duration;
    ranges.set(clip.sceneId, range ? { start: Math.min(range.start, clip.start), end: Math.max(range.end, end) } : { start: clip.start, end });
  }
  return ranges;
}

/** The scene playing at a frame: of those whose range holds it, the one that began last. */
export function sceneAt(ranges: ReadonlyMap<string, FrameRange>, frame: number): string | null {
  let found: { id: string; start: number } | null = null;
  for (const [id, { start, end }] of ranges) {
    if (frame >= start && frame < end && (!found || start > found.start)) found = { id, start };
  }
  return found?.id ?? null;
}

/** A frame as a running time, "1:05". */
export const frameTime = (frame: number, fps: number): string => runningTime(Math.floor(frame / fps) * 1_000_000);

/** The chapter each scene opens, by scene id: a scene is in the chapter of its first line, and opens it when the scene before is in another. */
export function chapterOpenings(production: Pick<Production, "script" | "storyboard">): Map<string, { number: number; title: string }> {
  const chapters = production.script?.chapters ?? [];
  const chapterOf = new Map<string, number>();
  for (const section of production.script?.sections ?? []) {
    const index = chapters.findIndex((c) => c.sectionIds.includes(section.id));
    if (index >= 0) for (const line of section.lines) chapterOf.set(line.id, index);
  }
  const openings = new Map<string, { number: number; title: string }>();
  let previous: number | undefined;
  for (const scene of production.storyboard?.scenes ?? []) {
    const index = chapterOf.get(scene.scriptLineIds.find((id) => chapterOf.has(id)) ?? "");
    if (index !== undefined && index !== previous) openings.set(scene.id, { number: index + 1, title: chapters[index].title });
    previous = index ?? previous;
  }
  return openings;
}

export interface LineVoice {
  /** `dialogue`: the film's own words, anchored to where they are spoken. */
  kind: "narration" | "dialogue" | "on-camera" | "character";
  label: string;
}

/** A line that quotes no film, by who the script says speaks it. */
const UNQUOTED: Record<ScriptLine["speaker"], LineVoice> = {
  narrator: { kind: "narration", label: "Narration" },
  "on-camera": { kind: "on-camera", label: "On camera" },
  character: { kind: "character", label: "Character" },
};

/**
 * Who says a line. A quoted line names its film (the episode code when its
 * file name carries one, else its title) and the time the scene's footage of
 * it begins, read from the clip on the timeline: the production does not hold
 * the film's transcript, so the time is the passage's, never one word's.
 */
export function lineVoice(production: Pick<Production, "timeline">, scene: Pick<Scene, "id">, line: Pick<ScriptLine, "speaker" | "spoken">, media: readonly Pick<MediaView, "mediaId" | "originalName">[]): LineVoice {
  if (!line.spoken) return UNQUOTED[line.speaker];
  const mediaId = line.spoken.mediaId;
  const film = media.find((m) => m.mediaId === mediaId);
  const name = film ? mediaLabel(film.originalName) : null;
  const passages = production.timeline.tracks.flatMap((t) => (t.clips as Clip[]).flatMap((c) => (c.kind === "video" && c.sceneId === scene.id && c.source.mediaId === mediaId ? [c.source.inUs] : [])));
  const from = passages.length > 0 ? `from ${runningTime(Math.floor(Math.min(...passages) / 1_000_000) * 1_000_000)}` : null;
  return { kind: "dialogue", label: ["Original dialogue", [name?.episode ?? name?.title, from].filter(Boolean).join(", ")].filter(Boolean).join(" · ") };
}

/** The story a video tells as its writer planned it (#515), with why its opening was chosen; null when none was planned. */
export function storyOf(production: Pick<Production, "script" | "storyboard">): { plan: StoryPlan; opening: string | null } | null {
  const plan = production.storyboard?.structure?.plan;
  if (!plan) return null;
  const chosen = production.script?.hookOptions.find((h) => h.id === production.script?.selectedHookId);
  return { plan, opening: chosen?.rationale ?? null };
}

/** What the review of the whole story advises in the latest pass (#515), what would lose a viewer and is still open first (#585). Advice only: none of it is a decision. */
export function storyNotes(report: { findings: ReadonlyArray<{ code: string; message: string }> } | null | undefined): string[] {
  const open = (f: { code: string }) => (f.code === "watched_open" ? 0 : f.code === "story_open" ? 1 : 2);
  return [...(report?.findings ?? [])].filter((f) => f.code === "watched_open" || f.code === "draft_not_watched" || f.code === "story_open" || f.code === "story_note" || f.code === "story_not_reviewed").sort((a, b) => open(a) - open(b)).map((f) => f.message);
}
