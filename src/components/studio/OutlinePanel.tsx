"use client";

/**
 * The Outline (#284): each scene's title and caption, edited in place. A
 * narrated scene (#345) has several script lines, each edited on its own. A
 * title is changed with `editScene` and a caption or line with `editScriptLine`,
 * through the production session like every other edit, so an automatic run
 * sees exactly the change a person would make anywhere else. An edit is sent
 * when the field loses focus or Enter is pressed, and only when it changed.
 *
 * A line a person rewrites here is their own words: the edit also clears the
 * line's claim links, so it is no longer held from narration or checked
 * against research claims, and a claim that changes later does not touch it.
 * This is how a held line is released from the Studio; a note says so. A line
 * held from narration (one the production's view names in `heldLineIds`, which
 * the server decides from this document by the compiler's rule, so whatever
 * state a run is in and whatever its latest pass reported, #356) is marked
 * beside its field, in words and in the field's border, and the field is
 * described by the mark; a rewritten line cites nothing, so it is never held.
 * The mark says what rewriting does to the scene's caption, by the same rule
 * the compiler uses (`sceneCaptionSource`): an automatic caption follows the
 * script, so it shows the rewritten line while the scene is as the pass made
 * it, and may not once the scene was edited by hand, until the person undoes
 * that edit or edits the caption in the Inspector; a caption a person or an
 * agent wrote or edited in the Inspector is left as it is, and the Inspector
 * is where it is edited.
 */
import { useRef, useState } from "react";

import { CAPTION_LIMITS } from "@/lib/video/capabilities/captions";
import { isCaptionsClip } from "@/lib/video/capabilities/catalog";
import { TITLE_CARD_LIMITS } from "@/lib/video/capabilities/title-card";
import { SCRIPT_LIMITS } from "@/lib/video/autopilot/script-limits";
import { sceneCaptionSource, type CaptionSource } from "@/lib/video/production/caption-source";

import type { CommandOutcome } from "@/lib/video/studio/production-session";
import { cn } from "@/lib/utils";
import type { Production, Scene } from "@/types/production";
import { useWorkspace } from "./workspace";

const NOTE_ID = "outline-lines-note";

/** What rewriting a held line does to its scene's caption, by where the caption comes from. */
const REWRITING: Record<CaptionSource | "edited", string> = {
  script: "Rewrite it here to release it, and the scene's caption shows your words.",
  // A scene with a clip changed since the pass made them: the caption keeps its words while they are still the script's.
  edited: "Rewrite it here to release it. You edited this scene by hand, so its caption may not show your words until you undo that edit or edit the caption in the Inspector.",
  own: "Rewriting it here releases it but does not change this scene's caption, which you or an agent wrote or edited: it shows its own words again once no line of the scene is held, and the Inspector is where to edit it.",
  none: "Rewrite it here to release it.",
};

function sceneLines(production: Production, scene: Scene) {
  const lines = new Map((production.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  return scene.scriptLineIds.flatMap((id) => lines.get(id) ?? []);
}

function Field({ label, value, max, disabled, describedBy, held, onCommit }: { label: string; value: string; max: number; disabled: boolean; describedBy?: string; held?: boolean; onCommit: (next: string) => Promise<CommandOutcome> }) {
  // The field stays mounted, so it keeps focus; a new stored value starts a fresh draft.
  // `base` is null after a refused edit, so the next render takes the stored text again.
  const [base, setBase] = useState<string | null>(value);
  const [draft, setDraft] = useState(value);
  if (base !== value) {
    setBase(value);
    setDraft(value);
  }
  const pending = useRef(false);
  const commit = () => {
    // A field left as it was sends nothing, even when the stored text has spacing the field would tidy.
    if (pending.current || draft === value) return;
    const next = draft.replace(/\s+/g, " ").trim();
    if (!next || next === value) return setDraft(value);
    pending.current = true;
    // An edit that was not applied (a pass committed first, say) must not look saved.
    void onCommit(next).then((outcome) => {
      pending.current = false;
      if (outcome !== "applied") setBase(null);
    });
  };
  return (
    <input
      aria-label={label}
      aria-describedby={describedBy}
      value={draft}
      maxLength={max}
      // Read-only rather than disabled while a command runs, so the field keeps keyboard focus.
      readOnly={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          setDraft(value);
        }
      }}
      className={cn("h-8 w-full rounded-md border bg-surface px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring read-only:opacity-60", held ? "border-destructive" : "border-border")}
    />
  );
}

export function OutlinePanel() {
  const { session, state } = useWorkspace();
  const production = state.view.production;
  const held = new Set(state.view.heldLineIds);
  const scenes = production.storyboard?.scenes ?? [];
  if (scenes.length === 0) return <p className="text-xs text-muted-foreground">The outline appears here once it is written.</p>;
  // A narrated script (it has chapters) has spoken lines of up to 300 characters; a one-cue caption is shorter.
  const narrated = production.script?.chapters !== undefined;
  const cites = narrated && scenes.some((scene) => sceneLines(production, scene).some((line) => line.claimIds.length > 0));
  return (
    <div className="min-w-0">
      <h3 className="text-xs font-medium text-foreground">Outline</h3>
      {cites ? (
        <p id={NOTE_ID} className="mt-0.5 text-xs text-muted-foreground">
          A line you rewrite here is your own words: it stops citing research claims, so it is never held from narration or revised when a claim changes.
        </p>
      ) : null}
      <ol className="mt-1.5 space-y-2">
        {scenes.map((scene, i) => {
          const lines = sceneLines(production, scene);
          const anyHeld = lines.some((line) => held.has(line.id));
          const caption = anyHeld ? sceneCaptionSource(production, scene, isCaptionsClip) : "none";
          // The engine records whether the scene's clips are still what the pass made (`diverged`), from their content.
          const source = caption === "script" && scene.realization?.diverged !== false ? "edited" : caption;
          return (
            <li key={scene.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-1.5 gap-y-1">
              <span className="pt-1.5 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
              <Field
                key="title"
                label={`Scene ${i + 1} title`}
                value={scene.title}
                max={TITLE_CARD_LIMITS.title}
                disabled={state.busy}
                onCommit={(title) => session.apply(`Title of scene ${i + 1}`, [{ op: "editScene", sceneId: scene.id, patch: { title } }])}
              />
              {lines.map((line, k) => {
                const isHeld = held.has(line.id);
                const heldId = `outline-held-${line.id}`;
                const describedBy = [cites && line.claimIds.length > 0 ? NOTE_ID : null, isHeld ? heldId : null].filter(Boolean).join(" ");
                return (
                  <div key={`line-${line.id}`} className="contents">
                    <span />
                    <Field
                      label={narrated ? `Scene ${i + 1} line ${k + 1}` : `Scene ${i + 1} caption`}
                      value={line.text}
                      max={narrated ? SCRIPT_LIMITS.line : CAPTION_LIMITS.text}
                      disabled={state.busy}
                      describedBy={describedBy || undefined}
                      held={isHeld}
                      // Rewriting a line that cites claims makes it the person's own words, which cite none.
                      onCommit={(text) => session.apply(narrated ? `Line ${k + 1} of scene ${i + 1}` : `Caption of scene ${i + 1}`, [{ op: "editScriptLine", lineId: line.id, text, ...(line.claimIds.length > 0 ? { claimIds: [] } : {}) }])}
                    />
                    {isHeld ? (
                      <p id={heldId} className="col-start-2 text-[11px] text-destructive">
                        <span className="font-medium">Held from narration.</span> It cites a claim not assessed as supported, so previews and renders leave it out. {REWRITING[source]}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
