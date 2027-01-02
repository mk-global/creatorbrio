"use client";

/**
 * The Outline (#284): each scene's title and the lines it says, edited in
 * place with `editScene` and `editScriptLine`, like every other edit. An edit
 * is sent when the field loses focus or Enter is pressed, and only when it
 * changed.
 *
 * A locked scene never changes, and the engine refuses any edit of its title
 * or of a line it shows, so those fields are read-only and described by a note
 * saying why (#372).
 *
 * `story` places the outline on the timeline (#499): chapters, when each scene
 * plays with a way to it, and whether a line is narration or the film's own
 * words. Choosing a scene's title or line moves the player to that scene.
 */
import { LIMITS } from "@/lib/video/production/limits";
import { TITLE_CARD_LIMITS } from "@/lib/video/capabilities/title-card";
import type { Production, Scene } from "@/types/production";
import { Field } from "./OutlineField";
import { ChapterHeading, LineVoiceTag, SceneTime, type OutlineStory } from "./OutlineStory";
import { useWorkspace } from "./workspace";

/** The lines a locked scene shows, which the engine refuses to change wherever else they are shown (#372). */
function lockedLineIds(production: Production): Set<string> {
  return new Set((production.storyboard?.scenes ?? []).filter((s) => s.status === "locked").flatMap((s) => s.scriptLineIds));
}

function sceneLines(production: Production, scene: Scene) {
  const lines = new Map((production.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  return scene.scriptLineIds.flatMap((id) => lines.get(id) ?? []);
}

/** A mark's id, by its scene and its line: ids hold no `:`, so no two pairs give one id. */
const markId = (kind: "locked" | "voice", scene: Scene, lineId: string) => `outline-${kind}-${scene.id}:${lineId}`;

export function OutlinePanel({ story }: { story: OutlineStory }) {
  const { session, state } = useWorkspace();
  const production = state.view.production;
  const lockedLines = lockedLineIds(production);
  return (
    <div className="min-w-0">
      <h3 className="text-xs font-medium text-foreground">Outline</h3>
      <ol className="mt-1.5 space-y-2">
        {(production.storyboard?.scenes ?? []).map((scene, i) => {
          const locked = scene.status === "locked";
          const lockedId = `outline-locked-${scene.id}`;
          return (
            <li key={scene.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-1.5 gap-y-1">
              <ChapterHeading story={story} sceneId={scene.id} />
              <SceneTime story={story} sceneId={scene.id} number={i + 1} />
              <span className="pt-1.5 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
              <Field
                label={`Scene ${i + 1} title`}
                strong
                value={scene.title}
                max={TITLE_CARD_LIMITS.title}
                disabled={state.busy || locked}
                describedBy={locked ? lockedId : undefined}
                onSelect={() => story.select(scene.id)}
                onCommit={(title) => session.apply(`Title of scene ${i + 1}`, [{ op: "editScene", sceneId: scene.id, patch: { title } }])}
              />
              {locked ? (
                <p id={lockedId} className="col-start-2 text-[11px] text-muted-foreground">
                  This scene is locked, so it cannot change.
                </p>
              ) : null}
              {sceneLines(production, scene).map((line, k) => {
                // A line another, locked scene shows cannot change here either, and says so on its own row.
                const lineLocked = lockedLines.has(line.id);
                const lineLockedId = locked ? lockedId : markId("locked", scene, line.id);
                const voiceId = markId("voice", scene, line.id);
                return (
                  <div key={line.id} className="contents">
                    <LineVoiceTag id={voiceId} story={story} scene={scene} line={line} />
                    <span />
                    <Field
                      label={`Scene ${i + 1} line ${k + 1}`}
                      value={line.text}
                      max={LIMITS.text.line}
                      disabled={state.busy || lineLocked}
                      describedBy={lineLocked ? `${voiceId} ${lineLockedId}` : voiceId}
                      onSelect={() => story.select(scene.id)}
                      onCommit={(text) => session.apply(`Line ${k + 1} of scene ${i + 1}`, [{ op: "editScriptLine", lineId: line.id, text }])}
                    />
                    {lineLocked && !locked ? (
                      <p id={lineLockedId} className="col-start-2 text-[11px] text-muted-foreground">
                        A locked scene shows this line too, so it cannot change.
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
