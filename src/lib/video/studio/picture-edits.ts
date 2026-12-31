/**
 * Transitions and effects changed by hand in the editor (#615): what lies on
 * the selected shot, and each change as one edit of the whole list, which is
 * undone in one step. The rules of what may lie where are those the assistant
 * keeps (`picture/lay.ts`).
 */
import type { Clip, Production } from "@/types/production";
import type { EffectEdit, EffectOver, PictureEdit, TransitionEdit } from "@/types/picture";
import { needsPlace, wantsPlace, type Look } from "@/lib/video/picture/catalogue";
import { layEdit } from "@/lib/video/picture/lay";
import { anchorOf, findEdits, shotsOf, type PictureClip } from "@/lib/video/picture/resolve";
import type { Edit } from "./edits";

export type TreatmentPlan = { ok: true; edit: Edit } | { ok: false; reason: string };

export const STRENGTH = { min: 0.1, max: 2 } as const;
export const SECONDS = { min: 0.2, max: 4 } as const;
export type Reach = "shot" | "scene" | "video";
export const REACHES: ReadonlyArray<{ value: Reach; label: string }> = [
  { value: "shot", label: "This shot" },
  { value: "scene", label: "This scene" },
  { value: "video", label: "Whole video" },
];

export const nameOf = (edit: PictureEdit): string => edit.from?.name ?? edit.recipe.name;

export interface Treatments {
  /** The transition into the shot. */
  into: TransitionEdit | null;
  /** Whether a picture comes before it, so that there is a cut to put one on. */
  hasCut: boolean;
  effects: Array<{ edit: EffectEdit; reach: Reach }>;
}

const isPicture = (clip: Clip): clip is PictureClip => clip.kind !== "graphics" && clip.kind !== "audio";

/** What lies on a shot, or null for a clip that is no picture of the film. */
export function treatmentsOf(production: Production, clip: Clip): Treatments | null {
  if (!isPicture(clip) || !shotsOf(production).some((s) => s.clip.id === clip.id)) return null;
  const found = findEdits(production);
  const end = clip.start + clip.duration;
  return {
    into: found.transitions.find((t) => t.into.clip.id === clip.id)?.edit ?? null,
    hasCut: clip.start > 0,
    effects: found.effects.flatMap(({ edit, shot, startFrame, durationFrames }) => {
      if (shot ? shot.clip.id !== clip.id : startFrame >= end || startFrame + durationFrames <= clip.start) return [];
      return [{ edit, reach: shot ? ("shot" as const) : "video" in edit.over ? ("video" as const) : ("scene" as const) }];
    }),
  };
}

/** The clips a transition leads into and those with an effect of their own, by clip id, for the timeline. */
export function treatedClips(production: Production): Map<string, string> {
  const marks = new Map<string, string[]>();
  const found = findEdits(production);
  const mark = (id: string, name: string) => marks.set(id, [...(marks.get(id) ?? []), name]);
  for (const t of found.transitions) mark(t.into.clip.id, `${nameOf(t.edit)} into it`);
  for (const e of found.effects) if (e.shot) mark(e.shot.clip.id, nameOf(e.edit));
  return new Map([...marks].map(([id, names]) => [id, names.join(", ")]));
}

const stored = (production: Production): PictureEdit[] => production.timeline.picture ?? [];
const setting = (summary: string, edits: PictureEdit[]): TreatmentPlan => ({ ok: true, edit: { summary: summary.slice(0, 80), ops: [{ op: "setPictureEdits", edits }] } });

function lay(production: Production, summary: string, edit: PictureEdit, replaces?: string): TreatmentPlan {
  const laid = layEdit(production, stored(production), edit, replaces);
  return laid.ok ? setting(summary, laid.edits) : { ok: false, reason: `It cannot go here: ${laid.why}.` };
}

