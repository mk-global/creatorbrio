"use client";

/**
 * The Inspector's offer to keep a caption's own words (#357). An automatic
 * caption whose stored words are not what the preview shows of it may hold
 * words a person typed before automatic production stopped taking clips over,
 * which an earlier pass's move stamped automatic (`keepableWords`). The offer
 * quotes the stored words, so the person sees what they will get, and
 * **Use these words** commits one change set of `keepCaptionWords`: the
 * captions become the person's and show those words, and Undo takes it back.
 * While a line of the scene is held from narration, a caption of the person's
 * shows the scene's other lines instead, and the offer says so.
 */
import { Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import { keepableWords } from "@/lib/video/studio/caption-words";
import type { GraphicsClip } from "@/types/production";
import { useWorkspace } from "./workspace";

export function CaptionWordsOffer({ clip }: { clip: GraphicsClip }) {
  const { session, state } = useWorkspace();
  // The Inspector shows one clip at a time and clip ids are unique, so its id names its parts.
  const id = `caption-words-${clip.id}`;
  const production = state.view.production;
  // Only a preview of this revision says what these captions show now.
  const plan = state.preview.revision === production.revision && state.preview.preview.ok ? state.preview.preview.plan : null;
  const words = keepableWords(production, clip, plan);
  if (words === null) return null;
  const scene = production.storyboard?.scenes.find((s) => s.id === clip.sceneId);
  const held = new Set(state.view.heldLineIds);
  const sceneHeld = scene?.scriptLineIds.some((lineId) => held.has(lineId)) ?? false;

  return (
    <div role="group" aria-labelledby={`${id}-title`} className="rounded-lg border border-border bg-muted/40 p-3 text-xs leading-relaxed text-foreground">
      <p id={`${id}-title`} className="font-medium">
        These words are not shown
      </p>
      <blockquote id={`${id}-words`} className="mt-1.5 break-words border-l-2 border-border pl-2">
        {words}
      </blockquote>
      <p id={`${id}-says`} className="mt-1.5 text-muted-foreground">
        The preview and the render show the script&apos;s words in these captions instead. If you typed these words, use them: the captions become yours and show them, and stop following the script. Undo takes it back.
        {sceneHeld ? " While a line of this scene is held from narration, they show the scene's other lines." : null}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-2"
        disabled={state.busy}
        aria-describedby={`${id}-words ${id}-says`}
        onClick={() => void session.apply("Use the caption's words", [{ op: "keepCaptionWords", clipId: clip.id }])}
      >
        <Check className="h-3.5 w-3.5" aria-hidden />
        Use these words
      </Button>
    </div>
  );
}
