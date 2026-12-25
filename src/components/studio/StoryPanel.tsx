"use client";

/**
 * The editor's Story tab (#499): the script of the video, chapter by chapter
 * and scene by scene, beside the player. It is the Outline with its place on
 * the timeline: each scene's time, narration told apart from the film's own
 * words, and the player following the scene the person chooses. For a
 * production made by hand it says which lines are held, and why (#357).
 */
import { useMemo } from "react";

import { editorialLineMarks } from "@/lib/video/studio/autopilot-status";
import { chapterOpenings, lineVoice, sceneAt, sceneRanges } from "@/lib/video/studio/story";
import { ChosenFootage } from "./ChosenFootage";
import { HeldLinesPanel } from "./HeldLinesPanel";
import { KeepLesson } from "./KeepLesson";
import { OutlinePanel } from "./OutlinePanel";
import { StoryAngle } from "./StoryAngle";
import type { OutlineStory } from "./OutlineStory";
import type { AutopilotRunState } from "./useAutopilotRun";
import { useWorkspace } from "./workspace";

export function StoryPanel({ run }: { run: AutopilotRunState }) {
  const { state, media, playhead, playheadState } = useWorkspace();
  const production = state.view.production;
  // Kept between renders: the workspace draws again on every frame while it plays.
  const ranges = useMemo(() => sceneRanges(production), [production]);
  const chapters = useMemo(() => chapterOpenings(production), [production]);
  const current = sceneAt(ranges, playheadState.frame);
  const seek = (sceneId: string) => {
    const range = ranges.get(sceneId);
    if (range) playhead.seek(range.start);
  };
  const story: OutlineStory = {
    fps: production.format.fps,
    ranges,
    current,
    chapters,
    voice: (scene, line) => lineVoice(production, scene, line, media),
    seek,
    select: (sceneId) => {
      if (sceneAt(ranges, playhead.getSnapshot().frame) !== sceneId) seek(sceneId);
    },
  };

  if (run.status === "loading") return <p className="px-4 py-3 text-xs text-muted-foreground">Reading the story…</p>;
  if (run.status === "none") return <HeldLinesPanel story={story} />;
  return (
    <div className="h-full overflow-y-auto px-4 py-3">
      <StoryAngle production={production} report={run.status === "ready" ? run.run.report : null} />
      <ChosenFootage production={production} report={run.status === "ready" ? run.run.report : null} media={media} />
      <OutlinePanel editorial={run.status === "ready" ? editorialLineMarks(run.run.report, production) : undefined} story={story} />
      <KeepLesson />
    </div>
  );
}
