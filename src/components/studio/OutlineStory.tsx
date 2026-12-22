/**
 * What places the Outline on the timeline in the Story tab (#499): a chapter's
 * heading, a scene's time with a way to it, and who says a line. The facts are
 * `src/lib/video/studio/story.ts`; these only show them.
 */
import { Film, Mic } from "lucide-react";

import type { FrameRange, LineVoice } from "@/lib/video/studio/story";
import { frameTime } from "@/lib/video/studio/story";
import { cn } from "@/lib/utils";
import type { Scene, ScriptLine } from "@/types/production";

export interface OutlineStory {
  fps: number;
  ranges: ReadonlyMap<string, FrameRange>;
  /** The scene the playhead is in. */
  current: string | null;
  chapters: ReadonlyMap<string, { number: number; title: string }>;
  voice(scene: Scene, line: ScriptLine): LineVoice;
  /** Moves the player to a scene's start. */
  seek(sceneId: string): void;
  /** The person chose something of a scene: moves the player there unless it is in the scene already. */
  select(sceneId: string): void;
}

export function ChapterHeading({ story, sceneId }: { story: OutlineStory; sceneId: string }) {
  const chapter = story.chapters.get(sceneId);
  if (!chapter) return null;
  return (
    <h4 className="col-span-2 mt-3 mb-1 border-t border-border pt-3 text-[13px] font-semibold text-foreground">
      <span className="font-normal text-muted-foreground">Chapter {chapter.number}</span> {chapter.title}
    </h4>
  );
}

export function SceneTime({ story, sceneId, number }: { story: OutlineStory; sceneId: string; number: number }) {
  const range = story.ranges.get(sceneId);
  if (!range) return <p className="col-start-2 text-[11px] text-muted-foreground">Not on the timeline yet</p>;
  const current = story.current === sceneId;
  const plays = `${frameTime(range.start, story.fps)} to ${frameTime(range.end, story.fps)}`;
  return (
    <button
      type="button"
      aria-label={`Go to scene ${number}, ${plays}`}
      aria-current={current ? "true" : undefined}
      onClick={() => story.seek(sceneId)}
      className={cn(
        "col-start-2 -ml-1 flex w-fit items-center gap-1.5 rounded px-1 py-0.5 text-[11px] tabular-nums hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        current ? "font-semibold text-foreground" : "text-muted-foreground"
      )}
    >
      <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", current ? "bg-foreground" : "bg-border")} />
      {plays}
    </button>
  );
}

/** `id` is what the line's field is described by, so who says it is heard on the field too. */
export function LineVoiceTag({ id, story, scene, line }: { id: string; story: OutlineStory; scene: Scene; line: ScriptLine }) {
  const voice = story.voice(scene, line);
  const Icon = voice.kind === "dialogue" ? Film : Mic;
  return (
    <p id={id} className={cn("col-start-2 mt-1 flex items-center gap-1 text-[11px]", voice.kind === "dialogue" ? "font-medium text-foreground" : "text-muted-foreground")}>
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      {voice.label}
    </p>
  );
}
