"use client";

/**
 * The Outline (#284): each scene's title and caption, edited in place. A
 * title is changed with `editScene` and a caption with `editScriptLine`,
 * through the production session like every other edit, so an automatic run
 * sees exactly the change a person would make anywhere else. An edit is sent
 * when the field loses focus or Enter is pressed, and only when it changed.
 */
import { useState } from "react";

import type { CommandOutcome } from "@/lib/video/studio/production-session";
import type { Production, Scene } from "@/types/production";
import { useWorkspace } from "./workspace";

function captionLine(production: Production, scene: Scene) {
  const lines = (production.script?.sections ?? []).flatMap((s) => s.lines);
  return lines.find((l) => l.id === scene.scriptLineIds[0]) ?? null;
}

function Field({ label, value, max, disabled, onCommit }: { label: string; value: string; max: number; disabled: boolean; onCommit: (next: string) => Promise<CommandOutcome> }) {
  // Keyed by its value, so a new value from the server starts a fresh draft.
  const [draft, setDraft] = useState(value);
  const commit = () => {
    const next = draft.replace(/\s+/g, " ").trim();
    if (!next || next === value) return setDraft(value);
    // An edit that was not applied (a pass committed first, say) must not look saved.
    void onCommit(next).then((outcome) => {
      if (outcome !== "applied") setDraft(value);
    });
  };
  return (
    <input
      aria-label={label}
      value={draft}
      maxLength={max}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          setDraft(value);
        }
      }}
      className="h-8 w-full rounded-md border border-border bg-surface px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    />
  );
}

export function OutlinePanel() {
  const { session, state } = useWorkspace();
  const production = state.view.production;
  const scenes = production.storyboard?.scenes ?? [];
  if (scenes.length === 0) return <p className="text-xs text-muted-foreground">The outline appears here once it is written.</p>;
  return (
    <div className="min-w-0">
      <h3 className="text-xs font-medium text-foreground">Outline</h3>
      <ol className="mt-1.5 space-y-2">
        {scenes.map((scene, i) => {
          const line = captionLine(production, scene);
          return (
            <li key={scene.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-1.5 gap-y-1">
              <span className="pt-1.5 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
              <Field
                key={`t-${scene.title}`}
                label={`Scene ${i + 1} title`}
                value={scene.title}
                max={80}
                disabled={state.busy}
                onCommit={(title) => session.apply(`Title of scene ${i + 1}`, [{ op: "editScene", sceneId: scene.id, patch: { title } }])}
              />
              {line && (
                <>
                  <span />
                  <Field
                    key={`c-${line.text}`}
                    label={`Scene ${i + 1} caption`}
                    value={line.text}
                    max={120}
                    disabled={state.busy}
                    onCommit={(text) => session.apply(`Caption of scene ${i + 1}`, [{ op: "editScriptLine", lineId: line.id, text }])}
                  />
                </>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
