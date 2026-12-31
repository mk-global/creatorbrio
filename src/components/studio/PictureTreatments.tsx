"use client";

/**
 * How a shot's picture is treated (#615): the transition into it and the
 * effects on it, each with why it was chosen, to see again, change, replace or
 * take away. Each is one change set, undone in one step, and the film itself is
 * never touched.
 */
import { useMemo, useState } from "react";
import { Blend, Play, Plus, Replace, Trash2, Wand2 } from "lucide-react";

import { needsPlace, wantsPlace, type Look } from "@/lib/video/picture/catalogue";
import { nameOf, planLook, planTreatment, planWithout, REACHES, SECONDS, STRENGTH, stretchToSee, treatmentsOf, type Reach, type TreatmentChange, type TreatmentPlan } from "@/lib/video/studio/picture-edits";
import type { PictureEdit } from "@/types/picture";
import type { StillClip, VideoClip } from "@/types/production";
import { ChoiceField } from "./InspectorFields";
import { LookPicker } from "./LookPicker";
import { SettleSlider } from "./SettleSlider";
import { useWorkspace } from "./workspace";

interface Choosing {
  kind: PictureEdit["kind"];
  replaces?: PictureEdit;
}

export function PictureTreatments({ clip }: { clip: VideoClip | StillClip }) {
  const { session, state, playhead } = useWorkspace();
  const production = state.view.production;
  const on = useMemo(() => treatmentsOf(production, clip), [production, clip]);
  const [choosing, setChoosing] = useState<Choosing | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!on) return null;

  const see = (id: string) => {
    const now = session.getSnapshot().view?.production ?? production;
    const stretch = stretchToSee(now, id, clip);
    if (stretch) playhead.playStretch(stretch.from, stretch.to);
  };
  const commit = async (plan: TreatmentPlan, show?: string) => {
    if (!plan.ok) {
      setProblem(plan.reason);
      return false;
    }
    setProblem(null);
    if ((await session.apply(plan.edit.summary, plan.edit.ops)) !== "applied") return false;
    if (show) see(show);
    return true;
  };
  const choose = async (look: Look, reach: Reach) => {
    if (!choosing) return;
    const id = choosing.replaces?.id ?? `look-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const plan = planLook(production, clip, look, id, { replaces: choosing.replaces, reach });
    setChoosing(null);
    await commit(plan, id);
  };
  const row = (edit: PictureEdit, reach: Reach | null) => (
    <Treatment
      key={edit.id}
      edit={edit}
      reach={reach}
      busy={state.busy}
      onSee={() => see(edit.id)}
      onReplace={() => setChoosing({ kind: edit.kind, replaces: edit })}
      onRemove={() => void commit(planWithout(production, [edit.id]))}
      onChange={(change) => void commit(planTreatment(production, clip, edit.id, change), edit.id)}
    />
  );

  return (
    <section aria-label="Transitions and effects" className="border-b border-border px-4 py-3">
      <h3 className="text-xs font-semibold text-foreground">Transitions and effects</h3>
      <ul className="mt-2 space-y-2">
        {on.into && row(on.into, null)}
        {on.effects.map(({ edit, reach }) => row(edit, reach))}
      </ul>
      {!on.into && on.effects.length === 0 && <p className="mt-1 text-[11px] leading-4 text-muted-foreground">A plain cut to the film as it is.</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {!on.into && on.hasCut && (
          <button type="button" className="btn btn-quiet btn-sm" disabled={state.busy} onClick={() => setChoosing({ kind: "transition" })}>
            <Blend className="size-3.5" aria-hidden />
            Transition into it
          </button>
        )}
        <button type="button" className="btn btn-quiet btn-sm" disabled={state.busy} onClick={() => setChoosing({ kind: "effect" })}>
          <Plus className="size-3.5" aria-hidden />
          Effect
        </button>
      </div>
      {problem && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {problem}
        </p>
      )}
      {choosing && <LookPicker kind={choosing.kind} replacing={choosing.replaces ? nameOf(choosing.replaces) : null} used={new Set((production.timeline.picture ?? []).flatMap((e) => (e.from ? [e.from.id] : [])))} canScene={clip.sceneId !== undefined} onChoose={(look, reach) => void choose(look, reach)} onClose={() => setChoosing(null)} />}
    </section>
  );
}

const WHO: Record<PictureEdit["by"], string> = { user: "", agent: "Chosen by the assistant", system: "Chosen automatically" };

function Treatment({ edit, reach, busy, onSee, onReplace, onRemove, onChange }: { edit: PictureEdit; reach: Reach | null; busy: boolean; onSee(): void; onReplace(): void; onRemove(): void; onChange(change: TreatmentChange): void }) {
  const [open, setOpen] = useState(false);
  const name = nameOf(edit);
  const Icon = edit.kind === "transition" ? Blend : Wand2;
  const placed = edit.kind === "effect" && reach === "shot" && wantsPlace(edit.recipe) ? (edit.point ?? { x: 0.5, y: 0.5 }) : null;
  const who = WHO[edit.by];
  return (
    <li className="rounded-lg border border-border bg-surface p-2.5">
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-foreground">{name}</p>
          <p className="text-[11px] leading-4 text-muted-foreground">
            {edit.kind === "transition" ? "Transition into this shot" : `Effect on ${reach === "shot" ? "this shot" : reach === "scene" ? "the scene" : "the whole video"}`}
          </p>
          {(edit.why || who) && <p className="mt-1 text-[11px] leading-4 text-foreground">{[who, edit.why].filter(Boolean).join(": ")}</p>}
        </div>
        <button type="button" className="btn btn-ghost btn-sm btn-icon !size-7 shrink-0" aria-label={`Play ${name}`} onClick={onSee}>
          <Play className="size-3.5" aria-hidden />
        </button>
      </div>
      <div className="mt-1.5 flex gap-1">
        <button type="button" className="btn btn-ghost btn-sm !h-7 !px-2 !text-[12px]" aria-expanded={open} onClick={() => setOpen(!open)}>
          Adjust
        </button>
        <button type="button" className="btn btn-ghost btn-sm !h-7 !px-2 !text-[12px]" disabled={busy} onClick={onReplace} aria-label={`Replace ${name}`}>
          <Replace className="size-3" aria-hidden />
          Replace
        </button>
        <button type="button" className="btn btn-ghost btn-sm !h-7 !px-2 !text-[12px]" disabled={busy} onClick={onRemove} aria-label={`Remove ${name}`}>
          <Trash2 className="size-3" aria-hidden />
          Remove
        </button>
      </div>
      {open && (
        <div className="mt-2 space-y-3 border-t border-border pt-2.5">
          <SettleSlider label="Strength" value={edit.strength ?? 1} min={STRENGTH.min} max={STRENGTH.max} step={0.1} text={(v) => (v === 1 ? "As designed" : `${Math.round(v * 100)}%`)} onSettle={(strength) => onChange({ strength })} />
          {edit.kind === "transition" && <SettleSlider label="Length" value={edit.seconds ?? edit.recipe.seconds} min={SECONDS.min} max={SECONDS.max} step={0.1} text={(v) => `${Math.round(v * 10) / 10} s`} onSettle={(seconds) => onChange({ seconds })} />}
          {placed && (
            <>
              <SettleSlider label="Across" value={placed.x} min={0} max={1} step={0.01} text={(v) => `${Math.round(v * 100)}%`} onSettle={(x) => onChange({ point: { ...placed, x } })} />
              <SettleSlider label="Down" value={placed.y} min={0} max={1} step={0.01} text={(v) => `${Math.round(v * 100)}%`} onSettle={(y) => onChange({ point: { ...placed, y } })} />
            </>
          )}
          {edit.kind === "effect" && reach && !needsPlace(edit.recipe) && <ChoiceField label="On" value={reach} options={REACHES} onChange={(to) => onChange({ reach: to })} />}
        </div>
      )}
    </li>
  );
}
