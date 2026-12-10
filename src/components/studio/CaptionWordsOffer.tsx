"use client";

/**
 * The Inspector's offer to keep a caption's own words (#357). An automatic
 * caption whose stored words are not what the preview shows of it may hold
 * words a person typed before automatic production stopped taking clips over,
 * which an earlier pass's move stamped automatic (`keepableWords`). It is
 * offered when the production's journal says a person or an agent wrote those
 * words, and says who; never for words automatic production wrote; and, when
 * the journal cannot say, with that said and "if you typed these words"
 * (#372). The offer quotes the stored words, so the person sees what they will
 * get, and **Use these words** commits one change set of `keepCaptionWords`:
 * the captions become the person's and show those words, and Undo takes it
 * back. The offer says what the preview shows instead, and what the captions
 * show while a line of the scene is held from narration: the scene's other
 * lines, or nothing, by the compiler's rule for a person's caption.
 */
import { Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import { keepableWords } from "@/lib/video/studio/caption-words";
import type { GraphicsClip } from "@/types/production";
import { useWorkspace } from "./workspace";

/** Who wrote the words, as the journal says, or that it cannot say. */
const WHO = {
  user: "You wrote these words.",
  agent: "An agent wrote these words.",
  unknown: "The history kept of this production does not say who wrote these words.",
} as const;

export function CaptionWordsOffer({ clip }: { clip: GraphicsClip }) {
  const { session, state } = useWorkspace();
  // The Inspector shows one clip at a time and clip ids are unique, so its id names its parts.
  const id = `caption-words-${clip.id}`;
  const production = state.view.production;
  // Only a preview of this revision says what these captions show now.
  const plan = state.preview.revision === production.revision && state.preview.preview.ok ? state.preview.preview.plan : null;
  const writtenBy = state.view.captionAuthors?.find((a) => a.clipId === clip.id)?.writtenBy;
  const offer = keepableWords(production, clip, plan, state.view.heldLineIds, writtenBy);
  if (offer === null) return null;

  return (
    <div role="group" aria-labelledby={`${id}-title`} className="rounded-lg border border-border bg-muted/40 p-3 text-xs leading-relaxed text-foreground">
      <p id={`${id}-title`} className="font-medium">
        These words are not shown
      </p>
      <blockquote id={`${id}-words`} className="mt-1.5 break-words border-l-2 border-border pl-2">
        {offer.words}
      </blockquote>
      <p id={`${id}-says`} className="mt-1.5 text-muted-foreground">
        {WHO[offer.writtenBy]} {offer.shown === "" ? "The preview and the render show no words in these captions now." : `The preview and the render show \u201c${offer.shown}\u201d in these captions instead.`}{" "}
        {offer.writtenBy === "unknown" ? "If you typed these words, use them: the captions" : "Use them, and the captions"} become yours and show them, and stop following the script. Undo takes it back.
        {offer.whileHeld === "other lines" ? " While a line of this scene is held from narration, they show its other lines instead." : null}
        {offer.whileHeld === "nothing" ? " While a line of this scene is held from narration, they show nothing." : null}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        // Focused from the keyboard, it scrolls clear of the Inspector's sticky Save bar.
        className="mt-2 scroll-mb-16"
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