/** Puts a look on a shot, or in place of what lies there. Its reach is the shot's unless the person says otherwise. */
export function planLook(production: Production, clip: Clip, look: Look, id: string, { replaces, reach = "shot" }: { replaces?: PictureEdit; reach?: Reach } = {}): TreatmentPlan {
  if (!isPicture(clip)) return { ok: false, reason: "Only a picture of the film can have this." };
  const recipe = structuredClone(look.recipe);
  const base = { id: replaces?.id ?? id, by: "user" as const, from: { id: look.id, name: look.name } };
  const summary = replaces ? `${look.name} in place of ${nameOf(replaces)}` : `Add ${look.name}`;
  if (recipe.kind === "transition") {
    const into = replaces?.kind === "transition" ? replaces.into : { clip: anchorOf(clip) };
    return lay(production, summary, { ...base, kind: "transition", into, recipe }, replaces?.id);
  }
  // About one thing in the picture: it begins in the middle, where most of it is, and is moved from there.
  const point = replaces?.point ?? (needsPlace(recipe) ? { x: 0.5, y: 0.45 } : undefined);
  const kept = replaces?.kind === "effect" && !(needsPlace(recipe) && !("clip" in replaces.over)) ? replaces.over : null;
  const over = kept ?? overOf(production, clip, needsPlace(recipe) ? "shot" : reach);
  if (!over) return { ok: false, reason: "This shot is in no scene." };
  return lay(production, summary, { ...base, kind: "effect", over, recipe, ...(point && wantsPlace(recipe) ? { point } : {}) }, replaces?.id);
}

function overOf(production: Production, clip: PictureClip, reach: Reach): EffectOver | null {
  if (reach === "video") return { video: true };
  if (reach === "shot") return { clip: anchorOf(clip) };
  const scene = production.storyboard?.scenes.find((s) => s.id === clip.sceneId);
  return scene ? { scenes: { from: scene.id, to: scene.id } } : null;
}

export interface TreatmentChange {
  strength?: number;
  seconds?: number;
  point?: { x: number; y: number };
  reach?: Reach;
}

export function planTreatment(production: Production, clip: Clip, id: string, change: TreatmentChange): TreatmentPlan {
  const was = stored(production).find((e) => e.id === id);
  if (!was || !isPicture(clip)) return { ok: false, reason: "It is not in the video any more." };
  const next: PictureEdit = structuredClone(was);
  const within = ({ min, max }: { min: number; max: number }, v: number) => Math.round(Math.min(max, Math.max(min, v)) * 100) / 100;
  if (change.strength !== undefined) next.strength = within(STRENGTH, change.strength);
  if (next.strength === 1) delete next.strength;
  if (change.seconds !== undefined && next.kind === "transition") {
    next.seconds = within(SECONDS, change.seconds);
    if (next.seconds === next.recipe.seconds) delete next.seconds;
  }
  if (change.point) next.point = { x: within({ min: 0, max: 1 }, change.point.x), y: within({ min: 0, max: 1 }, change.point.y) };
  if (change.reach && next.kind === "effect") {
    const over = overOf(production, clip, change.reach);
    if (!over) return { ok: false, reason: "This shot is in no scene." };
    next.over = over;
    // A place in one shot's picture means nothing in the others.
    if (change.reach !== "shot") delete next.point;
  }
  return lay(production, `Change ${nameOf(was)}`, next, was.id);
}

export function planWithout(production: Production, ids: readonly string[]): TreatmentPlan {
  const gone = stored(production).filter((e) => ids.includes(e.id));
  if (gone.length === 0) return { ok: false, reason: "It is not in the video any more." };
  return setting(gone.length === 1 ? `Remove ${nameOf(gone[0])}` : `Remove ${gone.length} transitions and effects`, stored(production).filter((e) => !gone.includes(e)));
}

/** Where to look to see one: from a moment before it to a moment after, in frames; null where it is on nothing. */
export function stretchToSee(production: Production, id: string, clip: Clip): { from: number; to: number } | null {
  const edit = stored(production).find((e) => e.id === id);
  if (!edit) return null;
  const { fps } = production.format;
  const end = clip.start + clip.duration;
  if (edit.kind === "effect") return { from: clip.start, to: end };
  const around = Math.round(((edit.seconds ?? edit.recipe.seconds) / 2 + 1) * fps);
  return { from: Math.max(0, clip.start - around), to: Math.min(end, clip.start + around) };
}
