"use client";

/**
 * The editor's Story tab (#499): the script of the video, chapter by chapter
 * and scene by scene, beside the player, with each scene's time, narration
 * told apart from the film's own words, and the player following the scene
 * the person chooses.
 */
import { useMemo } from "react";

import { chapterOpenings, lineVoice, sceneAt, sceneRanges } from "@/lib/video/studio/story";
import { KeepLesson } from "./KeepLesson";
import { OutlinePanel } from "./OutlinePanel";
import type { OutlineStory } from "./OutlineStory";
import { useWorkspace } from "./workspace";

export function StoryPanel() {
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

  if ((production.storyboard?.scenes ?? []).length === 0) {
    return <p className="px-4 py-3 text-xs leading-5 text-muted-foreground">This video has no script yet. Ask Claude to write one, or add footage from Media, and titles and captions from Properties.</p>;
  }
  return (
    <section aria-label="Script" className="h-full overflow-y-auto px-4 py-3">
      <OutlinePanel story={story} />
      <KeepLesson />
    </section>
  );
}
