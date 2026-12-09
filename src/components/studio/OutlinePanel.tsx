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
 * beside its field, in words and in the field's border, in the Warning tone
 * (it needs attention; nothing failed), and the field is described by the
 * mark; a rewritten line cites nothing, so it is never held. **Make this line
 * mine** beside the mark releases a line that is right as it is: the same
 * edit, with its words unchanged (#357).
 * A locked scene never changes, and the engine refuses any edit of its title
 * or of a line it shows, so those fields are read-only and described by a note
 * saying why, and a held line in it has no **Make this line mine**: its mark
 * says it stays held (#372).
 * The mark says what rewriting does to the scene's caption, by the same rule
 * the compiler uses (`sceneCaptionSource`): an automatic caption follows the
 * script, so it shows the rewritten line while the scene is as the pass made
 * it, and may not once the scene was edited by hand, until the person undoes
 * that edit or edits the caption in the Inspector; a caption a person or an
 * agent wrote or edited in the Inspector is left as it is, and the Inspector
 * is where it is edited.
 *
 * A line the latest pass's editorial review named in a material finding has a
 * mark of its own after any held mark (`editorial`, from the run's report:
 * the review is a pass's judgement, not a rule of the document, #356). It
 * shows the finding's whole message: an open one, which holds the video from
 * review, in the Warning tone; one on a line that is the person's, never
 * rewritten automatically, in a neutral one. Once the line's text or claim
 * links are no longer what the review judged, the mark says the finding is
 * from before the line changed, in the neutral tone, and that the next pass
 * reviews the line as it is (and leaves out a line the person rewrote).
 */
import { useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, MessageSquare } from "lucide-react";

import { Button } from "@/components/ui/button";
import { CAPTION_LIMITS } from "@/lib/video/capabilities/captions";
import { isCaptionsClip } from "@/lib/video/capabilities/catalog";
import { TITLE_CARD_LIMITS } from "@/lib/video/capabilities/title-card";
import { SCRIPT_LIMITS } from "@/lib/video/autopilot/script-limits";
import { sceneCaptionSource, type CaptionSource } from "@/lib/video/production/caption-source";

import type { EditorialLineMark } from "@/lib/video/studio/autopilot-status";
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

const NEUTRAL = { box: "border-border bg-muted/40", icon: "text-muted-foreground", Icon: MessageSquare } as const;

/** A held line needs the person's attention and nothing failed, so its mark is in the Warning tone, as an open finding's is. */
const HELD = { box: "border-warning/40 bg-warning-surface", icon: "text-warning" } as const;

/**
 * An editorial finding's mark, by its code, and by whether the line has changed since the review judged it, when the
 * finding is about words the line no longer has and asks nothing more of it. The Warning tone is `Notice`'s
 * (`src/components/ui/notice.tsx`), text in the foreground colour.
 */
const EDITORIAL = {
  editorial_open: { label: "Editorial finding, open.", says: "It holds the video from review; rewriting the line here makes it yours and settles it.", box: "border-warning/40 bg-warning-surface", icon: "text-warning", Icon: AlertTriangle },
  editorial_on_your_line: { label: "Editorial finding on your line.", says: "Automatic production never rewrites it.", ...NEUTRAL },
  changed: { label: "Editorial finding, from before this line changed.", says: "The latest pass reviewed the line as it was; the next pass reviews it as it is now, and leaves out a line you rewrote, which is yours.", ...NEUTRAL },
} as const;

function EditorialMarks({ id, marks }: { id: string; marks: readonly EditorialLineMark[] }) {
  return (
    <div id={id} className="col-start-2 space-y-1">
      {marks.map((mark, i) => {
        const { label, says, box, icon, Icon } = EDITORIAL[mark.changed ? "changed" : mark.code];
        return (
          <p key={i} className={cn("flex items-start gap-1.5 rounded-md border px-2 py-1 text-[11px] leading-relaxed text-foreground", box)}>
            <Icon aria-hidden className={cn("mt-0.5 h-3 w-3 shrink-0", icon)} />
            <span className="min-w-0 break-words">
              <span className="font-medium">{label}</span> {mark.message} {says}
            </span>
          </p>
        );
      })}
    </div>
  );
}

/** A mark's id, by its scene and its line: ids hold no `:`, so no two pairs give one id. */
const markId = (kind: "held" | "editorial" | "locked", scene: Scene, lineId: string) => `outline-${kind}-${scene.id}:${lineId}`;

/** The lines a locked scene shows, which the engine refuses to change wherever else they are shown (#372). */
export function lockedLineIds(production: Production): Set<string> {
  return new Set((production.storyboard?.scenes ?? []).filter((s) => s.status === "locked").flatMap((s) => s.scriptLineIds));
}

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
  // The field wraps and grows to its words, so a long line reads whole (#368); where the browser cannot size it to
  // its content (no `field-sizing`), it is sized here as its words change.
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [draft]);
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
    <textarea
      ref={box}
      aria-label={label}
      aria-describedby={describedBy}
      value={draft}
      maxLength={max}
      rows={1}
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
      className={cn("block min-h-8 w-full resize-none rounded-md border bg-surface px-2 pt-1.5 pb-1 text-xs leading-5 text-foreground field-sizing-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring read-only:opacity-60", held ? "border-warning" : "border-border")}
    />
  );
}

/** `spoken`: the script's lines are spoken lines whether or not it has chapters, as in a production with no automatic run (#357). */
export function OutlinePanel({ editorial = new Map(), spoken = false }: { editorial?: ReadonlyMap<string, readonly EditorialLineMark[]>; spoken?: boolean }) {
  const { session, state } = useWorkspace();
  const production = state.view.production;
  const held = new Set(state.view.heldLineIds);
  const lockedLines = lockedLineIds(production);
  const scenes = production.storyboard?.scenes ?? [];
  if (scenes.length === 0) return <p className="text-xs text-muted-foreground">The outline appears here once it is written.</p>;
  // A narrated script (it has chapters) has spoken lines of up to 300 characters; a one-cue caption is shorter.
  // Only automatic production's silent outline writes a script whose lines are captions, so one with no run is spoken (#357).
  const narrated = spoken || production.script?.chapters !== undefined;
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
          const locked = scene.status === "locked";
          const lockedId = `outline-locked-${scene.id}`;
          return (
            <li key={scene.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-1.5 gap-y-1">
              <span className="pt-1.5 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
              <Field
                key="title"
                label={`Scene ${i + 1} title`}
                value={scene.title}
                max={TITLE_CARD_LIMITS.title}
                disabled={state.busy || locked}
                describedBy={locked ? lockedId : undefined}
                onCommit={(title) => session.apply(`Title of scene ${i + 1}`, [{ op: "editScene", sceneId: scene.id, patch: { title } }])}
              />
              {locked ? (
                <p id={lockedId} className="col-start-2 text-[11px] text-muted-foreground">
                  This scene is locked, so it cannot change.
                </p>
              ) : null}
              {lines.map((line, k) => {
                const isHeld = held.has(line.id);
                // A line may be shown in several scenes: each row's marks are its own, so its field is described by them and every id is used once.
                const heldId = markId("held", scene, line.id);
                const marks = editorial.get(line.id) ?? [];
                const editorialId = markId("editorial", scene, line.id);
                // A line another, locked scene shows cannot change here either, and says so on its own row.
                const lineLocked = lockedLines.has(line.id);
                const lineLockedId = locked ? lockedId : markId("locked", scene, line.id);
                const describedBy = [cites && line.claimIds.length > 0 ? NOTE_ID : null, lineLocked ? lineLockedId : null, isHeld ? heldId : null, marks.length > 0 ? editorialId : null].filter(Boolean).join(" ");
                return (
                  <div key={`line-${line.id}`} className="contents">
                    <span />
                    <Field
                      label={narrated ? `Scene ${i + 1} line ${k + 1}` : `Scene ${i + 1} caption`}
                      value={line.text}
                      max={narrated ? SCRIPT_LIMITS.line : CAPTION_LIMITS.text}
                      disabled={state.busy || lineLocked}
                      describedBy={describedBy || undefined}
                      held={isHeld}
                      // Rewriting a line that cites claims makes it the person's own words, which cite none.
                      onCommit={(text) => session.apply(narrated ? `Line ${k + 1} of scene ${i + 1}` : `Caption of scene ${i + 1}`, [{ op: "editScriptLine", lineId: line.id, text, ...(line.claimIds.length > 0 ? { claimIds: [] } : {}) }])}
                    />
                    {lineLocked && !locked ? (
                      <p id={lineLockedId} className="col-start-2 text-[11px] text-muted-foreground">
                        A locked scene shows this {narrated ? "line" : "caption"} too, so it cannot change.
                      </p>
                    ) : null}
                    {isHeld ? (
                      <div className="col-start-2 flex flex-wrap items-start gap-1.5">
                        <p id={heldId} className={cn("flex min-w-0 flex-1 basis-64 items-start gap-1.5 rounded-md border px-2 py-1 text-[11px] leading-relaxed text-foreground", HELD.box)}>
                          <AlertTriangle aria-hidden className={cn("mt-0.5 h-3 w-3 shrink-0", HELD.icon)} />
                          <span className="min-w-0 break-words">
                            <span className="font-medium">Held from narration.</span> It cites a claim not assessed as supported, so previews and renders leave it out.{" "}
                            {lineLocked ? "It is in a locked scene, so it cannot be rewritten or made yours, and it stays held." : REWRITING[source]}
                          </span>
                        </p>
                        {/* The release for a line that is right as it is: the same edit as a rewrite, with its words unchanged (#357); never offered where the engine refuses it. */}
                        {lineLocked ? null : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-[11px]"
                            disabled={state.busy}
                            aria-describedby={heldId}
                            onClick={() => void session.apply(`Make line ${k + 1} of scene ${i + 1} yours`, [{ op: "editScriptLine", lineId: line.id, text: line.text, claimIds: [] }])}
                          >
                            Make this line mine
                          </Button>
                        )}
                      </div>
                    ) : null}
                    {marks.length > 0 ? <EditorialMarks id={editorialId} marks={marks} /> : null}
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
